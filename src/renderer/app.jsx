/**
 * MIMICAT 桌面版 —— 只留猫猫。
 *
 * 一颗浮在桌面上的胶囊:拖动换位置,点它撸一下,右键是设置菜单。
 * 会按你打字的节奏冒打气气泡,会因为你久不理它而无聊、难过。
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { Box, SettingsModal } from './panel.jsx';
import { Widget, WIDGET_META } from './widgets.jsx';
import {
  getDrag, subscribeDesktopFocus, subscribeDrag,
} from '@liuman/react-desktop';

const api = window.cairn;
const SURFACE = new URLSearchParams(window.location.search).get('surface') === 'desk' ? 'desk' : 'cat';
const DISPLAY_ID = new URLSearchParams(window.location.search).get('display') || '';

const CAP_W = 160;
const CAP_H = 40;

const DEFAULT_SETTINGS = {
  catTheme: 'orange', cheerRate: 'mid', petMode: 'today', mediaWatch: false,
  boxIconSize: 'lg', boxSortKey: 'name', boxW: 420, boxH: 320, boxThumbs: true,
};

const dayKey = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const clampToView = (p, view) => ({
  x: Math.max(view.x + 8, Math.min(Number(p.x), view.x + view.width - CAP_W - 8)),
  y: Math.max(view.y + 8, Math.min(Number(p.y), view.y + view.height - CAP_H - 8)),
});

const defaultCapIn = (view) => ({
  x: view.x + view.width - CAP_W - 18,
  y: view.y + Math.round(view.height / 2 - CAP_H / 2),
});

/* ------------------------------------------------------------------ 猫 */

const PURR = {
  lead: ['喵', '呼噜', '咪', '咕噜', '唔', '喵呜', '呼', '嗷呜'],
  act: ['蹭蹭你', '贴贴你', '窝你手里', '翻个身', '伸个懒腰', '抖抖耳朵',
    '踩踩奶', '打个滚', '眯起眼', '甩甩尾巴', '舔舔爪子', '钻你怀里'],
  feel: ['好舒服', '好暖和', '脑袋空空的', '什么都不想想', '就这一下下',
    '别停', '再来一下', '你手好暖', '有点困了', '很开心', '被摸到了', '今天也辛苦啦'],
  tail: ['~', '…', '♡', '喵', '。', '!'],
  more: ['再摸一下就好', '我在这儿', '不急', '你先歇会儿', '马上就好',
    '慢慢来', '陪你一会儿', '都放一放', '没事的', '会好的'],
  kao: ['(´ω｀)', '(=^･ω･^=)', '(๑´ω`๑)', '(´-ω-`)', '(=①ω①=)', '(=ↀωↀ=)'],
};

const MOOD_GLYPH = {
  happy: '😊', tsundere: '🙄', angry: '💢', excited: '🤩', caring: '🥺', bored: '🥱', sad: '😔',
};

const MILESTONES = { 10: '十下啦', 25: '你已经摸了 25 下', 50: '五十下…停不下来', 100: '一百下…你手不酸吗' };

let lastPurr = '';

function makePurr(count) {
  if (MILESTONES[count]) return MILESTONES[count];
  const one = (list) => list[Math.floor(Math.random() * list.length)];
  let text = '';
  for (let i = 0; i < 6; i += 1) {
    const parts = [one(PURR.lead), Math.random() < 0.5 ? '~' : ' ', one(PURR.act),
      Math.random() < 0.55 ? ',' : ' ', one(PURR.feel), one(PURR.tail)];
    if (Math.random() < 0.5) parts.push(' ', one(PURR.more));
    if (Math.random() < 0.35) parts.push(' ', one(PURR.kao));
    text = parts.join('');
    if (text !== lastPurr) break;
  }
  lastPurr = text;
  return text;
}

