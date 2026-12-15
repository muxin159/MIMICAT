/**
 * 文件整理方案:先校验、给人看、确认后才执行,并且整批可撤销。
 *
 * 模型只能提出方案,不能直接动文件。所有操作在 validatePlan 和 applyPlan
 * 里各校验一次(防止模型算错、也防止确认期间文件已经变了)。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { guardPath, humanSize, isIgnoredName, isShortcutFile, isInside, uniquePath, validateFileName } from './paths.js';

export const MAX_PLAN_OPS = 100;
const MAX_MOVE_BYTES = 8 * 1024 ** 3;

const trim = (value, max) => String(value ?? '').trim().slice(0, max);

function fail(message) {
  return { ok: false, error: message };
}

/** 校验模型给的原始方案,返回规范化方案或错误列表(最多 12 条)。 */
export function validatePlan(raw, roots) {
  const errors = [];
  if (!raw || typeof raw !== 'object') return fail('方案格式不对');
  const input = Array.isArray(raw.operations) ? raw.operations : [];
  if (!input.length) return fail('方案里没有任何操作');
  if (input.length > MAX_PLAN_OPS) return fail(`一次最多处理 ${MAX_PLAN_OPS} 个文件,请分两批`);

  const operations = [];
  const seen = new Set();
  const seenTargets = new Set();
  const collisionNotes = [];
  let shortcutSkipped = 0;
  let totalBytes = 0;

  const pushError = (message) => {
    if (errors.length < 12) errors.push(message);
  };

  input.forEach((item, index) => {
    const op = item && typeof item === 'object' ? String(item.op || '') : '';
    const reason = trim(item?.reason, 120);
    if (!['move', 'rename', 'mkdir', 'trash'].includes(op)) {
      pushError(`第 ${index + 1} 项:不支持的操作「${op || '空'}」`);
      return;
    }

    if (op === 'move') {
      const source = guardPath(roots, item.from, { mustExist: true, allowRoot: false });
      if (!source.ok) { pushError(`第 ${index + 1} 项:${source.error}`); return; }
      if (isIgnoredName(path.basename(source.path))) { pushError(`第 ${index + 1} 项:${path.basename(source.path)} 是隐藏/系统文件,跳过`); return; }
      if (isShortcutFile(path.basename(source.path))) { shortcutSkipped += 1; return; }

      // 先登记来源:即使这一项的目标不合法,也不能让同一个文件在后面被"补"一次操作。
      const key = `path:${source.path.toLowerCase()}`;
      if (seen.has(key)) { pushError(`第 ${index + 1} 项:${path.basename(source.path)} 被重复操作`); return; }
      seen.add(key);

      const target = guardPath(roots, item.toDir, { mustExist: false, allowRoot: true });
      if (!target.ok) { pushError(`第 ${index + 1} 项:目标文件夹 ${target.error}`); return; }
      if (target.exists && !target.stat?.isDirectory()) { pushError(`第 ${index + 1} 项:目标不是文件夹`); return; }
      if (target.path === path.dirname(source.path)) { pushError(`第 ${index + 1} 项:已经在目标文件夹里了`); return; }
      if (source.stat?.isDirectory() && (target.path === source.path || target.path.startsWith(source.path + path.sep))) {
        pushError(`第 ${index + 1} 项:不能把文件夹移进它自己里面`);
        return;
      }

      totalBytes += source.stat?.isFile() ? source.stat.size : 0;
      const finalName = path.join(target.path, path.basename(source.path));
      if (fs.existsSync(finalName) && collisionNotes.length < 3) {
        collisionNotes.push(`「${path.basename(source.path)}」目标里已有同名文件,会改名为「${path.basename(uniquePath(target.path, path.basename(source.path)))}」`);
      }
      operations.push({
        op, from: source.path, toDir: target.path, name: path.basename(source.path),
        mtime: source.stat.mtimeMs, size: source.stat?.size ?? 0, dir: Boolean(source.stat?.isDirectory()), reason,
      });
      return;
    }

    if (op === 'rename') {
      const source = guardPath(roots, item.path, { mustExist: true, allowRoot: false });
      if (!source.ok) { pushError(`第 ${index + 1} 项:${source.error}`); return; }
      if (isIgnoredName(path.basename(source.path))) { pushError(`第 ${index + 1} 项:隐藏/系统文件不能改名`); return; }
      if (isShortcutFile(path.basename(source.path))) { shortcutSkipped += 1; return; }
      const key = `path:${source.path.toLowerCase()}`;
      if (seen.has(key)) { pushError(`第 ${index + 1} 项:同一个文件被重复操作`); return; }
      seen.add(key);
      const name = validateFileName(item.name, { current: path.basename(source.path) });
      if (!name.ok) { pushError(`第 ${index + 1} 项:${name.error}`); return; }
      const nextPath = path.join(path.dirname(source.path), name.name);
      const target = guardPath(roots, nextPath, { mustExist: false, allowRoot: false });
      if (!target.ok) { pushError(`第 ${index + 1} 项:${target.error}`); return; }
      if (target.exists) { pushError(`第 ${index + 1} 项:${name.name} 已经存在`); return; }
      const targetKey = `target:${nextPath.toLowerCase()}`;
      if (seenTargets.has(targetKey)) { pushError(`第 ${index + 1} 项:有两个文件要改成同一个名字`); return; }
      seenTargets.add(targetKey);
      operations.push({ op, path: source.path, name: name.name, mtime: source.stat.mtimeMs, size: source.stat?.size ?? 0, reason });
      return;
    }

    if (op === 'mkdir') {
      const target = guardPath(roots, item.path, { mustExist: false, allowRoot: false });
      if (!target.ok) { pushError(`第 ${index + 1} 项:${target.error}`); return; }
      if (target.exists) { pushError(`第 ${index + 1} 项:文件夹「${path.basename(target.path)}」已经存在,不用新建`); return; }
      const targetKey = `target:${target.path.toLowerCase()}`;
      if (seenTargets.has(targetKey)) { pushError(`第 ${index + 1} 项:重复创建同一个文件夹`); return; }
      seenTargets.add(targetKey);
      operations.push({ op, path: target.path, reason });
      return;
    }

    // trash
    const source = guardPath(roots, item.path, { mustExist: true, allowRoot: false });
    if (!source.ok) { pushError(`第 ${index + 1} 项:${source.error}`); return; }
    if (!reason) { pushError(`第 ${index + 1} 项:放进回收站必须说明原因`); return; }
    if (isIgnoredName(path.basename(source.path))) { pushError(`第 ${index + 1} 项:隐藏/系统文件不能删除`); return; }
    if (isShortcutFile(path.basename(source.path))) { shortcutSkipped += 1; return; }
    const key = `path:${source.path.toLowerCase()}`;
    if (seen.has(key)) { pushError(`第 ${index + 1} 项:同一个文件被重复操作`); return; }
    seen.add(key);
    operations.push({
      op, path: source.path, name: path.basename(source.path), mtime: source.stat.mtimeMs, size: source.stat?.size ?? 0,
      dir: Boolean(source.stat?.isDirectory()), reason,
    });
  });

  if (!operations.length) return fail(errors[0] || '方案没有可执行的操作');
  if (totalBytes > MAX_MOVE_BYTES) return fail(`这批文件共 ${humanSize(totalBytes)},超过单次 8GB 上限`);

  const warnings = [];
  if (shortcutSkipped) warnings.push(`${shortcutSkipped} 个快捷方式保持原位(默认不移动)`);
  if (collisionNotes.length) warnings.push(...collisionNotes);
  const trashed = operations.filter((entry) => entry.op === 'trash');
  if (trashed.length) warnings.push(`有 ${trashed.length} 个文件会被放进回收站(不可撤销)`);
  if (operations.length >= 40) warnings.push('操作较多,建议先看一眼分组是否合理');

  return {
    ok: true,
    plan: {
      id: `plan-${crypto.randomUUID()}`,
      title: trim(raw.title, 60) || '整理方案',
      summary: trim(raw.summary, 400),
      operations,
      warnings,
      errors,
      stats: planStats(operations),
      createdAt: Date.now(),
    },
  };
}

