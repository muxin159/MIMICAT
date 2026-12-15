import React, { useEffect, useRef, useState } from 'react';
import { FolderSimple, GitDiff, CalendarBlank, ClipboardText, CaretDown, X, Sparkle, FilmStrip } from '@phosphor-icons/react';
import { ShotList } from './shot-list.jsx';
import { comparisonPair } from './file-intent.js';
import { Transfer, BatchTransfer } from './transfer.jsx';
import './file-desk.css';

const api = window.cairn;
const tools = {
  shots: ['影视取材', FilmStrip, '从 EDL 反查镜头'],
  projects: ['项目集合', FolderSimple, '输入项目关键词，或拖入相关文件'],
  versions: ['版本对比', GitDiff, '拖入两份文件，或输入共同文件名'],
  actions: ['文件转行动', CalendarBlank, '粘贴通知，或拖入文档、截图（最多 6 份）'],
  transfer: ['交接清单', ClipboardText, '选择文件，导出或复核交接清单'],
  handoff: ['交接核对', ClipboardText, '拖入交接文件，在本机检查引用和版本'],
};
const toggle = (list, x) => list.includes(x) ? list.filter(i => i !== x) : [...list, x];

export function SkillButtons({ launch, disabled, mode, selected, hasEDL }) {
  return Object.entries(tools).filter(([key]) => key==='shots' ? hasEDL : !['handoff','transfer'].includes(key) || selected).map(([key,[label,Icon]]) => (
    <button key={key} type="button" className="ai-chip fd-launch" aria-pressed={mode === key}
      disabled={disabled} onClick={() => launch(key)}><Icon size={13}/>{label}</button>
  ));
}

export function fileHint(mode) { return tools[mode]?.[2]; }

export function SavedProjects({ open, disabled }) {
  const [list, setList] = useState([]);
  useEffect(() => {
    let live = true;
    api.aiWorkspace('list').then(r => { if (live && r?.ok) setList(r.value); }).catch(() => {});
    return () => { live = false; };
  }, []);
  return list.length ? <div className="fd-saved">
    <small>已保存</small>
    {list.map(p => <button className="ai-chip" key={p.id} disabled={disabled} onClick={() => open(p.id)}>{p.name} · {p.count}</button>)}
  </div> : null;
}

