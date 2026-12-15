import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  CalendarBlank, NotePencil, Play, Pause, SpeakerHigh,
  DotsThree, CaretUp, CaretDown, LockSimple, LockSimpleOpen,
  VinylRecord, SkipBack, SkipForward, FolderOpen, Info, Waveform, CrosshairSimple, X,
  ArrowSquareOut, CloudSlash,
  Bell, Check, CheckSquare, Plus, Star, TextStrikethrough, Trash,
} from '@phosphor-icons/react';
import { useSurfaceResize } from './surface-resize.js';
import { beginWindowDrag } from './surface-drag.js';
import { CREATE_ITEMS, createSurface, menuPoint } from './create-menu.js';
import { hasPlaybackPosition, isNetEase, isNetEaseSession, mediaTrackKey, parsePlaybackTime, playbackPosition, timelineEnd } from '../media-clock.js';
import './music.css';

/* 桌面小组件:不是收纳,是直接摆在桌面上的卡片 */

export const WIDGET_META = {
  calendar: { name: '日历', w: 300, h: 300, minW: 240, minH: 240, Icon: CalendarBlank },
  note: { name: '便签', w: 300, h: 260, minW: 220, minH: 180, Icon: NotePencil },
  music: { name: '音乐', w: 340, h: 240, minW: 300, minH: 200, Icon: VinylRecord },
};

export const mediaUrl = (p) => (p ? `mimicat-media://local/${encodeURIComponent(p)}` : '');

const fmt = (s) => {
  if (!Number.isFinite(s) || s <= 0) return '0:00';
  const m = Math.floor(s / 60);
  const r = Math.floor(s % 60);
  return `${m}:${String(r).padStart(2, '0')}`;
};

const mediaAppName = (id) => {
  const s = String(id || '');
  if (/spotify/i.test(s)) return 'Spotify';
  if (isNetEase(s)) return '网易云音乐';
  if (/qqmusic/i.test(s)) return 'QQ 音乐';
  if (/kugou/i.test(s)) return '酷狗';
  if (/foobar/i.test(s)) return 'foobar2000';
  if (/zune|wmplayer|media\.ui|mediaplayer/i.test(s)) return '媒体播放器';
  if (/msedge|chrome|firefox/i.test(s)) return '浏览器';
  const base = s.split(/[\\/]/).pop() || s;
  return base.replace(/\.exe$/i, '') || '系统音乐';
};

const MUSIC_GUIDES = [
  {
    key: 'netease',
    name: '网易云音乐',
    match: /cloudmusic|netease/i,
    steps: [
      '网易云桌面版 → 设置 → 常规 → 系统',
      '勾选「开启 SMTC / 系统媒体控制」，重启网易云',
      '播放一首歌，Windows 音量面板里能看到歌名即成功',
    ],
    lyrics: '开启后 MIMICAT 会自动匹配逐句在线歌词，并支持用「校准歌词」对齐。',
  },
  {
    key: 'qq',
    name: 'QQ 音乐',
    match: /qqmusic/i,
    steps: [
      'QQ 音乐 → 主菜单（≡）→ 设置 → 常规设置 → 通知',
      '勾选「显示系统媒体传输控制（SMTC）」',
      '部分版本在「常规 → 系统集成」里；改完重新播放一首歌',
    ],
    lyrics: 'QQ 音乐不提供歌曲 ID，只能读系统媒体会话，因此在线歌词暂不可用；可在播放器内看歌词。',
  },
  {
    key: 'kugou',
    name: '酷狗音乐',
    match: /kugou/i,
    steps: [
      '酷狗 → 设置 → 播放 → 勾选「支持系统播放控件」',
      '部分版本：设置 → 通用功能与开关 → 通知栏播放器样式 → 系统样式',
      '改完重启酷狗并播放一首歌',
    ],
    lyrics: '酷狗同样只暴露系统媒体会话，MIMICAT 可以显示歌名/歌手并控制播放，在线歌词暂不可用。',
  },
  {
    key: 'spotify',
    name: 'Spotify',
    match: /spotify/i,
    steps: [
      'Spotify 桌面版默认已接入 SMTC，无需额外开关',
      '如果检测不到：完全退出 Spotify 再打开，并开始播放',
      'Windows 音量面板能看到歌名即成功',
    ],
    lyrics: 'Spotify 不提供公开的歌词接口，MIMICAT 只显示系统和播放控制。',
  },
  {
    key: 'other',
    name: '其他播放器',
    match: null,
    steps: [
      '播放器需要支持 Windows 的 SMTC（系统媒体传输控件）或 Linux 的 MPRIS',
      '在播放器设置里找「系统媒体控制 / SMTC / 通知栏播放器」并打开',
      '浏览器（Chrome / Edge / Firefox）播放网页音乐通常也能被识别',
    ],
    lyrics: 'MIMICAT 只读取系统媒体会话，不登录音乐账号；本地歌曲可以读取同名 .lrc 歌词。',
  },
];

const guideKeyFor = (app) => MUSIC_GUIDES.find((guide) => guide.match?.test(String(app || '')))?.key || 'netease';

function MusicGuide({ app, onClose }) {
  const [active, setActive] = useState(() => guideKeyFor(app));
  const [opening, setOpening] = useState(false);
  const [notice, setNotice] = useState('');
  const detected = MUSIC_GUIDES.find((guide) => guide.match?.test(String(app || '')));
  const guide = MUSIC_GUIDES.find((item) => item.key === active) || MUSIC_GUIDES[0];
  const canOpen = active !== 'other' && typeof window.cairn.openMusicApp === 'function';
  const open = async () => {
    if (!canOpen || opening) return;
    setOpening(true);
    setNotice('');
    try {
      const result = await window.cairn.openMusicApp(active);
      setNotice(result?.ok ? `已打开 ${guide.name}` : `没找到 ${guide.name}，请手动打开`);
    } catch {
      setNotice('打开失败，请手动打开');
    } finally {
      setOpening(false);
    }
  };
  return (
    <section className="wg-music-guide wg-music-guide-tabs" aria-labelledby="wg-music-guide-title">
      <header>
        <h3 id="wg-music-guide-title">连接系统音乐</h3>
        <button type="button" aria-label="关闭连接指南" title="关闭连接指南" onClick={onClose} autoFocus><X size={16} /></button>
      </header>
      <div className="wg-guide-tabs" role="tablist" aria-label="播放器">
        {MUSIC_GUIDES.map((item) => (
          <button key={item.key} type="button" role="tab" aria-selected={active === item.key}
            className={`${active === item.key ? 'on' : ''}${detected?.key === item.key ? ' detected' : ''}`}
            onClick={() => { setActive(item.key); setNotice(''); }}>{item.name}</button>
        ))}
      </div>
      {detected ? <p className="wg-guide-now">当前检测到 <b>{detected.name}</b></p> : null}
      {canOpen ? (
        <div className="wg-guide-actions">
          <button type="button" className="wg-guide-open" disabled={opening} onClick={open}>
            <ArrowSquareOut size={13} />{opening ? '正在打开…' : `打开${guide.name}`}
          </button>
          {notice ? <span className="wg-guide-result" role="status">{notice}</span> : null}
        </div>
      ) : null}
      <ol>
        {guide.steps.map((step) => <li key={step}>{step}</li>)}
      </ol>
      <p className="wg-guide-note">{guide.lyrics}</p>
    </section>
  );
}

