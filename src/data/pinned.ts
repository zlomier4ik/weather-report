// Закреплённые города: список в localStorage, порядок — порядок закрепления.
import type { Place } from './openmeteo';

const KEY = 'atmosfera:pinned';
export const MAX_PINNED = 8;

/** Один и тот же город из поиска и из геолокации совпадает до ~1 км. */
export const samePlace = (a: Place, b: Place) =>
  Math.abs(a.latitude - b.latitude) < 0.01 && Math.abs(a.longitude - b.longitude) < 0.01;

function read(): Place[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((p) => p && typeof p.name === 'string' && Number.isFinite(p.latitude) && Number.isFinite(p.longitude))
      .slice(0, MAX_PINNED);
  } catch {
    return [];
  }
}

let list = read();
const subs = new Set<(l: readonly Place[]) => void>();

function commit(next: Place[]) {
  list = next;
  localStorage.setItem(KEY, JSON.stringify(list));
  subs.forEach((f) => f(list));
}

export const pinned = {
  all: (): readonly Place[] => list,
  has: (p: Place) => list.some((q) => samePlace(q, p)),
  isFull: () => list.length >= MAX_PINNED,
  add(p: Place) {
    if (this.has(p) || this.isFull()) return;
    const { name, region, country, latitude, longitude } = p;
    commit([...list, { name, region, country, latitude, longitude }]);
  },
  remove(p: Place) {
    commit(list.filter((q) => !samePlace(q, p)));
  },
  subscribe(f: (l: readonly Place[]) => void) {
    subs.add(f);
    return () => subs.delete(f);
  },
};

// закрепили в другой вкладке — список обновится и здесь
addEventListener('storage', (e) => {
  if (e.key === KEY) {
    list = read();
    subs.forEach((f) => f(list));
  }
});