const CHEER = [
  '这一行写得漂亮', '思路很顺', '手别停', '节奏正好', '越来越快了',
  '慢慢来也没关系', '想清楚再写', '不急', '这里可以再想想', '差一点就通了',
  '你已经写了很久了', '要不要喝口水', '肩放松一点', '眼睛歇一下', '别绷着',
  '这段逻辑很干净', '看得出来在状态里', '就快到了', '收个尾吧', '可以提交了',
  '这个命名不错', '注释也写上了', '稳得像老手', '比刚才顺多了', '手上在发光',
  '别怕重写', '删掉也是进度', '错一次长一分', '卡住很正常', '先跑通再说',
  '慢一点不会更糟', '今天已经很有收获了', '剩下的明天也行', '我在这儿看着', '陪你写完这一屏',
  '这速度有点上头', '打字机成精了', '跟不上你的思路', '手速惊人', '屏幕都要烧了',
  '一行接一行', '在飞', '状态来了', '保持这个劲头', '再来一段',
  '有点帅', '这一段值钱', '想得比打得快', '写完了记得伸个懒腰',
];

const CHEER_EVERY = { high: 4, mid: 10, low: 24 };

const makeCheer = () => CHEER[Math.floor(Math.random() * CHEER.length)];

/* ------------------------------------------------------------------ 应用 */