const pad2 = (n) => String(n).padStart(2, '0');
const dateKey = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const todayStr = () => dateKey(new Date());
const localInput = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
};
const fmtReminder = (ms) => {
  const d = new Date(ms);
  const now = new Date();
  const time = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  if (dateKey(d) === dateKey(now)) return `今天 ${time}`;
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  if (dateKey(d) === dateKey(tomorrow)) return `明天 ${time}`;
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${time}`;
};

function TaskSource({ item }) {
  const [error, setError] = useState('');
  if (!item.sourceId && !item.notification) return null;
  if (!item.sourceId) return <span className="wg-task-source" title={item.notification}>通知</span>;
  const open = async () => {
    const result = await window.cairn.aiSource(item.sourceId);
    setError(result.ok ? '' : result.error || '请检查原件和文件权限');
  };
  return <button type="button" className="wg-task-source" onClick={open}
    title={error || '打开原件 · ' + item.sourceName}>{error ? '原件失效' : '原件 ↗'}</button>;
}

function CalendarWidget({ widget, onChange }) {
  const data = widget?.data || {};
  const events = data.events && typeof data.events === 'object' ? data.events : {};
  const marks = data.marks && typeof data.marks === 'object' ? data.marks : {};
  const now = new Date();
  const todayKey = dateKey(now);
  const [ym, setYm] = useState(() => ({ y: now.getFullYear(), m: now.getMonth() }));
  const [selected, setSelected] = useState(todayKey);
  const [adding, setAdding] = useState(false);
  const [draftTime, setDraftTime] = useState('09:00');
  const [draftText, setDraftText] = useState('');

  const first = new Date(ym.y, ym.m, 1);
  const lead = (first.getDay() + 6) % 7;
  const days = new Date(ym.y, ym.m + 1, 0).getDate();
  const cells = [];
  for (let i = 0; i < lead; i += 1) cells.push(0);
  for (let d = 1; d <= days; d += 1) cells.push(d);
  while (cells.length % 7 !== 0) cells.push(0);

  const eventsOf = (key) => (Array.isArray(events[key]) ? events[key] : []);
  const selectedEvents = selected ? eventsOf(selected) : [];
  const shift = (delta) => {
    const d = new Date(ym.y, ym.m + delta, 1);
    setYm({ y: d.getFullYear(), m: d.getMonth() });
    setSelected(null);
    setAdding(false);
    setDraftText('');
  };
  const patchData = (patch) => onChange({ data: { ...data, ...patch } });
  const cancelAdd = () => {
    setAdding(false);
    setDraftText('');
  };
  const chooseDay = (key) => {
    setSelected(key);
    setAdding(false);
    setDraftText('');
  };

  useEffect(() => {
    if (!adding) return undefined;
    const onKey = (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setAdding(false);
      setDraftText('');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [adding]);

  const addEvent = (e) => {
    e?.preventDefault?.();
    const text = draftText.trim();
    if (!text || !selected) return;
    const entry = {
      id: `e${Date.now().toString(36)}${Math.random().toString(16).slice(2, 4)}`,
      time: /^\d{2}:\d{2}$/.test(draftTime) ? draftTime : '09:00',
      text,
      done: false,
    };
    patchData({ events: { ...events, [selected]: [...selectedEvents, entry].sort((a, b) => String(a.time).localeCompare(String(b.time))) } });
    setDraftText('');
    setAdding(false);
  };

  const updateEvent = (id, patch) => {
    patchData({ events: { ...events, [selected]: selectedEvents.map((ev) => (ev.id === id ? { ...ev, ...patch } : ev)) } });
  };
  const removeEvent = (id) => {
    patchData({ events: { ...events, [selected]: selectedEvents.filter((ev) => ev.id !== id) } });
  };
  const toggleMark = () => {
    if (!selected) return;
    patchData({ marks: { ...marks, [selected]: !marks[selected] } });
  };
  const selectedDate = selected ? new Date(`${selected}T00:00:00`) : null;
  const selectedLabel = selectedDate
    ? `${selectedDate.getMonth() + 1} 月 ${selectedDate.getDate()} 日 周${'日一二三四五六'[selectedDate.getDay()]}`
    : '选一天';

  return (
    <div className="wg-cal" onKeyDown={(e) => {
      if (e.key === 'Escape' && adding) {
        e.stopPropagation();
        cancelAdd();
      }
    }}>
      <div className="wg-cal-bar">
        <button type="button" className="wg-cal-btn" onClick={() => shift(-1)}>‹</button>
        <b>{ym.y} 年 {ym.m + 1} 月</b>
        <button type="button" className="wg-cal-btn" onClick={() => shift(1)}>›</button>
      </div>
      <div className="wg-cal-week">
        {['一', '二', '三', '四', '五', '六', '日'].map((x) => <span key={x}>{x}</span>)}
      </div>
      <div className="wg-cal-grid">
        {cells.map((d, i) => {
          if (!d) return <span key={`e${i}`} className="wg-cal-day empty" />;
          const key = `${ym.y}-${pad2(ym.m + 1)}-${pad2(d)}`;
          const list = eventsOf(key);
          const cls = ['wg-cal-day'];
          if (key === todayKey) cls.push('today');
          if (key === selected) cls.push('sel');
          if (list.length) cls.push('has-events');
          return (
            <button type="button" key={key} className={cls.join(' ')}
              title={list.length ? list.map((ev) => `${ev.time} ${ev.text}`).join('\n') : undefined}
              onClick={() => chooseDay(key)}>
              <span>{d}</span>
              {list.length ? <i className="wg-cal-dot" aria-hidden="true" /> : null}
              {marks[key] ? <i className="wg-cal-star" aria-hidden="true">★</i> : null}
            </button>
          );
        })}
      </div>
      <div className="wg-cal-day-panel">
        <div className="wg-cal-day-head">
          <b>{selectedLabel}</b>
          <button type="button" className={`wg-cal-mark${marks[selected] ? ' on' : ''}`}
            title={marks[selected] ? '取消标记' : '标记这一天'} aria-pressed={Boolean(marks[selected])}
            onClick={toggleMark}><Star size={13} weight={marks[selected] ? 'fill' : 'regular'} /></button>
          <button type="button" className={`wg-cal-mark${adding ? ' on' : ''}`}
            title={adding ? '取消添加' : '添加日程'} aria-label={adding ? '取消添加日程' : '添加日程'} disabled={!selected && !adding}
            onClick={() => { if (adding) cancelAdd(); else setAdding(true); }}>
            {adding ? <X size={14} /> : <Plus size={14} />}
          </button>
        </div>
        {selectedEvents.length ? (
          <div className="wg-cal-events">
            {selectedEvents.map((ev) => (
              <div className={`wg-cal-event${ev.done ? ' done' : ''}`} key={ev.id}>
                <button type="button" className="wg-cal-check" aria-label={ev.done ? '标记未完成' : '标记完成'}
                  onClick={() => updateEvent(ev.id, { done: !ev.done, firedAt: ev.done ? undefined : ev.firedAt })}>
                  {ev.done ? <Check size={10} weight="bold" /> : null}
                </button>
                <span className="wg-cal-ev-time">{ev.time}</span>
                <span className="wg-cal-ev-text" title={ev.text}>{ev.text}</span>
                <TaskSource item={ev} />
                <button type="button" className="wg-cal-del" title="删除日程" aria-label="删除日程" onClick={() => removeEvent(ev.id)}><Trash size={11} /></button>
              </div>
            ))}
          </div>
        ) : <p className="wg-cal-empty">这一天还没有日程</p>}
        {adding ? (
          <form className="wg-cal-add" onSubmit={addEvent}>
            <div className="wg-cal-add-fields">
              <input type="time" value={draftTime} onChange={(e) => setDraftTime(e.target.value)} aria-label="日程时间" />
              <input type="text" value={draftText} onChange={(e) => setDraftText(e.target.value)}
                placeholder="要做什么" aria-label="日程内容" autoFocus />
            </div>
            <div className="wg-cal-add-actions">
              <button type="button" className="wg-cal-add-cancel" onClick={cancelAdd}>取消</button>
              <button type="submit" className="wg-cal-add-ok" disabled={!draftText.trim()}>添加</button>
            </div>
          </form>
        ) : null}
      </div>
    </div>
  );
}

function NoteWidget({ widget, onChange, onTyping }) {
  const data = widget.data || {};
  const dataRef = useRef(data);
  dataRef.current = data;
  const editorRef = useRef(null);
  const ready = useRef(false);
  const revRef = useRef(Number(data.rev) || 0);
  const [remOpen, setRemOpen] = useState(false);
  const [remAdding, setRemAdding] = useState(false);
  const [remText, setRemText] = useState('');
  const [remAt, setRemAt] = useState(() => localInput(Date.now() + 60 * 60 * 1000));
  const reminders = Array.isArray(data.reminders) ? data.reminders : [];

  const save = (patch) => {
    const next = { ...dataRef.current, ...patch };
    dataRef.current = next;
    onChange({ data: next });
  };
  const emit = () => {
    const el = editorRef.current;
    if (!el) return;
    save({ html: el.innerHTML, text: el.innerText.replace(/\u00a0/g, ' ') });
  };

  useEffect(() => {
    if (ready.current || !editorRef.current) return;
    ready.current = true;
    if (typeof data.html === 'string' && data.html) {
      editorRef.current.innerHTML = data.html;
    } else if (typeof data.text === 'string' && data.text) {
      const esc = data.text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      editorRef.current.innerHTML = `<div>${esc.replace(/\n/g, '</div><div>')}</div>`;
    } else {
      editorRef.current.innerHTML = '<div><br></div>';
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // AI 从主进程追加内容时,给 data.rev 加一;用户没在编辑就同步刷新 DOM。
  useEffect(() => {
    const rev = Number(data.rev) || 0;
    if (!rev || rev === revRef.current) return;
    revRef.current = rev;
    const el = editorRef.current;
    if (!el || document.activeElement === el) return;
    el.innerHTML = typeof data.html === 'string' ? data.html : '';
  }, [data.rev, data.html]);

  const focusEnd = () => {
    const el = editorRef.current;
    if (!el) return;
    el.focus();
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  };

  const ensureSelection = () => {
    const el = editorRef.current;
    if (!el) return false;
    el.focus();
    const selection = window.getSelection();
    if (!selection || !selection.rangeCount || !el.contains(selection.anchorNode)) focusEnd();
    return true;
  };

  const insertHtml = (html) => {
    ensureSelection();
    document.execCommand('insertHTML', false, html);
    emit();
  };

  const toggleStrike = () => {
    ensureSelection();
    document.execCommand('strikeThrough');
    emit();
  };

  const currentBlock = () => {
    const el = editorRef.current;
    const selection = window.getSelection();
    let node = selection?.anchorNode;
    if (!el || !node) return null;
    if (node.nodeType === Node.TEXT_NODE) node = node.parentElement;
    const block = node?.closest?.('div, p, li');
    return block && block !== el && el.contains(block) ? block : null;
  };

  const toggleStar = () => {
    const block = currentBlock();
    if (!block) return;
    block.classList.toggle('nt-star');
    emit();
  };

  const toggleCheck = (e) => {
    const check = e.target.closest?.('.nt-chk');
    if (!check) return;
    e.preventDefault();
    const done = check.textContent === '☑';
    check.textContent = done ? '☐' : '☑';
    let line = check.parentElement;
    while (line && line !== editorRef.current && !/^(DIV|P|LI)$/.test(line.tagName)) line = line.parentElement;
    if (line && line !== editorRef.current) line.classList.toggle('nt-done', !done);
    emit();
  };

  const pastePlain = (e) => {
    e.preventDefault();
    const text = e.clipboardData?.getData('text/plain') ?? '';
    document.execCommand('insertText', false, text);
    emit();
  };

  const addReminder = (e) => {
    e.preventDefault();
    const at = new Date(remAt).getTime();
    const text = remText.trim();
    if (!Number.isFinite(at) || !text) return;
    const entry = {
      id: `r${Date.now().toString(36)}${Math.random().toString(16).slice(2, 5)}`,
      at,
      text,
      done: false,
    };
    save({ reminders: [...reminders, entry].sort((a, b) => a.at - b.at) });
    setRemText('');
    setRemAdding(false);
  };

  const patchReminder = (id, patch) => {
    save({ reminders: reminders.map((item) => (item.id === id ? { ...item, ...patch } : item)) });
  };
  const removeReminder = (id) => save({ reminders: reminders.filter((item) => item.id !== id) });
  const closeReminders = () => {
    setRemOpen(false);
    setRemAdding(false);
    setRemText('');
  };
  const cancelReminderForm = () => {
    setRemAdding(false);
    setRemText('');
  };

  useEffect(() => {
    if (!remOpen) return undefined;
    const onKey = (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      if (remAdding) {
        setRemAdding(false);
        setRemText('');
      } else {
        setRemOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [remOpen, remAdding]);
  const pending = reminders.filter((item) => !item.done).length;

  return (
    <div className="wg-note-wrap">
      <div className="wg-note-bar" role="toolbar" aria-label="便签工具">
        <button type="button" className="wg-note-tool" title="插入可勾选待办" aria-label="插入待办"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => insertHtml('<span class="nt-chk" contenteditable="false">☐</span>&nbsp;')}>
          <CheckSquare size={14} /><span className="wg-note-tool-label">待办</span>
        </button>
        <button type="button" className="wg-note-tool" title="给选中文字加删除线" aria-label="删除线"
          onMouseDown={(e) => e.preventDefault()}
          onClick={toggleStrike}>
          <TextStrikethrough size={14} /><span className="wg-note-tool-label">删除线</span>
        </button>
        <button type="button" className="wg-note-tool" title="给这一行标星" aria-label="标星"
          onMouseDown={(e) => e.preventDefault()}
          onClick={toggleStar}>
          <Star size={14} /><span className="wg-note-tool-label">标星</span>
        </button>
        <button type="button" className="wg-note-tool" title="插入今天日期" aria-label="插入日期"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => { ensureSelection(); document.execCommand('insertText', false, todayStr()); emit(); }}>
          <CalendarBlank size={14} /><span className="wg-note-tool-label">日期</span>
        </button>
        <span className="wg-grow" />
        <button type="button" className={`wg-note-tool wg-note-bell${remOpen ? ' on' : ''}`}
          title={remOpen ? '收起提醒' : '提醒'} aria-label="提醒" aria-expanded={remOpen}
          onClick={() => {
            if (remOpen) closeReminders();
            else { setRemOpen(true); setRemAdding(false); }
          }}>
          <span className="wg-note-bell-icon">
            <Bell size={14} weight={pending ? 'fill' : 'regular'} />
            {pending ? <i>{pending}</i> : null}
          </span>
          <span className="wg-note-tool-label">提醒</span>
        </button>
      </div>
      {remOpen ? (
        <div className="wg-note-rem">
          <div className="wg-note-rem-head">
            <Bell size={12} /><span>提醒</span>
            <span className="wg-grow" />
            <button type="button" title="收起提醒" aria-label="收起提醒" onClick={closeReminders}><X size={12} /></button>
          </div>
          {reminders.length ? (
            <div className="wg-note-rem-list">
              {reminders.map((item) => (
                <div className={`wg-note-rem-row${item.done ? ' done' : ''}`} key={item.id}>
                  <button type="button" className="wg-note-rem-check" aria-label={item.done ? '标记未完成' : '标记完成'}
                    onClick={() => patchReminder(item.id, { done: !item.done, firedAt: item.done ? undefined : item.firedAt })}>
                    {item.done ? <Check size={9} weight="bold" /> : null}
                  </button>
                  <span className="wg-note-rem-time">{fmtReminder(item.at)}</span>
                  <span className="wg-note-rem-text" title={item.text}>{item.text}</span>
                  <button type="button" className="wg-note-rem-del" title="删除提醒" aria-label="删除提醒"
                    onClick={() => removeReminder(item.id)}><Trash size={11} /></button>
                </div>
              ))}
            </div>
          ) : <small className="wg-note-rem-empty">还没有提醒</small>}
          {remAdding ? (
            <form className="wg-note-rem-add" onSubmit={addReminder}>
              <div className="wg-note-rem-fields">
                <input type="datetime-local" value={remAt} onChange={(e) => setRemAt(e.target.value)} aria-label="提醒时间" />
                <input type="text" value={remText} onChange={(e) => setRemText(e.target.value)} placeholder="提醒什么" aria-label="提醒内容" autoFocus />
              </div>
              <div className="wg-note-rem-actions">
                <button type="button" className="wg-note-rem-cancel" onClick={cancelReminderForm}>取消</button>
                <button type="submit" className="wg-note-rem-ok" disabled={!remText.trim()}>添加</button>
              </div>
            </form>
          ) : (
            <button type="button" className="wg-note-rem-addbtn" onClick={() => setRemAdding(true)}>
              <Plus size={12} /> 添加提醒
            </button>
          )}
        </div>
      ) : null}
      {data.fileTasks?.length ? (
        <div className="wg-file-tasks">
          {data.fileTasks.map((task) => (
            <div key={task.id} className={'wg-note-rem-row' + (task.done ? ' done' : '')}>
              <button type="button" className="wg-note-rem-check" aria-label="切换文件待办完成状态"
                onClick={() => save({ fileTasks: data.fileTasks.map((entry) => entry.id === task.id ? { ...entry, done: !entry.done } : entry) })}>
                {task.done && <Check size={10} />}
              </button>
              <span className="wg-note-rem-text" title={[task.date, task.time, task.text].filter(Boolean).join(' ')}>
                {task.date && task.date.slice(5) + ' '}{task.text}
              </span>
              <TaskSource item={task} />
              <button type="button" className="wg-note-rem-del" title="移除这条便签待办，保留日历日程"
                onClick={() => save({ fileTasks: data.fileTasks.filter((entry) => entry.id !== task.id) })}><Trash size={11} /></button>
            </div>
          ))}
        </div>
      ) : null}
      <div
        ref={editorRef}
        className="wg-note"
        contentEditable
        suppressContentEditableWarning
        role="textbox"
        aria-multiline="true"
        aria-label="便签正文"
        data-placeholder="写点什么…"
        spellCheck={false}
        onInput={emit}
        onPaste={pastePlain}
        onClick={toggleCheck}
        onFocus={() => onTyping?.(true)}
        onBlur={() => { emit(); onTyping?.(false); }}
      />
    </div>
  );
}

function MarqueeText({ text }) {
  const viewport = useRef(null);
  const content = useRef(null);
  const [scrollWidth, setScrollWidth] = useState(0);
  const gap = 24;

  useLayoutEffect(() => {
    const measure = () => {
      const view = viewport.current;
      const item = content.current;
      if (!view || !item) return;
      const available = view.getBoundingClientRect().width;
      const width = item.getBoundingClientRect().width;
      const measured = width > available ? width : item.scrollWidth;
      setScrollWidth(measured > available + 0.5 ? measured : 0);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(viewport.current);
    observer.observe(content.current);
    return () => observer.disconnect();
  }, [text]);

  return (
    <span className={`wg-marquee${scrollWidth ? ' is-overflowing' : ''}`} ref={viewport} title={text}
      style={scrollWidth ? {
        '--marquee-gap': `${gap}px`,
        '--marquee-end': `-${scrollWidth + gap}px`,
        '--marquee-time': `${(scrollWidth + gap) / 30}s`,
      } : undefined}>
      <span className="wg-marquee-track" key={text}>
        <span ref={content}>{text}</span>
        {scrollWidth > 0 && <span aria-hidden="true">{text}</span>}
      </span>
    </span>
  );
}

function Lyrics({ lines, position, playing }) {
  const panel = useRef(null);
  const active = useRef(null);
  const previous = useRef(null);
  const index = lines.findLastIndex((line) => line.time <= position);

  const center = useCallback((behavior) => {
    const area = panel.current;
    if (!area) return;
    const line = active.current;
    area.scrollTo({ top: line ? line.offsetTop - (area.clientHeight - line.offsetHeight) / 2 : 0, behavior });
  }, []);

  useLayoutEffect(() => {
    const prior = previous.current;
    const advance = playing && prior?.lines === lines && index === prior.index + 1;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    center(advance && !reducedMotion ? 'smooth' : 'instant');
    previous.current = { lines, index };
  }, [center, index, lines, playing]);

  useEffect(() => {
    const observer = new ResizeObserver(() => center('instant'));
    observer.observe(panel.current);
    return () => observer.disconnect();
  }, [center]);

  return (
    <div className="wg-lyrics" ref={panel} aria-label="歌词">
      {lines.map((line, i) => {
        const text = line.text.replace(/\s*\n\s*/g, ' · ') || '\u00a0';
        return (
          <div key={line.time} ref={i === index ? active : null} aria-current={i === index ? 'true' : undefined}
            className={Math.abs(i - index) === 1 ? 'is-near' : undefined}>
            {i === index ? <MarqueeText text={text} /> : text}
          </div>
        );
      })}
    </div>
  );
}

function LyricsPane({ lines, position, playing, note, onAlign, alignButton, inert }) {
  return (
    <section className={`wg-lyrics-pane${onAlign ? ' can-align' : ''}`} aria-label="歌词区" inert={inert}>
      {lines?.length ? <Lyrics lines={lines} position={position} playing={playing} />
        : <p className="wg-lyrics-note" role="status">{note}</p>}
      {onAlign && <button className="wg-lyric-align" type="button" ref={alignButton}
        aria-label="校准歌词" title="按网易云当前时间校准歌词" onClick={onAlign}><CrosshairSimple size={14} /></button>}
    </section>
  );
}

function LyricsAlignment({ onApply, onClose }) {
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    if (pending) return;
    const seconds = parsePlaybackTime(new FormData(e.currentTarget).get('time'));
    if (seconds === null) {
      setError('请输入分:秒，例如 1:23');
      return;
    }
    setPending(true);
    try {
      if (await onApply(seconds)) { onClose(); return; }
      setError('当前歌曲已变化，请重新校准');
    } catch {
      setError('暂时无法校准歌词');
    }
    setPending(false);
  };

  return (
    <form className="wg-music-guide wg-music-sync" onSubmit={submit}
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }}>
      <header>
        <h3>校准歌词</h3>
        <button type="button" aria-label="关闭歌词校准" title="关闭歌词校准" onClick={onClose}><X size={16} /></button>
      </header>
      <label htmlFor="wg-lyric-time">网易云当前播放时间</label>
      <div className="wg-sync-entry">
        <input id="wg-lyric-time" name="time" type="text" placeholder="1:23" autoComplete="off" maxLength={10} autoFocus />
        <button type="submit" disabled={pending}>对齐</button>
      </div>
      {error && <span className="wg-music-error" role="status">{error}</span>}
    </form>
  );
}

function RecordTrack({ title, artist, source, playing, error }) {
  return (
    <div className="wg-music-top">
      <div className={`wg-record${playing ? ' is-playing' : ''}`} aria-hidden="true">
        <div className="wg-record-disc"><span className="wg-record-label" /></div>
      </div>
      <div className="wg-music-meta">
        {source && <span className="wg-music-source" title={source}><Waveform size={13} weight="bold" /><span>{source}</span></span>}
        <b className="wg-music-name"><MarqueeText text={title} /></b>
        {error ? <span className="wg-music-error" role="status">{error}</span>
          : artist && <span className="wg-music-sub" title={artist}>{artist}</span>}
      </div>
    </div>
  );
}

function MusicUtility({ label, icon: Icon, onClick, expanded }) {
  return (
    <button className="wg-music-utility" type="button" title={label} aria-label={label}
      aria-expanded={expanded} onClick={onClick}>
      <Icon size={16} />
    </button>
  );
}

function SystemMusic({ widgetId, media, onLocal, onGuide, guideOpen, lyricsEnabled, toggleLyrics }) {
  const [command, setCommand] = useState('');
  const [error, setError] = useState('');
  const [draft, setDraft] = useState(null);
  const [now, setNow] = useState(Date.now);
  const [onlineLyrics, setOnlineLyrics] = useState(null);
  const [alignOpen, setAlignOpen] = useState(false);
  const alignButton = useRef(null);
  const scrub = useRef(null);
  const playing = media.status === 'Playing';
  const start = media.start ?? 0;
  const end = timelineEnd(media);
  const trackKey = mediaTrackKey(media);
  const netease = isNetEaseSession(media);
  const serviceKey = MUSIC_GUIDES.find((guide) => guide.match?.test(String(media.app || '')))?.key || '';
  const eligible = lyricsEnabled && Boolean((media.title || media.neteaseId) && netease && window.cairn.mediaLyrics);
  const lines = eligible ? onlineLyrics?.lines : null;
  const canAlign = Boolean(lines?.length && netease && !hasPlaybackPosition(media) && window.cairn.alignLyrics);
  const alignmentVisible = canAlign && alignOpen;
  const canSeek = Boolean(end > start && media.canSeek && media.seekMax > media.seekMin);
  const canTick = canSeek || Boolean(lines?.length);
  const elapsed = playbackPosition(media, now);
  const displayPosition = draft ?? start + elapsed;
  const rangePosition = Math.min(media.seekMax, Math.max(media.seekMin, displayPosition));
  const lyricNotice = netease && !lyricsEnabled ? <button className="wg-lyrics-enable" type="button" onClick={toggleLyrics}>允许向网易云发送歌曲信息并查找歌词</button> : eligible ? ({
    loading: '查找网易云歌词…',
    unavailable: '暂时无法获取网易云歌词',
    missing: '未匹配到逐句歌词',
  })[onlineLyrics?.status ?? 'loading'] : (media.title ? '在线歌词目前只支持网易云' : null);

  useEffect(() => {
    if (!playing || !canTick) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 120);
    return () => clearInterval(timer);
  }, [playing, canTick]);

  useEffect(() => {
    if (!eligible) return;
    let cancelled = false;
    let retry;
    const load = async (retryable) => {
      let result;
      try {
        result = await window.cairn.mediaLyrics(widgetId, trackKey);
      } catch {
        result = { status: 'unavailable' };
      }
      if (cancelled) return;
      setOnlineLyrics(result);
      if (retryable && result.status === 'unavailable') retry = setTimeout(() => load(false), 16_000);
    };
    load(true);
    return () => { cancelled = true; clearTimeout(retry); };
  }, [eligible, trackKey, widgetId]);

  useEffect(() => {
    if (!canAlign) setAlignOpen(false);
  }, [canAlign]);

  const control = async (action, seconds) => {
    setCommand(action);
    setError('');
    try {
      const track = { title: media.title, artist: media.artist, album: media.album };
      if (!await window.cairn.mediaControl(action, media.app, seconds, track)) {
        setError('播放器未接受操作');
      }
    } catch {
      setError('播放器未接受操作');
    } finally {
      setCommand('');
      setDraft(null);
    }
  };

  const seek = (seconds) => {
    setDraft(seconds);
    control('seek', seconds);
  };

  const openPlayer = async () => {
    if (!serviceKey) return;
    setError('');
    try {
      const result = await window.cairn.openMusicApp(serviceKey);
      if (!result?.ok) setError('没有找到播放器');
    } catch {
      setError('没有找到播放器');
    }
  };

  const pointerPosition = (e) => {
    const { left, width } = e.currentTarget.getBoundingClientRect();
    const fraction = Math.max(0, Math.min(1, (e.clientX - left) / width));
    return media.seekMin + fraction * (media.seekMax - media.seekMin);
  };

  const cancelScrub = (e) => {
    if (scrub.current !== e.pointerId) return;
    scrub.current = null;
    setDraft(null);
  };

  return (
    <div className={`wg-player wg-sys${canSeek ? ' has-seek' : ''}`}>
      <div className="wg-player-deck" inert={alignmentVisible}>
        <RecordTrack title={media.title || mediaAppName(media.app)}
          source={netease ? '网易云音乐' : mediaAppName(media.app)} artist={media.artist} playing={playing} error={error} />
        {canSeek && <div className="wg-music-bar">
          <span className="wg-music-time">{fmt(displayPosition - start)}</span>
          <input
            className="wg-music-seek wg-system-seek"
            aria-label="播放进度"
            title="播放进度"
            type="range"
            min={media.seekMin}
            max={media.seekMax}
            step="any"
            value={rangePosition}
            disabled={Boolean(command)}
            style={{ '--pct': `${100 * (rangePosition - media.seekMin) / (media.seekMax - media.seekMin)}%` }}
            onChange={(e) => seek(e.currentTarget.valueAsNumber)}
            onPointerDown={(e) => {
              if (command || e.button !== 0 || scrub.current !== null) return;
              e.preventDefault();
              e.currentTarget.focus();
              e.currentTarget.setPointerCapture(e.pointerId);
              scrub.current = e.pointerId;
              setDraft(pointerPosition(e));
            }}
            onPointerMove={(e) => {
              if (scrub.current === e.pointerId) setDraft(pointerPosition(e));
            }}
            onPointerUp={(e) => {
              if (scrub.current !== e.pointerId) return;
              scrub.current = null;
              seek(pointerPosition(e));
            }}
            onPointerCancel={cancelScrub}
            onLostPointerCapture={cancelScrub}
          />
          <span className="wg-music-time">{fmt(end - start)}</span>
        </div>}
        <div className="wg-music-controls">
          <div className="wg-music-actions">
            {serviceKey ? (
              <MusicUtility icon={ArrowSquareOut} label={`打开${mediaAppName(media.app)}`} onClick={openPlayer} />
            ) : null}
            <MusicUtility icon={Info} label="系统音乐连接指南" onClick={onGuide} expanded={guideOpen} />
          </div>
          <div className="wg-music-transport">
            <button className="wg-sys-btn" type="button" title="上一首" aria-label="上一首"
              disabled={!media.canPrev || Boolean(command)} onClick={() => control('prev')}><SkipBack size={17} weight="fill" /></button>
            <button className="wg-music-play" type="button" title={playing ? '暂停' : '播放'} aria-label={playing ? '暂停' : '播放'}
              disabled={media.canToggle === false || Boolean(command)} onClick={() => control('toggle')}>
              {playing ? <Pause size={17} weight="fill" /> : <Play size={17} weight="fill" />}
            </button>
            <button className="wg-sys-btn" type="button" title="下一首" aria-label="下一首"
              disabled={!media.canNext || Boolean(command)} onClick={() => control('next')}><SkipForward size={17} weight="fill" /></button>
          </div>
          <div className="wg-music-actions end">
            {netease && lyricsEnabled && <MusicUtility icon={CloudSlash} label="关闭此组件的在线歌词" onClick={toggleLyrics} />}
            <MusicUtility icon={FolderOpen} label="本地音乐" onClick={onLocal} />
          </div>
        </div>
      </div>
      <LyricsPane lines={lines} position={elapsed} playing={playing} note={lyricNotice || '暂无歌词'}
        onAlign={canAlign ? () => setAlignOpen(true) : null} alignButton={alignButton} inert={alignmentVisible} />
      {alignmentVisible && <LyricsAlignment onApply={(seconds) => window.cairn.alignLyrics(widgetId, trackKey, seconds)}
        onClose={() => { setAlignOpen(false); requestAnimationFrame(() => alignButton.current?.focus()); }} />}
    </div>
  );
}

function MusicWidget({ widget, onChange, media }) {
  const data = widget.data || {};
  const audioRef = useRef(null);
  const priorPath = useRef(data.path);
  const [playing, setPlaying] = useState(false);
  const [cur, setCur] = useState(0);
  const [dur, setDur] = useState(0);
  const [error, setError] = useState('');
  const [local, setLocal] = useState(false);
  const [lyrics, setLyrics] = useState(null);
  const [guide, setGuide] = useState(false);
  const guideTrigger = useRef(null);
  const src = mediaUrl(data.path);
  const vol = Number.isFinite(Number(data.volume)) ? Number(data.volume) : 0.7;

  useEffect(() => {
    if (audioRef.current) audioRef.current.volume = vol;
  }, [vol]);

  useEffect(() => {
    if (!guide && guideTrigger.current) {
      guideTrigger.current.focus();
      guideTrigger.current = null;
    }
  }, [guide]);

  useEffect(() => {
    if (priorPath.current !== data.path) {
      priorPath.current = data.path;
      setLocal(Boolean(data.path));
    }
    setPlaying(false);
    setCur(0);
    setDur(0);
    setError('');
  }, [data.path]);

  useEffect(() => {
    if (!data.path || !window.cairn.widgetLyrics) return;
    let cancelled = false;
    window.cairn.widgetLyrics(widget.id).then((lines) => {
      if (!cancelled) setLyrics({ path: data.path, lines });
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [data.path, widget.id]);

  const toggle = async () => {
    const a = audioRef.current;
    if (!a) return;
    try {
      if (a.paused) {
        await a.play();
        setPlaying(true);
      } else {
        a.pause();
        setPlaying(false);
      }
    } catch {
      setError('播放失败');
      setPlaying(false);
    }
  };

  const pick = async () => {
    const f = await window.cairn.pickAudio();
    if (f) {
      onChange({ data: { ...data, path: f.path, name: f.name } });
      if (f.path === data.path) setLocal(true);
      setError('');
    }
  };

  const onDrop = (e) => {
    e.preventDefault();
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    const p = window.cairn.pathForFile(file);
    if (!p) return;
    if (!/\.(mp3|wav|ogg|oga|flac|m4a|aac|opus)$/i.test(p)) {
      setError('不是音频文件');
      return;
    }
    onChange({ data: { ...data, path: p, name: file.name } });
    if (p === data.path) setLocal(true);
    setError('');
  };

  const canSeekLocal = Number.isFinite(dur) && dur > 0;
  const pct = canSeekLocal ? Math.min(100, (cur / dur) * 100) : 0;
  const system = media?.app && !(local && src) ? media : null;
  const localLyrics = lyrics?.path === data.path && lyrics?.lines.length > 0 ? lyrics.lines : null;
  const openGuide = (e) => {
    guideTrigger.current = e.currentTarget;
    setGuide(true);
  };
  const closeGuide = () => setGuide(false);
  return (
    <div className="wg-music" onDragOver={(e) => e.preventDefault()} onDrop={onDrop}
      onKeyDown={(e) => { if (guide && e.key === 'Escape') { e.stopPropagation(); closeGuide(); } }}>
      <audio
        ref={audioRef}
        src={src || undefined}
        preload="metadata"
        onTimeUpdate={(e) => setCur(e.currentTarget.currentTime || 0)}
        onLoadedMetadata={(e) => setDur(e.currentTarget.duration || 0)}
        onEnded={() => setPlaying(false)}
        onPause={() => setPlaying(false)}
        onPlay={() => { setPlaying(true); setLocal(true); }}
        onError={() => { if (src) setError('读取失败'); }}
      />
      <div className="wg-music-content" inert={guide}>
        {system ? (
          <SystemMusic key={mediaTrackKey(system)} widgetId={widget.id}
            lyricsEnabled={data.onlineLyrics === true} toggleLyrics={() => onChange({ data: { ...data, onlineLyrics: !data.onlineLyrics } })}
            media={system} onLocal={() => src ? setLocal(true) : pick()} onGuide={openGuide} guideOpen={guide} />
        ) : src ? (
          <div className={`wg-player wg-local-player${canSeekLocal ? ' has-seek' : ''}`}>
            <div className="wg-player-deck">
              <RecordTrack title={data.name || '本地音乐'} source="本地音乐" playing={playing} error={error} />
              {canSeekLocal && <div className="wg-music-bar">
                <span className="wg-music-time">{fmt(cur)}</span>
                <input
                  className="wg-music-seek"
                  aria-label="本地播放进度"
                  type="range"
                  min="0"
                  max={dur || 0}
                  step="0.01"
                  value={cur}
                  style={{ '--pct': `${pct}%` }}
                  onChange={(e) => {
                    const a = audioRef.current;
                    if (a) { a.currentTime = Number(e.target.value); setCur(a.currentTime); }
                  }}
                />
                <span className="wg-music-time">{fmt(dur)}</span>
              </div>}
              <div className="wg-music-controls">
                <div className="wg-music-actions">
                  <MusicUtility icon={Info} label="系统音乐连接指南" onClick={openGuide} expanded={guide} />
                  <MusicUtility icon={FolderOpen} label="选本地歌曲" onClick={pick} />
                  {media?.app && <MusicUtility icon={Waveform} label="跟随系统"
                    onClick={() => { audioRef.current?.pause(); setLocal(false); }} />}
                </div>
                <button className="wg-music-play" type="button" title={playing ? '暂停' : '播放'}
                  aria-label={playing ? '暂停' : '播放'} onClick={toggle}>
                  {playing ? <Pause size={17} weight="fill" /> : <Play size={17} weight="fill" />}
                </button>
                <div className="wg-music-vol">
                  <SpeakerHigh size={14} />
                  <input type="range" aria-label="本地音量" min="0" max="1" step="0.01" value={vol}
                    onChange={(e) => {
                      const v = e.currentTarget.valueAsNumber;
                      if (audioRef.current) audioRef.current.volume = v;
                      onChange({ data: { ...data, volume: v } });
                    }} />
                </div>
              </div>
            </div>
            <LyricsPane lines={localLyrics} position={cur} playing={playing} note="暂无同名歌词" />
          </div>
        ) : (
          <div className="wg-player wg-music-idle">
            <RecordTrack title="等待播放" artist="自动跟随系统播放器" error={error} />
            <div className="wg-music-idle-actions">
              <button type="button" className="wg-music-link" aria-expanded={guide} onClick={openGuide}><Info size={15} />系统音乐连接指南</button>
              <button type="button" className="wg-music-link" onClick={pick}><FolderOpen size={15} />选本地歌曲</button>
            </div>
          </div>
        )}
      </div>
      {guide && (
        <MusicGuide app={system?.app} onClose={closeGuide} />
      )}
    </div>
  );
}

export function Widget({ widget, view, media, onChange, onRemove, onTyping, embedded }) {
  const meta = WIDGET_META[widget.type] || WIDGET_META.calendar;
  const Icon = meta.Icon;
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState(widget.name || meta.name);
  const [menu, setMenu] = useState(false);
  const cardRef = useRef(null);
  const editRef = useRef(null);
  const resize = useSurfaceResize('widget', widget.id);
  const collapsed = Boolean(widget.collapsed);
  const locked = Boolean(widget.locked);
  const name = widget.name || meta.name;

  useEffect(() => {
    if (renaming) { editRef.current?.focus(); editRef.current?.select(); }
  }, [renaming]);

  const stop = (e) => e.stopPropagation();

  const startDrag = (e) => {
    if (e.button !== 0 || locked) return;
    e.preventDefault();
    if (embedded) {
      beginWindowDrag('widget', widget.id, e);
      return;
    }
    const vx = view?.x || 0;
    const vy = view?.y || 0;
    const s = { x: e.clientX, y: e.clientY, left: widget.x, top: widget.y };
    const move = (ev) => {
      onChange({
        x: Math.round(s.left + ev.clientX - s.x),
        y: Math.round(s.top + ev.clientY - s.y),
      });
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const startResize = (kind, e) => {
    if (e.button !== 0 || locked || collapsed) return;
    e.preventDefault();
    e.stopPropagation();
    if (embedded) {
      resize.start(kind, e);
      return;
    }
    const s = { x: e.clientX, y: e.clientY, x0: widget.x, y0: widget.y, w: widget.w, h: widget.h };
    const vx = view?.x || 0;
    const vy = view?.y || 0;
    const right = widget.x + widget.w;
    const bottom = widget.y + widget.h;
    const minW = meta.minW;
    const minH = meta.minH;
    const move = (ev) => {
      const dx = ev.clientX - s.x;
      const dy = ev.clientY - s.y;
      let x = s.x0;
      let y = s.y0;
      let w = s.w;
      let h = s.h;
      if (kind.includes('e')) w = s.w + dx;
      if (kind.includes('s')) h = s.h + dy;
      if (kind.includes('w')) { x = Math.max(vx + 8, s.x0 + dx); w = right - x; }
      if (kind.includes('n')) { y = Math.max(vy + 8, s.y0 + dy); h = bottom - y; }
      if (w < minW) { if (kind.includes('w')) x = right - minW; w = minW; }
      if (h < minH) { if (kind.includes('n')) y = bottom - minH; h = minH; }
      onChange({ x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) });
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const startRename = () => {
    setDraft(name);
    setRenaming(true);
  };

  const commitRename = () => {
    const next = draft.trim();
    if (next) onChange({ name: next });
    setRenaming(false);
  };

  const openMenu = async (event) => {
    if (menu) return;
    setMenu(true);
    try {
      const choice = await window.cairn.widgetMenu(widget.id, menuPoint(event));
      if (!choice) return;
      if (CREATE_ITEMS.some(({ key }) => key === choice)) createSurface(choice);
      else if (choice === 'rename') startRename();
      else if (choice === 'remove') onRemove(widget.id);
      else if (choice === 'pick-audio') {
        const file = await window.cairn.pickAudio();
        if (file) onChange({ data: { ...(widget.data || {}), path: file.path, name: file.name } });
      }
    } catch (error) {
      console.error(error);
    } finally {
      setMenu(false);
    }
  };

  return (
    <>
    <div
      ref={cardRef}
      data-widget-id={widget.id}
      className={`wg wg-type-${widget.type}${embedded ? ' embedded' : ''}${collapsed ? ' collapsed' : ''}${locked ? ' locked' : ''}`}
      onContextMenu={(e) => {
        if (e.defaultPrevented || e.target.closest('input, textarea, [contenteditable]')) return;
        e.preventDefault();
        openMenu(e);
      }}
      style={embedded ? undefined : {
        left: widget.x - (view?.x || 0),
        top: widget.y - (view?.y || 0),
        width: widget.w,
        height: collapsed ? 40 : widget.h,
      }}
    >
      <div
        className="wg-head"
        onPointerDown={startDrag}
        onClick={(e) => {
          if (collapsed && !locked && !e.target.closest('button, input')) onChange({ collapsed: false });
        }}
      >
        <span className="wg-icon"><Icon size={16} weight="duotone" /></span>
        {renaming ? (
          <input
            ref={editRef}
            className="wg-name-edit"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onPointerDown={stop}
            onBlur={commitRename}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitRename();
              if (e.key === 'Escape') setRenaming(false);
            }}
          />
        ) : (
          <span className="wg-name" onDoubleClick={startRename}>{name}</span>
        )}
        <span className="wg-grow" />
        <button
          className="wg-btn"
          type="button"
          title={collapsed ? '展开' : '收起'}
          onPointerDown={stop}
          onClick={() => onChange({ collapsed: !collapsed })}
        >
          {collapsed ? <CaretDown size={14} weight="bold" /> : <CaretUp size={14} weight="bold" />}
        </button>
        <button
          className={`wg-btn${locked ? ' on' : ''}`}
          type="button"
          title={locked ? '解锁' : '锁定'}
          onPointerDown={stop}
          onClick={() => onChange({ locked: !locked })}
        >
          {locked ? <LockSimple size={15} weight="fill" /> : <LockSimpleOpen size={15} />}
        </button>
        <button className="wg-btn" type="button" title="菜单" aria-haspopup="menu" aria-expanded={menu} onPointerDown={stop} onClick={openMenu}>
          <DotsThree size={17} weight="bold" />
        </button>
      </div>

      {!collapsed ? (
        <div className="wg-body">
          {widget.type === 'calendar' ? <CalendarWidget widget={widget} onChange={onChange} /> : null}
          {widget.type === 'note' ? <NoteWidget widget={widget} onChange={onChange} onTyping={onTyping} /> : null}
          {widget.type === 'music' ? <MusicWidget widget={widget} onChange={onChange} media={media} /> : null}
        </div>
      ) : null}

      {!collapsed && !locked ? ['n', 's', 'w', 'e', 'nw', 'ne', 'sw', 'se'].map((kind) => (
        <div
          key={kind}
          className={`box-grip ${kind}${resize.resizing === kind ? ' active' : ''}`}
          title="拖动调整大小"
          onPointerDown={(e) => startResize(kind, e)}
          onPointerUp={resize.finish}
          onPointerCancel={resize.finish}
          onLostPointerCapture={resize.finish}
        />
      )) : null}

    </div>
    </>
  );
}
