import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';

const api = window.cairn;
const PARAMS = new URLSearchParams(window.location.search);
const SHOT = PARAMS.get('shot') === '1';

const CHEER_EVERY = { high: 4, mid: 10, low: 24 };
const PURRS = ['呼噜呼噜…', '喵~', '舒服…', '再摸摸', '猫猫喜欢'];
const CHEERS = [
  '喝口水吧', '伸个懒腰', '今天也辛苦了', '猫猫在陪你', '别太累啦',
  '这一行很顺', '手别停', '节奏正好', '慢慢来也没关系', '收个尾吧',
];
const SPEED_FAST = ['手速惊人', '打字机成精了', '跟不上你的思路', '这速度有点上头'];
const SPEED_UP = ['状态来了', '在飞', '一行接一行', '保持这个劲头'];
const SPEED_DOWN = ['慢下来了', '想清楚再写', '不急', '歇一下也行'];
const MOOD_GLYPH = {
  neutral: '', happy: '♪', excited: '✦', caring: '♡', bored: '…', sad: '…', angry: '!', tsundere: '…',
};

const dayKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const makePurr = (n) => `${PURRS[n % PURRS.length]} · ${n}`;
const one = (list) => list[Math.floor(Math.random() * list.length)];
const makeCheer = () => one(CHEERS);

const DEFAULT_SETTINGS = {
  catTheme: 'orange', cheerRate: 'mid', petMode: 'today', mediaWatch: false, aiOnFileDrag: true,
  boxIconSize: 'lg', boxSortKey: 'name', boxW: 420, boxH: 320, boxThumbs: true, boxBlur: true, hideShellOriginals: true,
  boxTransparency: 30,
};