/** 界面只能勾选原方案中的项，资料库内的归档目录可按组调整。 */
export function reviewPlan(plan, selection, roots) {
  if (!plan || selection?.id !== plan.id) return fail('方案已更新，请重新确认');
  if (!Array.isArray(selection.indices) || !selection.indices.length) return fail('请至少选择一项');
  const indices = new Set(selection.indices);
  const operations = [];
  for (const index of indices) {
    const item = plan.operations[index];
    if (!Number.isInteger(index) || !item) return fail('选择的操作无效');
    if (item.op === 'trash' && selection.confirmTrash !== true) return fail('请单独确认移到回收站的文件');
    if (item.op !== 'mkdir') {
      const check = guardPath(roots, item.from || item.path, { allowRoot: false });
      if (!check.ok) return fail(check.error);
      if (check.stat.mtimeMs !== item.mtime || check.stat.size !== item.size) {
        return fail(`「${item.name}」已变化，请取消后重新生成方案`);
      }
    }
    const target = selection.targets?.[index];
    if (target === undefined) {
      operations.push(item);
      continue;
    }
    if (item.op !== 'move' || !plan.library || typeof target !== 'string') return fail('不能更改此项目标');
    const segments = target.split(/[\\/]/);
    if (segments.length > 3 || segments.some((s) => !validateFileName(s).ok || s !== s.trim() || isIgnoredName(s))) {
      return fail('请输入资料库内 1 到 3 层的有效文件夹名');
    }
    const toDir = path.join(plan.library, ...segments);
    const guard = guardPath([plan.library], toDir, { mustExist: false, allowRoot: false });
    if (!guard.ok || !isInside(plan.library, guard.real)) return fail('目标超出资料库');
    operations.push({ ...item, toDir });
  }
  // move 由执行器自动建目录；取消一组不会留下空的归档目录。
  const checked = validatePlan({ ...plan, operations }, roots);
  if (!checked.ok) return checked;
  if (checked.plan.errors.length || checked.plan.operations.length !== operations.length) {
    return fail(checked.plan.errors[0] || '方案已变化，请重新预览');
  }
  return { ok: true, plan: { ...checked.plan, id: plan.id } };
}