function Project({ request, run, open, follow, setCaption, model, attachments, active, context }) {
  const [project, setProject] = useState(null);
  const [name, setName] = useState(request.name || '');
  const [pool, setPool] = useState([]);
  const [picked, setPicked] = useState([]);
  const [removed, setRemoved] = useState([]);
  const [editing, setEditing] = useState(false);
  const [forget, setForget] = useState(false);
  const [saved, setSaved] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [deleted, setDeleted] = useState(false);
  const [existing, setExisting] = useState([]);
  const stored = project?.files || [];
  const included = stored.filter((_,i) => !removed.includes(i));
  const suggestions = pool.filter(f => !stored.some(x => x.path === f.path));
  const files = [...included, ...suggestions];
  const selected = files.filter(f => picked.includes(f.path) && f.available);
  useEffect(() => {
    if (!active) return;
    const paths = selected.map(f => f.path);
    context.current = paths.length && !deleted ? {id:request.id,compare:paths,actions:paths} : null;
  }, [active,selected,deleted]);
  const additions = suggestions.filter(f => picked.includes(f.path)).map(f => f.path);
  const dirty = !project || removed.length > 0 || additions.length > 0 || name.trim() !== project.name;
  const match = existing.find(p => p.name.toLowerCase() === name.trim().toLowerCase());
  const load = item => {
    setProject(item); setName(item.name); setPool([]); setRemoved([]);
    setPicked(item.files.filter(f => f.available).map(f => f.path));
    setLoaded(true); setEditing(false); setForget(false); setCaption(item.name);
  };
  const discover = async (call, useAI = false) => {
    const result = await call('discover', { name, paths: request.paths, useAI });
    setName(result.name); setCaption(result.name || '项目集合');
    setPool(result.files);
    setPicked([...included.filter(f => f.available).map(f => f.path),
      ...result.files.filter(f => f.checked && f.available).map(f => f.path)]);
    setLoaded(true); setSaved(false);
    setEditing(!result.files.length || !result.name || !!project);
  };
  const addAttachments = async call => {
    const data = await call('discover',{ paths:attachments, onlySelected:true });
    setPool(prev => [...new Map([...prev, ...data.files].map(f => [f.path,f])).values()]);
    setPicked(prev => [...new Set([...prev, ...data.files.map(f => f.path)])]);
    setEditing(true);
  };
  const addTo = async (call,id) => {
    const item = await call('open', { id });
    load(item);
    const extra = selected.filter(f => !item.files.some(x => x.path === f.path));
    setPool(extra); setPicked([...item.files, ...extra].filter(f => f.available).map(f => f.path));
    setEditing(true);
  };
  const init = async call => {
    if (request.projectId) { load(await call('open', { id: request.projectId })); return; }
    setExisting(await call('list'));
    await discover(call);
  };
  useEffect(() => { run(init); }, []);
  if (deleted) return <div className="fd-hint">集合已移除，原件仍在原位置。</div>;
  if (!loaded) return <button onClick={() => run(init)}>重新查找</button>;
  const save = () => run(async call => {
    const item = await call('save', { id: project?.id, expected: project?.updated, name, paths: additions, remove: removed });
    load(item); setSaved(true);
  });
  return <>
    <div className="fd-line">
      <strong className="fd-grow">{name || '待命名集合'} · {project ? '已关联 ' + included.length : '匹配 ' + files.length} 份{project && additions.length > 0 && ' · 待加入 ' + additions.length + ' 份'}</strong>
      <button className="fd-link fd-edit" aria-expanded={editing} onClick={() => setEditing(!editing)}>{editing ? '收起编辑' : '编辑集合'}</button>
    </div>
    {editing && <div className="fd-line">
      <input className="fd-grow fd-project-name" aria-label="集合名称" placeholder="集合名称或关键词" maxLength={48} value={name}
        onChange={e => setName(e.target.value)} />
      <button onClick={() => run(call => discover(call))} disabled={!name.trim() && !request.paths.length}>重新查找</button>
      {removed.length > 0 && <button onClick={() => setRemoved([])}>恢复移除项</button>}
    </div>}
    <div className="fd-hint">{saved && !dirty ? '已保存，' : ''}{files.length ? '只保存引用，原件留在原处' : '没有匹配结果，换个关键词试试'}
      {project && editing && ' · 取消勾选只影响本次选用，点 × 才会移出集合'}</div>
    {editing && <div className="fd-line fd-label">选用 {selected.length} 份
      <button className="fd-link" onClick={() => setPicked(selected.length ? [] : files.filter(f => f.available).map(f => f.path))}>{selected.length ? '取消全选' : '全选'}</button>
    </div>}
    {(editing ? files : selected.slice(0,3)).map((f,i) =>
      <div className="fd-file" key={f.path || i}>
        {editing && f.available && <input type="checkbox" aria-label={'选用 ' + f.name} checked={picked.includes(f.path)} onChange={() => setPicked(toggle(picked, f.path))}/>}
        <button className="fd-identity" title={f.path} disabled={!f.available} onClick={() => open(f)}>
          <b>{f.name}</b>{editing && <small dir="rtl">{f.path}</small>}
        </button>
        <small className="fd-reason" title={f.reason || f.path}>{f.reason || f.path?.split(/[\\/]/).at(-2)}</small>
        {editing && stored.includes(f) && <button className="fd-link" title="移出集合，保留原件" onClick={() => setRemoved([...removed,stored.indexOf(f)])}><X size={13}/></button>}
      </div>)}
    {!editing && files.length > Math.min(3,selected.length) && <button className="fd-link" onClick={() => setEditing(true)}>查看全部 {files.length} 份 · 选用 {selected.length} 份</button>}
    <div className="fd-foot">
      {!project && match ? <button className="primary" onClick={() => run(call => addTo(call,match.id))}>合入同名集合</button>
        : dirty ? <button className="primary fd-save" disabled={!name.trim() || !included.length && !additions.length} onClick={save}>{project ? '保存更改' : '保存集合' + (additions.length > 3 ? ' · ' + additions.length + ' 份' : '')}</button> : null}
      {selected.some(f=>/\.edl$/i.test(f.name)) && <button onClick={()=>follow('shots',selected.map(f=>f.path))}>影视取材</button>}
      {!!selected.length && selected.length<=20 && <button onClick={()=>follow('handoff',selected.map(f=>f.path))}>交接核对</button>}
      {!!selected.length && <button className="fd-compare" onClick={() => follow('versions', selected.map(f => f.path))}>对比版本</button>}
      {!!selected.length && <button disabled={selected.length > 6} onClick={() => follow('actions', selected.map(f => f.path))}>{selected.length > 6 ? '待办限选 6 份' : '提取待办'}</button>}
      {model && !project && <Analyze onClick={() => run(call => discover(call,true))}/>}
      {project && attachments.length > 0 && <button onClick={() => run(addAttachments)}>加入当前选择</button>}
    </div>
    {project && !dirty && !editing && stored.every(f=>f.available) && <details>
      <summary>管理整个集合的来源、字段与交接清单 · {stored.length} 份</summary>
      <Transfer key={project.id+'-'+project.updated} files={stored} project={project} run={run} onSaved={item=>{load(item);setSaved(true);}}/>
    </details>}
    {editing && !project && existing.length > 0 && <div className="fd-line">
      <select aria-label="添加到已有集合" value="" onChange={e => { const id = e.target.value; if (id) run(call => addTo(call,id)); }}>
        <option value="">将所选文件添加到已有集合…</option>{existing.map(p => <option value={p.id} key={p.id}>{p.name}</option>)}
      </select>
    </div>}
    {project && editing && <div className="fd-line">
      <button className="fd-link" onClick={() => run(async call => load(await call('open',{id:project.id})))}>重新载入</button>
      <button className="fd-link" onClick={() => {
        if (!forget) return setForget(true);
        run(async call => { await call('forget',{id:project.id,expected:project.updated}); setDeleted(true); setCaption('集合已移除'); });
      }}>{forget ? '确认移除集合，保留原件' : '移除集合'}</button>
      {forget && <button onClick={() => setForget(false)}>取消</button>}
    </div>}
  </>;
}