export function Cat() {
  const [store, setStore] = useState(null);
  const [presentation, setPresentation] = useState(null);
  const [mood, setMood] = useState('neutral');
  const [petted, setPetted] = useState(false);
  const [bubbles, setBubbles] = useState([]);

  const capRef = useRef(null);
  const pointerId = useRef(null);
  const pointerStart = useRef(null);
  const fileDragOpen = useRef(false);
  const moodTimer = useRef(null);
  const bubbleSeq = useRef(0);
  const petTimes = useRef([]);
  const pulseTimes = useRef([]);
  const speedLevel = useRef('idle');
  const speedAt = useRef(0);
  const lastAct = useRef(Date.now());

  const settings = store?.settings ?? DEFAULT_SETTINGS;
  const petCount = settings.petMode === 'total' ? (store?.pets?.total ?? 0) : (store?.pets?.today ?? 0);

  const flashMood = useCallback((kind, ms = 2000) => {
    setMood(kind);
    if (moodTimer.current) clearTimeout(moodTimer.current);
    moodTimer.current = setTimeout(() => setMood('neutral'), ms);
  }, []);

  const pushBubble = useCallback((text, rapid = false) => {
    bubbleSeq.current += 1;
    const id = bubbleSeq.current;
    setBubbles((prev) => [...prev.slice(rapid ? -4 : -2), { id, text, rapid }]);
    setTimeout(() => setBubbles((prev) => prev.filter((b) => b.id !== id)), rapid ? 1100 : 2200);
  }, []);

  useEffect(() => {
    let alive = true;
    Promise.all([api.load(), api.display()])
      .then(([data, position]) => {
        if (!alive) return;
        setStore(data);
        setPresentation((current) => current ?? position);
      })
      .catch(() => {
        if (!alive) return;
        const view = { width: window.innerWidth, height: window.innerHeight, scale: 1 };
        setStore({ version: 3, settings: DEFAULT_SETTINGS, pets: { total: 0, day: dayKey(), today: 0 }, window: null });
        setPresentation((current) => current ?? { x: view.width - 196, y: view.height - 92, view });
      });
    const off = api.onStore((next) => { if (next) setStore(next); });
    const offCap = api.onCap((payload) => {
      if (payload?.view) setPresentation(payload);
    });
    return () => { alive = false; off(); offCap(); };
  }, []);

  // 命中:猫/菜单/拖动时才接管鼠标
  useEffect(() => {
    const send = () => {
      const toRect = (r) => (r ? { left: r.left, top: r.top, width: r.width, height: r.height } : null);
      const capRect = capRef.current?.getBoundingClientRect();
      api.hot({ surface: 'cat', cap: toRect(capRect), menu: null });
    };
    send();
    window.addEventListener('resize', send);
    return () => window.removeEventListener('resize', send);
  }, [presentation, bubbles.length]);

  const beginDrag = (e) => {
    if (e.button !== 0 || pointerId.current !== null) return;
    pointerId.current = e.pointerId;
    pointerStart.current = { x: e.screenX, y: e.screenY };
    e.preventDefault();
    api.dragStart({ width: e.currentTarget.offsetWidth, x: e.clientX, y: e.clientY });
    try { e.currentTarget.setPointerCapture?.(e.pointerId); } catch { /* 原生鼠标松开也会结束拖动 */ }
  };

  const trackDrag = (e) => {
    const start = pointerStart.current;
    if (!start || pointerId.current !== e.pointerId ||
      Math.hypot(e.screenX - start.x, e.screenY - start.y) <= 3) return;
    pointerStart.current = null;
    api.dragMotion();
  };

  const finishDrag = async (e) => {
    if (pointerId.current !== e.pointerId) return;
    if (e.type === 'lostpointercapture' && api.nativePointerRelease) return;
    if (e.type === 'pointerup') trackDrag(e);
    pointerId.current = null;
    pointerStart.current = null;
    const clicked = await api.dragEnd();
    if (clicked && e.type === 'pointerup') api.openAi();
  };
  useEffect(() => api.onCatDragFinished(() => {
    pointerId.current = null;
    pointerStart.current = null;
  }), []);

  const onFileDragEnter = (e) => {
    if (!Array.from(e.dataTransfer?.types || []).includes('Files')) return;
    e.preventDefault();
    if (!settings.aiOnFileDrag || fileDragOpen.current) return;
    fileDragOpen.current = true;
    pushBubble('松开纳入本机管理，原件留在原处', true);
  };
  const onFileDragOver = (e) => {
    if (!Array.from(e.dataTransfer?.types || []).includes('Files')) return;
    e.preventDefault();
    if (!settings.aiOnFileDrag) return;
    e.dataTransfer.dropEffect = 'copy';
  };
  const onFileDragLeave = () => { fileDragOpen.current = false; };
  const onFileDrop = (e) => {
    fileDragOpen.current = false;
    if (!Array.from(e.dataTransfer?.types || []).includes('Files')) return;
    e.preventDefault();
    // preload 将系统拖放交给主进程，主进程核对窗口和拖放开关。
  };

  const pet = useCallback(() => {
    api.pet();
  }, []);

  useEffect(() => api.onPet((pets) => {
    const shown = settings.petMode === 'total' ? pets.total : pets.today;
    const now = Date.now();
    lastAct.current = now;
    petTimes.current = [...petTimes.current.filter((t) => now - t < 2500), now];
    const streak = petTimes.current.length;
    flashMood(streak >= 10 ? 'angry' : streak >= 4 ? 'tsundere' : 'happy', 2000);
    pushBubble(makePurr(shown));
    setPetted(true);
    setTimeout(() => setPetted(false), 700);
  }), [settings.petMode, flashMood, pushBubble]);

  useEffect(() => {
    const every = CHEER_EVERY[settings.cheerRate] ?? CHEER_EVERY.mid;
    const cooldown = { high: 4500, mid: 7500, low: 12000 }[settings.cheerRate] ?? 7500;
    let count = 0;
    const off = api.onActivity?.(() => {
      const now = Date.now();
      lastAct.current = now;
      const recent = [...pulseTimes.current.filter((t) => now - t < 3000), now];
      pulseTimes.current = recent;
      const level = recent.length >= 4 ? 'blazing' : recent.length >= 3 ? 'fast' : 'typing';
      const previous = speedLevel.current;
      speedLevel.current = level;
      if (level === 'blazing') flashMood('caring', 1800);
      else if (level === 'fast') flashMood('excited', 1200);
      const rising = (level === 'fast' && previous !== 'fast' && previous !== 'blazing')
        || (level === 'blazing' && previous !== 'blazing');
      if (rising && now - speedAt.current > cooldown) {
        speedAt.current = now;
        pushBubble(one(level === 'blazing' ? SPEED_FAST : SPEED_UP), true);
      } else if (level === 'typing' && (previous === 'fast' || previous === 'blazing')
        && now - speedAt.current > cooldown) {
        speedAt.current = now;
        pushBubble(one(SPEED_DOWN), true);
      }
      count += 1;
      if (count % every === 0) pushBubble(makeCheer(), true);
    });
    const timer = setInterval(() => {
      const idle = (Date.now() - lastAct.current) / 60000;
      if (idle > 1.5) setMood('sad');
      else if (idle > 0.4) setMood('bored');
      else setMood((m) => (m === 'sad' || m === 'bored' ? 'neutral' : m));
    }, 12000);
    return () => { if (off) off(); clearInterval(timer); };
  }, [flashMood, pushBubble, settings.cheerRate]);

  useEffect(() => {
    const off = api.onNotice?.((text) => {
      if (!text) return;
      lastAct.current = Date.now();
      flashMood('caring', 2400);
      pushBubble(String(text));
    });
    return off;
  }, [flashMood, pushBubble]);

  useEffect(() => {
    window.__cairnShot = { pet, theme: (t) => api.patchSettings({ catTheme: t }) };
    return () => { delete window.__cairnShot; };
  }, [pet]);

  if (!store || !presentation?.view) return null;

  const { x, y, view, moving, split } = presentation;
  const below = y < 120;

  return (
    <div className={`crn-layer cat-${settings.catTheme}`} style={{ overflow: 'hidden' }}>
      <div
        ref={capRef}
        className={`crn-cap mood-${mood}${moving ? ' drag' : ''}${split ? ' split' : ''}${petted ? ' petted' : ''}`}
        role="button"
        tabIndex={-1}
        title="拖动移动 · 单击管理文件 · 右键菜单"
        onPointerDown={beginDrag}
        onPointerMove={trackDrag}
        onPointerUp={finishDrag}
        onPointerCancel={finishDrag}
        onLostPointerCapture={finishDrag}
        onDragEnter={onFileDragEnter}
        onDragOver={onFileDragOver}
        onDragLeave={onFileDragLeave}
        onDrop={onFileDrop}
        style={{ left: x, top: y, width: 'max-content', scale: view.scale, transformOrigin: 'top left' }}
        onContextMenu={(e) => { e.preventDefault(); api.catMenu({ x: e.clientX, y: e.clientY }); }}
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
        <span className="eyes" style={{ display: 'flex', flexDirection: 'row', gap: '7px', alignItems: 'center', flex: 'none' }}>
          <i />
          <i />
        </span>
        <b>MIMICAT</b>
        <button
          className="pet"
          type="button"
          title="撸一下"
          onPointerDown={(e) => e.stopPropagation()}
          onPointerUp={(e) => e.stopPropagation()}
          onClick={(e) => { e.stopPropagation(); pet(); }}
        >
          ♥ {petCount}
        </button>
        <span className="crn-mood" aria-hidden="true">{MOOD_GLYPH[mood] ?? ''}</span>

        {bubbles.length ? (
          <div className={`crn-bubbles${below ? ' below' : ''}`}>
            {bubbles.map((b) => (
              <span key={b.id} className={`crn-bubble${b.rapid ? ' rapid' : ''}`}>{b.text}</span>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}
