import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowCounterClockwise, CaretDown, CaretUp, ClipboardText, CopySimple, FolderSimple, GearSix, GridFour, MagnifyingGlass, Plus, SidebarSimple, Sparkle, X,
} from '@phosphor-icons/react';

import { isHandoffRequest, reviewIntent, manifestIntent } from '../ai/handoff-intent.js';
import { fileIntent, followUp } from './file-intent.js';
import { libraryIntent } from '../ai/library-intent.js';
import { FileCard, SkillButtons, SavedProjects, fileHint } from './file-desk.jsx';

const api = window.cairn;

const QUICK = [
  { key: 'tidy', icon: Sparkle, label: '整理主库', prompt: '帮我整理主库第一层的文件，先给我看方案。' },
  { key: 'find', icon: MagnifyingGlass, label: '找文件', prompt: '本地搜索：' },
  { key: 'note', icon: ClipboardText, label: '整理便签', prompt: '把下面这段文字整理进桌面便签,按待办、提醒、其他分区:\n' },
  { key: 'brief', icon: FolderSimple, label: '清理建议', prompt: '在已授权的文件库中找出可以清理的文件，先给我看方案。' },
  { key: 'dupes', icon: CopySimple, label: '查重', prompt: '本地查重' },
  { key: 'layout', icon: GridFour, label: '排组件', prompt: '把便签和日历摆到屏幕右侧。' },
  { key: 'history', icon: ArrowCounterClockwise, label: '整理记录', prompt: '整理记录：' },
];

const pathName = (value) => String(value || '').split(/[\\/]/).filter(Boolean).pop() || String(value || '');

