import { CREATE_ITEMS } from '../menu-items.js';

export function menuPoint(event) {
  if (event.type !== 'click' || event.detail !== 0) return { x: event.clientX, y: event.clientY };
  const bounds = event.currentTarget.getBoundingClientRect();
  return { x: bounds.left, y: bounds.bottom };
}

export { CREATE_ITEMS };

export function createSurface(key) {
  if (CREATE_ITEMS.some((item) => item.key === key)) return window.cairn.addWidget(key.slice(4));
}
