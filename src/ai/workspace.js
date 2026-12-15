import fs from 'node:fs';
import { annotations, decodeManifest, fingerprint, reconcile } from './manifest.js';
import { reviewHandoff } from './handoff.js';
import { traceShots } from './edl.js';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { guardPath, isInside, realPathLoose, isIgnoredName, isShortcutFile, humanSize } from './paths.js';
import { compareText, projectHint, versionStem, localActions, validDate, suggest } from './insights.js';

const norm = (s) => process.platform === 'win32' ? s.toLowerCase() : s;
const unique = (items) => [...new Map(items.map((item) => [norm(item.path), item])).values()];
function requireThat(condition, message) { if (!condition) throw new Error(message); }

async function digest(file, signal) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file, { signal })) hash.update(chunk);
  return hash.digest('hex');
}

export function createFileWorkspace({ file, roots, config, read, search, chat, authorizeAnalysis, widgets, ensureWidget, patchWidget }) {
  let state = { projects: [], sources: {} };
  if (fs.existsSync(file)) {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Array.isArray(raw.projects) && raw.sources) state = raw;
    } catch { /* 不让损坏的缓存阻止应用启动 */ }
  }
  // 同一对话可以保留多张待办卡。草稿只存内存，每个令牌只能提交一次。
  const previews = new Map();
  function save(next) {
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(next), { mode: 0o600 });
    fs.renameSync(tmp, file);
    state = next;
  }

  function reference(target) {
    const check = guardPath(roots(), target);
    requireThat(check.ok && check.stat.isFile() && !isShortcutFile(target) && !isIgnoredName(path.basename(target)), '文件已失效或未获授权，请重新选择普通文件');
    const { ino, dev, birthtimeMs, size, mtimeMs } = check.stat;
    return { path: check.real, name: path.basename(check.real), identity: [dev, ino, birthtimeMs].join('/'), size, mtime: mtimeMs };
  }
  function verify(ref, unchanged = false) {
    const current = reference(ref.path);
    requireThat(current.identity === ref.identity && (!unchanged || (current.size === ref.size && current.mtime === ref.mtime)), '文件已经变化，请重新选择并分析');
    return current;
  }
  function describe(ref) {
    try {
      const current = verify(ref);
      return { ...current, metadata:ref.metadata, available: true, sizeText: humanSize(current.size) };
    } catch { return { available: false, name: '失效或未授权的引用' }; }
  }
  function list() {
    return state.projects.map((item) => ({ id: item.id, name: item.name, count: item.files.length, updated: item.updated }));
  }
  function project(id) {
    const item = state.projects.find((entry) => entry.id === id);
    requireThat(item, '项目不存在');
    return { ...item, files: item.files.map(describe) };
  }
  function putProject({ id, name, paths, remove = [], expected }) {
    const old = state.projects.find((p) => p.id === id);
    requireThat(!id || old, '项目不存在');
    requireThat(!old || expected == null || expected === old.updated, '集合已更新，请重新打开后编辑');
    const title = String(name || '').trim();
    requireThat(title && title.length <= 48, '项目名需要 1 到 48 个字');
    requireThat(!state.projects.some((p) => p.id !== id && p.name.toLowerCase() === title.toLowerCase()), '同名项目已存在，请打开原项目添加');
    const keep = (old?.files || []).filter((_, i) => !remove.includes(i));
    const files = unique([...keep, ...paths.map(reference)]);
    requireThat(files.length > 0 && files.length <= 200, '每个项目可保留 1 到 200 个文件');
    // 删除项目条目后同步重排来源索引，避免指向相邻文件。
    if (old && remove.length) {
      const index = old.files.map(ref=>keep.indexOf(ref));
      for (let i=0;i<keep.length;i++) {
        const meta=keep[i].metadata;
        if (meta) files[i]={...keep[i],metadata:{...meta,from:meta.from.map(n=>index[n]).filter(n=>n>=0)}};
      }
    }
    const next = { id: old?.id || randomUUID(), name: title, files, updated: Math.max(Date.now(), (old?.updated || 0) + 1) };
    save({ ...state, projects: [next, ...state.projects.filter((p) => p.id !== id)] });
    return project(next.id);
  }

  // 只跟踪本应用成功执行的移动、重命名和撤销。外部替换同名文件时拒绝打开。
  function moved(operations) {
    if (!operations.length) return;
    let changed = false;
    // 归档路径可能来自 Windows 短路径，引用始终使用真实长路径。
    const moves = operations.filter((entry) => entry.from && entry.to)
      .map((entry) => ({ ...entry, from: realPathLoose(entry.from) })).filter(entry => entry.from);
    const update = (ref) => {
      const op = moves.find((entry) => isInside(entry.from, ref.path));
      if (!op) return ref;
      try {
        const next = reference(path.join(op.to, path.relative(op.from, ref.path)));
        if (next.identity !== ref.identity && (next.size !== ref.size || Math.abs(next.mtime - ref.mtime) > 2)) return ref;
        changed = true;
        return {...next,metadata:ref.metadata};
      } catch { return ref; }
    };
    const projects = state.projects.map(p=>{
      const files=p.files.map(update);
      return files.some((ref,i)=>ref!==p.files[i]) ? {...p,files,updated:Math.max(Date.now(),p.updated+1)} : p;
    });
    const sources = Object.fromEntries(Object.entries(state.sources).map(([id, ref]) => [id, update(ref)]));
    if (changed) save({ projects, sources });
  }

  function source(id) {
    const ref = state.sources[id];
    requireThat(config().enabled && ref?.path, '没有可用的来源文件');
    return verify(ref).path;
  }

  function commit({ token, rows }) {
    const preview = previews.get(token);
    requireThat(preview, '草稿已过期，请重新提取');
    requireThat(Array.isArray(rows) && rows.length && rows.length <= preview.rows.length, '请选择待办');
    const seen = new Set();
    const sources = { ...state.sources };
    const prepared = rows.map((row) => {
      const base = preview.rows.find((entry) => entry.id === row.id);
      requireThat(base && !seen.has(row.id), '草稿无效');
      seen.add(row.id);
      const text = String(row.text || '').trim();
      requireThat(text && text.length <= 200 && (row.note || row.calendar), '请填写待办并选择保存位置');
      const date = String(row.date || ''), time = String(row.time || '');
      requireThat(!date || validDate(date), '日期无效');
      requireThat(!time || /^([01]\d|2[0-3]):[0-5]\d$/.test(time), '时间无效');
      requireThat(!row.calendar || (date && time && new Date(date + 'T' + time).getTime() > Date.now()), '写入日历需要明确的未来日期与时间');
      if (base.ref) sources[base.sourceId] = verify(base.ref, true);
      return {
        item: { id: randomUUID(), text, date, time, done: false, sourceId: base.sourceId, sourceName: base.ref?.name || '粘贴的通知',
          notification: base.ref ? undefined : base.evidence },
        note: Boolean(row.note), calendar: Boolean(row.calendar),
      };
    });
    const note = prepared.some((r) => r.note) && ensureWidget('note');
    const calendar = prepared.some((r) => r.calendar) && ensureWidget('calendar');
    const tasks = [...(note?.data?.fileTasks || [])];
    const events = { ...calendar?.data?.events };
    const same = (a, b) => a.text === b.text && (a.time || '') === b.time && (a.date || '') === b.date;
    let notes = 0, scheduled = 0, duplicates = 0;
    for (const row of prepared) {
      const item = row.item;
      if (row.note) {
        requireThat(note, '无法创建便签');
        if (tasks.some((t) => same(t, item) && t.sourceId === item.sourceId)) duplicates++;
        else { tasks.push(item); notes++; }
      }
      if (row.calendar) {
        requireThat(calendar, '无法创建日历');
        const list = events[item.date] || [];
        if (list.some((e) => e.text === item.text && e.time === item.time)) duplicates++;
        else { events[item.date] = [...list, { ...item }].sort((a,b) => String(a.time).localeCompare(String(b.time))); scheduled++; }
      }
    }
    if (notes || scheduled) {
      const used = new Set([...widgets().flatMap((w) => [
        ...(w.data?.fileTasks || []), ...Object.values(w.data?.events || {}).flat(),
      ]), ...tasks, ...Object.values(events).flat()].map((item) => item?.sourceId));
      save({ ...state, sources: Object.fromEntries(Object.entries(sources).filter(([id]) => used.has(id))) });
      if (notes) requireThat(patchWidget(note.id, { data: { ...note.data, fileTasks: tasks } }), '便签写入失败');
      if (scheduled) requireThat(patchWidget(calendar.id, { data: { ...calendar.data, events } }), '日历写入失败');
    }
    previews.delete(token);
    return { notes, scheduled, duplicates };
  }

  async function run(kind, args, signal) {
    const cfg = config();
    requireThat(cfg.enabled, 'AI 管家已关闭');
    const paths = args.paths || [];
    requireThat(Array.isArray(paths) && paths.length <= 200, '一次最多选择 200 份文件');
    signal.throwIfAborted();
    if (kind === 'list') return list();
    if (kind === 'open') return project(args.id);
    if (kind === 'save') return putProject({ ...args, paths });
    if (kind === 'forget') {
      const current = project(args.id);
      requireThat(args.expected == null || args.expected === current.updated, '集合已更新，请重新打开后编辑');
      save({ ...state, projects: state.projects.filter((p) => p.id !== args.id) });
      return list();
    }
    if (kind === 'commit') return commit(args);
    if (kind === 'metadata') {
      const current=state.projects.find(p=>p.id===args.id);
      requireThat(current && current.updated===args.expected,'集合已更新，请重新打开');
      const data=annotations(args.details,current.files.length);
      const files=current.files.map((ref,i)=>({...verify(ref),metadata:data[i]}));
      const next={...current,files,updated:Math.max(Date.now(),current.updated+1)};
      save({...state,projects:state.projects.map(p=>p===current?next:p)});
      return project(current.id);
    }
    const files = unique(paths.map(reference));
    if (kind === 'shots') {
      const demo = args.demo === true && files.length === 0;
      const lists = files.filter(f=>/\.edl$/i.test(f.name));
      requireThat(demo || cfg.readContent, '请先允许本机读取文件内容');
      requireThat(demo || lists.length===1, '请只选择一份对应交付版本的 .edl 剪辑表');
      const edl=lists[0];
      requireThat(demo || edl.size<=2*1024*1024, '剪辑表最多 2 MB');
      const input=demo ? new URL('../../examples/film/harbor.edl',import.meta.url) : edl.path;
      const text=await fs.promises.readFile(input,{encoding:'utf8',signal});
      signal.throwIfAborted();
      if (!demo) verify(edl,true);
      const result=traceShots(text,args);
      const byName=new Map();
      for (const f of files) {
        if (f===edl) continue;
        const key=f.name.toLowerCase();
        if (!byName.has(key)) byName.set(key,[]);
        byName.get(key).push(f);
      }
      for (const row of result.rows) row.matches=byName.get(row.clip?.toLowerCase()) || [];
      return {...result,name:edl?.name || 'harbor.edl',demo};
    }
    if (kind==='manifest' || kind==='verifyManifest') {
      requireThat(cfg.readContent,'完整性校验需要开启本机正文读取');
      const expected=kind==='verifyManifest'?decodeManifest(args.manifest):null;
      const {manifest,unread}=await fingerprint(files,expected?null:args.details,args.name||'',digest,verify,signal,!!expected);
      return expected?reconcile(expected,manifest,unread):manifest;
    }
    const notices = [];
    let permitted = cfg.shareContent ? true : undefined;
    const model = async (mode, payload) => {
      if (!args.useAI || !chat || !cfg.readContent) return null;
      try {
        if (permitted === undefined) {
          const sources = mode === 'project' ? payload.files.map(item => item.name) : files.map(file => file.path);
          if (mode === 'actions' && args.notification) sources.push('本次输入的通知');
          permitted = Boolean(await authorizeAnalysis?.(mode, sources, signal));
          if (!permitted) notices.push('未发送正文，已保留本机结果');
        }
        signal.throwIfAborted();
        if (!permitted) return null;
        const result = await suggest(mode, payload, (messages) => chat(messages, signal));
        signal.throwIfAborted();
        return result;
      } catch {
        signal.throwIfAborted();
        notices.push('模型暂时无法解读，已保留本地结果');
        return null;
      }
    };
    async function inspect(ref) {
      signal.throwIfAborted();
      verify(ref, true);
      requireThat(cfg.readContent, '请先在设置中启用本机读取文件内容');
      const doc = await read(ref.path);
      signal.throwIfAborted();
      verify(ref, true);
      if (doc.text?.length >= 20000) notices.push(ref.name + ' 仅分析前 20,000 字');
      return doc;
    }

    if (kind === 'handoff') {
      requireThat(cfg.readContent, '交接核对需要开启本机正文读取');
      const report = await reviewHandoff(files, inspect, signal, args.focus);
      signal.throwIfAborted();
      files.forEach(ref => verify(ref, true));
      report.notices.push(...notices);
      if (args.tasks === true) {
        report.tasksRequested = true;
        const current = report.changes.map(pair=>pair.right.path);
        if (!current.length && files.length === 1) current.push(files[0].path);
        if (!current.length || current.length > 6) report.notices.push('待办需要明确来源，请选 1–6 份对照版提取');
        else {
          report.draft = await run('actions',{paths:current},signal);
          report.notices.push(...report.draft.notices);
          files.forEach(ref=>verify(ref,true));
        }
      }
      return report;
    }

    if (kind === 'discover') {
      const scope = roots();
      requireThat(scope.length || scope.directories?.length || scope.files?.size, '请先选择文件库或拖入文件');
      const name = String(args.name || '').trim() || projectHint(paths);
      if (args.onlySelected || !name) return { name, files: files.map(ref => ({ ...describe(ref), checked:true })), notices };
      const query = name.slice(0, 48);
      const matches = await search(query, signal);
      const candidates = [];
      for (const item of matches) {
        try {
          const ref = reference(item.path);
          candidates.push({ ...ref, reason: (item.why || (item.name?.toLowerCase().includes(query.toLowerCase()) ? '文件名' : item.snippet ? '正文' : '路径')) + '匹配「' + query + '」', snippet: item.snippet || '' });
        } catch { /* 扫描后文件发生变化 */ }
      }
      signal.throwIfAborted();
      const pool = unique([...files, ...candidates]).slice(0, 200);
      const ranked = pool.length ? await model('project', { name: query, files: pool.slice(0, 24).map((item, index) =>
        ({ index, name: item.name, excerpt: item.snippet?.slice(0, 260) })) }) : null;
      const selected = new Set(files.map((f) => norm(f.path)));
      const items = pool.map((ref, index) => {
        const hint = ranked?.find((entry) => entry.index === index);
        return { ...describe(ref), reason: hint ? 'AI · ' + hint.reason.slice(0, 100) : ref.reason || '已选文件', suggested: Boolean(hint), checked: selected.has(norm(ref.path)) || !ranked || index >= 24 || Boolean(hint) };
      });
      return { name, files: items.sort((a,b) => Number(b.suggested) - Number(a.suggested)), notices };
    }
    if (kind === 'versions') {
      requireThat(files.length, '请先选择一份文件');
      const stem = versionStem(files[0].name);
      const matches = stem.length >= 2 ? await search(stem.slice(0, 48), signal, { namesOnly: true }) : [];
      const more = [];
      for (const item of matches) {
        if (!item.name.toLowerCase().includes(stem.toLowerCase())) continue;
        try { more.push(reference(item.path)); } catch { /* 忽略失效文件 */ }
      }
      return unique([...files, ...more]).map(describe);
    }
    if (kind === 'compare') {
      requireThat(files.length === 2, '请选择两份不同文件');
      requireThat(cfg.readContent, '需开启本机读取文件内容才能比较');
      requireThat(files.every((f) => f.size <= 30 * 1024 * 1024), '版本对比支持每份不超过 30 MB 的文件');
      const hashes = await Promise.all(files.map((f) => digest(f.path, signal)));
      files.forEach((f) => verify(f, true));
      if (hashes[0] === hashes[1]) return { identical: true, notices, changes: [] };
      const [a,b] = await Promise.all(files.map(inspect));
      if (!a.text || !b.text) return { notices, changes: [], unavailable: [a,b].map((d,i) => !d.text ? files[i].name + '：' + (d.error || '没有提取到文字') : '').filter(Boolean) };
      const result = compareText(a.text, b.text);
      const summary = result.count ? await model('compare', result.changes.slice(0, 12)) : null;
      return { ...result, notices, summary, related: result.similarity >= 45 || (versionStem(files[0].name) && versionStem(files[0].name) === versionStem(files[1].name)) };
    }
    if (kind === 'actions') {
      const notification = String(args.notification || '').trim();
      requireThat(notification.length <= 6000 && files.length <= 6 && (files.length || notification), '请选择 1–6 份文件或粘贴通知（最多 6000 字）');
      const rows = [];
      for (const ref of [...files, ...(notification ? [null] : [])]) {
        const doc = ref ? await inspect(ref) : { text: notification };
        if (!doc.text) { notices.push(ref.name + '：' + (doc.error || '没有可读取的文字')); continue; }
        const ai = await model('actions', { text: doc.text.slice(0, 6000) });
        const local = localActions(doc.text);
        const tasks = [...(ai || []), ...local.filter((item) => !ai?.some((r) => r.evidence.includes(item.evidence) || item.evidence.includes(r.evidence)))];
        const sourceId = ref ? Object.keys(state.sources).find((key) => state.sources[key].identity === ref.identity) || randomUUID() : undefined;
        if (!tasks.length) {
          notices.push((ref?.name || '通知') + ' 未识别到明确待办，请手动补充');
          tasks.push({ text: '', evidence: doc.text.slice(0, 300), date: '', time: '', hint: '手动填写' });
        }
        for (const task of tasks.slice(0, 12)) rows.push({ ...task, id: randomUUID(), sourceId, ref, name: ref?.name || '粘贴的通知', ai: Boolean(ai?.includes(task)) });
      }
      signal.throwIfAborted();
      signal.throwIfAborted();
      const token = randomUUID();
      if (previews.size >= 16) previews.delete(previews.keys().next().value);
      previews.set(token, { rows });
      return { token, notices, rows: rows.map(({ ref, sourceId, ...row }) => row) };
    }
    throw new Error('未知的文件任务');
  }

  return { run, moved, source, verify, invalidate: () => previews.clear() };
}