function Analyze({ onClick }) {
  return <button className="fd-link fd-analyze" title="仅本次发送相关摘录给所选模型重新分析" onClick={onClick}><Sparkle size={12}/>发送摘录并解读</button>;
}

function Versions({ request, run, open, follow, model, setCaption, active, context }) {
  const [pool,setPool] = useState([]);
  const [pair,setPair] = useState([]);
  const [choice,setChoice] = useState([]);
  const [editing,setEditing] = useState(false);
  const [result,setResult] = useState(null);
  const [expanded,setExpanded] = useState(false);
  const [loaded,setLoaded] = useState(false);
  useEffect(() => {
    if (active) context.current = pair.length && !editing ? {id:request.id,actions:[pair[1]]} : null;
  },[active,pair,editing]);
  const compare = async (call, paths, useAI = false) => {
    const data = await call('compare',{ paths,useAI });
    setResult(data); setPair(paths); setChoice(paths); setEditing(false); setExpanded(false);
    setCaption(data.identical ? '内容一致' : data.count ? data.count + ' 处变化' : '对比结果');
  };
  const init = async call => {
    const files = request.paths.length ? await call('versions',{ paths:request.paths })
      : (await call('discover',{name: request.name})).files;
    const available = files.filter(f => f.available);
    setPool(available); setLoaded(true);
    const paths = comparisonPair(available,request.paths);
    setChoice(paths.length ? paths : [available[0]?.path || '', '']);
    setEditing(true);
    if (paths.length) await compare(call,paths);
  };
  useEffect(() => { run(init); }, []);
  if (!loaded) return <button onClick={() => run(init)}>重新查找</button>;
  if (pool.length < 2) return <div className="fd-hint">{pool.length ? '找到 1 份文件，还需要一份对照版。' : '没有找到匹配的文件。'}
    <button className="fd-link" onClick={() => follow('versions',pool.map(f => f.path),true)}>补充文件</button></div>;
  const title = !result ? '请选择需要对照的两份文件' : result.identical ? '完整文件哈希相同，内容一致'
    : result.unavailable ? '文件不同，无法完整提取文字' : !result.count ? '文件不同，可读文字中未发现变化'
    : (result.related ? '发现 ' : '关联较弱，请核对文件 · ') + result.count + ' 处变化';
  return <div className="fd-comparison">
    <div className="fd-line">
      <strong className="fd-grow">{title}</strong>
      {result && <button className="fd-link fd-edit" aria-expanded={editing} onClick={() => { setEditing(!editing); setChoice(pair); }}>{editing ? '取消' : '更换文件'}</button>}
    </div>
    {editing && <>
      {['参考版','对照版'].map((label,i) => <label className="fd-line" key={label}>{label}
        <select className="fd-grow" value={choice[i] || ''} onChange={e => setChoice(choice.map((p,j) => j === i ? e.target.value : p))}>
          <option value="">选择文件</option>
          {pool.map(f => <option key={f.path} value={f.path}>{f.name} · {f.path}</option>)}
        </select>
      </label>)}
      <div className="fd-line">
        <button onClick={() => setChoice([...choice].reverse())}>交换</button>
        <button className="primary" disabled={!choice[0] || !choice[1] || choice[0] === choice[1]} onClick={() => run(call => compare(call,choice))}>对比两份</button>
      </div>
    </>}
    {result && !editing && <>
      <div className="fd-line fd-pair">
        {pair.map((p,i) => {
          const f = pool.find(f => f.path === p);
          return <React.Fragment key={p}>
            {i === 1 && <button title="交换方向并重新对比" aria-label="交换" onClick={() => run(call => compare(call,[pair[1],pair[0]]))}>⇄</button>}
            <button className="fd-identity" title={'打开原件 · ' + p} onClick={() => open(f)}>
              <b>{i ? '对照' : '参考'} · {f.name}</b>
              <small>{p.split(/[\\/]/).at(-2)} · {new Date(f.mtime).toLocaleDateString()}</small>
            </button>
          </React.Fragment>;
        })}
      </div>
      {result.summary && <p className="fd-summary">AI 解读 · {result.summary}</p>}
      {result.unavailable?.map((x,i) => <div key={i}>{x}</div>)}
      {(expanded ? result.changes : result.changes.slice(0,2)).map((row,i) => <div className="fd-diff" key={i}>
        <div className="fd-label">{row.label}</div>
        <div className="fd-columns"><div>{row.before || '—'}</div><div>{row.after || '—'}</div></div>
      </div>)}
      {result.changes.length > 2 && <button className="fd-link" onClick={() => setExpanded(!expanded)}>{expanded ? '收起' : '查看其余 ' + (result.changes.length-2) + ' 处'}</button>}
      {!result.identical && <small>{result.short || result.count > 80 ? '仅展示部分变化 · ' : ''}只对比可读文字，不含版式。请核对版本方向。</small>}
      <div className="fd-foot">
        <button className="fd-next" onClick={() => follow('actions',[pair[1]])}>从对照版提取待办</button>
        {model && !!result.count && <Analyze onClick={() => run(call => compare(call,pair,true))}/>}
      </div>
    </>}
  </div>;
}

