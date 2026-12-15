/**
 * 磨砂面板:可拖动 / 缩放的面板,里面是可以按网格吸附的组件。
 *
 * 面板里没有"格子容器"这个概念;格子只是看不见的吸附单位(20px)。
 * 桌面上的"收纳格"是另一个东西,不在这里。
 */

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  CaretDown, CaretUp, DotsThree, FolderSimple, GridFour, ListBullets, LockSimple, LockSimpleOpen,
} from '@phosphor-icons/react';
import {
  Desktop, DESKTOP_MENU_KEYS, pickMenu, hasDesktopFocus,
} from '@liuman/react-desktop';
import { useSurfaceResize } from './surface-resize.js';
import { beginWindowDrag } from './surface-drag.js';
import { CREATE_ITEMS, createSurface, menuPoint } from './create-menu.js';
import { SYSTEM_ICON_ITEMS } from '../menu-items.js';
import { AiSettings, CommonFolders } from './ai-settings.jsx';

export const PANEL_MIN_W = 560;
export const PANEL_MIN_H = 420;

function DesktopWindowMenu({ open, point, items, onAction, onClose }) {
  const current = useRef(null);
  current.current = { items, onAction, onClose };
  useEffect(() => {
    if (!open) return;
    let pending = true;
    window.cairn.boxContentMenu(current.current.items, { x: point.x, y: point.y }).then((key) => {
      if (!pending) return;
      if (key) current.current.onAction(key);
      else current.current.onClose();
    }).catch(() => { if (pending) current.current.onClose(); });
    return () => { pending = false; };
  }, [open, point]);
  return null;
}

const TYPE_LABEL = { calendar: '日历', note: '便签', reminder: '提醒' };

const GRID = 20;
const WIDGET_SIZE = {
  calendar: { w: 280, h: 280 },
  note: { w: 260, h: 220 },
  reminder: { w: 300, h: 220 },
};
const WIDGET_MIN = { w: 160, h: 140 };

const snap = (v) => Math.round(v / GRID) * GRID;

const pad2 = (n) => String(n).padStart(2, '0');
const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
};

export function defaultPanelIn(view) {
  const w = Math.min(960, Math.max(PANEL_MIN_W, Math.round(view.width * 0.64)));
  const h = Math.min(680, Math.max(PANEL_MIN_H, Math.round(view.height * 0.64)));
  return {
    x: Math.round((view.width - w) / 2),
    y: Math.round((view.height - h) / 2),
    w,
    h,
  };
}

export function clampPanel(p, view) {
  const w = Math.max(PANEL_MIN_W, Math.min(p.w, view.width - 16));
  const h = Math.max(PANEL_MIN_H, Math.min(p.h, view.height - 16));
  return {
    w,
    h,
    x: Math.max(8, Math.min(p.x, view.width - w - 8)),
    y: Math.max(8, Math.min(p.y, view.height - h - 8)),
  };
}

export const makeCellId = () => `c${Date.now().toString(36)}${Math.random().toString(16).slice(2, 6)}`;

/** 在画布里按网格找一块没被占用的位置放新组件。 */
export function placeWidget(widgets, canvasW, type) {
  const { w, h } = WIDGET_SIZE[type] ?? WIDGET_SIZE.note;
  const pad = GRID;
  const overlaps = (a) => widgets.some((c) => (
    a.x < c.x + c.w && a.x + a.w > c.x && a.y < c.y + c.h && a.y + a.h > c.y
  ));
  for (let y = pad; y < 4000; y += GRID) {
    for (let x = pad; x + w <= canvasW - pad; x += GRID) {
      if (!overlaps({ x, y, w, h })) return { x, y, w, h };
    }
  }
  return { x: pad, y: pad + widgets.length * GRID, w, h };
}

/* ------------------------------------------------------------------ 小组件 */

