// Настройки атмосферы: хранятся в localStorage, рассылаются подписчикам.

export type TimeMode = 'auto' | 'day' | 'night';
export type Quality = 'auto' | 'high' | 'medium' | 'low';

export interface Settings {
  precip: number; // множитель осадков 0..2
  wind: number; // множитель ветра 0..2
  timeMode: TimeMode;
  nightDark: number; // 0..1 насколько темнеет сайт ночью
  flashlight: boolean;
  flashRadius: number; // 0..1
  sound: boolean;
  volume: number; // 0..1
  volPrecip: number;
  volWind: number;
  volFx: number;
  quality: Quality;
  parallax: boolean;
  calm: boolean; // «меньше движения»
}

export const DEFAULTS: Settings = {
  precip: 1,
  wind: 1,
  timeMode: 'auto',
  nightDark: 0.6,
  flashlight: false,
  flashRadius: 0.5,
  sound: false,
  volume: 0.7,
  volPrecip: 0.8,
  volWind: 0.6,
  volFx: 0.7,
  quality: 'auto',
  parallax: true,
  calm: matchMedia('(prefers-reduced-motion: reduce)').matches,
};

const KEY = 'atmosfera:settings';
type Listener = (s: Settings, changed: (keyof Settings)[]) => void;

class Store {
  private s: Settings;
  private listeners = new Set<Listener>();

  constructor() {
    let saved: Partial<Settings> = {};
    try {
      saved = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    } catch {
      /* повреждено — берём по умолчанию */
    }
    // звук и фонарик не включаем сами: звук требует жеста пользователя, фонарик — осознанный выбор
    this.s = { ...DEFAULTS, ...saved, sound: false, flashlight: false };
  }

  get(): Readonly<Settings> {
    return this.s;
  }

  set(patch: Partial<Settings>) {
    const changed = (Object.keys(patch) as (keyof Settings)[]).filter((k) => this.s[k] !== patch[k]);
    if (!changed.length) return;
    this.s = { ...this.s, ...patch };
    const { sound: _sound, flashlight: _flashlight, ...persist } = this.s;
    localStorage.setItem(KEY, JSON.stringify(persist));
    this.listeners.forEach((l) => l(this.s, changed));
  }

  reset() {
    this.set({ ...DEFAULTS, sound: this.s.sound, flashlight: false });
  }

  subscribe(l: Listener) {
    this.listeners.add(l);
    l(this.s, Object.keys(this.s) as (keyof Settings)[]);
    return () => this.listeners.delete(l);
  }
}

export const settings = new Store();
