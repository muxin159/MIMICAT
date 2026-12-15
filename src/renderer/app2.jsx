import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Box, SettingsModal } from './panel.jsx';
import { ResizeGuides } from './surface-resize.js';
import { Widget } from './widgets.jsx';
import { Cat } from './cat.jsx';
import { PopupMenu } from './popup-menu.jsx';
import { AiSurface } from './ai.jsx';
import './styles.css';

const api = window.cairn;
const PARAMS = new URLSearchParams(window.location.search);
const SURFACE = PARAMS.get('surface') || 'cat';
const ITEM_ID = PARAMS.get('id') || '';

const CHEERS = ['呼噜呼噜…', '喵~', '今天也要加油', '摸摸头', '猫猫在呢', '别太累啦'];
const MOOD_GLYPH = { neutral: '', happy: '♪', excited: '✦', bored: '…', sad: '…' };

function useStore() {
  const [store, setStore] = useState(null);
  useEffect(() => {
    let alive = true;
    api.load().then((next) => { if (alive) setStore(next); }).catch(() => {});
    const off = api.onStore((next) => { if (next) setStore(next); });
    return () => { alive = false; off(); };
  }, []);
  return [store, setStore];
}

function CatSurface() {
  const [store] = useStore();
  const [bubble, setBubble] = useState('');
  const [petted, setPetted] = useState(false);
  const [mood, setMood] = useState('neutral');
  const capRef = useRef(null);
  const dragRef = useRef(null);
  const settings = store?.settings || {};
  const petCount = settings.petMode === 'total' ? (store?.pets?.total ?? 0) : (store?.pets?.today ?? 0);

  const cheer = useCallback((text) => {
    setBubble(text);
    setPetted(true);
    setMood('happy');
    setTimeout(() => setPetted(false), 700);
    setTimeout(() => setBubble(''), 2400);
  }, []);

  const pet = useCallback(async () => {
    cheer(CHEERS[Math.floor(Math.random() * CHEERS.length)]);
    try { await api.pet(); } catch { /* 忽略 */ }
  }, [cheer]);

  useEffect(() => {
    const send = () => {
      const r = capRef.current?.getBoundingClientRect();
      try { api.catHot(r ? { left: r.left, top: r.top, width: r.width, height: r.height } : null); } catch { /* 忽略 */ }
    };
    send();
    window.addEventListener('resize', send);
    return () => window.removeEventListener('resize', send);
  }, []);

  useEffect(() => {
    const off = api.onActivity?.(() => setMood((m) => (m === 'sad' ? 'neutral' : m)));
    return () => { if (off) off(); };
  }, []);

  useEffect(() => {
    window.__cairnShot = { pet };
    return () => { delete window.__cairnShot; };
  }, [pet]);

  const beginDrag = (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    dragRef.current = { x: e.clientX, y: e.clientY, moved: false };
    try { api.winDragStart('cat', 'cat'); } catch { /* 忽略 */ }
    const move = (ev) => {
      if (dragRef.current && Math.hypot(ev.clientX - dragRef.current.x, ev.clientY - dragRef.current.y) > 3) {
        dragRef.current.moved = true;
      }
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      const moved = dragRef.current?.moved;
      dragRef.current = null;
      try { api.winDragEnd(); } catch { /* 忽略 */ }
      if (!moved) pet();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  return (
    <div className={`cat-window cat-${settings.catTheme || 'orange'}`}>
      <div
        ref={capRef}
        className={`crn-cap mood-${mood}${petted ? ' petted' : ''}`}
        role="button"
        tabIndex={-1}
        title="拖动移动 · 单击撸一下 · 右键菜单"
        onPointerDown={beginDrag}
        onContextMenu={(e) => { e.preventDefault(); try { api.catMenu(); } catch { /* 忽略 */ } }}
      >
        <svg className="ear l" viewBox="0 0 22 24" width="22" height="24">
          <path d="M2 22 L11 2 L20 22 Z" fill="#2a3145" />
          <path d="M2 22 L11 2 L20 22" fill="none" stroke="rgba(var(--fur-rgb),.62)" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" />
          <path d="M6.5 22 L11 10 L15.5 22 Z" fill="rgba(var(--fur-rgb),.22)" />
        </svg>
        <svg className="ear r" viewBox="0 0 22 24" width="22" height="24">
          <path d="M2 22 L11 2 L20 22 Z" fill="#2a3145" />
          <path d="M2 22 L11 2 L20 22" fill="none" stroke="rgba(var(--fur-rgb),.62)" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" />
          <path d="M6.5 22 L11 10 L15.5 22 Z" fill="rgba(var(--fur-rgb),.22)" />
        </svg>
        <span className="eyes"><i /><i /></span>
        <b>MIMICAT</b>
        <button
          className="pet"
          type="button"
          title="撸一下"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => { e.stopPropagation(); pet(); }}
        >
          ♥ {petCount}
        </button>
        <span className="crn-mood" aria-hidden="true">{MOOD_GLYPH[mood] ?? ''}</span>
      </div>
      {bubble ? <div className="crn-bubbles"><span className="crn-bubble">{bubble}</span></div> : null}
    </div>
  );
}

function BoxSurface() {
  const [store] = useStore();
  const [files, setFiles] = useState([]);
  const [systemIcons, setSystemIcons] = useState({});
  const box = store?.boxes.find((b) => b.id === ITEM_ID) || null;
  useEffect(() => {
    api.systemIcons?.().then(setSystemIcons).catch(() => {});
  }, []);
  const reload = useCallback(async () => {
    try { setFiles(await api.boxFiles(ITEM_ID)); } catch { /* 忽略 */ }
  }, []);
  useEffect(() => {
    if (box) reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reload, box?.id, box?.positions]);
  useEffect(() => api.onBoxFilesChanged(reload), [reload]);
  useEffect(() => api.onFilesHint?.(({ boxId, added, removed }) => {
    if (boxId !== ITEM_ID) return;
    setFiles((prev) => {
      const remove = new Set(removed || []);
      const next = prev.filter((file) => !remove.has(file.path));
      for (const p of added || []) {
        if (next.some((file) => file.path === p)) continue;
        next.push({
          name: String(p).split(/[\\/]/).pop() || String(p),
          path: p,
          dir: false,
          icon: '',
          thumb: '',
          size: 0,
          mtime: Date.now(),
        });
      }
      return next;
    });
  }), []);
  if (!store || !box) return null;
  return (
    <Box
      box={box}
      files={files}
      systemIcons={systemIcons}
      blur={store?.settings?.boxBlur !== false}
      transparency={store?.settings?.boxTransparency ?? 30}
      onChange={(patch) => api.patchBox(ITEM_ID, patch)}
      onReload={reload}
      embedded
    />
  );
}

function OverlaySurface() {
  const [store] = useStore();
  const [files, setFiles] = useState({});
  const [systemIcons, setSystemIcons] = useState({});
  const [media, setMedia] = useState(null);
  const [dropBox, setDropBox] = useState('');
  const view = {
    x: Number(PARAMS.get('vx')) || 0,
    y: Number(PARAMS.get('vy')) || 0,
    width: Number(PARAMS.get('vw')) || window.innerWidth,
    height: Number(PARAMS.get('vh')) || window.innerHeight,
  };

  const reloadBox = useCallback(async (id) => {
    try {
      const next = await api.boxFiles(id);
      setFiles((prev) => ({ ...prev, [id]: next }));
    } catch { /* 忽略 */ }
  }, []);

  const reloadAll = useCallback(async () => {
    if (!store) return;
    const entries = await Promise.all((store.boxes || []).map(async (box) => [box.id, await api.boxFiles(box.id)]));
    setFiles(Object.fromEntries(entries));
  }, [store]);

  useEffect(() => {
    if (!store) return;
    for (const box of store.boxes || []) {
      if (!files[box.id]) void reloadBox(box.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store?.boxes?.map((box) => box.id).join('|')]);

  useEffect(() => {
    api.systemIcons?.().then(setSystemIcons).catch(() => {});
    return api.onBoxFilesChanged(() => { void reloadAll(); });
  }, [reloadAll]);

  useEffect(() => api.onFilesHint?.(({ boxId, added, removed }) => {
    if (!boxId) return;
    setFiles((prev) => {
      const current = prev[boxId] || [];
      const remove = new Set(removed || []);
      const next = current.filter((file) => !remove.has(file.path));
      for (const p of added || []) {
        if (next.some((file) => file.path === p)) continue;
        next.push({
          name: String(p).split(/[\\/]/).pop() || String(p),
          path: p,
          dir: false,
          icon: '',
          thumb: '',
          size: 0,
          mtime: Date.now(),
        });
      }
      return { ...prev, [boxId]: next };
    });
  }), []);

  useEffect(() => {
    if (!store?.widgets?.some((widget) => widget.type === 'music')) return undefined;
    let newest = false;
    const stop = api.onMedia((next) => { newest = true; setMedia(next); });
    api.mediaState().then((next) => { if (!newest) setMedia(next); }).catch(() => {});
    return () => { newest = true; stop(); };
  }, [store?.widgets?.some((widget) => widget.type === 'music')]);

  useEffect(() => api.onDropHighlight((value) => {
    if (value && typeof value === 'object') {
      setDropBox(value.active ? value.boxId : '');
    } else {
      setDropBox(value ? '*' : '');
    }
  }), []);

  if (!store) return null;
  return (
    <div className="overlay-layer">
      {(store.boxes || []).map((box) => (
        <Box
          key={box.id}
          box={box}
          view={view}
          files={files[box.id] || []}
          systemIcons={systemIcons}
          blur={store.settings?.boxBlur !== false}
          transparency={store.settings?.boxTransparency ?? 30}
          dropActive={dropBox === box.id}
          onChange={(patch) => api.patchBox(box.id, patch)}
          onReload={() => reloadBox(box.id)}
          embedded={false}
        />
      ))}
      {(store.widgets || []).map((widget) => (
        <Widget
          key={widget.id}
          widget={widget}
          view={view}
          media={media}
          onChange={(patch) => api.patchWidget(widget.id, patch)}
          onRemove={() => api.removeWidget(widget.id)}
          embedded={false}
        />
      ))}
    </div>
  );
}

function WidgetSurface() {  const [store] = useStore();
  const [media, setMedia] = useState(null);
  const widget = store?.widgets.find((w) => w.id === ITEM_ID) || null;
  useEffect(() => {
    if (widget?.type !== 'music') return;
    let newest = false;
    const stop = api.onMedia((next) => { newest = true; setMedia(next); });
    api.mediaState().then((next) => { if (!newest) setMedia(next); }).catch(() => {});
    return () => { newest = true; stop(); };
  }, [widget?.type]);
  if (!store || !widget) return null;
  return (
    <Widget
      widget={widget}
      media={media}
      onChange={(patch) => api.patchWidget(ITEM_ID, patch)}
      onRemove={() => api.removeWidget(ITEM_ID)}
      embedded
    />
  );
}

function SettingsSurface() {
  const [store] = useStore();
  const [info, setInfo] = useState(null);
  const [autoStart, setAutoStart] = useState(false);
  useEffect(() => {
    api.info().then((next) => { setInfo(next); setAutoStart(Boolean(next?.autoStart)); }).catch(() => {});
  }, []);
  if (!store) return null;
  const settings = store.settings || {};
  const save = (patch) => api.patchSettings(patch);
  return (
    <div className="settings-layer">
      <SettingsModal
        welcome={PARAMS.get('welcome') === '1'}
        settings={settings}
        info={info}
        autoStart={autoStart}
        onClose={() => api.closeSettings()}
        onSetting={save}
        onToggleAutoStart={async () => {
          const next = await api.setAutostart(!autoStart);
          setAutoStart(Boolean(next));
        }}
      />
    </div>
  );
}

function MoveGuides() {
  const [guides, setGuides] = useState([]);
  useEffect(() => {
    let changed = false;
    const stop = api.onMoveGuides((next) => { changed = true; setGuides(next); });
    api.moveGuideState().then((next) => { if (!changed) setGuides(next); });
    return stop;
  }, []);
  return <ResizeGuides guides={guides} />;
}

function FilePreview() {
  const [preview, setPreview] = useState(null);
  useEffect(() => api.onFilePreview(setPreview), []);
  return preview && <div className="file-preview">{preview.icon && <img src={preview.icon} alt="" />}
    <div><strong>{preview.name}</strong><small>{preview.label}</small></div>
  </div>;
}

function Root() {
  if (SURFACE === 'file-preview') return <FilePreview />;
  if (SURFACE === 'popup-menu') return <PopupMenu />;
  if (SURFACE === 'move-guides') return <MoveGuides />;
  if (SURFACE === 'desktop-hint') return <div className="desktop-hint" role="status">再次双击桌面空白处，即可显示小猫和格子</div>;
  if (SURFACE === 'box') return <BoxSurface />;
  if (SURFACE === 'overlay') return <OverlaySurface />;
  if (SURFACE === 'widget') return <WidgetSurface />;
  if (SURFACE === 'settings') return <SettingsSurface />;
  if (SURFACE === 'ai') return <AiSurface />;
  return <Cat />;
}

createRoot(document.getElementById('root')).render(<Root />);