function Actions({request, run, model, setCaption}) {
  const [draft,setDraft] = useState(null);
  const [editing,setEditing] = useState(null);
  const [done,setDone] = useState(null);
  const [modified,setModified] = useState(false);
  const [expanded,setExpanded] = useState(false);
  const populate = data => {
    const rows = data.rows.map(row => ({...row, note:!!row.text,
      calendar:Boolean(row.text && row.time && row.date && new Date(row.date+'T'+row.time)>new Date())}));
    setDraft({token:data.token,rows}); setEditing(rows.find(r => !r.text)?.id || null);
    setCaption(rows.filter(r => r.text).length + ' 条待办'); setModified(false);
  };
  const extract = async (call,useAI = false) => populate(await call('actions',{paths:request.paths, notification:request.text, useAI}));
  useEffect(() => { if (request.draft) populate(request.draft); else run(extract); }, []);
  const edit = (id,patch) => {
    setModified(true);
    setDraft(prev => ({...prev, rows:prev.rows.map(r => r.id===id ? {...r,...patch} : r)}));
  };
  if (done) return <div className="fd-done">已写入 {done.notes} 条便签待办 · {done.scheduled} 条日历日程{done.duplicates ? ' · 跳过 ' + done.duplicates + ' 条重复项' : ''}
    {done.rows.map(r => <p key={r.id}>{r.text} {r.calendar && <small>{r.date} {r.time}</small>}</p>)}</div>;
  if (!draft) return <button onClick={() => run(extract)}>重新提取</button>;
  const selected = draft.rows.filter(r => r.note || r.calendar);
  const invalid = selected.some(r => !r.text.trim() || r.calendar && !(r.date && r.time && new Date(r.date+'T'+r.time)>new Date()));
  const submit = () => run(async call => {
    const data = await call('commit',{token:draft.token, rows:selected});
    setDone({...data,rows:selected}); setDraft(null); setCaption('已处理 ' + selected.length + ' 条待办');
  });
  return <>
    <div className="fd-line"><strong className="fd-grow">{draft.rows.length ? '待办草稿 · 已选 ' + selected.length + ' 项' : '没有提取到待办'}</strong>
      {model && !modified && <Analyze onClick={() => run(call => extract(call,true))}/>}
    </div>
    {(expanded ? draft.rows : draft.rows.slice(0,3)).map(row => <div key={row.id} className="fd-task">
      <button className="fd-task-view" aria-expanded={editing === row.id} onClick={() => setEditing(editing === row.id ? null : row.id)}>
        <span className="fd-grow"><b>{row.text || '没有明确任务，点此补充'}</b>
          <small>{[row.date,row.time].filter(Boolean).join(' ') || '未定时间'} · {row.name}{row.ai ? ' · AI 建议' : ''}</small></span>
        <span>{editing === row.id ? '收起' : '编辑'}</span>
      </button>
      {editing === row.id && <>
        {row.evidence && <blockquote>原文 · {row.evidence}</blockquote>}
        <input aria-label="待办内容" maxLength={200} value={row.text} onChange={e => edit(row.id, {text:e.target.value, ...(!row.text ? {note:true} : {})})}/>
        <div className="fd-line">
          <input aria-label="日期" type="date" value={row.date} onChange={e => edit(row.id,{date:e.target.value})}/>
          <input aria-label="时间" type="time" value={row.time} onChange={e => edit(row.id,{time:e.target.value})}/>
        </div>
      </>}
      <div className="fd-line">
        <label><input type="checkbox" checked={row.note} onChange={e => edit(row.id,{note:e.target.checked})}/>便签</label>
        <label><input type="checkbox" checked={row.calendar} onChange={e => {edit(row.id,{calendar:e.target.checked}); if(e.target.checked) setEditing(row.id);}}/>日历</label>
        <small>{row.calendar && !(row.date && row.time && new Date(row.date+'T'+row.time)>new Date()) ? '请填写未来日期和时间' : (!row.time || !row.date) && row.hint}</small>
      </div>
    </div>)}
    {draft.rows.length > 3 && <button className="fd-link" onClick={() => setExpanded(!expanded)}>{expanded ? '收起' : '查看其余 ' + (draft.rows.length-3) + ' 项'}</button>}
    {draft.rows.length > 0 && <div className="fd-foot">
      <small className="fd-grow">{!expanded && draft.rows.length > 3 ? '请展开核对全部待办' : '确认后才会写入'}</small>
      <button className="primary fd-commit" disabled={!selected.length || invalid || (!expanded && draft.rows.length > 3)} onClick={submit}>确认写入 {selected.length} 项</button>
    </div>}
  </>;
}

