export function beginWindowDrag(kind, id, event) {
  if (!event.isPrimary) return;
  const { currentTarget: header, pointerId, clientX, clientY } = event;
  let started = false;
  const move = (e) => {
    if (e.pointerId !== pointerId || started) return;
    if (Math.hypot(e.clientX - clientX, e.clientY - clientY) < 4) return;
    started = true;
    window.removeEventListener('pointermove', move, true);
    window.cairn.winDragStart(kind, id, { x: clientX, y: clientY });
  };
  const finish = (e) => {
    if (e.type !== 'blur' && e.pointerId !== pointerId) return;
    window.removeEventListener('pointermove', move, true);
    window.removeEventListener('pointerup', finish, true);
    window.removeEventListener('pointercancel', finish, true);
    window.removeEventListener('blur', finish);
    header.removeEventListener('lostpointercapture', finish);
    if (header.hasPointerCapture(pointerId)) header.releasePointerCapture(pointerId);
    if (started) window.cairn.winDragEnd();
  };

  window.addEventListener('pointermove', move, true);
  window.addEventListener('pointerup', finish, true);
  window.addEventListener('pointercancel', finish, true);
  window.addEventListener('blur', finish);
  header.addEventListener('lostpointercapture', finish);
  try { header.setPointerCapture(pointerId); } catch { /* 仍可通过松开事件结束拖动 */ }
}
