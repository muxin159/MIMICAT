export const MENU_WIDTH = 184;
export const MENU_ROW_HEIGHT = 32;
export const MENU_SEPARATOR_HEIGHT = 9;
export const MENU_INSET = 6;

const clamp = (value, min, max) => Math.min(Math.max(value, min), max);

// 给猫耳和悬浮框的鼠标命中区留出间距，面板的尺寸始终由工作台决定。
export function layoutCatPanel(area, cat, width, height) {
  const gap = 22;
  const left = area.x + 8;
  const top = area.y + 8;
  const right = area.x + area.width - 8;
  const bottom = area.y + area.height - 8;
  const after = cat.x + cat.width + gap;
  const before = cat.x - gap - width;
  const below = cat.y + cat.height + gap;
  const above = cat.y - gap - height;
  const x = Math.round(cat.x + (cat.width - width) / 2);
  // 稳定靠近猫猫的那条边，输入多行时不让整个面板上下跳动。
  const y = cat.y + cat.height / 2 <= area.y + area.height / 2 ? cat.y : cat.y + cat.height - height;
  if (after + width <= right || before >= left) {
    return { x: after + width <= right ? after : before, y: clamp(y, top, bottom - height) };
  }
  // 上下空间都不足时保留用户指定的大小，尽量避开猫猫。
  const moreBelow = bottom - below >= cat.y - gap - top;
  return { x: clamp(x, left, right - width), y: clamp(moreBelow ? below : above, top, bottom - height) };
}
const rowHeight = (item) => item.divider ? MENU_SEPARATOR_HEIGHT : MENU_ROW_HEIGHT;

export function layoutPopup(area, point, items) {
  const margin = Math.min(6, Math.floor((Math.min(area.width, area.height) - 2) / 2));
  const left = area.x + margin;
  const right = area.x + area.width - margin;
  const top = area.y + margin;
  const bottom = area.y + area.height - margin;
  const hasChildren = items.some((item) => item.children?.length);
  const width = Math.min(MENU_WIDTH, Math.floor((right - left) / (hasChildren ? 2 : 1)));
  const heightOf = (rows) => Math.min(bottom - top, rows.reduce((height, item) => height + rowHeight(item), 2 * MENU_INSET));
  const height = heightOf(items);

  let x = clamp(point.x, left, right - width);
  const y = clamp(point.y + height <= bottom ? point.y : point.y - height, top, bottom - height);
  const side = hasChildren && x + 2 * width > right ? 'left' : 'right';
  if (side === 'left') x = Math.max(x, left + width);

  let rowY = y + MENU_INSET;
  const children = items.map((item) => {
    const childHeight = item.children?.length ? heightOf(item.children) : 0;
    const rect = childHeight ? {
      x: side === 'left' ? x - width : x + width,
      y: clamp(rowY - MENU_INSET, top, bottom - childHeight),
      width,
      height: childHeight,
    } : null;
    rowY += rowHeight(item);
    return rect;
  });

  const bounds = {
    x: side === 'left' ? x - width : x,
    y: Math.min(y, ...children.map((rect) => rect?.y ?? y)),
    width: hasChildren ? width * 2 : width,
    height: 0,
  };
  bounds.height = Math.max(y + height, ...children.map((rect) => rect ? rect.y + rect.height : y + height)) - bounds.y;
  const relative = (rect) => rect && { ...rect, x: rect.x - bounds.x, y: rect.y - bounds.y };
  return { bounds, side, root: relative({ x, y, width, height }), children: children.map(relative) };
}