export function planStats(operations) {
  const byOp = { move: 0, rename: 0, mkdir: 0, trash: 0 };
  const destinations = new Map();
  let bytes = 0;
  for (const entry of operations) {
    byOp[entry.op] += 1;
    if (entry.op === 'move') {
      bytes += entry.size || 0;
      const key = entry.toDir;
      const group = destinations.get(key) || { path: key, label: path.basename(key), count: 0, bytes: 0 };
      group.count += 1;
      group.bytes += entry.size || 0;
      destinations.set(key, group);
    } else if (entry.op === 'rename') {
      const group = destinations.get('rename') || { path: '', label: '改名', count: 0, bytes: 0 };
      group.count += 1;
      destinations.set('rename', group);
    } else if (entry.op === 'trash') {
      bytes += entry.size || 0;
      const group = destinations.get('trash') || { path: '', label: '回收站', count: 0, bytes: 0, danger: true };
      group.count += 1;
      destinations.set('trash', group);
    }
  }
  return {
    total: operations.length,
    byOp,
    bytes,
    destinations: [...destinations.values()],
  };
}

async function pathExists(target) {
  try { await fs.promises.lstat(target); return true; } catch { return false; }
}

async function ensureDir(target) {
  await fs.promises.mkdir(target, { recursive: true });
}

async function moveTo(source, targetDir) {
  await ensureDir(targetDir);
  const target = uniquePath(targetDir, path.basename(source));
  try {
    await fs.promises.rename(source, target);
  } catch (error) {
    if (error?.code !== 'EXDEV') throw error;
    await fs.promises.cp(source, target, { recursive: true, force: false, errorOnExist: true });
    await fs.promises.rm(source, { recursive: true, force: true });
  }
  return target;
}

/**
 * 执行方案。每项单独 try/catch:一个失败不影响其余项。
 * trashItem 由主进程注入(shell.trashItem),测试里可以传假实现。
 */