function richText(text) {
  return String(text || '').split('\n').map((line, lineIndex) => {
    const parts = line.split(/(`[^`]+`|\*\*[^*]+\*\*)/g).filter(Boolean);
    return (
      <p key={lineIndex} className={line.startsWith('- ') ? 'ai-li' : undefined}>
        {parts.map((part, index) => {
          if (part.startsWith('`') && part.endsWith('`')) {
            return <code key={index} title={part.slice(1, -1)}>{part.slice(1, -1)}</code>;
          }
          if (part.startsWith('**') && part.endsWith('**')) {
            return <strong key={index}>{part.slice(2, -2)}</strong>;
          }
          return <React.Fragment key={index}>{part}</React.Fragment>;
        })}
      </p>
    );
  });
}

function FileChips({ files, selection }) {
  const [expanded, setExpanded] = useState(false);
  const [error, setError] = useState('');
  const open = async (file, reveal) => {
    const result = await api.aiOpenFile(file.path, reveal);
    setError(result?.ok ? '' : result?.error || '文件不可用');
  };
  return (
    <div className="ai-files">
      {error ? <small role="alert">{error}</small> : null}
      {(expanded ? files : files.slice(0, 6)).map((file) => (
        <div className="ai-file" key={file.path}>
          {selection ? <input type="checkbox" aria-label={`选中 ${file.name}`}
            disabled={selection.busy} checked={selection.paths.includes(file.path)}
            onChange={() => selection.toggle(file.path)} /> : null}
          <span className="ai-file-name" title={file.from ? file.from + ' → ' + file.path : file.path}>
            {file.name}
            {file.why ? <small>{file.why} · {file.modified?.slice(0, 10)} · {file.path}</small> : null}
            {file.snippet ? <small title={file.snippet}>{file.snippet}</small> : null}
          </span>
          {file.sizeText ? <small>{file.sizeText}</small> : null}
          <button type="button" title="打开" onClick={() => void open(file, false)}>打开</button>
          <button type="button" title="在文件夹里定位" onClick={() => void open(file, true)}>定位</button>
        </div>
      ))}
      {files.length > 6 ? <button className="ai-chip" onClick={() => setExpanded(!expanded)}>{expanded ? '收起' : `查看全部 ${files.length} 项`}</button> : null}
    </div>
  );
}

function ToolItem({ item, selection }) {
  return (
    <div className={`ai-tool${item.ok === false ? ' bad' : ''}`}>
      <i className="ai-tool-dot" aria-hidden="true" />
      <span className="ai-tool-label">{item.label}</span>
      {item.detail ? <em className="ai-tool-detail" title={item.detail}>{item.detail}</em> : null}
      {Array.isArray(item.files) && item.files.length ? <FileChips files={item.files} selection={selection} /> : null}
    </div>
  );
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = n / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) { value /= 1024; index += 1; }
  return `${value >= 10 ? Math.round(value) : value.toFixed(1)} ${units[index]}`;
}

function planLine(plan) {
  const stats = plan.stats || {};
  const bits = [`${stats.total || plan.operations.length} 项`];
  if (stats.byOp?.move) bits.push(`移动 ${stats.byOp.move}`);
  if (stats.byOp?.mkdir) bits.push(`新建 ${stats.byOp.mkdir}`);
  if (stats.byOp?.rename) bits.push(`改名 ${stats.byOp.rename}`);
  if (stats.byOp?.trash) bits.push(`回收 ${stats.byOp.trash}`);
  if (stats.bytes) bits.push(formatBytes(stats.bytes));
  return bits.join(' · ');
}

function PlanCard({ plan, applying, onApply, onCancel }) {
  const [excluded, setExcluded] = useState(() => new Set());
  const [targets, setTargets] = useState({});
  const [confirmTrash, setConfirmTrash] = useState(false);
  const operations = plan.operations;
  const indices = operations.map((_, i) => i).filter((i) => !excluded.has(i));
  const hasTrash = indices.some((i) => operations[i].op === 'trash');
  const count = indices.filter((i) => operations[i].op !== 'mkdir').length;
  const groups = useMemo(() => {
    const map = new Map();
    operations.forEach((op, index) => {
      const key = op.toDir || op.op;
      const group = map.get(key) || { key, label: op.relative || op.toDir || ({ rename: '改名', mkdir: '新建目录', trash: '移到回收站' })[op.op], items: [] };
      group.items.push({ ...op, index });
      map.set(key, group);
    });
    return [...map.values()];
  }, [operations]);

  const submit = () => {
    const edits = {};
    for (const i of indices) {
      const op = operations[i];
      if (op.relative && targets[op.toDir] !== undefined) edits[i] = targets[op.toDir];
    }
    onApply({ id: plan.id, indices, targets: edits, confirmTrash });
  };

  return (
    <section className="ai-plan" aria-label="整理方案">
      <header className="ai-plan-head">
        <div>
          <span className="ai-plan-kicker">方案 · 先看一眼</span>
          <h3>{plan.title}</h3>
        </div>
        <span className="ai-plan-total">{planLine(plan)}</span>
      </header>
      {plan.summary ? <p className="ai-plan-summary">{plan.summary}</p> : null}
      <div className="ai-plan-groups">
        {groups.map(({ key, label, items }) => (
          <div className={`ai-plan-group${key === 'trash' ? ' danger' : ''}`} key={key}>
            {items[0].relative ? (
              <input className="ai-target" aria-label={`归档目录 ${label}`} value={targets[key] ?? label} disabled={applying}
                onChange={(event) => setTargets({ ...targets, [key]: event.target.value })} />
            ) : <div className="ai-plan-folder" title={label}>{label}</div>}
            {items.map(({ index, op, from, path, name, reason }) => (
              <label className="ai-review-row" key={index} title={from || path}>
                <input type="checkbox" checked={!excluded.has(index)} disabled={applying} onChange={() => {
                  const next = new Set(excluded);
                  if (next.has(index)) next.delete(index); else next.add(index);
                  setExcluded(next);
                  if (op === 'trash') setConfirmTrash(false);
                }} />
                <span>{pathName(from || path)}{op === 'rename' ? ` → ${name}` : ''}
                  {reason ? <small>{reason}</small> : null}
                </span>
              </label>
            ))}
          </div>
        ))}
      </div>
      {plan.warnings?.map((warning, i) => <p key={i} className="ai-plan-warn">{warning}</p>)}
      {hasTrash && <label className="ai-review-row ai-danger-check">
        <input type="checkbox" disabled={applying} checked={confirmTrash} onChange={(e) => setConfirmTrash(e.target.checked)} />
        单独确认回收所选文件，应用无法撤销回收
      </label>}
      <footer className="ai-plan-foot">
        <span className="ai-plan-safe">已选 {count} 个文件 · 移动和改名可撤销</span>
        <div className="ai-plan-actions">
          <button type="button" className="ai-btn ghost" disabled={applying} onClick={onCancel}>先不动</button>
          <button type="button" className="ai-btn primary" disabled={applying || !indices.length || (hasTrash && !confirmTrash)} onClick={submit}>
            {applying ? '整理中…' : '确认执行'}
          </button>
        </div>
      </footer>
    </section>
  );
}

function SetupMini({ enabled, onSettings }) {
  return (
    <div className="ai-setup-mini">
      <b>{enabled ? '还差一个 API Key' : '文件工作台还没启用'}</b>
      <p>
        {enabled
          ? '本地查找、查重和归档预览无需 Key。'
          : '在设置中启用文件工作台，即可在本机查找和整理文件。'}
      </p>
      <button type="button" onClick={onSettings}>去设置</button>
    </div>
  );
}

function appendCard(prev,card) {
  const cards = prev.filter(item => item.role === 'workspace');
  return [...(cards.length >= 16 ? prev.filter(item => item !== cards[0]) : prev),card];
}

export function AiSurface() {
  const [config, setConfig] = useState(null);
  const [items, setItems] = useState([]);
  const [plan, setPlan] = useState(null);
  const [running, setRunning] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState(null);
  const [input, setInput] = useState('');
  const [directory, setDirectory] = useState('');
  const [applying, setApplying] = useState(false);
  const [undo, setUndo] = useState(null);
  const [undoing, setUndoing] = useState(false);
  const [mock, setMock] = useState(false);
  const [pulse, setPulse] = useState(null);
  // 文件结果只留在当前窗口，不写入聊天记录，也不作为下一轮模型上下文。
  const [mode, setMode] = useState('');
  const resultContext = useRef(null);
  const [activeCard, setActiveCard] = useState(null);
  const [working, setWorking] = useState(null);
  const resetFiles = () => { resultContext.current = null; setMode(''); setWorking(null); setActiveCard(null); setDropped([]); };
  const [dropped, setDropped] = useState([]);
  const [dragging, setDragging] = useState(false);
  const [moreQuick, setMoreQuick] = useState(false);
  const [history, setHistory] = useState([]);
  const [histIndex, setHistIndex] = useState(-1);
  const [sessions, setSessions] = useState([]);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [conversationHidden, setConversationHidden] = useState(false);
  const [manualHeight, setManualHeight] = useState(null);
  const [sendBubble, setSendBubble] = useState('');
  const sendTimer = useRef(null);
  const [classifying, setClassifying] = useState(false);
  const [permission, setPermission] = useState(null);
  const [libraryQuestion, setLibraryQuestion] = useState('');
  const [libraryBusy, setLibraryBusy] = useState(false);
  const [libraryReady, setLibraryReady] = useState(false);
  const shellRef = useRef(null);
  const inputRef = useRef(null);
  const threadRef = useRef(null);
  const resizeRef = useRef(() => {});
  const dragDepth = useRef(0);
  const pendingClassify = useRef([]);

  const focusDirectory = useCallback((target) => {
    setDirectory(target);
    setMode('');
    setDropped([]);
    setInput('本地搜索：');
    setActiveCard(null);
    inputRef.current?.focus();
  }, []);

  const applySnapshot = useCallback((snapshot) => {
    if (!snapshot || snapshot.ok === false) return;
    setConfig(snapshot.config);
    setLibraryReady(!!snapshot.libraryReady);
    if (snapshot.directory) focusDirectory(snapshot.directory);
    if (snapshot.selection?.length) setDropped((prev) => [...new Set([...prev, ...snapshot.selection])]);
    setItems(Array.isArray(snapshot.messages) ? snapshot.messages : []);
    setSessions(Array.isArray(snapshot.sessions) ? snapshot.sessions : []);

    setPlan(snapshot.plan || null);
    setRunning(Boolean(snapshot.running));
    setUndo(snapshot.undo || null);
    setMock(Boolean(snapshot.mock));
    setClassifying(Boolean(snapshot.classifying));
  }, [focusDirectory]);

  useEffect(() => {
    let alive = true;
    api.aiState().then((snapshot) => { if (alive) applySnapshot(snapshot); }).catch(() => {});
    api.aiPulse?.().then((next) => { if (alive && next) setPulse(next); }).catch(() => {});
    const off = api.onAiEvent((event) => {
      if (!event || typeof event !== 'object') return;
      if (event.type === 'item' && event.item) {
        setItems((prev) => {
          if (prev.some((item) => item.id === event.item.id)) return prev;
          const next = event.item.role === 'result'
            ? prev.map((item) => (item.role === 'result' ? { ...item, undoable: false } : item))
            : prev;
          return [...next, event.item];
        });
        if (event.item.role === 'result') api.aiPulse?.().then((next) => next && setPulse(next)).catch(() => {});
      } else if (event.type === 'handoff') {
        const id = crypto.randomUUID();
        setConversationHidden(false);
        setActiveCard(id);
        setItems(prev => appendCard(prev,{role:'workspace',id,tab:'handoff',report:event.report,paths:event.report.files.map(f=>f.path)}));
      } else if (event.type === 'assistant-delta') {
        setItems((prev) => prev.map((item) => (
          item.id === event.id ? { ...item, text: `${item.text || ''}${event.text || ''}` } : item
        )));
      } else if (event.type === 'assistant-end') {
        setItems((prev) => prev.map((item) => (
          item.id === event.id ? { ...item, text: String(event.text ?? item.text ?? ''), streaming: false } : item
        )));
      } else if (event.type === 'assistant-remove') {
        setItems((prev) => prev.filter((item) => item.id !== event.id));
      } else if (event.type === 'plan') {
        setConversationHidden(false);
        setPlan(event.plan);
      } else if (event.type === 'state') {
        setRunning(Boolean(event.running));
        if (!event.planId) setPlan(null);
      } else if (event.type === 'status') {
        setStatus(String(event.text || ''));
      } else if (event.type === 'classify-start') {
        setClassifying(true);
        setError(null);
      } else if (event.type === 'classify-done') {
        setClassifying(false);
        setPermission(null);
        pendingClassify.current = [];
      } else if (event.type === 'classify-error') {
        setClassifying(false);
        setError({ message: String(event.error || '归档失败') });
      } else if (event.type === 'permission') {
        setClassifying(false);
        setPermission(event);
        if (event.kind === 'library') setLibraryQuestion('主库');
      } else if (event.type === 'pulse') {
        setPulse(event.pulse || null);
      } else if (event.type === 'error') {
        if (event.needsSetup || event.code === 'auth' || event.code === 'config') {
          setError({ message: String(event.message || '出错了'), needsSetup: true });
        }
      } else if (event.type === 'sessions-deleted') {
        resetFiles(); setItems([]); setSessions([]); setHistory([]); setHistIndex(-1);
        setSidebarOpen(false); setStatus(''); setError(null);
      } else if (event.type === 'reset') {
        setItems([]);
        setRunning(false);
        setStatus('');
        if (!event.preserveSelection) resetFiles();
        else { setActiveCard(null); resultContext.current = null; }
        setDirectory('');
        setClassifying(false);
        setPermission(null);
        setPlan(null);
        setUndo(null);
        setError(null);
      } else if (event.type === 'directory') {
        focusDirectory(event.directory);
      } else if (event.type === 'selection') {
        setPermission(null); setError(null);
        setDropped((prev) => [...new Set([...prev, ...event.files])]);
      } else if (event.type === 'prefill') {
        setInput(String(event.text || ''));
        inputRef.current?.focus();
      } else if (event.type === 'focus') {
        inputRef.current?.focus();
        resizeRef.current();
      }
    });
    const offConfig = api.onAiConfig((next) => {
      if (!next) return;
      setConfig(next);
      setLibraryReady(!!next.libraryReady);
      if (next.libraryReady) setLibraryQuestion('');
    });
    return () => { alive = false; off(); offConfig(); };
  }, [applySnapshot, focusDirectory]);

  // 从内容测量高度。窗口本身会随内容变化，不能用当前视口高度限制它。
  useEffect(() => {
    if (!config) return undefined;
    const el = shellRef.current;
    if (!el) return undefined;
    let frame = 0;
    const push = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        el.style.setProperty('--available-height', `${window.screen.availHeight - 40}px`);
        api.aiResize?.(undefined, Math.round(el.getBoundingClientRect().height));
      });
    };
    const observer = new ResizeObserver(push);
    observer.observe(el);
    window.addEventListener('resize', push);
    resizeRef.current = push;
    push();
    return () => {
      window.removeEventListener('resize', push);
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [config]);

  useEffect(() => {
    if (config) inputRef.current?.focus();
  }, [config]);

  useEffect(() => {
    const el = threadRef.current;
    if (!el) return;
    if (activeCard) {
      if (working) return;
      const card = el.querySelector('[data-card="' + activeCard + '"]');
      if (card) el.scrollTop += card.getBoundingClientRect().top - el.getBoundingClientRect().top - 6;
      return;
    }
    const focus = plan ? el.querySelector('.ai-plan-slot') : el.querySelector('.ai-tool:last-child .ai-files')?.parentElement;
    if (focus) el.scrollTop += focus.getBoundingClientRect().top - el.getBoundingClientRect().top - 4;
    else el.scrollTop = el.scrollHeight;
  }, [items, plan, status, conversationHidden, activeCard, working]);

  useEffect(() => {
    if (running) return undefined;
    let alive = true;
    api.aiSessions().then((list) => {
      if (alive && Array.isArray(list)) setSessions(list);
    }).catch(() => { /* 忽略 */ });
    return () => { alive = false; };
  }, [running]);

  useEffect(() => {
    const onKey = (event) => {
      if (event.key === 'Escape' && !event.isComposing) api.aiClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const ready = Boolean(config?.enabled);
  const offline = !config?.hasKey && !mock;
  const busy = libraryBusy || !!working || running || applying || classifying || undoing || Boolean(plan);
  useEffect(() => {
    return () => {
      if (sendTimer.current) clearTimeout(sendTimer.current);
    };
  }, []);

  const launch = (options, paths = dropped, fromResult = false) => {
    if (busy || !ready) return;
    const {tab, name, text, projectId, reviewOptions} = options;
    if (tab === 'handoff' && (!paths.length || paths.length > 20)) {
      setError({message:'请先拖入或选中 1–20 份交接文件'}); return;
    }
    setError(null);
    setPermission(null);
    if (!paths.length && !name && !text && !projectId) {
      setMode(tab);
      if (input.trim()) setInput('');
      inputRef.current?.focus();
      return;
    }
    if (paths.length > (tab === 'actions' ? 6 : 200) || text?.length > 6000 || name?.length > 48) {
      setError({message: tab === 'actions' ? '请分批提取，每次最多 6 份文件、6000 字通知' : '请使用 48 字以内的关键词，最多选择 200 份文件'});
      return;
    }
    const id = crypto.randomUUID();
    setMode('');
    if (!fromResult) { setInput(''); setHistIndex(-1); setDropped([]); }
    setConversationHidden(false);
    setActiveCard(id);
    setItems(prev => appendCard(prev,{role:'workspace', id, tab, name, text, paths, projectId, reviewOptions}));
  };

  const chooseSkill = tab => {
    const typed = input.trim();
    if (tab==='shots') return launch({tab,text:typed},dropped);
    if (!typed && !dropped.length && mode === tab) {
      setMode(''); inputRef.current?.focus(); return;
    }
    if (tab === 'handoff' || tab === 'transfer') return launch({tab}, dropped, true);
    const detected = fileIntent(typed, dropped.length > 0, tab);
    const options = detected?.tab === tab ? detected : tab === 'actions' ? {tab,text:typed} : {tab,name:typed};
    launch(options);
  };
  const follow = (tab,paths,addMore,projectId) => {
    if (addMore) {
      setMode(tab); setDropped(prev => [...new Set([...prev,...paths])]);
      inputRef.current?.focus();
    } else launch({tab,projectId},paths,true);
  };
  const closeCard = id => {
    setItems(prev => prev.filter(item => item.id !== id));
    if (id === activeCard) setActiveCard(null);
  };

  const selection = {
    busy, paths: dropped,
    toggle: (file) => {
      setPermission(null);
      setDropped((prev) => prev.includes(file) ? prev.filter((entry) => entry !== file) : [...prev, file]);
    },
  };
  const showThread = Boolean(items.length || plan || running || status);

  const send = useCallback(async (raw) => {
    if (busy) return;
    const typed = String(raw ?? input).trim();
    if (!ready) {
      setError({
        message: '文件工作台还没启用,去设置里打开。',
        needsSetup: true,
      });
      return;
    }
    const command = (libraryQuestion || permission) && /^[a-z]\s*(?:盘|[:：](?:[\\/].*)?)$/i.test(typed)
      ? '建立' + (libraryQuestion || '主库') + ' ' + typed : typed;
    const library = libraryIntent(command);
    if (library) {
      setMode(''); setError(null); setConversationHidden(false);
      if (library.ask) {
        setLibraryQuestion(library.primary ? '主库' : '补充库');
        setInput('');
        inputRef.current?.focus();
        return;
      }
      const paths = permission && library.primary ? pendingClassify.current : [];
      setLibraryBusy(true);
      try {
        const result = await api.aiSend(command, [], '');
        if (result?.ok) {
          setInput(''); setLibraryQuestion(''); setPermission(null);
          pendingClassify.current = [];
          if (paths.length) await startClassify(paths);
        } else if (!result?.canceled) setError({ message: result?.error || '无法设置文件库' });
      } catch (err) { setError({ message: String(err?.message || err) }); }
      finally { setLibraryBusy(false); }
      return;
    }
    if (!mode && !libraryReady && dropped.length && /^(?:请|帮我|请帮我)?(?:预览)?归档(?:这些文件|到主库)?[。！!]*$/.test(typed)) {
      setInput(''); return startClassify(dropped);
    }
    if (!mode && !dropped.length && /^(影视取材示例|film demo)$/i.test(typed)) {
      return launch({tab:'shots',text:'00:42、01:16',reviewOptions:{demo:true}},[]);
    }
    if (!mode && dropped.some(p=>/\.edl$/i.test(p)) && !manifestIntent(typed) && !reviewIntent(typed).active) {
      return launch({tab:'shots',text:typed},dropped);
    }
    const context = !mode && !dropped.length && activeCard && resultContext.current?.id === activeCard ? resultContext.current : null;
    const next = followUp(typed,context);
    if (next) return launch({tab:next.tab},next.paths);
    const manifest = !mode && manifestIntent(typed);
    if (manifest) {
      const paths=dropped.length ? dropped : context?.compare;
      if (!paths?.length) return setError({message:'请先选择本批原件，再生成或核验交接清单'});
      return launch({tab:'transfer',reviewOptions:{manifest}},paths);
    }
    const task = reviewIntent(typed);
    const review = !mode && task.active && !!dropped.length;
    if (!mode && task.active && (task.local || (offline && (dropped.length || context?.compare)))) {
      return launch({tab:'handoff',reviewOptions:{focus:task.focus,tasks:task.tasks}},dropped.length ? dropped : context?.compare || []);
    }
    if (!mode && task.active && context?.compare && !dropped.length) {
      return launch({tab:'handoff',reviewOptions:{focus:task.focus,tasks:task.tasks}},context.compare);
    }
    const intent = !review && fileIntent(typed, !!dropped.length, mode);
    if (intent) return launch(intent);
    const files = dropped;
    if (task.local && !offline && !/^(本地搜索|本地查重|整理记录)/.test(typed)) {
      setError({message:'已阻止模型请求。请选择本机功能，或明确输入「交接核对」。'});
      return;
    }
    if (files.length && /^(本地搜索|本地查重|整理记录)/.test(typed)) {
      setError({ message: '请先清空选择，再在授权范围内查询。' });
      return;
    }
    if (files.length && offline) {
      setError({ message: '选中的文件可加入项目、对比版本、提取待办或预览归档。其他附件问答需配置模型。' });
      return;
    }
    const base = typed || (files.length ? '帮我看看这几个文件是什么、该怎么处理。' : '');
    if (!base) return;
    if (files.length > 20) {
      setError({ message: '每次最多向 20 个附件提问，或选择「预览归档」分批整理。' });
      return;
    }
    setError(null);
    setConversationHidden(false);
    setActiveCard(null);
    setInput('');
    setPermission(null);
    setDropped([]);
    setHistory((prev) => [base, ...prev].slice(0, 20));
    setHistIndex(-1);
    try {
      const localQuery = /^(本地搜索|本地查重)/.test(base) || offline;
      const result = await api.aiSend(base, files, localQuery && !files.length ? directory : '');
      if (result?.needsLibrary) {
        setDropped(files); setLibraryQuestion('主库');
        setPermission({ kind: 'library', message: result.error });
        return;
      }
      if (!result?.ok) { setDropped(files); setInput(typed); }
      if (!result?.ok && result?.error && !['no_key', 'disabled'].includes(result.error)) {
        setError({ message: result.error });
      }
    } catch (err) {
      setDropped(files); setInput(typed);
      setError({ message: String(err?.message || err) });
    }
  }, [busy, config, dropped, input, ready, offline, mode, activeCard, directory, libraryQuestion, libraryReady, permission]);

  const flashSend = () => {
    setSendBubble('咻~');
    if (sendTimer.current) clearTimeout(sendTimer.current);
    sendTimer.current = setTimeout(() => setSendBubble(''), 900);
  };

  const submit = () => {
    if (!ready || busy || (!input.trim() && !dropped.length)) return;
    if (offline && !mode && dropped.length && !input.trim() && !dropped.some(p=>/\.edl$/i.test(p))) {
      void startClassify(dropped.slice(0, 40));
      return;
    }
    flashSend();
    void send();
  };

  // 三个拖动位置共用实际窗口高度。折叠对话时暂时收起，展开后恢复。
  const panelHeight = conversationHidden && showThread ? null : manualHeight;
  const startResize = (event, resizeWidth = false) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const handle = event.currentTarget;
    const shell = shellRef.current;
    handle.setPointerCapture(event.pointerId);
    const startX = event.screenX;
    const startY = event.screenY;
    const startW = window.innerWidth;
    const startH = shell.offsetHeight;
    let resizingHeight = false;
    const move = (moveEvent) => {
      if (moveEvent.pointerId !== event.pointerId) return;
      const dy = moveEvent.screenY - startY;
      // 横向调宽时的轻微偏移不应退出自动高度。
      if (Math.abs(dy) >= (resizeWidth ? 4 : 1)) resizingHeight = true;
      if (!resizingHeight && !resizeWidth) return;
      const height = resizingHeight
        ? Math.max(180, Math.min(Math.round(startH + dy), window.screen.availHeight - 40))
        : shell.offsetHeight;
      if (resizingHeight) {
        setConversationHidden(false);
        setManualHeight(height);
      }
      api.aiResize?.(resizeWidth ? startW + moveEvent.screenX - startX : undefined, height, true);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('lostpointercapture', () => handle.removeEventListener('pointermove', move), { once: true });
  };

  const resetHeight = () => setManualHeight(null);

  const toggleSidebar = async () => {
    const next = !sidebarOpen;
    setSidebarOpen(next);
    if (!next) return;
    try {
      const list = await api.aiSessions();
      if (Array.isArray(list)) setSessions(list);
    } catch { /* 忽略 */ }
  };

  const loadSession = async (id) => {
    try {
      const result = await api.aiSessionLoad(id);
      if (result?.ok && result.snapshot) {
        resetFiles(); setInput(''); applySnapshot(result.snapshot);
        setSidebarOpen(true);
        setError(null);
      } else if (result?.error) {
        setError({ message: String(result.error) });
      }
    } catch (error) {
      setError({ message: String(error?.message || error) });
    }
  };

  const newChat = async () => {
    await clearChat();
    try {
      const list = await api.aiSessions();
      if (Array.isArray(list)) setSessions(list);
    } catch { /* 忽略 */ }
  };

  const onKeyDown = (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      if (event.nativeEvent?.isComposing || event.isComposing) return;
      event.preventDefault();
      submit();
      return;
    }
    if (event.key === 'ArrowUp' && history.length && (!input || histIndex >= 0)) {
      event.preventDefault();
      const next = Math.min(history.length - 1, histIndex + 1);
      setHistIndex(next);
      setInput(history[next]);
      return;
    }
    if (event.key === 'ArrowDown' && histIndex >= 0) {
      event.preventDefault();
      const next = histIndex - 1;
      setHistIndex(next);
      setInput(next < 0 ? '' : history[next]);
    }
  };

  const applyPlan = async (selection) => {
    setApplying(true);
    setError(null);
    try {
      const result = await api.aiApplyPlan(selection);
      if (!result?.ok) {
        setError({ message: String(result?.error || '执行失败') });
        return;
      }
      if (result.result?.failures?.length) {
        const first = result.result.failures[0];
        setError({ message: `${result.result.failures.length} 个文件没成功:${first.error || first.path}` });
      }
      if (result.undo) {
        const summary = result.result?.summary || {};
        const count = (summary.moved || 0) + (summary.renamed || 0);
        setUndo({ id: plan.id, title: plan?.title, count, undoable: true });
      }
    } catch (err) {
      setError({ message: String(err?.message || err) });
    } finally {
      setApplying(false);
    }
  };

  const cancelPlan = async () => {
    setPlan(null);
    try { await api.aiCancelPlan(); } catch { /* 忽略 */ }
  };

  const undoLast = async (id) => {
    setUndoing(true);
    try {
      const result = await api.aiUndo(id);
      if (!result?.ok) setError({ message: String(result?.error || '撤销失败') });
      else {
        if (result.result?.failures?.length) {
          setError({ message: result.result.failures[0].error });
          setUndo((await api.aiState()).undo);
          return;
        }
        setUndo(null);
        setItems((prev) => prev.map((item) => (item.role === 'result' ? { ...item, undoable: false } : item)));
      }
    } catch (err) {
      setError({ message: String(err?.message || err) });
    } finally {
      setUndoing(false);
    }
  };

  const clearChat = async () => {
    if (busy) return;
    try { if (!(await api.aiClear())?.ok) return; } catch { return; }
    resetFiles(); setItems([]);
    setPlan(null);
    setError(null);
    setInput('');
    setHistIndex(-1);
    inputRef.current?.focus();
    try {
      const list = await api.aiSessions();
      if (Array.isArray(list)) setSessions(list);
    } catch { /* 忽略 */ }
  };

  const startClassify = useCallback(async (paths) => {
    if (!paths?.length) return;
    setMode(''); setActiveCard(null);
    setError(null);
    setPermission(null);
    try {
      const snapshot = await api.aiState();
      if (snapshot?.libraryReady === false) {
        pendingClassify.current = paths;
        setPermission({
          kind: 'library',
          path: snapshot.library,
          message: '请选择主库。允许搜索该目录及子目录，确认归档方案后才会移动文件。',
        });
        return;
      }
      setClassifying(true);
      const result = await api.aiClassify(paths);
      if (result?.needsPermission) {
        pendingClassify.current = paths;
        setPermission({
          kind: 'library',
          path: result.library,
          message: '请选择主库。允许搜索该目录及子目录，确认归档方案后才会移动文件。',
        });
        return;
      }
      if (!result?.ok) setError({ message: String(result?.error || '归档失败') });
      else setDropped((prev) => prev.filter((file) => !paths.includes(file)));
    } catch (error) {
      setError({ message: String(error?.message || error) });
    } finally {
      setClassifying(false);
    }
  }, []);

  const pickLibrary = async () => {
    try {
      const paths = permission ? pendingClassify.current : [];
      const result = await api.aiPickLibrary();
      if (result?.canceled) return;
      if (!result?.ok) {
        setError({ message: String(result?.error || '选择主库失败') });
        return;
      }
      pendingClassify.current = [];
      setPermission(null);
      if (paths.length) await startClassify(paths);
    } catch (error) {
      setError({ message: String(error?.message || error) });
    }
  };

  const changeExtraLibrary = async () => {
    try {
      const result = await api.aiPickRoot();
      if (result?.ok) { setLibraryQuestion(''); setError(null); }
      else if (!result?.canceled) setError({message: result?.error || '无法添加补充库'});
    } catch (error) { setError({ message: error.message }); }
  };

  const changeScope = async (event) => {
    const value = event.target.value;
    if (value !== 'pick') { setDirectory(value); return; }
    try {
      const result = await api.aiPickScope();
      if (result?.ok) { setDirectory(result.path); setError(null); }
      else if (!result?.canceled) setError({ message: result?.error || '无法选择搜索范围' });
    } catch (error) { setError({ message: error.message }); }
  };

  const onDragEnter = (event) => {
    if (!event.dataTransfer?.types?.includes('Files')) return;
    event.preventDefault();
    dragDepth.current += 1;
    setDragging(true);
  };
  const onDragOver = (event) => {
    if (!event.dataTransfer?.types?.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  };
  const onDragLeave = (event) => {
    event.preventDefault();
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (!dragDepth.current) setDragging(false);
  };
  const onDrop = (event) => {
    event.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    // 授权和筛选由 preload 的可信拖放事件与主进程完成。
    inputRef.current?.focus();
  };

  if (!config) return <div className="ai-float ai-loading" ref={shellRef}><img className="ai-loading-cat" src="brand-mark.png" alt="" /></div>;

  return (
    <div
      className={`ai-float${dragging ? ' dragging' : ''}${panelHeight ? ' manual-height' : ''}`}
      style={{ height: panelHeight ?? undefined }}
      ref={shellRef}
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <div className="ai-grip"><i /></div>
      <header className="ai-topbar">
        <span className="ai-brand-mini">
          <img className="ai-footer-cat" src="brand-mark.png" alt="" /> MIMICAT · 文件工作台
        </span>
        {ready && !mode && !dropped.length && !!config.roots.length &&
          (offline || /^(本地搜索|本地查重)/.test(input)) && (
          <select className="ai-library-scope" aria-label="本地搜索和查重范围" title={directory || '已授权的库和单独拖入的文件'}
            value={directory} disabled={busy} onChange={changeScope}>
            <option value="">全部授权范围{config.managedCount ? ' · 含 ' + config.managedCount + ' 个单独文件' : ''}</option>
            {config.roots.map(root => <option key={root} value={root}>{root === config.libraryRoot ? '主库' : '补充库'} · {root}</option>)}
            {!!directory && !config.roots.includes(directory) && <option value={directory}>子目录 · {directory}</option>}
            <option value="pick">指定文件夹…</option>
          </select>
        )}
        {ready && !offline && pulse && !/^(本地搜索|本地查重)/.test(input) ? (
          <button
            type="button"
            className="ai-pulse ai-pulse-inline"
            onClick={() => void send('请查看这个文件夹中很久未修改的文件，先给清理建议。' + pulse.path)}
            title={pulse.text}
          >
            <Sparkle size={11} weight="fill" />
            <span>{pulse.text}</span>
            <em>看看</em>
          </button>
        ) : <span className="ai-topbar-spacer" />}
        <div className="ai-topbar-actions">
          <button type="button" title="设置 · 管理文件库与单文件授权" aria-label="设置" onClick={() => api.openSettings()}><GearSix size={13} /></button>
          <button type="button" className="ai-window-close" title="收起 (Esc)" aria-label="收起" onClick={() => api.aiClose()}><X size={13} /></button>
        </div>
      </header>
      <div className={`ai-layout${sidebarOpen ? ' sidebar-open' : ''}`}>
        <aside className="ai-sidebar">
          <div className="ai-sidebar-head">
            <b>会话</b>
            <div className="ai-sidebar-actions">
              <button type="button" disabled={busy} title="新对话" onClick={() => void newChat()}><Plus size={13} /></button>
            </div>
          </div>
          <div className="ai-sidebar-list">
            {sessions.length ? sessions.map((session) => (
              <button
                key={session.id}
                type="button"
                className={`ai-sidebar-item${session.current ? ' on' : ''}`}
                title={session.title}
                disabled={busy}
                onClick={() => { if (!session.current) void loadSession(session.id); }}
              >
                <b>{session.title}</b>
                <small>{session.count || 0} 条 · {new Date(session.at).toLocaleDateString()}</small>
              </button>
            )) : <p className="ai-sidebar-empty">还没有会话</p>}
          </div>
        </aside>
        <div className="ai-main">
      {ready && (!libraryReady || libraryQuestion) && !permission && (
        <div className="ai-library-guide">
          <FolderSimple size={22} weight="duotone"/>
          <div>
            <b>{libraryQuestion ? '想把' + libraryQuestion + '放在哪里？' : config.libraryRoot ? '主库暂不可用' : '还没有设置主库'}</b>
            <p>{libraryQuestion ? '回复盘符或文件夹路径，例如 D 盘 或 E:\\项目。确认后才会创建或授权。'
              : '由你决定文件归档到哪里。试试说「在 D 盘建个主库」，确认后才会创建。'}</p>
          </div>
          {libraryQuestion && <button type="button" className="ai-btn ghost" disabled={busy} onClick={() => setLibraryQuestion('')}>取消</button>}
          <button type="button" className="ai-library-pick" disabled={busy} onClick={libraryQuestion === '补充库' ? changeExtraLibrary : pickLibrary}>
            {libraryQuestion === '补充库' ? '选择补充库' : '选择主库'}
          </button>
        </div>
      )}
      {ready ? (
        <div className="ai-quick ai-quick-top">
          <SkillButtons selected={dropped.length} hasEDL={dropped.some(p=>/\.edl$/i.test(p))} launch={chooseSkill} mode={mode} disabled={busy} />
          {!dropped.length && QUICK.filter(({ key }) => ['find', 'dupes', 'history'].includes(key) ||
            (!offline && (key === 'tidy' || moreQuick))).map(({ key, icon: Icon, label, prompt }) => (
            <button
              type="button"
              className="ai-chip"
              key={key} disabled={busy}
              onClick={() => {
                setMode(''); setInput(key === 'find' && input.trim() && !input.startsWith(prompt) ? prompt + input.trim() : prompt);
                inputRef.current?.focus();
              }}
            >
              <Icon size={12} weight="bold" />
              {key === 'find' ? '本地找文件' : label}
            </button>
          ))}
          {!offline && !dropped.length && <button type="button" className="ai-chip" aria-expanded={moreQuick}
            disabled={busy} onClick={() => setMoreQuick(!moreQuick)}>{moreQuick ? '收起' : '更多'}</button>}
        </div>
      ) : null}

      {!mode && dropped.length > 0 && !offline && input.trim() && <div className="fd-saved">
        <small>{libraryIntent(input) ? '本机建库 · 不发送附件' : dropped.some(p=>/\.edl$/i.test(p)) ? '影视取材 · 本机查询，例如 00:42、01:16' : manifestIntent(input) ? '交接清单 · 本机处理，保存前可预览' : reviewIntent(input).local ? '仅本机处理，不请求模型' : isHandoffRequest(input) ? '交接核对 · 仅发送指令和数量给模型，文件在本机核对'
          : fileIntent(input,true) ? '本机处理' : config.shareContent ? '模型可收到指令、附件路径和正文片段' : '会发送指令和附件路径，需要正文时会先询问'}</small>
      </div>}
      {mode === 'projects' && <SavedProjects disabled={busy} open={projectId => launch({tab:'projects',projectId})}/>}
      <div className="ai-bar">
        <div className="ai-compose-main">
          <textarea
            ref={inputRef}
            className="ai-input"
            rows={2}
            value={input}
            placeholder={!config.enabled ? '文件工作台还没启用'
              : plan ? '先确认方案,或者点「先不动」'
                  : libraryQuestion || permission ? '回复盘符（如 D 盘）或输入「把 E:\\项目 设为主库」'
                  : mode ? fileHint(mode)
                  : dropped.some(p=>/\.edl$/i.test(p)) ? '影视取材 · 输入成片时间，如 00:42、01:16'
                  : offline && dropped.length ? '试试「交接核对」，或按回车预览归档'
                  : offline && !config.roots.length && !config.managedCount ? '选择主库或拖入文件。默认不扫描桌面、下载和文档。'
                  : offline ? '搜索文件名或正文，如「近7天 报价 PDF」，也可以拖入文件'
                  : dropped.length ? '试试「帮我检查交接文件，看看缺件和版本变化」'
                    : '问猫猫,或拖文件进来…'}
            disabled={busy || !ready}
            onChange={(event) => { setInput(event.target.value); setHistIndex(-1); }}
            onKeyDown={onKeyDown}
          />
          <div className="ai-compose-tools">
            <button type="button" className="ai-model-btn" title="设置 · AI 服务" onClick={() => api.openSettings()}>
              {offline ? '本地模式 · 设置' : config.model}{mock ? <em>演示</em> : null}
            </button>
            <span className={`ai-send-wrap${sendBubble ? ' burst' : ''}`}>
              {running ? (
                <button type="button" className="ai-send busy" title="停止" aria-label="停止" onClick={() => api.aiCancel()}>
                  <img className="ai-send-cat" src="brand-mark.png" alt="" />
                </button>
              ) : (
                <button type="button" className="ai-send" title="发送 (Enter)" aria-label="发送消息" disabled={!ready || busy || (!input.trim() && !dropped.length)} onClick={submit}>
                  <img className="ai-send-cat" src="brand-mark.png" alt="" />
                </button>
              )}
              <span className="ai-send-bubble">
                {sendBubble || (running ? '点我停止 · Esc 收起'
                  : !ready ? '请启用文件工作台'
                    : working ? '正在整理结果…'
                    : busy ? '先确认方案 · Esc 收起'
                      : '点我发送信息 · Enter 发送 · Esc 收起')}
              </span>
            </span>
          </div>
        </div>
      </div>

      {error ? (
        <div className="ai-err" role="alert">
          <span>⚠ {error.message}</span>
          {error.needsSetup ? <button type="button" onClick={() => api.openSettings()}>去设置</button> : null}
          <button type="button" className="x" aria-label="关闭提示" onClick={() => setError(null)}><X size={11} /></button>
        </div>
      ) : null}

      {classifying ? (
        <div className="ai-status-line">
          <span className="ai-dots"><i /><i /><i /></span>
          <span>正在生成归档预览…</span>
        </div>
      ) : null}

      {permission ? (
        <div className="ai-permission">
          <b>设置归档位置</b>
          <p>{permission.message || '请选择主库。允许搜索该目录及子目录，确认归档方案后才会移动文件。'}</p>
          <div className="ai-permission-actions">
            <button type="button" className="ai-btn ghost" onClick={() => { pendingClassify.current = []; setPermission(null); setLibraryQuestion(''); }}>取消</button>
            <button type="button" className="ai-btn primary" onClick={pickLibrary}>选择主库</button>
          </div>
        </div>
      ) : null}

      {!ready ? <SetupMini enabled={Boolean(config.enabled)} onSettings={() => api.openSettings()} /> : null}

      {ready ? (
        <section className={`ai-conversation${conversationHidden ? ' hidden' : ''}`}>
          <header className="ai-conversation-head">
            <span>
              <button
                type="button"
                className={`ai-sidebar-toggle${sidebarOpen ? ' on' : ''}`}
                title={sidebarOpen ? '收起会话栏' : '展开会话栏'}
                onClick={() => void toggleSidebar()}
              >
                <SidebarSimple size={12} />
              </button>
              <b>对话</b>{items.length ? <em>{items.length} 条</em> : null}
            </span>
            {(showThread || plan) ? (
              <button
                type="button"
                title={conversationHidden ? '展开对话' : '隐藏对话'}
                onClick={() => setConversationHidden((value) => !value)}
              >
                {conversationHidden ? <CaretDown size={12} /> : <CaretUp size={12} />}
              </button>
            ) : null}
          </header>
          {(showThread || plan) ? (
            <>
              <div className="ai-conversation-scroll" ref={threadRef}>
                {showThread ? (
                  <div className={`ai-thread${plan ? ' has-plan' : ''}`}>
                    {items.map((item) => {
                      if (item.role === 'workspace') return <FileCard key={item.id} request={item}
                        active={activeCard === item.id} activate={() => setActiveCard(prev => prev === item.id ? null : item.id)}
                        close={() => closeCard(item.id)} follow={follow} busy={busy} setWorking={setWorking}
                        context={resultContext} model={!!(config.hasKey && config.readContent)} attachments={dropped} />;
                      if (item.role === 'user') {
                        const droppedCount = (item.text.match(/^\- /gm) || []).length;
                        const label = item.text.split('\n\n我拖进来这些文件:')[0];
                        return (
                          <div className="ai-q" key={item.id}>
                            <div className="ai-q-bubble">
                              {label}
                              {droppedCount ? <em className="ai-q-files">+{droppedCount} 个文件</em> : null}
                            </div>
                          </div>
                        );
                      }
                      if (item.role === 'assistant') {
                        return (
                          <div className={`ai-a${item.muted ? ' muted' : ''}${item.streaming ? ' streaming' : ''}`} key={item.id}>
                            {richText(item.text)}
                          </div>
                        );
                      }
                      if (item.role === 'tool') return <ToolItem item={item} selection={selection} key={item.id} />;
                      if (item.role === 'result') {
                        return (
                          <div className="ai-result" key={item.id}>
                            <span className="ai-result-icon">✓</span>
                            <div className="ai-result-content">
                              <b>{item.title || '搞定了'}</b>
                              <small>{item.text}</small>
                              {item.files?.length ? <details><summary>查看去向 · {item.files.length} 项</summary><FileChips files={item.files} /></details> : null}
                              {Array.isArray(item.classify?.groups) && item.classify.groups.length ? (
                                <div className="ai-classify-groups">
                                  {item.classify.groups.slice(0, 6).map((group) => (
                                    <span className="ai-classify-group" key={group.target} title={group.names?.join('、') || ''}>
                                      {group.target} <em>{group.count}</em>
                                    </span>
                                  ))}
                                </div>
                              ) : null}
                            </div>
                            {item.undoable && item.planId === undo?.id ? (
                              <button type="button" className="ai-btn ghost" disabled={undoing || busy} onClick={() => undoLast(item.planId)}>
                                <ArrowCounterClockwise size={12} /> 撤销
                              </button>
                            ) : null}
                          </div>
                        );
                      }
                      return <div className="ai-a err" key={item.id}>{item.text}</div>;
                    })}
                    {running ? (
                      <div className="ai-thinking">
                        <span className="ai-dots"><i /><i /><i /></span>
                        <span>{status || '想一想…'}</span>
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {plan ? (
                  <div className="ai-plan-slot">
                    <PlanCard key={plan.id} plan={plan} applying={applying} onApply={applyPlan} onCancel={cancelPlan} />
                  </div>
                ) : null}
              </div>
              <div className="ai-conversation-grip" onPointerDown={startResize} onDoubleClick={resetHeight} title="拖动调整对话高度，双击恢复自动高度" />
            </>
          ) : null}
        </section>
      ) : null}

      {dropped.length ? (
        <div className="ai-dropped">
          <div className="ai-drop-actions">
            <span>已选 {dropped.length} 项 · 已纳入管理，原件未移动{dropped.length > 40 ? ' · 本次预览前 40 项' : ''}</span>
            <button className="ai-chip" disabled={busy} onClick={() => void startClassify(dropped.slice(0, 40))}>预览归档</button>
            <button className="ai-chip" disabled={busy} onClick={() => { setDropped([]); setPermission(null); }}>清空选择</button>
          </div>
          {dropped.map((file) => (
            <span className="ai-drop-chip" key={file} title={file}>
              {pathName(file)}
              <button type="button" aria-label="移除" disabled={busy} onClick={() => { setPermission(null); setDropped((prev) => prev.filter((item) => item !== file)); }}>
                <X size={9} />
              </button>
            </span>
          ))}
        </div>
      ) : null}

      {undo ? (
        <div className="ai-undo">
          <span>最近一批 · 可撤销 {undo.count || 0} 项</span>
          <button type="button" disabled={undoing || busy} onClick={() => undoLast(undo.id)}>
            <ArrowCounterClockwise size={12} /> {undoing ? '撤销中…' : '撤销'}
          </button>
        </div>
      ) : null}

        </div>
      </div>

      {dragging ? (
        <div className="ai-drop-mask">
          <FolderSimple size={24} weight="duotone" />
          <b>松手纳入本机管理</b>
          <small>仅保存文件引用，文件夹会先请求授权</small>
        </div>
      ) : null}

      <div className="ai-resize-bottom" title="拖动调整高度，双击恢复自动高度" onPointerDown={startResize} onDoubleClick={resetHeight} />
      <div className="ai-resize-handle" title="拖动调整宽度和高度，双击恢复自动高度" onPointerDown={e => startResize(e, true)} onDoubleClick={resetHeight}><i /></div>
    </div>
  );
}
