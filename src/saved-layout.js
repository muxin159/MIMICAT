/** 把拖进来的文件插到目标格子的手动顺序里;index 越界时夹到两端。 */
export function insertFileOrder(existing, moved, index) {
  const list = Array.isArray(existing) ? existing : [];
  const incoming = Array.isArray(moved) ? moved : [];
  const at = Math.max(0, Math.min(Number.isFinite(index) ? Math.round(index) : list.length, list.length));
  return list.slice(0, at).concat(incoming, list.slice(at));
}