function Handoff({request,run,open,follow,setCaption,attachments,active,context}) {
  const [report,setReport] = useState(request.report);
  const inspect = paths => run(async call => {
    const next = await call('handoff',{paths,focus:report?.focus || request.reviewOptions?.focus,tasks:report?.tasksRequested || request.reviewOptions?.tasks});
    if (report) {
      const unresolved = ref=>!ref.historyOnly && ref.status !== 'matched';
      const fixed=report.references.filter(unresolved).filter(old=>next.references.some(item=>item.name===old.name && item.status==='matched'));
      next.resolved=fixed.map(r=>r.name);
    }
    setReport(next);
  });
  useEffect(() => { if (!request.report) inspect(request.paths); },[]);
  useEffect(() => { if (report) setCaption(report.files.length+' 份 · '+report.references.filter(r=>!r.historyOnly && r.status!=='matched').length+' 项待核实'); },[report]);
  useEffect(()=>{
    if (active && report) context.current={id:request.id,compare:report.files.map(f=>f.path),
      actions:report.changes.length?report.changes.map(c=>c.right.path):undefined};
  },[active,report]);
  if (!report) return <button onClick={()=>inspect(request.paths)}>重新核对</button>;
  const {files,read,references,changes,focus} = report;
  const issues = references.filter(r=>!r.historyOnly && r.status !== 'matched');
  const history = references.filter(r=>r.historyOnly);
  const allPaths = [...new Set([...files.map(f=>f.path),...attachments])];
  const extra = allPaths.length-files.length;
  return <div className="fd-review">
    <div className="fd-line"><strong className="fd-grow">{files.length} 份文件 · 读取 {read} 份正文</strong>
      <button className="fd-link" onClick={()=>inspect(files.map(f=>f.path))}>重新核对</button>
    </div>
    <div className="fd-hint">{report.route==='agent'?'Agent 规划 · 本机执行':report.route==='fallback'?'本机回退':'本机执行'} · {focus==='both'?'引用核对 + 版本对比':focus==='references'?'只核对引用':'只对比版本'}{report.draft?' + 待办草稿':''}</div>
    {!!report.resolved?.length && <div className="fd-label">本次已匹配 · {report.resolved.join('、')}</div>}
    {focus !== 'versions' && <>
      <div className="fd-label">{references.length ? references.length+' 个引用文件名 · '+issues.length+' 项待核实' : '未识别到明确的附件名'}</div>
      {issues.map(r=><div className="fd-diff" key={r.name}>
        <b>{r.name} · {r.status==='absent'?'本批未见':'有多份同名文件'}</b>
        <div className="fd-hint">{r.evidence}</div>
        {r.sources.map(s=><button key={s.source.path} className="fd-link" title={s.evidence} onClick={()=>open(s.source)}>查看出处 · {s.source.name}</button>)}
      </div>)}
      {history.length>0 && <details><summary>仅旧版提及 · {history.length} 项，已单列</summary>
        {history.map(r=><div key={r.name}>{r.name} · {r.source.name} · {r.evidence}</div>)}</details>}
      <small>仅核对本批文件名。内容是否一致请用交接清单复核。</small>
    </>}
    {focus !== 'references' && !changes.length && <div className="fd-hint">未找到可自动对比的同名版本对。</div>}
    {report.suggestions.map(pair=><button className="fd-link" key={pair[0].path} onClick={()=>follow('versions',pair.map(f=>f.path))}>
      建议核对编号或稿件顺序靠后的两版 · {pair.map(f=>f.name).join(' → ')}</button>)}
    {changes.map(({left,right,count,short,examples,basis})=><div className="fd-diff" key={left.path}>
      <div className="fd-label">{left.name} → {right.name} · {count} 处文字变化 · 按{basis}排序{short && '（部分段落）'}</div>
      {examples.map((row,i)=><div className="fd-columns" key={i}><div>{row.before || '—'}</div><div>{row.after || '—'}</div></div>)}
      <button className="fd-link" onClick={()=>follow('versions',[left.path,right.path])}>查看版本对比</button>
    </div>)}
    {report.draft && <Actions key={report.draft.token} request={{draft:report.draft}} run={run} model={false} setCaption={()=>{}}/>}
    <details><summary>查看本批文件与已匹配引用</summary>
      {files.map(f=><div key={f.path}><button className="fd-link" title={f.path} onClick={()=>open(f)}>{f.name}</button></div>)}
      {references.filter(r=>!r.historyOnly && r.status==='matched').map(r=><div key={r.name} className="fd-hint">{r.sources.map(s=>s.source.name).join('、')} 提及 {r.name} · 名称匹配</div>)}
    </details>
    <div className="fd-foot"><button onClick={()=>follow('transfer',files.map(f=>f.path))}>交接清单</button>{extra ? <button className="primary" disabled={allPaths.length>20} onClick={()=>inspect(allPaths)}>
      {allPaths.length>20?'每批最多 20 份':'加入所选 '+extra+' 份并复核'}</button> : <small>可拖入遗漏的文件补充核对，原件保持不动。</small>}</div>
  </div>;
}

