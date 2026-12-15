/** 纯几何：窗口拖动/缩放的吸附计算，不依赖 Electron，方便单测。 */

export function snapEdge(raw, candidates, previous) {
  if (previous && Math.abs(raw - previous.position) <= 6 &&
      candidates.some((candidate) => candidate.position === previous.position && candidate.guide === previous.guide)) {
    return previous;
  }
  let best;
  let distance = 3;
  for (const candidate of candidates) {
    const gap = Math.abs(raw - candidate.position);
    if (gap > distance) continue;
    distance = gap;
    best = candidate;
  }
  return best;
}

export function surfaceResizeGeometry(resize, cursor) {
  const { bounds, canvas, edges, origin, snapped, targets } = resize;
  const rect = { ...bounds };
  const guides = [];
  for (const { axis, size, direction, minimum } of edges) {
    const leading = direction < 0;
    const anchor = bounds[axis] + (leading ? bounds[size] : 0);
    const delta = cursor[axis] - origin[axis];
    if (!delta && !snapped.has(axis)) continue;
    const start = bounds[axis] + (leading ? 0 : bounds[size]);
    const minEdge = leading ? canvas[axis] : anchor + minimum;
    const maxEdge = leading ? anchor - minimum : canvas[axis] + canvas[size];
    const raw = Math.min(maxEdge, Math.max(minEdge, start + delta));
    let edge = raw;
    const candidates = targets.flatMap((target) => [target[axis], target[axis] + target[size]])
      .filter((value) => value >= minEdge && value <= maxEdge)
      .map((value) => ({ position: value, guide: value }));
    const snap = snapEdge(raw, candidates, snapped.get(axis));
    if (snap) {
      edge = snap.position;
      snapped.set(axis, snap);
      guides.push({ axis, value: snap.guide });
    } else {
      snapped.delete(axis);
    }
    rect[axis] = leading ? edge : anchor;
    rect[size] = Math.abs(anchor - edge);
  }
  return { rect, guides };
}
