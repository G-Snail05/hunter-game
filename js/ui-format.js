import { WEAR_TOOLS } from './tools.js';

export const TEMP_MIN = -10;
export const TEMP_MAX = 35;

export function temperaturePosition(c) {
  return Math.max(0, Math.min(100, (c - TEMP_MIN) / (TEMP_MAX - TEMP_MIN) * 100));
}

export function temperatureText(c) {
  const n = Math.round(c);
  return (n === 0 ? 0 : n) + '°C';
}

const NON_STACKABLE = new Set([...WEAR_TOOLS, 'waterskin', 'bone_hook', 'clothing']);

export function isStackable(kind, tuning) {
  const item = tuning?.items?.[kind];
  if (item && typeof item.stackable === 'boolean') return item.stackable;
  return !NON_STACKABLE.has(kind);
}

export function inventoryCount(kind, qty, tuning) {
  if (qty === 1 && !isStackable(kind, tuning)) return '';
  return ' ×' + qty;
}

export function randomSeed(current, rng = Math.random) {
  const seed = 1 + Math.floor(rng() * 999999);
  if (seed === Number(current)) return seed === 999999 ? 1 : seed + 1;
  return seed;
}