const results = { projects:Project, versions:Versions, actions:Actions, handoff:Handoff, transfer:BatchTransfer, shots:ShotList };

export function FileCard({ request, active, activate, close, follow, model, busy, setWorking, attachments, context }) {
  const {tab,id} = request;
  const [title, Icon] = tools[tab];
  const Body = results[tab];
  const [caption,setCaption] = useState(request.name || '');
  const [working,setLocal] = useState(false);
  const [initial,setInitial] = useState(!request.report && tab!=='shots');
  const [error,setError] = useState('');
  const [notices,setNotices] = useState(request.report?.notices || []);
  const alive = useRef(true);
  const locked = useRef(false);
  useEffect(() => () => { alive.current = false; }, []);
  const run = async job => {
    if (locked.current || busy) return;
    locked.current = true;
    setWorking(id); setLocal(true); setError(''); setNotices([]);
    try {
      await job(async (kind,args) => {
        if (!alive.current) throw new Error('任务已取消');
        const response = await api.aiWorkspace(kind,args);
        if (!response?.ok) throw new Error(response?.error || '任务未完成');
        if (response.value?.notices?.length) setNotices(response.value.notices);
        return response.value;
      });
    } catch(e) { setError(e.message); }
    finally {
      locked.current = false; setLocal(false); setInitial(false);
      setWorking(current => current === id ? null : current);
    }
  };
  const open = async (file,reveal=false) => {
    const result = await api.aiOpenFile(file.path,reveal,file.identity);
    setError(result?.ok ? '' : result?.error || '文件不可用');
  };
  return <section className="fd" data-card={id} aria-busy={working}>
    <div className="fd-head">
      <button className="fd-expand" disabled={busy} aria-expanded={active} onClick={activate}>
        <Icon size={15}/>{title}{!active && <span>{caption}</span>}<CaretDown size={12}/>
      </button>
      <button className="fd-close" aria-label={'移除这条' + title + '结果'} disabled={busy} onClick={close}><X size={13}/></button>
    </div>
    <div hidden={!active}>
      {working && <div className="fd-progress" role="status">正在处理… <button onClick={() => api.aiWorkspace('cancel')}>停止</button></div>}
      {error && <div className="fd-alert" role="alert">{error}</div>}
      {notices.map((text,i) => <div key={i} className="fd-alert">{text}</div>)}
      <fieldset disabled={busy || working} hidden={initial}>
        <Body {...{request,run,open,follow,setCaption,model,attachments,active,context}}/>
      </fieldset>
    </div>
  </section>;
}