export async function applyPlan(plan, options = {}) {
  const {
    roots = [], trashItem = null, onProgress = () => {},
  } = options;
  const results = [];
  const undo = [];
  const failures = [];

  // 先建目录:方案里 move 的 toDir 也一起建,保证后面顺序无关。
  const dirs = new Set(plan.operations.filter((entry) => entry.op === 'mkdir').map((entry) => entry.path));
  for (const entry of plan.operations) if (entry.op === 'move') dirs.add(entry.toDir);
  for (const dir of [...dirs].sort((a, b) => a.length - b.length)) {
    const check = guardPath(roots, dir, { mustExist: false, allowRoot: true });
    if (!check.ok) { failures.push({ op: 'mkdir', path: dir, error: check.error }); continue; }
    if (!check.exists) {
      try {
        await ensureDir(dir);
        undo.push({ kind: 'mkdir', path: dir });
      } catch (error) {
        failures.push({ op: 'mkdir', path: dir, error: error?.message ?? String(error) });
      }
    }
  }

  for (const entry of plan.operations) {
    if (entry.op === 'mkdir') { results.push({ op: 'mkdir', path: entry.path, ok: true }); continue; }
    const check = guardPath(roots, entry.from || entry.path, { mustExist: true, allowRoot: false });
    if (check?.ok && entry.mtime != null && (check.stat.mtimeMs !== entry.mtime || check.stat.size !== entry.size)) {
      failures.push({ op: entry.op, path: entry.path || entry.from, error: '文件已变化，请重新预览' });
      continue;
    }
    if (!check?.ok) {
      failures.push({ op: entry.op, path: entry.path || entry.from, error: check?.error || '路径已变化' });
      continue;
    }
    try {
      if (entry.op === 'move') {
        const dest = guardPath(roots, entry.toDir, { mustExist: true });
        if (!dest.ok || !dest.stat.isDirectory()) throw new Error('目标目录不可用');
        if (!await pathExists(entry.from)) throw new Error('文件已经不在了');
        const target = await moveTo(entry.from, entry.toDir);
        undo.push({ kind: 'move', from: entry.from, to: target });
        results.push({ op: 'move', from: entry.from, to: target, ok: true });
      } else if (entry.op === 'rename') {
        if (!await pathExists(entry.path)) throw new Error('文件已经不在了');
        const target = path.join(path.dirname(entry.path), entry.name);
        if (await pathExists(target)) throw new Error(`${entry.name} 已经存在`);
        await fs.promises.rename(entry.path, target);
        undo.push({ kind: 'move', from: entry.path, to: target });
        results.push({ op: 'rename', from: entry.path, to: target, ok: true });
      } else if (entry.op === 'trash') {
        if (!await pathExists(entry.path)) throw new Error('文件已经不在了');
        if (typeof trashItem !== 'function') throw new Error('当前系统不支持安全删除');
        await trashItem(entry.path);
        results.push({ op: 'trash', path: entry.path, ok: true, undoable: false });
      }
      onProgress({ done: results.length, total: plan.operations.length, entry });
    } catch (error) {
      failures.push({ op: entry.op, path: entry.path || entry.from, error: error?.message ?? String(error) });
    }
  }

  return {
    ok: failures.length === 0,
    applied: results,
    failures,
    undo,
    summary: {
      total: plan.operations.length,
      moved: results.filter((entry) => entry.op === 'move').length,
      renamed: results.filter((entry) => entry.op === 'rename').length,
      trashed: results.filter((entry) => entry.op === 'trash').length,
      failed: failures.length,
    },
  };
}

/** 撤销上一批:倒序把文件搬回原位,再删掉本次新建且已经空了的文件夹。 */
export async function undoBatch(entries, options = {}) {
  const { onProgress = () => {}, roots = [] } = options;
  const restored = [];
  const failures = [];
  const list = [...(entries || [])].reverse();
  for (const entry of list) {
    try {
      let individual = false;
      // 撤销记录可能是从 ai-undo.json 读回来的:动手前再确认两端都还在允许目录里。
      if (options.roots !== undefined) {
        const targets = entry.kind === 'move' ? [entry.from, entry.to] : [entry.path];
        for (const target of targets) {
          const restore = entry.kind === 'move' && target === entry.from;
          const guard = guardPath(roots, target, { mustExist: false, allowRoot: false, restore });
          if (!guard.ok) throw new Error(guard.error);
          if (restore) individual = guard.individual;
        }
      }
      if (entry.kind === 'move') {
        if (!await pathExists(entry.to)) throw new Error('文件已经不在整理后的位置');
        if (await pathExists(entry.from)) throw new Error('原来的位置已经有同名文件,没有覆盖');
        if (!individual) await ensureDir(path.dirname(entry.from));
        try {
          await fs.promises.rename(entry.to, entry.from);
        } catch (error) {
          if (error?.code !== 'EXDEV') throw error;
          await fs.promises.cp(entry.to, entry.from, { recursive: true, force: false, errorOnExist: true });
          await fs.promises.rm(entry.to, { recursive: true, force: true });
        }
        restored.push(entry.from);
      } else if (entry.kind === 'mkdir') {
        try { await fs.promises.rmdir(entry.path); } catch { /* 不空就留着 */ }
      }
      onProgress({ done: restored.length, total: list.length, entry });
    } catch (error) {
      failures.push({ path: entry.from || entry.path, error: error?.message ?? String(error) });
    }
  }
  return { restored, failures };
}