export function CalendarWidget({ data, onChange }) {
  const now = new Date();
  const year = Number.isFinite(Number(data.year)) ? Number(data.year) : now.getFullYear();
  const month = Number.isFinite(Number(data.month)) ? Number(data.month) : now.getMonth();
  const selected = typeof data.selected === 'string' ? data.selected : null;

  const firstDay = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const pad = (n) => String(n).padStart(2, '0');
  const todayKey = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;

  const nav = (delta) => {
    let m = month + delta;
    let y = year;
    if (m < 0) { m = 11; y -= 1; }
    if (m > 11) { m = 0; y += 1; }
    onChange({ year: y, month: m, selected: null });
  };

  const days = [];
  for (let i = 0; i < firstDay; i += 1) days.push(null);
  for (let d = 1; d <= daysInMonth; d += 1) days.push(d);
  while (days.length % 7 !== 0) days.push(null);

  return (
    <div className="cal">
      <div className="cal-head">
        <button type="button" className="cal-nav" onClick={() => nav(-1)}>‹</button>
        <span className="cal-title">{year} 年 {month + 1} 月</span>
        <button type="button" className="cal-nav" onClick={() => nav(1)}>›</button>
      </div>
      <div className="cal-week">
        {['日', '一', '二', '三', '四', '五', '六'].map((d) => <span key={d}>{d}</span>)}
      </div>
      <div className="cal-grid">
        {days.map((d, i) => {
          if (!d) return <span key={`e${i}`} className="cal-day empty" />;
          const key = `${year}-${pad(month + 1)}-${pad(d)}`;
          const cls = ['cal-day'];
          if (key === todayKey) cls.push('today');
          if (key === selected) cls.push('sel');
          return (
            <button
              type="button"
              key={key}
              className={cls.join(' ')}
              onClick={() => onChange({ selected: key === selected ? null : key })}
            >
              {d}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function NoteWidget({ data, onChange }) {
  const ref = useRef(null);
  const ready = useRef(false);

  useEffect(() => {
    if (!ref.current || ready.current) return;
    ready.current = true;
    if (typeof data.html === 'string' && data.html) {
      ref.current.innerHTML = data.html;
    } else if (typeof data.text === 'string' && data.text) {
      const esc = data.text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      ref.current.innerHTML = `<div>${esc.replace(/\n/g, '</div><div>')}</div>`;
    } else {
      ref.current.innerHTML = '<div><br></div>';
    }
  }, []);

  const emit = () => { if (ref.current) onChange({ html: ref.current.innerHTML }); };

  const focusEnd = () => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    sel.removeAllRanges();
    sel.addRange(range);
  };

  const keep = (e) => e.preventDefault();

  const insertTodo = () => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !el.contains(sel.anchorNode)) focusEnd();
    document.execCommand('insertHTML', false, '<span class="nt-chk" contenteditable="false">☐</span>&nbsp;');
    emit();
  };

  const strike = () => {
    ref.current?.focus();
    document.execCommand('strikeThrough');
    emit();
  };

  const insertDate = () => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !el.contains(sel.anchorNode)) focusEnd();
    document.execCommand('insertText', false, todayStr());
    emit();
  };

  const toggleCheck = (e) => {
    const chk = e.target.closest?.('.nt-chk');
    if (!chk) return;
    e.preventDefault();
    const done = chk.textContent === '☑';
    chk.textContent = done ? '☐' : '☑';
    let line = chk.parentElement;
    while (line && line !== ref.current && !/^(DIV|P|LI)$/.test(line.tagName)) line = line.parentElement;
    if (line && line !== ref.current) line.classList.toggle('nt-done', !done);
    emit();
  };

  const pastePlain = (e) => {
    e.preventDefault();
    const text = e.clipboardData?.getData('text/plain') ?? '';
    document.execCommand('insertText', false, text);
    emit();
  };

  return (
    <div className="note">
      <div
        ref={ref}
        className="note-edit"
        contentEditable
        suppressContentEditableWarning
        onInput={emit}
        onClick={toggleCheck}
        onPaste={pastePlain}
      />
      <div className="note-bar">
        <button type="button" title="插入待办(可勾选)" onMouseDown={keep} onClick={insertTodo}>☑</button>
        <button type="button" title="给选中文字加删除线" onMouseDown={keep} onClick={strike}>S</button>
        <button type="button" title="插入今天日期" onMouseDown={keep} onClick={insertDate}>📅</button>
      </div>
    </div>
  );
}

export function ReminderWidget({ data, onChange }) {
  const items = Array.isArray(data.items) ? data.items : [];
  const patch = (id, p) => onChange({ items: items.map((i) => (i.id === id ? { ...i, ...p } : i)) });
  const add = () => onChange({
    items: [...items, {
      id: `r${Date.now().toString(36)}`, time: '09:00', text: '', on: true, last: '',
    }],
  });
  const remove = (id) => onChange({ items: items.filter((i) => i.id !== id) });

  return (
    <div className="rem">
      <div className="rem-list">
        {items.length ? items.map((it) => (
          <div className={`rem-row${it.on ? '' : ' off'}`} key={it.id}>
            <input
              className="rem-time"
              type="time"
              value={it.time || '09:00'}
              onChange={(e) => patch(it.id, { time: e.target.value })}
            />
            <input
              className="rem-text"
              type="text"
              value={it.text || ''}
              placeholder="提醒什么"
              onChange={(e) => patch(it.id, { text: e.target.value })}
            />
            <button className="rem-on" type="button" title={it.on ? '暂停' : '启用'} onClick={() => patch(it.id, { on: !it.on })}>
              {it.on ? '●' : '○'}
            </button>
            <button className="rem-del" type="button" title="删除" onClick={() => remove(it.id)}>×</button>
          </div>
        )) : <div className="rem-empty">还没有提醒</div>}
      </div>
      <button className="rem-add" type="button" onClick={add}>+ 添加提醒</button>
    </div>
  );
}

/* ------------------------------------------------------------------ 组件框 */

export function Cell({ cell, canvasW, onPatch, onRemove, onMenu, onInteract }) {
  const startDrag = (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const s = { x: e.clientX, y: e.clientY, left: cell.x, top: cell.y };
    onInteract(true);
    const move = (ev) => {
      const maxX = Math.max(0, snap(canvasW - cell.w));
      onPatch({
        x: Math.max(0, Math.min(snap(s.left + ev.clientX - s.x), maxX)),
        y: Math.max(0, snap(s.top + ev.clientY - s.y)),
      });
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      onInteract(false);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const startResize = (kind, e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const s = { x: e.clientX, y: e.clientY, x0: cell.x, y0: cell.y, w: cell.w, h: cell.h };
    const right = cell.x + cell.w;
    const bottom = cell.y + cell.h;
    onInteract(true);
    const move = (ev) => {
      const dx = ev.clientX - s.x;
      const dy = ev.clientY - s.y;
      let x = s.x0;
      let y = s.y0;
      let w = s.w;
      let h = s.h;
      if (kind.includes('e')) w = snap(s.w + dx);
      if (kind.includes('s')) h = snap(s.h + dy);
      if (kind.includes('w')) {
        x = Math.max(0, Math.min(snap(s.x0 + dx), right - WIDGET_MIN.w));
        w = right - x;
      }
      if (kind.includes('n')) {
        y = Math.max(0, Math.min(snap(s.y0 + dy), bottom - WIDGET_MIN.h));
        h = bottom - y;
      }
      w = Math.max(WIDGET_MIN.w, Math.min(w, canvasW - x));
      h = Math.max(WIDGET_MIN.h, h);
      onPatch({ x, y, w, h });
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      onInteract(false);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const setData = (patch) => onPatch({ data: { ...cell.data, ...patch } });

  return (
    <div
      className="cell"
      style={{ left: `${cell.x}px`, top: `${cell.y}px`, width: `${cell.w}px`, height: `${cell.h}px` }}
      onPointerDown={(e) => { e.stopPropagation(); startDrag(e); }}
      onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); onMenu(e); }}
      title="拖动边框移动"
    >
      <div className="cell-inner" onPointerDown={(e) => e.stopPropagation()}>
        {cell.type === 'note'
          ? <NoteWidget data={cell.data} onChange={setData} />
          : cell.type === 'reminder'
            ? <ReminderWidget data={cell.data} onChange={setData} />
            : <CalendarWidget data={cell.data} onChange={setData} />}
      </div>

      {['n', 's', 'w', 'e', 'nw', 'ne', 'sw', 'se'].map((kind) => (
        <div key={kind} className={`cell-grip ${kind}`} onPointerDown={(e) => startResize(kind, e)} title="拖动缩放(按网格吸附)" />
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ 面板 */

export function Panel(props) {
  const {
    panelRef, panel, cells, view, onPanelChange, onCellPatch, onCellRemove,
    onMenu, onCellMenu, onInteract,
  } = props;

  const startDrag = (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const s = { x: e.clientX, y: e.clientY, left: panel.x, top: panel.y };
    onInteract(true);
    const move = (ev) => {
      onPanelChange(clampPanel({ ...panel, x: s.left + ev.clientX - s.x, y: s.top + ev.clientY - s.y }, view));
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      onInteract(false);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const startResize = (kind, e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const s = { x: e.clientX, y: e.clientY, x0: panel.x, y0: panel.y, w: panel.w, h: panel.h };
    onInteract(true);
    const move = (ev) => {
      const dx = ev.clientX - s.x;
      const dy = ev.clientY - s.y;
      let w = s.w;
      let h = s.h;
      let x = s.x0;
      let y = s.y0;
      if (kind.includes('e')) w = s.w + dx;
      if (kind.includes('s')) h = s.h + dy;
      if (kind.includes('w')) { w = s.w - dx; x = s.x0 + dx; }
      if (kind.includes('n')) { h = s.h - dy; y = s.y0 + dy; }
      w = Math.max(PANEL_MIN_W, w);
      h = Math.max(PANEL_MIN_H, h);
      onPanelChange(clampPanel({ x, y, w, h }, view));
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      onInteract(false);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const canvasW = Math.max(320, panel.w - 24);
  const maxBottom = cells.reduce((m, c) => Math.max(m, c.y + c.h), 0);
  const canvasH = Math.max(panel.h - 16, maxBottom + 20);

  return (
    <div
      ref={panelRef}
      className="pl"
      style={{ left: `${panel.x}px`, top: `${panel.y}px`, width: `${panel.w}px`, height: `${panel.h}px` }}
      onContextMenu={(e) => { e.preventDefault(); onMenu(e); }}
    >
      <div className="pl-body">
        <div
          className="pl-canvas"
          style={{ height: `${canvasH}px` }}
          onPointerDown={(e) => { if (e.target === e.currentTarget) startDrag(e); }}
        >
          {cells.map((cell) => (
            <Cell
              key={cell.id}
              cell={cell}
              canvasW={canvasW}
              onPatch={(patch) => onCellPatch(cell.id, patch)}
              onRemove={() => onCellRemove(cell.id)}
              onMenu={(e) => onCellMenu(cell.id, e)}
              onInteract={onInteract}
            />
          ))}
          {!cells.length ? <div className="pl-hint">右键 → 新建组件</div> : null}
        </div>
      </div>

      {['n', 's', 'w', 'e', 'nw', 'ne', 'sw', 'se'].map((kind) => (
        <div key={kind} className={`pl-grip ${kind}`} onPointerDown={(e) => startResize(kind, e)} />
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ 桌面收纳格 */

// 1:1 移植 DeskBox 的 FileWidgetIconLayout.Calculate(见 DeskBox 源码
// src/DeskBox/Services/FileWidgetIconLayout.cs),默认密度参数取
// SettingsService: TextSize 11.5, H 0.40, V 0.60, NameWidth 0.36, Lines 2。
const BOX_ICON = { sm: 64, md: 72, lg: 72, xl: 96 };
const DBX_TEXT = 11.5;
const DBX_H = 0.40;
const DBX_V = 0.60;
const DBX_NAME = 0.36;
const DBX_LINES = 2;
const lerp = (a, b, t) => a + (b - a) * t;

export function boxLayout(iconKey) {
  const icon = BOX_ICON[iconKey] || Math.max(24, Math.min(128, Number(iconKey) || BOX_ICON.lg));
  const labelW = Math.max(icon, lerp(icon, DBX_TEXT * 10.5, DBX_NAME));
  const tileW = Math.max(icon + lerp(6, 28, DBX_H), labelW + lerp(4, 16, DBX_H));
  const spacing = lerp(1, 7, DBX_V);
  const labelH = Math.ceil(DBX_TEXT * 1.4) * DBX_LINES;
  const tileH = Math.max(
    icon + lerp(24, 70, DBX_V),
    lerp(1, 6, DBX_V) * 2 + icon + spacing + labelH + 2,
  );
  const cellW = Math.ceil(tileW + lerp(0, 2, DBX_H) * 2);
  const cellH = Math.ceil(tileH + lerp(0, 2, DBX_V) * 2);
  return {
    icon,
    labelW,
    spacing,
    text: DBX_TEXT,
    lines: DBX_LINES,
    cell: { w: cellW, h: cellH },
    padX: lerp(1, 5, DBX_H),
    padY: lerp(1, 6, DBX_V),
    gapX: lerp(0, 2, DBX_H),
    gapY: lerp(0, 2, DBX_V),
  };
}

export function Box({ box, view, files, systemIcons = {}, blur = true, transparency = 30, onChange, onRemove, onReload, embedded, dropActive: controlledDropActive }) {
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState(box.name);
  const [selected, setSelected] = useState([]);
  const resize = useSurfaceResize('box', box.id);
  const editRef = useRef(null);
  const renameRequestRef = useRef(null);
  const desktopRef = useRef(null);
  const boxRef = useRef(null);
  const filePress = useRef(null);
  const lastSlotReport = useRef('');
  const [insertion, setInsertion] = useState(null);
  const [remoteSlot, setRemoteSlot] = useState(null);
  const [moveError, setMoveError] = useState('');
  const [toast, setToast] = useState('');
  const [localDropActive, setLocalDropActive] = useState(false);
  useEffect(() => {
    if (controlledDropActive !== undefined) return undefined;
    return window.cairn.onDropHighlight?.((value) => {
      if (value && typeof value === 'object') {
        if (value.boxId === box.id) setLocalDropActive(Boolean(value.active));
      } else {
        setLocalDropActive(Boolean(value));
      }
    });
  }, [box.id, controlledDropActive]);
  const dropActive = controlledDropActive ?? localDropActive;
  useEffect(() => {
    const off = window.cairn.onNotice?.((text) => {
      if (!text) return;
      setToast(String(text));
      setTimeout(() => setToast((current) => (current === String(text) ? '' : current)), 3600);
    });
    return off;
  }, []);
  useEffect(() => {
    const cancel = (e) => {
      if (e.key === 'Escape' && filePress.current) {
        filePress.current = null;
        setInsertion(null);
        window.cairn.stopFilePreview?.();
      }
    };
    window.addEventListener('keydown', cancel);
    return () => window.removeEventListener('keydown', cancel);
  }, []);
  const [more, setMore] = useState(false);
  const [contentWidth, setContentWidth] = useState(0);

  const collapsed = Boolean(box.collapsed);
  const locked = Boolean(box.locked);
  const boxAlpha = 1 - Math.min(90, Math.max(0, Number(transparency) || 0)) / 100;
  const virtuals = Array.isArray(box.virtuals) ? box.virtuals : [];
  const addVirtual = (kind) => {
    if (!SYSTEM_ICON_ITEMS.some((item) => item.key === kind)) return;
    if (virtuals.some((item) => item.kind === kind)) return;
    onChange({ virtuals: [...virtuals, { kind }] });
  };
  const removeVirtual = (kind) => onChange({ virtuals: virtuals.filter((item) => item.kind !== kind) });
  const listMode = box.viewMode === 'list';
  const sortKey = ['name', 'kind', 'time', 'manual'].includes(box.sortKey) ? box.sortKey : 'name';
  const iconSize = box.iconSize ?? 'lg';
  const layout = boxLayout(iconSize);
  const iconPx = layout.icon;
  const cell = layout.cell;
  const columns = contentWidth ? Math.max(1, Math.floor(contentWidth / cell.w)) : 1;
  const fittedCellW = contentWidth ? Math.max(cell.w, Math.floor(contentWidth / columns)) : cell.w;
  const surfaceId = `box:${box.id}`;

  useEffect(() => {
    if (renaming) { editRef.current?.focus(); editRef.current?.select(); }
  }, [renaming]);

  useLayoutEffect(() => {
    const node = desktopRef.current;
    if (!node) return undefined;
    const measure = () => {
      const style = getComputedStyle(node);
      const width = node.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      setContentWidth(Math.max(1, Math.floor(width)));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [listMode, collapsed]);

  const stop = (e) => e.stopPropagation();

  const startDrag = (e) => {
    if (e.button !== 0 || locked) return;
    if (e.target.closest('button, input')) return;
    e.preventDefault();
    if (embedded) {
      beginWindowDrag('box', box.id, e);
      return;
    }
    const vx = view?.x || 0;
    const vy = view?.y || 0;
    const s = { x: e.clientX, y: e.clientY, left: box.x, top: box.y };
    let moved = false;
    const move = (ev) => {
      if (!moved) {
        if (Math.hypot(ev.clientX - s.x, ev.clientY - s.y) < 4) return;
        moved = true;
      }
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
    const s = { x: e.clientX, y: e.clientY, x0: box.x, y0: box.y, w: box.w, h: box.h };
    const vx = view?.x || 0;
    const vy = view?.y || 0;
    const right = box.x + box.w;
    const bottom = box.y + box.h;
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
      if (w < 240) { if (kind.includes('w')) x = right - 240; w = 240; }
      if (h < 180) { if (kind.includes('n')) y = bottom - 180; h = 180; }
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
    setDraft(box.name);
    setRenaming(true);
  };

  const commitRename = () => {
    const name = draft.trim();
    if (name) onChange({ name });
    setRenaming(false);
  };

  const openMenu = async (event) => {
    if (more) return;
    setMore(true);
    try {
      const choice = await window.cairn.boxMenu(box.id, menuPoint(event));
      if (!choice) return;
      if (CREATE_ITEMS.some(({ key }) => key === choice)) createSurface(choice);
      else if (choice === 'view-list') onChange({ viewMode: 'list' });
      else if (choice.startsWith('view-')) onChange({ iconSize: choice.slice(5), viewMode: 'icons' });
      else if (choice.startsWith('sort-')) onChange({ sortKey: choice.slice(5) });
      else if (choice.startsWith('system-')) addVirtual(choice.slice('system-'.length));
      else if (choice === 'rename') startRename();
      else if (choice === 'reveal') await window.cairn.boxReveal(box.id);
      else if (choice === 'remove') await window.cairn.boxRemove(box.id);
    } catch (error) {
      console.error(error);
    } finally {
      setMore(false);
    }
  };

  const fileNodes = () => [...desktopRef.current.querySelectorAll('[data-desktop-item]:not([data-desktop-item="__empty__"])')];

  // 从别的格子拖过来时，主进程把光标在本窗口里的位置发过来；这里算插入位并回报。
  useEffect(() => {
    const off = window.cairn.onDropSlot?.((payload) => {
      if (payload?.boxId && payload.boxId !== box.id) return;
      if (!payload || !desktopRef.current || !boxRef.current) {
        setRemoteSlot(null);
        lastSlotReport.current = '';
        return;
      }
      const nodeList = fileNodes();
      const order = nodeList.map((node) => node.dataset.desktopItem);
      if (!nodeList.length) {
        setRemoteSlot(null);
        if (lastSlotReport.current !== `0|${order.join('\n')}`) {
          lastSlotReport.current = `0|${order.join('\n')}`;
          window.cairn.dropSlot?.({ boxId: box.id, index: 0, order });
        }
        return;
      }
      const bounds = boxRef.current.getBoundingClientRect();
      let closest = null;
      let distance = Infinity;
      for (const node of nodeList) {
        const rect = node.getBoundingClientRect();
        const dx = Math.max(rect.left - payload.x, payload.x - rect.right, 0);
        const dy = Math.max(rect.top - payload.y, payload.y - rect.bottom, 0);
        const next = dx * dx + dy * dy;
        if (next < distance) { distance = next; closest = { node, rect }; }
      }
      const reach = Math.max(22, Math.min(64, (listMode ? 30 : cell.w) / 2));
      let index = nodeList.length;
      let line = null;
      if (closest && distance <= reach * reach) {
        const { node, rect } = closest;
        const after = listMode ? payload.y > rect.top + rect.height / 2
          : payload.y >= rect.bottom || (payload.y >= rect.top && payload.x > rect.left + rect.width / 2);
        index = nodeList.indexOf(node) + Number(after);
        line = {
          left: (listMode || !after ? rect.left : rect.right) - bounds.left,
          top: (listMode && after ? rect.bottom : rect.top) - bounds.top,
          width: listMode ? rect.width : 3,
          height: listMode ? 3 : rect.height,
        };
      }
      setRemoteSlot(line);
      const key = `${index}|${order.join('\n')}`;
      if (key !== lastSlotReport.current) {
        lastSlotReport.current = key;
        window.cairn.dropSlot?.({ boxId: box.id, index, order });
      }
    });
    return off;
  }, [box.id, listMode, cell.w, cell.h]);

  const startFileDrag = (e) => {
    const id = e.target.closest('[data-desktop-item]')?.dataset.desktopItem;
    if (!id || id === '__empty__' || id.startsWith('virtual:') || e.button !== 0 || e.target.closest('input')) return;
    const order = fileNodes().map((node) => node.dataset.desktopItem);
    const selection = selected.some((item) => item.id === id) ? new Set(selected.map((item) => item.id)) : new Set([id]);
    filePress.current = { id: e.pointerId, x: e.clientX, y: e.clientY, order, files: order.filter((file) => selection.has(file)), moved: false };
    setMoveError('');
  };

  const insertionAt = (e, press) => {
    const host = desktopRef.current;
    const bounds = host.getBoundingClientRect();
    const { clientX: x, clientY: y } = e;
    if (x < bounds.left || x >= bounds.right || y < bounds.top || y >= bounds.bottom) return null;
    let closest = null;
    let distance = Infinity;
    for (const node of fileNodes()) {
      if (press.files.includes(node.dataset.desktopItem)) continue;
      const r = node.getBoundingClientRect();
      const dx = Math.max(r.left - x, x - r.right, 0);
      const dy = Math.max(r.top - y, y - r.bottom, 0);
      const nextDistance = dx * dx + dy * dy;
      if (nextDistance >= distance) continue;
      closest = { id: node.dataset.desktopItem, r };
      distance = nextDistance;
    }
    if (!closest) return null;
    const { r, id } = closest;
    const after = listMode ? y > r.top + r.height / 2
      : y >= r.bottom || (y >= r.top && x > r.left + r.width / 2);
    const boxBounds = host.closest('.box').getBoundingClientRect();
    return {
      id, after,
      left: (listMode || !after ? r.left : r.right) - boxBounds.left,
      top: (listMode && after ? r.bottom : r.top) - boxBounds.top,
      width: listMode ? r.width : 3,
      height: listMode ? 3 : r.height,
    };
  };

  const trackFileDrag = (e) => {
    const press = filePress.current;
    if (!press || press.id !== e.pointerId) return;
    if (!press.moved && Math.hypot(e.clientX - press.x, e.clientY - press.y) < 5) return;
    if (!press.moved && embedded) {
      const first = files.find(file => file.path === press.files[0]);
      window.cairn.previewFiles(box.id, press.files.length > 1 ? press.files.length + ' 个项目' : first?.name, first?.icon, press.files.length);
    }
    press.moved = true;
    setInsertion(insertionAt(e, press));
  };

  const finishFileDrag = async (e) => {
    const press = filePress.current;
    if (!press || press.id !== e.pointerId) return;
    if (e.type === 'lostpointercapture' && press.moved && embedded) return;
    filePress.current = null;
    if (embedded) window.cairn.stopFilePreview();
    setInsertion(null);
    if (!press.moved || e.type !== 'pointerup') return;
    const slot = insertionAt(e, press);
    if (slot) {
      const ordered = press.order.filter((file) => !press.files.includes(file));
      const index = ordered.indexOf(slot.id);
      if (index >= 0) {
        ordered.splice(index + Number(slot.after), 0, ...press.files);
        onChange({ fileOrder: ordered, sortKey: 'manual' });
      }
    } else if (e.clientX < 0 || e.clientY < 0 || e.clientX >= innerWidth || e.clientY >= innerHeight) {
      const result = await window.cairn.boxDropOut(box.id, press.files, { x: e.clientX, y: e.clientY });
      if (result?.ok) onReload?.(box.id);
      if (result?.failed) setMoveError(`未能移动 ${result.failed} 个文件`);
    }
  };

  useEffect(() => {
    if (!embedded) return;
    const finish = (e) => { void finishFileDrag(e); };
    const off = window.cairn.onFileRelease(({ x, y }) => {
      if (filePress.current) finish({ pointerId: filePress.current.id, type: 'pointerup', clientX: x, clientY: y });
    });
    window.addEventListener('pointerup', finish, true);
    window.addEventListener('pointercancel', finish, true);
    return () => {
      off();
      window.removeEventListener('pointerup', finish, true);
      window.removeEventListener('pointercancel', finish, true);
    };
  });

  const items = useMemo(() => {
    const virtualItems = virtuals.map(({ kind }) => {
      const meta = SYSTEM_ICON_ITEMS.find((item) => item.key === kind);
      const src = systemIcons[kind];
      return {
        id: `virtual:${kind}`,
        name: meta?.label || kind,
        kind: 'virtual',
        movable: false,
        draggable: false,
        renamable: false,
        icon: (
          <span className="rd-icon" style={{ width: listMode ? 20 : iconPx, height: listMode ? 20 : iconPx }}>
            {src ? <img src={src} alt="" /> : <span className="rd-ph">▢</span>}
          </span>
        ),
        data: { boxId: box.id, virtual: true, kind },
      };
    });
    const list = [...virtualItems, ...files.map((f) => {
      const isThumb = Boolean(f.thumb);
      const src = isThumb ? f.thumb : f.icon;
      return {
        id: f.path,
        name: f.name,
        kind: f.dir ? 'folder' : 'file',
        icon: (
          <span className="rd-icon" style={{ width: listMode ? 20 : iconPx, height: listMode ? 20 : iconPx }}>
            {src
              ? <img className={isThumb ? 'thumb' : ''} src={src} alt="" />
              : <span className="rd-ph">▢</span>}
          </span>
        ),
        sortTime: sortKey === 'time' ? -f.mtime : undefined,
        sortGroup: f.dir ? 0 : 1,
        data: { boxId: box.id, path: f.path, dir: f.dir, size: f.size },
      };
    })];
    if (!list.length) {
      // 空盒子也要有桌面 surface,否则跨格拖入/外部拖入没有落点
      list.push({
        id: '__empty__',
        name: '',
        kind: 'file',
        icon: <span />,
        movable: false,
        draggable: false,
        renamable: false,
        data: { boxId: box.id, placeholder: true },
      });
    }
    if (sortKey === 'manual') {
      const ranks = new Map((box.fileOrder || []).map((file, index) => [file, index]));
      list.sort((a, b) => (ranks.get(a.id) ?? Infinity) - (ranks.get(b.id) ?? Infinity)
        || a.name.localeCompare(b.name, 'zh-CN', { numeric: true }));
    }
    return list;
  }, [files, box.id, box.fileOrder, iconPx, listMode, sortKey, virtuals, systemIcons]);

  useEffect(() => {
    const onKey = (e) => {
      if (!hasDesktopFocus(surfaceId) || !selected.length) return;
      if (e.key === 'Delete') {
        e.preventDefault();
        const virtualSelected = selected.filter((item) => String(item.id).startsWith('virtual:'));
        if (virtualSelected.length) {
          const kinds = new Set(virtualSelected.map((item) => String(item.id).slice('virtual:'.length)));
          onChange({ virtuals: virtuals.filter((item) => !kinds.has(item.kind)) });
          setSelected([]);
          return;
        }
        Promise.all(selected.map((it) => window.cairn.boxTrash(it.id))).then(() => onReload?.(box.id));
      } else if (e.key === 'F2') {
        e.preventDefault();
        renameRequestRef.current?.(selected[0].id);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        window.cairn.boxOpen(selected[0].id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selected, box.id, surfaceId, onReload, virtuals, onChange]);

  const buildMenu = (ctx, defaults) => {
    if (ctx.item?.data?.virtual) {
      return [
        { key: 'open-virtual', label: '打开' },
        { key: 'remove-virtual', label: '从格子移除' },
      ];
    }
    const base = pickMenu(defaults, [
      DESKTOP_MENU_KEYS.open,
      DESKTOP_MENU_KEYS.rename,
      DESKTOP_MENU_KEYS.sort,
      DESKTOP_MENU_KEYS.refresh,
    ]).map((entry) => entry.key === DESKTOP_MENU_KEYS.sort
      ? { ...entry, children: entry.children.filter((choice) => choice.key !== '__sortCustom') }
      : entry);
    base.push({ key: 'create', label: '新建', children: CREATE_ITEMS });
    base.push({ key: 'systems', label: '系统图标', children: SYSTEM_ICON_ITEMS.map(({ key, label }) => ({
      key: `system-${key}`, label,
    })) });
    if (!ctx.item) return base;
    return [
      ...base,
      { key: 'sep1', label: '', divider: true },
      { key: 'reveal', label: '在文件夹中显示' },
      { key: 'restore', label: '放回桌面' },
      { key: 'trash', label: '删除(回收站)', danger: true },
    ];
  };

  const onMenuAction = (key, ctx) => {
    if (key === 'open-virtual') {
      window.cairn.openSystemIcon(ctx.item?.data?.kind);
      return;
    }
    if (key === 'remove-virtual') {
      removeVirtual(ctx.item?.data?.kind);
      return;
    }
    if (key.startsWith('system-')) {
      addVirtual(key.slice('system-'.length));
      return;
    }
    if (CREATE_ITEMS.some((item) => item.key === key)) { createSurface(key); return; }
    const list = ctx.selection?.length ? ctx.selection : (ctx.item ? [ctx.item] : []);
    if (key === 'reveal') list.forEach((it) => window.cairn.boxShow(it.id));
    else if (key === 'restore') {
      Promise.all(list.map((it) => window.cairn.boxRestore(box.id, it.id))).then(() => onReload?.(box.id));
    } else if (key === 'trash') {
      Promise.all(list.map((it) => window.cairn.boxTrash(it.id))).then(() => onReload?.(box.id));
    }
  };

  const dropFiles = (dropped) => {
    const paths = [...(dropped || [])]
      .map((f) => window.cairn.pathForFile(f))
      .filter(Boolean);
    if (!paths.length) return;
    window.cairn.boxAdd(box.id, paths).then(({ errors, notes }) => {
      setMoveError(errors.join('、'));
      if (notes?.length) {
        setToast(notes.join('、'));
        setTimeout(() => setToast(''), 5200);
      }
      onReload?.(box.id);
    });
  };

  const renameFile = async (item, name) => {
    const res = await window.cairn.boxRename(item.id, name);
    if (!res?.ok) return;
    if (box.fileOrder?.includes(item.id)) {
      onChange({ fileOrder: box.fileOrder.map((id) => id === item.id ? res.path : id) });
    }
    onReload?.(box.id);
  };

  return (
    <>
    <div
      ref={boxRef}
      data-box-id={box.id}
      data-drop-active={dropActive || undefined}
      onDragOverCapture={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault(); e.stopPropagation();
        e.dataTransfer.dropEffect = 'move';
        setLocalDropActive(true);
      }}
      onDragLeaveCapture={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setLocalDropActive(false);
      }}
      onDropCapture={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault(); e.stopPropagation(); setLocalDropActive(false);
        dropFiles(e.dataTransfer.files);
      }}
      className={`box${embedded ? ' embedded' : ''}${collapsed ? ' collapsed' : ''}${locked ? ' locked' : ''}${listMode ? ' list-mode' : ''} icon-${iconSize}${blur ? '' : ' no-blur'}`}
      style={{
        ...(!embedded && {
          left: box.x - (view?.x || 0),
          top: box.y - (view?.y || 0),
          width: box.w,
          height: collapsed ? 36 : box.h,
        }),
        '--box-icon': `${iconPx}px`,
        '--box-alpha': boxAlpha,
        '--box-label-w': `${layout.labelW}px`,
        '--box-label-gap': `${layout.spacing}px`,
        '--box-pad-x': `${layout.padX}px`,
        '--box-pad-y': `${layout.padY}px`,
        '--box-item-mx': `${layout.gapX}px`,
        '--box-item-my': `${layout.gapY}px`,
      }}
    >
      <div
        className="box-head"
        onPointerDown={startDrag}
        onContextMenu={(e) => { e.preventDefault(); openMenu(e); }}
        onClick={(e) => {
          if (collapsed && !locked && !e.target.closest('button, input')) onChange({ collapsed: false });
        }}
      >
        <button
          className="box-btn"
          type="button"
          title={collapsed ? '展开' : '收起'}
          onPointerDown={stop}
          onClick={() => onChange({ collapsed: !collapsed })}
        >
          {collapsed ? <CaretDown size={14} weight="bold" /> : <CaretUp size={14} weight="bold" />}
        </button>

        <FolderSimple size={15} weight="fill" className="box-glyph" />

        {renaming ? (
          <input
            ref={editRef}
            className="box-name-edit"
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
          <span className="box-name" onDoubleClick={startRename}>
            {box.name}
          </span>
        )}

        <span className="box-count">{files.length + virtuals.length}</span>

        <button
          className={`box-btn${locked ? ' on' : ''}`}
          type="button"
          title={locked ? '解锁' : '锁定'}
          onPointerDown={stop}
          onClick={() => onChange({ locked: !locked })}
        >
          {locked ? <LockSimple size={16} weight="fill" /> : <LockSimpleOpen size={16} />}
        </button>
        {!collapsed && (
          <button
            className={`box-btn${listMode ? ' on' : ''}`}
            type="button"
            title={listMode ? '切换到图标视图' : '切换到列表视图'}
            aria-label={listMode ? '切换到图标视图' : '切换到列表视图'}
            onPointerDown={stop}
            onClick={() => onChange({ viewMode: listMode ? 'icons' : 'list' })}
          >
            {listMode ? <GridFour size={16} /> : <ListBullets size={16} />}
          </button>
        )}
        <button className="box-btn" type="button" title="更多选项" aria-haspopup="menu" aria-expanded={more} onPointerDown={stop} onClick={openMenu}>
          <DotsThree size={18} weight="bold" />
        </button>
      </div>

      {!collapsed ? (
        <div className="box-desktop" ref={desktopRef}
          onPointerDownCapture={startFileDrag} onPointerMoveCapture={trackFileDrag}
          onPointerUpCapture={finishFileDrag} onPointerCancelCapture={finishFileDrag}
          onLostPointerCapture={finishFileDrag}>
          <Desktop
            key={sortKey === 'manual' ? (box.fileOrder || []).join('\n') : sortKey}
            items={items}
            cellWidth={listMode ? Math.max(1, contentWidth) : fittedCellW}
            cellHeight={listMode ? 36 : cell.h}
            cellGapX={0}
            cellGapY={0}
            fitContentHeight
            sortKey={sortKey === 'manual' ? 'custom' : sortKey}
            dragSource={surfaceId}
            renameRequestRef={renameRequestRef}
            onSortKeyChange={(key) => {
              if (key !== 'custom') onChange({ sortKey: key });
            }}
            onOpen={(item) => {
              if (item.data?.virtual) window.cairn.openSystemIcon(item.data.kind);
              else window.cairn.boxOpen(item.id);
            }}
            onRename={renameFile}
            onSelectionChange={setSelected}
            onDropFiles={dropFiles}
            buildMenu={buildMenu}
            ContextMenuComponent={embedded ? DesktopWindowMenu : undefined}
            onMenuAction={onMenuAction}
            onRefresh={() => onReload?.(box.id)}
            style={{ width: '100%', minHeight: '100%', background: 'transparent' }}
          />
          {!files.length && !virtuals.length ? (
            <div className="box-empty">把桌面图标拖进来<br />文件会被真的移进这个格子</div>
          ) : null}
        </div>
      ) : null}
      {insertion && <span className="box-insertion" style={{ left: insertion.left, top: insertion.top, width: insertion.width, height: insertion.height }} />}
      {remoteSlot && <span className="box-insertion remote" style={{ left: remoteSlot.left, top: remoteSlot.top, width: remoteSlot.width, height: remoteSlot.height }} />}
      {moveError && <div className="box-move-error" role="status">{moveError}</div>}
      {toast && <div className="box-toast" role="status">{toast}</div>}
      {dropActive && <div className="box-drop-hint">移入{box.name}</div>}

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

/* ------------------------------------------------------------------ 设置弹窗 */




function SettingChoices({ label, value, choices, onChange }) {
  return (
    <div className="settings-choice-row" role="group" aria-label={label}>
      <span>{label}</span>
      <div className="settings-segments">
        {choices.map(([key, text]) => (
          <button key={key} type="button" className={`crn-seg${value === key ? ' on' : ''}`}
            aria-pressed={value === key} onClick={() => onChange(key)}>{text}</button>
        ))}
      </div>
    </div>
  );
}

export function SettingsModal({ settings, info, autoStart, onClose, onSetting, onToggleAutoStart, welcome }) {
  const [tab, setTab] = useState(welcome ? 'welcome' : 'organize');
  const common = tab === 'welcome' || tab === 'common';
  const contentRef = useRef(null);
  const pageRef = useRef(null);
  useEffect(() => {
    const page = pageRef.current;
    const content = contentRef.current;
    if (!page || !content) return undefined;
    let timer = 0;
    const fit = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const title = document.querySelector('.settings-title')?.offsetHeight || 54;
        const tabs = document.querySelector('.settings-tabbar')?.offsetHeight || 0;
        const styles = getComputedStyle(content);
        const padding = (parseFloat(styles.paddingTop) || 0) + (parseFloat(styles.paddingBottom) || 0);
        const height = Math.round(title + tabs + page.scrollHeight + padding + 2);
        window.cairn.settingsResize?.(height);
      }, 60);
    };
    const observer = new ResizeObserver(fit);
    observer.observe(page);
    fit();
    return () => {
      observer.disconnect();
      clearTimeout(timer);
    };
  }, [tab]);
  return (
    <main className="settings-center">
      <header className="settings-title">
        <span className="settings-brand">
          <b>MIMICAT</b><em>{tab === 'welcome' ? '欢迎使用' : '设置'}</em>
        </span>
        <button type="button" aria-label="关闭设置" onClick={onClose}>×</button>
      </header>
      {!common && <div className="settings-tabbar" role="tablist" aria-label="设置分类">
        {[['organize', '文件库'], ['ai', 'AI 服务'], ['pet', '桌宠']].map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            className={`settings-tab${tab === key ? ' on' : ''}`}
            onClick={() => setTab(key)}
          >{label}</button>
        ))}
      </div>}
      <section className="settings-content" ref={contentRef}>
        <div className="settings-page" ref={pageRef}>
        {tab === 'ai' ? <AiSettings tab="connection" /> : null}
        {common && <CommonFolders welcome={tab === 'welcome'}
          onDone={tab === 'welcome' ? onClose : () => setTab('organize')}
          onLibrary={() => setTab('organize')} />}
        {tab === 'organize' ? <AiSettings tab="organize" onCommon={() => setTab('common')} /> : null}
        {tab === 'pet' ? (
          <>
            <div className="settings-choice-row">
              <span id="auto-start-label">开机自启</span>
              <button type="button" role="switch" aria-labelledby="auto-start-label" aria-checked={autoStart}
                disabled={!info?.packaged} className={`crn-sw${autoStart ? ' on' : ''}`} onClick={onToggleAutoStart}><i /></button>
            </div>
            {info?.desktopMenuAvailable && <div className="settings-choice-row">
              <span id="desktop-menu-label">在桌面右键菜单显示 MIMICAT</span>
              <button type="button" role="switch" aria-labelledby="desktop-menu-label"
                aria-checked={Boolean(settings.desktopMenu)} className={`crn-sw${settings.desktopMenu ? ' on' : ''}`}
                onClick={() => window.cairn.setDesktopMenu(!settings.desktopMenu)}><i /></button>
            </div>}
            <SettingChoices label="猫" value={settings.catTheme} choices={ [['orange','小橘'],['calico','三花']] } onChange={(catTheme) => onSetting({catTheme})} />
            <SettingChoices label="气泡频率" value={settings.cheerRate} choices={ [['high','高'],['mid','中'],['low','低']] } onChange={(cheerRate) => onSetting({cheerRate})} />
            <SettingChoices label="计数显示" value={settings.petMode} choices={ [['today','今天'],['total','总计']] } onChange={(petMode) => onSetting({petMode})} />
            <div className="settings-choice-row">
              <span id="ai-drag-label">拖到猫猫上时纳入文件管理</span>
              <button
                type="button"
                role="switch"
                aria-labelledby="ai-drag-label"
                aria-checked={settings.aiOnFileDrag !== false}
                className={`crn-sw${settings.aiOnFileDrag !== false ? ' on' : ''}`}
                onClick={() => onSetting({ aiOnFileDrag: settings.aiOnFileDrag === false })}
              ><i /></button>
            </div>
          </>
        ) : null}
        </div>
      </section>
    </main>
  );
}
