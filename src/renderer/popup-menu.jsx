import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { MENU_INSET, MENU_ROW_HEIGHT, MENU_SEPARATOR_HEIGHT } from '../popup-layout.js';
import './popup-menu.css';

function MenuPanel({ items, rect, panelRef, side, branch, onHover, onPick }) {
  return (
    <div role="menu" tabIndex={-1} ref={panelRef} className="popup-panel"
      style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}>
      {items.map((item, index) => item.divider
        ? <div role="separator" key={item.key} className="popup-separator" />
        : (
          <button key={item.key} type="button" tabIndex={-1} disabled={item.disabled}
            role={typeof item.checked === 'boolean' ? 'menuitemradio' : 'menuitem'}
            aria-checked={item.checked}
            aria-haspopup={item.children?.length ? 'menu' : undefined}
            aria-expanded={item.children?.length ? branch === index : undefined}
            className={`popup-row${branch === index ? ' active' : ''}${item.danger ? ' danger' : ''}`}
            onPointerMove={(event) => { if (event.pointerType === 'mouse') onHover?.(index); }}
            onClick={(event) => onPick(item, index, event)}>
            <span aria-hidden="true" className="popup-edge">{item.children?.length && side === 'left' ? '‹' : item.checked ? '✓' : ''}</span>
            <span className="popup-label">{item.label}</span>
            <span aria-hidden="true" className="popup-edge">{item.children?.length && side === 'right' ? '›' : ''}</span>
          </button>
        ))}
    </div>
  );
}

function PopupPanels({ id, items, layout }) {
  const [branch, setBranch] = useState(-1);
  const root = useRef(null);
  const child = useRef(null);
  const keyboardBranch = useRef(false);
  const parentButton = useRef(null);
  const api = window.cairn;
  const enabled = (panel) => [...panel.querySelectorAll('button:not(:disabled)')];

  useLayoutEffect(() => {
    root.current.focus({ preventScroll: true });
    api.popupShow(id);
  }, [id, api]);
  useLayoutEffect(() => {
    api.popupBranch(id, branch);
    if (branch >= 0 && keyboardBranch.current) {
      enabled(child.current)[0]?.focus();
      keyboardBranch.current = false;
    }
  }, [id, branch, api]);

  const openBranch = (index, button) => {
    if (button) {
      parentButton.current = button;
      if (branch === index) {
        enabled(child.current)[0]?.focus();
        return;
      }
      keyboardBranch.current = true;
    }
    setBranch(index);
  };

  const pick = (item, index, event) => {
    if (item.children?.length) openBranch(index, event.detail === 0 ? event.currentTarget : null);
    else api.popupPick(id, item.key);
  };

  const onKeyDown = (e) => {
    const focused = document.activeElement;
    const inChild = child.current?.contains(focused);
    const panel = inChild ? child.current : root.current;
    const openKey = layout.side === 'left' ? 'ArrowLeft' : 'ArrowRight';
    const closeKey = layout.side === 'left' ? 'ArrowRight' : 'ArrowLeft';
    if (e.key === 'Escape' || (inChild && e.key === closeKey)) {
      e.preventDefault();
      if (!inChild) api.popupPick(id, null);
      else {
        setBranch(-1);
        parentButton.current?.focus();
      }
      return;
    }
    if (!inChild && e.key === openKey) {
      const index = [...panel.children].indexOf(focused);
      if (items[index]?.children?.length) {
        e.preventDefault();
        openBranch(index, focused);
      }
      return;
    }
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    const buttons = enabled(panel);
    const index = buttons.indexOf(focused);
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? buttons.length - 1
      : e.key === 'ArrowDown' ? (index + 1) % buttons.length
        : (index < 0 ? buttons.length - 1 : (index + buttons.length - 1) % buttons.length);
    if (!inChild) setBranch(-1);
    buttons[next]?.focus();
  };

  return (
    <div className="popup-window" onKeyDown={onKeyDown} onContextMenu={(e) => e.preventDefault()}
      style={{ '--menu-row': `${MENU_ROW_HEIGHT}px`, '--menu-separator': `${MENU_SEPARATOR_HEIGHT}px`, '--menu-padding': `${MENU_INSET - 1}px` }}>
      <MenuPanel items={items} rect={layout.root} panelRef={root} side={layout.side} branch={branch} onPick={pick}
        onHover={(index) => setBranch(layout.children[index] ? index : -1)} />
      {branch >= 0 && <MenuPanel items={items[branch].children} rect={layout.children[branch]} panelRef={child} onPick={pick} />}
    </div>
  );
}

export function PopupMenu() {
  const [content, setContent] = useState(null);
  useEffect(() => {
    const unsubscribe = window.cairn.onPopupContent(setContent);
    window.cairn.popupMounted();
    return unsubscribe;
  }, []);
  return content && <PopupPanels key={content.id} {...content} />;
}
