import { createElement, useCallback, useEffect, useRef, useState } from 'react';

/**
 * 缩放由主进程直接改原生窗口 bounds 驱动。
 *
 * 这里不再预先扩大窗口，也不再用 CSS 定位卡片：窗口 bounds 始终等于格子/组件
 * bounds，卡片本身 inset:0 铺满窗口。因此不存在“窗口先变大、卡片还画在旧
 * 左上角”的中间帧；渲染层只负责开始/结束手势和画对齐辅助线。
 */
export function useSurfaceResize(kind, id) {
  const pointer = useRef(null);
  const [resizing, setResizing] = useState(null);

  const start = (corner, e) => {
    if (pointer.current !== null) return;
    pointer.current = e.pointerId;
    setResizing(corner);
    window.cairn.surfaceResizeStart(kind, id, corner, { x: e.clientX, y: e.clientY });
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* 原生鼠标松开也会结束缩放 */ }
  };

  const finish = useCallback((e) => {
    if (pointer.current !== e.pointerId) return;
    if (e.type === 'lostpointercapture' && window.cairn.nativePointerRelease) return;
    pointer.current = null;
    setResizing(null);
    window.cairn.surfaceResizeEnd();
  }, []);

  useEffect(() => {
    const stopFinished = window.cairn.onSurfaceResizeFinished(() => {
      pointer.current = null;
      setResizing(null);
    });
    window.addEventListener('pointerup', finish, true);
    window.addEventListener('pointercancel', finish, true);
    return () => {
      stopFinished();
      window.removeEventListener('pointerup', finish, true);
      window.removeEventListener('pointercancel', finish, true);
    };
  }, [finish]);

  return { resizing, start, finish };
}

export function ResizeGuides({ guides }) {
  return guides.map(({ axis, value }) => createElement('div', {
    key: axis,
    className: `resize-guide resize-guide-${axis}`,
    'aria-hidden': true,
    style: { [axis === 'x' ? 'left' : 'top']: Math.max(1, Math.min(value, (axis === 'x' ? innerWidth : innerHeight) - 2)) },
  }));
}