function App() {
  const [store, setStore] = useState(null);
  const [cap, setCap] = useState(null);
  const [view, setView] = useState(null);
  const [mood, setMood] = useState('neutral');
  const [petted, setPetted] = useState(false);
  const [bubbles, setBubbles] = useState([]);
  const [moving, setMoving] = useState(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [info, setInfo] = useState(null);
  const [autoStart, setAutoStart] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [boxes, setBoxes] = useState([]);
  const [widgets, setWidgets] = useState([]);
  const [widgetTyping, setWidgetTyping] = useState(false);
  const [media, setMedia] = useState(null);
  const [filesByBox, setFilesByBox] = useState({});
  const [deskFocus, setDeskFocus] = useState('');
  const [deskDragging, setDeskDragging] = useState(false);

  const capRef = useRef(null);
  const menuRef = useRef(null);
  const skipSave = useRef(false);
  const moodTimer = useRef(null);
  const bubbleSeq = useRef(0);
  const petTimes = useRef([]);
  const pulseTimes = useRef([]);
  const lastAct = useRef(Date.now());
  const cmdRef = useRef(null);

  const settings = store?.settings ?? DEFAULT_SETTINGS;

  /* ---------------- 载入 / 落盘 ---------------- */

  useEffect(() => {
    let alive = true;
    Promise.all([api.load(), api.info().catch(() => null), api.display()])
      .then(([data, meta, area]) => {
        if (!alive) return;
        const saved = data.window?.cap;
        setStore(data);
        setInfo(meta);
        setAutoStart(Boolean(meta?.autoStart));
        setView(area);
        setCap(saved ? clampToView(saved, area) : defaultCapIn(area));
        setBoxes(Array.isArray(data.boxes) ? data.boxes : []);
        setWidgets(Array.isArray(data.widgets) ? data.widgets : []);
      })
      .catch(() => {
        if (!alive) return;
        const area = { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight };
        setStore({ version: 3, settings: DEFAULT_SETTINGS, pets: { total: 0, day: dayKey(), today: 0 }, window: null });
        setView(area);
        setCap(defaultCapIn(area));
      });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (!store || !cap) return undefined;
    if (skipSave.current) {
      skipSave.current = false;
      return undefined;
    }
    const timer = setTimeout(() => {
      api.save({ ...store, window: { cap }, boxes, widgets });
    }, 500);
    return () => clearTimeout(timer);
  }, [store, cap, boxes, widgets]);

  /* 另一个窗口(猫层/桌面层)改了状态:同步过来,不要再存一遍 */
  useEffect(() => api.onStore((next) => {
    if (!next) return;
    skipSave.current = true;
    setStore(next);
    setBoxes(Array.isArray(next.boxes) ? next.boxes : []);
    setWidgets(Array.isArray(next.widgets) ? next.widgets : []);
    setCap((c) => (c ? clampToView(next.window?.cap || c, view) : c));
  }), [view]);

  useEffect(() => {
    if (!store) return;
    api.settings(store.settings);
  }, [store?.settings]);

  /* ---------------- 命中 / 拖拽 ---------------- */

  useEffect(() => {
    const send = () => {
      const toRect = (r) => (r ? { left: r.left, top: r.top, width: r.width, height: r.height } : null);
      if (SURFACE === 'desk') {
        const boxRects = [...document.querySelectorAll('.box, .wg')].map((el) => el.getBoundingClientRect());
        api.hot({ surface: 'desk', displayId: DISPLAY_ID, boxes: boxRects.map(toRect), force: Boolean(deskDragging) });
        return;
      }
      const capRect = capRef.current?.getBoundingClientRect();
      const menuRect = menuRef.current?.getBoundingClientRect() ?? null;
      api.hot({
        surface: 'cat',
        cap: toRect(capRect),
        menu: toRect(menuRect),
        force: Boolean(menuOpen || settingsOpen),
      });
    };
    send();
    window.addEventListener('resize', send);
    return () => window.removeEventListener('resize', send);
  }, [cap, view, menuOpen, boxes, widgets, settingsOpen, deskDragging]);

  /* 拖动由主进程驱动(它能读全局光标、跨屏搬窗口),这里只负责开始和结束。 */
  const beginDrag = (e) => {
    if (e.button !== 0) return;
    api.debugNote?.('begin-drag');
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setMoving(true);
    setMenuOpen(false);
    api.dragStart({ cap });
  };

  const finishDrag = (e) => {
    api.debugNote?.('finish-drag');
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    setMoving(false);
    api.dragEnd();
  };

  /* 主进程在拖动时推屏幕坐标;换屏时一并给新的显示器区域。 */
  useEffect(() => api.onCap((payload) => {
    if (!payload || !payload.view) return;
    setView(payload.view);
    setCap(clampToView(payload, payload.view));
    setBoxes((prev) => prev.map((b) => ({
      ...b,
      x: Math.max(8, Math.min(b.x, payload.view.width - b.w - 8)),
      y: Math.max(8, Math.min(b.y, payload.view.height - b.h - 8)),
    })));
  }), []);

  useEffect(() => api.onView((area) => {
    if (!area) return;
    setView(area);
    setCap((c) => (c ? clampToView(c, area) : defaultCapIn(area)));
    setBoxes((prev) => prev.map((b) => ({
      ...b,
      x: Math.max(8, Math.min(b.x, area.width - b.w - 8)),
      y: Math.max(8, Math.min(b.y, area.height - b.h - 8)),
    })));
  }), []);

  /* ---------------- 猫的行为 ---------------- */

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

  const pet = useCallback(() => {
    if (!store) return;
    setMenuOpen(false);
    const today = dayKey();
    const base = store.pets.day === today ? store.pets : { total: store.pets.total, day: today, today: 0 };
    const next = { total: base.total + 1, day: today, today: base.today + 1 };
    setStore((prev) => (prev ? { ...prev, pets: next } : prev));

    const shown = settings.petMode === 'total' ? next.total : next.today;
    const now = Date.now();
    lastAct.current = now;
    petTimes.current = [...petTimes.current.filter((t) => now - t < 2500), now];
    const streak = petTimes.current.length;
    flashMood(streak >= 10 ? 'angry' : streak >= 4 ? 'tsundere' : 'happy', 2000);
    pushBubble(makePurr(shown));
    setPetted(true);
    setTimeout(() => setPetted(false), 700);
  }, [store, settings.petMode, flashMood, pushBubble]);

  const saveSettings = useCallback((patch) => {
    setStore((prev) => (prev ? { ...prev, settings: { ...prev.settings, ...patch } } : prev));
  }, []);

  /* 系统的输入脉冲(主进程按空闲秒数采样,不是键盘钩子) */
  useEffect(() => {
    if (!store) return undefined;
    const every = CHEER_EVERY[settings.cheerRate] ?? CHEER_EVERY.mid;
    let count = 0;
    return api.onActivity(() => {
      const now = Date.now();
      lastAct.current = now;
      const recent = [...pulseTimes.current.filter((t) => now - t < 3000), now];
      pulseTimes.current = recent;
      if (recent.length >= 5) flashMood('caring', 1800);
      else if (recent.length >= 3) flashMood('excited', 1200);
      count += 1;
      if (count % every === 0) pushBubble(makeCheer(), true);
    });
  }, [store, settings.cheerRate, flashMood, pushBubble]);

  /* 久不互动:先是无聊,再是难过 */
  useEffect(() => {
    const timer = setInterval(() => {
      const idle = (Date.now() - lastAct.current) / 60000;
      if (idle > 1.5) setMood('sad');
      else if (idle > 0.4) setMood('bored');
      else setMood((m) => (m === 'sad' || m === 'bored' ? 'neutral' : m));
    }, 12000);
    return () => clearInterval(timer);
  }, []);

  /* 提醒(随面板一起移除) */

  /* Windows 上窗口平时不可聚焦;点中收纳格/便签时临时允许键盘 */
  useEffect(() => {
    api.typing(Boolean(deskFocus) || widgetTyping);
  }, [deskFocus, widgetTyping]);

  /* 打气计数按本地 00:00 归零 */
  useEffect(() => {
    const check = () => {
      setStore((prev) => {
        if (!prev || prev.pets.day === dayKey()) return prev;
        return { ...prev, pets: { total: prev.pets.total, day: dayKey(), today: 0 } };
      });
    };
    const timer = setInterval(check, 60000);
    return () => clearInterval(timer);
  }, []);

  const openSettings = useCallback(() => {
    setMenuOpen(false);
    setSettingsOpen(true);
  }, []);

  const resetPets = useCallback(() => {
    setStore((prev) => (prev ? { ...prev, pets: { ...prev.pets, day: dayKey(), today: 0 } } : prev));
  }, []);

  const addBox = useCallback(async () => {
    const id = `b${Date.now().toString(36)}${Math.random().toString(16).slice(2, 6)}`;
    try { await api.boxCreate(id); } catch { /* 忽略 */ }
    setMenuOpen(false);
    setBoxes((prev) => {
      const w = Number(settings.boxW) || 420;
      const h = Number(settings.boxH) || 320;
      const vx = view?.x || 0;
      const vy = view?.y || 0;
      const gap = 16;
      const overlaps = (x, y) => [...prev, ...widgets].some((b) => (
        x + vx < b.x + b.w + gap && x + vx + w + gap > b.x
        && y + vy < b.y + b.h + gap && y + vy + h + gap > b.y
      ));
      let spot = { x: 40, y: 90 };
      let found = false;
      for (let y = 90; y < view.height - h - 20 && !found; y += 20) {
        for (let x = 40; x < view.width - w - 40; x += 20) {
          if (!overlaps(x, y)) { spot = { x, y }; found = true; break; }
        }
      }
      return [...prev, {
        id,
        name: `收纳格 ${prev.length + 1}`,
        x: spot.x + (view?.x || 0),
        y: spot.y + (view?.y || 0),
        w,
        h,
        locked: false,
        collapsed: false,
        iconSize: settings.boxIconSize || 'lg',
        sortKey: settings.boxSortKey || 'name',
        positions: {},
      }];
    });
  }, [view, settings.boxW, settings.boxH, settings.boxIconSize, settings.boxSortKey, widgets]);

  const removeBox = useCallback((id) => {
    setBoxes((prev) => prev.filter((b) => b.id !== id));
  }, []);

  const addWidget = useCallback((type) => {
    const meta = WIDGET_META[type] || WIDGET_META.calendar;
    const id = `w${Date.now().toString(36)}${Math.random().toString(16).slice(2, 6)}`;
    setMenuOpen(false);
    setWidgets((prev) => {
      const w = meta.w;
      const h = meta.h;
      const vx = view?.x || 0;
      const vy = view?.y || 0;
      const gap = 16;
      const taken = [
        ...boxes.map((b) => ({ x: b.x, y: b.y, w: b.w, h: b.h })),
        ...prev.map((x) => ({ x: x.x, y: x.y, w: x.w, h: x.h })),
      ];
      const overlaps = (x, y) => taken.some((b) => (
        x + vx < b.x + b.w + gap && x + vx + w + gap > b.x
        && y + vy < b.y + b.h + gap && y + vy + h + gap > b.y
      ));
      let spot = { x: 40, y: 90 };
      let found = false;
      for (let y = 90; y < view.height - h - 20 && !found; y += 20) {
        for (let x = 40; x < view.width - w - 40; x += 20) {
          if (!overlaps(x, y)) { spot = { x, y }; found = true; break; }
        }
      }
      return [...prev, {
        id,
        type,
        name: meta.name,
        x: spot.x + (view?.x || 0),
        y: spot.y + (view?.y || 0),
        w,
        h,
        locked: false,
        collapsed: false,
        data: {},
      }];
    });
  }, [view, boxes]);

  const patchWidget = useCallback((id, patch) => {
    setWidgets((prev) => prev.map((w) => (w.id === id ? { ...w, ...patch } : w)));
  }, []);

  const removeWidget = useCallback((id) => {
    setWidgets((prev) => prev.filter((w) => w.id !== id));
  }, []);

  /* ---------------- 收纳格:文件列表 + 桌面交互总线 ---------------- */

  const reloadBox = useCallback(async (id) => {
    try {
      const list = await api.boxFiles(id);
      setFilesByBox((prev) => ({ ...prev, [id]: list }));
    } catch { /* 忽略 */ }
  }, []);

  useEffect(() => {
    boxes.forEach((b) => {
      if (!filesByBox[b.id]) reloadBox(b.id);
    });
  }, [boxes, filesByBox, reloadBox]);

  const patchBox = useCallback((id, patch) => {
    setBoxes((prev) => prev.map((b) => (b.id === id ? { ...b, ...patch } : b)));
  }, []);

  const applyBoxDefaults = useCallback(() => {
    setBoxes((prev) => prev.map((b) => ({
      ...b,
      iconSize: settings.boxIconSize || 'xl',
      sortKey: settings.boxSortKey || 'name',
    })));
  }, [settings.boxIconSize, settings.boxSortKey]);

  /* 桌面组件在拖动/聚焦时广播;拖动期间整块浮层接管鼠标,避免半路穿透 */
  useEffect(() => subscribeDrag((payload) => setDeskDragging(Boolean(payload))), []);
  useEffect(() => subscribeDesktopFocus((id) => setDeskFocus(id || '')), []);
  useEffect(() => api.onMedia((next) => setMedia(next || null)), []);

  /* 跨格拖动:松手时看指针落在哪个 .box 上,把文件移进那个格子的文件夹 */
  useEffect(() => {
    const onUp = (e) => {
      const payload = getDrag();
      if (!payload) return;
      const sourceId = String(payload.source || '').replace(/^box:/, '');
      if (!sourceId) return;
      const el = document.elementsFromPoint(e.clientX, e.clientY)
        .map((node) => node.closest?.('.box'))
        .find(Boolean);
      const targetId = el?.getAttribute('data-box-id') || '';
      if (targetId && targetId !== sourceId) {
        Promise.all(payload.items.map((item) => api.boxMove(sourceId, targetId, item.id)))
          .then(() => {
            reloadBox(sourceId);
            reloadBox(targetId);
          });
        return;
      }
      if (targetId === sourceId) return;
      // 拖到所有格子外面、且不在猫/面板/菜单上 = 放回桌面
      const overUI = document.elementsFromPoint(e.clientX, e.clientY)
        .some((node) => node.closest?.('.pl, .crn-cap, .crn-menu, .pl-menu, .crn-modal-scrim'));
      if (overUI) return;
      Promise.all(payload.items.map((item) => api.boxRestore(sourceId, item.id)))
        .then(() => reloadBox(sourceId));
    };
    window.addEventListener('pointerup', onUp);
    return () => window.removeEventListener('pointerup', onUp);
  }, [reloadBox]);

  useEffect(() => {
    document.documentElement.dataset.shell = settings.catTheme === 'calico' ? 'light' : 'dark';
  }, [settings.catTheme]);

  /* 菜单 / 托盘发来的命令 */
  useEffect(() => {
    cmdRef.current = (cmd) => {
      if (cmd === 'pet') pet();
      else if (cmd === 'resetToday') {
        resetPets();
      } else if (cmd === 'menu') {
        setMenuOpen((v) => !v);
      } else if (cmd === 'menu-close') {
        setMenuOpen(false);
      } else if (cmd === 'new-box') {
        addBox();
      } else if (cmd === 'new-calendar') {
        addWidget('calendar');
      } else if (cmd === 'new-note') {
        addWidget('note');
      } else if (cmd === 'new-music') {
        addWidget('music');
      } else if (cmd === 'settings') {
        openSettings();
      } else if (cmd.startsWith('cat:')) saveSettings({ catTheme: cmd.slice(4) });
      else if (cmd.startsWith('cheer:')) saveSettings({ cheerRate: cmd.slice(6) });
      else if (cmd.startsWith('petmode:')) saveSettings({ petMode: cmd.slice(8) });
    };
  });

  useEffect(() => api.onCmd((cmd) => cmdRef.current?.(cmd)), []);

  /* 任何菜单打开时,点外面都关掉(主进程此时会接管整屏鼠标) */
  useEffect(() => {
    if (!menuOpen) return undefined;
    const onDown = (e) => {
      if (menuRef.current?.contains(e.target)) return;
      if (capRef.current?.contains(e.target)) return;
      setMenuOpen(false);
    };
    window.addEventListener('mousedown', onDown, true);
    return () => window.removeEventListener('mousedown', onDown, true);
  }, [menuOpen]);

  /* 第一次打开:告诉你怎么玩 */
  useEffect(() => {
    if (!store || store.pets.total > 0) return undefined;
    const timer = setTimeout(() => pushBubble('点我撸一下 · 右键菜单'), 1200);
    return () => clearTimeout(timer);
  }, [store, pushBubble]);

  /* 截图模式入口 */
  useEffect(() => {
    if (!new URLSearchParams(window.location.search).has('shot')) return undefined;
    window.__cairnShot = {
      pet: () => pet(),
      theme: (name) => saveSettings({ catTheme: name === 'calico' ? 'calico' : 'orange' }),
      menu: () => setMenuOpen(true),
      settings: () => setSettingsOpen(true),
    };
    return () => { delete window.__cairnShot; };
  }, [pet, saveSettings]);

  const toggleAutoStart = async () => {
    const next = await api.setAutostart(!autoStart);
    setAutoStart(Boolean(next));
  };

  const toggleDesktopMenu = async () => {
    const next = settings.desktopMenu === false;
    saveSettings({ desktopMenu: next });
    try { await api.setDesktopMenu(next); } catch { /* 忽略 */ }
  };

  const toggleMediaWatch = async () => {
    const next = settings.mediaWatch !== true;
    saveSettings({ mediaWatch: next });
    try { await api.setMediaWatch(next); } catch { /* 忽略 */ }
  };

  /* 测试模式:把胶囊的屏幕位置报给主进程 */
  useEffect(() => {
    if (!new URLSearchParams(window.location.search).has('test')) return undefined;
    api.debugNote?.(`menu:${menuOpen}`);
    const onDown = (e) => api.debugNote?.(`down:${e.button}:client=${Math.round(e.clientX)},${Math.round(e.clientY)} screen=${Math.round(e.screenX)},${Math.round(e.screenY)} win=${window.screenX},${window.screenY} inner=${window.innerWidth}x${window.innerHeight}`);
    window.addEventListener('mousedown', onDown, true);
    const timer = setInterval(() => {
      const rect = capRef.current?.getBoundingClientRect();
      api.debugRect({ cap: rect ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height } : null });
    }, 700);
    return () => {
      window.removeEventListener('mousedown', onDown, true);
      clearInterval(timer);
    };
  }, [menuOpen]);

  /* ---------------- 渲染 ---------------- */

  if (!store || !cap || !view) return null;

  if (SURFACE === 'desk') {
    const inView = (o) => {
      const cx = o.x + o.w / 2;
      const cy = o.y + o.h / 2;
      return cx >= view.x && cx <= view.x + view.width
        && cy >= view.y && cy <= view.y + view.height;
    };
    return (
      <div className={`crn-layer desk-layer cat-${settings.catTheme}`}>
        {boxes.filter(inView).map((b) => (
          <Box
            key={b.id}
            box={b}
            view={view}
            files={filesByBox[b.id] || []}
            showThumbs={settings.boxThumbs !== false}
            onChange={(p) => patchBox(b.id, p)}
            onRemove={removeBox}
            onReload={reloadBox}
          />
        ))}
        {widgets.filter(inView).map((w) => (
          <Widget
            key={w.id}
            widget={w}
            view={view}
            media={media}
            onChange={(p) => patchWidget(w.id, p)}
            onRemove={removeWidget}
            onTyping={setWidgetTyping}
          />
        ))}
      </div>
    );
  }

  const petCount = settings.petMode === 'total' ? store.pets.total : store.pets.today;
  const local = { x: cap.x - view.x, y: cap.y - view.y };
  const align = local.x + CAP_W > view.width - 24 ? 'align-right'
    : (local.x < 24 ? 'align-left' : '');
  const below = local.y < 100;
  const menuSide = local.x + CAP_W / 2 > view.width / 2 ? '' : ' side-left';
  const menuBelow = local.y < 300;

  return (
    <div className={`crn-layer cat-${settings.catTheme}`}>
      <div
        ref={capRef}
        className={`crn-cap mood-${mood}${moving ? ' drag' : ''}${petted ? ' petted' : ''}${menuOpen ? ' menu-open' : ''}`}
        style={{ left: `${local.x}px`, top: `${local.y}px` }}
        role="button"
        tabIndex={-1}
        title="拖动移动 · 单击撸一下 · 右键菜单"
        onPointerDown={beginDrag}
        onPointerUp={finishDrag}
        onPointerCancel={finishDrag}
        onContextMenu={(e) => { e.preventDefault(); setMenuOpen((v) => !v); }}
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
          onClick={(e) => { e.stopPropagation(); pet(); }}
        >
          ♥ {petCount}
        </button>
        <span className="crn-mood" aria-hidden="true">{MOOD_GLYPH[mood] ?? ''}</span>

        {menuOpen ? (
          <div
            ref={menuRef}
            className={`crn-menu${menuSide}${menuBelow ? ' below' : ''}`}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); }}
          >
            <button className="crn-mi" type="button" onClick={() => pet()}>撸一下</button>
            <div className="crn-sep" />
            <button className="crn-mi" type="button" onClick={addBox}>新建收纳格</button>
            <div className="crn-sep" />
            <button className="crn-mi" type="button" onClick={() => addWidget('calendar')}>新建日历</button>
            <button className="crn-mi" type="button" onClick={() => addWidget('note')}>新建便签</button>
            <button className="crn-mi" type="button" onClick={() => addWidget('music')}>新建音乐</button>
            <button className="crn-mi" type="button" onClick={openSettings}>设置…</button>
            <div className="crn-sep" />
            <button className="crn-mi danger" type="button" onClick={() => api.quit()}>退出 MIMICAT</button>
            <button className="crn-x" type="button" title="关闭" onClick={() => setMenuOpen(false)}>×</button>
          </div>
        ) : null}

        {!menuOpen && bubbles.length ? (
          <div className={`crn-bubbles${align ? ` ${align}` : ''}${below ? ' below' : ''}`}>
            {bubbles.map((b) => (
              <span key={b.id} className={`crn-bubble${b.rapid ? ' rapid' : ''}`}>{b.text}</span>
            ))}
          </div>
        ) : null}
      </div>

      {settingsOpen ? (
        <SettingsModal
          settings={settings}
          info={info}
          autoStart={autoStart}
          total={store.pets.total}
          today={store.pets.today}
          version={info?.packaged ? `MIMICAT ${info.version}` : '开发模式'}
          onClose={() => setSettingsOpen(false)}
          onSetting={saveSettings}
          onToggleAutoStart={toggleAutoStart}
          onToggleDesktopMenu={toggleDesktopMenu}
          onToggleMediaWatch={toggleMediaWatch}
          onResetToday={resetPets}
          onQuit={() => api.quit()}
          onApplyBoxes={applyBoxDefaults}
        />
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------------ 崩溃兜底 */

class Boundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) { return { error }; }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="crn-layer">
        <div className="crn-crash">
          <b>猫猫出错</b>
          <p>{String(this.state.error?.message ?? this.state.error)}</p>
          <button type="button" onClick={() => this.setState({ error: null })}>重试</button>
        </div>
      </div>
    );
  }
}

/* ------------------------------------------------------------------ 挂载 */

createRoot(document.getElementById('root')).render(
  <Boundary><App /></Boundary>,
);
