import type { SceneParams } from '../data/weather';
import type { Settings } from '../settings';
import { Surface, viewH } from './surface';
import { Precipitation, surfaceOf } from './particles';
import { WeatherAudio } from '../audio/sound';

const KEYS: (keyof SceneParams)[] = [
  'ice', 'melt', 'frost', 'snowCover', 'cloud', 'fog', 'day', 'storm', 'heat', 'wind',
  'rain', 'drizzle', 'snow', 'hail', 'freezeRain', 'sunK', 'temp',
];

export interface FrameState {
  night: number; // 0..1 насколько темно (с учётом настройки)
  flash: number;
  light: { x: number; y: number; r: number; on: number }; // в CSS-пикселях
}

/** Оркестр сцены: погода + настройки → шейдер, частицы, звук, ночная вуаль. */
export class Atmosphere {
  private surface: Surface | null;
  private precip = new Precipitation();
  readonly audio = new WeatherAudio();
  private base: SceneParams | null = null;
  private current: SceneParams | null = null;
  private target: SceneParams | null = null;
  private settings!: Settings;
  private time = 0;
  private last = 0;
  private raf = 0;
  private nextFlash = 3;
  private flashStart = -10;
  private flashPos: [number, number] = [0, 0];
  private flashPower = 1;
  private pointer = { x: innerWidth * 0.5, y: innerHeight * 0.45, nx: 0, ny: 0 };
  private lamp = { x: innerWidth * 0.5, y: innerHeight * 0.45, on: 0 };
  private par = { x: 0, y: 0 };
  onFrame?: (f: FrameState) => void;

  constructor(canvas: HTMLCanvasElement) {
    this.surface = Surface.create(canvas);
    if (!this.surface) document.documentElement.classList.add('no-webgl');
    this.precip.onImpact = (i) => this.audio.impact(i);
    addEventListener('resize', () => this.resize());
    const move = (x: number, y: number) => {
      this.pointer.x = x;
      this.pointer.y = y;
      this.pointer.nx = (x / innerWidth - 0.5) * 2;
      this.pointer.ny = (y / innerHeight - 0.5) * 2;
    };
    addEventListener('pointermove', (e) => move(e.clientX, e.clientY), { passive: true });
    addEventListener('pointerdown', (e) => move(e.clientX, e.clientY), { passive: true });
  }

  private resize() {
    this.surface?.resize();
    this.precip.resize(this.texScale());
  }

  private texScale() {
    const q = this.settings?.quality ?? 'auto';
    return q === 'low' ? 0.5 : q === 'medium' ? 0.75 : 1;
  }

  applySettings(s: Settings, changed: (keyof Settings)[]) {
    const first = !this.settings;
    this.settings = s;
    if (first || changed.includes('quality')) {
      this.surface?.setQuality(s.quality);
      this.precip.resize(this.texScale());
    }
    this.precip.density = (s.calm ? 0.35 : 1) * (s.quality === 'low' ? 0.6 : 1);
    this.audio.setVolumes({ master: s.volume, precip: s.volPrecip, wind: s.volWind, fx: s.volFx });
    if (changed.includes('flashlight') && !first) this.audio.click(s.flashlight);
    if (this.base && changed.some((k) => k === 'precip' || k === 'wind' || k === 'timeMode')) this.retarget(false);
  }

  /** Новая погода (реальная или предпросмотр). */
  setScene(p: SceneParams, instant = false) {
    this.base = { ...p };
    this.retarget(instant);
  }

  private retarget(instant: boolean) {
    const s = this.settings;
    const t = { ...this.base! };
    t.rain *= s.precip;
    t.drizzle *= s.precip;
    t.snow *= s.precip;
    t.hail *= s.precip;
    t.wind = Math.min(1.6, t.wind * s.wind);
    if (s.timeMode === 'day') t.day = 1;
    if (s.timeMode === 'night') t.day = 0;
    this.target = t;
    if (!this.current || instant) {
      this.current = { ...t };
      this.precip.clear();
      this.precip.prefill(t);
    }
  }

  start() {
    const loop = (now: number) => {
      this.raf = requestAnimationFrame(loop);
      const dt = Math.min(0.05, this.last ? (now - this.last) / 1000 : 0.016);
      this.last = now;
      this.frame(dt);
    };
    this.raf = requestAnimationFrame(loop);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        cancelAnimationFrame(this.raf);
        this.last = 0;
      } else this.raf = requestAnimationFrame(loop);
    });
  }

  private frame(dt: number) {
    if (!this.current || !this.target) return;
    const st = this.settings;
    const speed = st.calm ? 0.45 : 1;
    this.time += dt * speed;
    const c = this.current;
    const t = this.target;

    const k = 1 - Math.exp(-dt / 0.9);
    for (const key of KEYS) (c[key] as number) += ((t[key] as number) - (c[key] as number)) * k;
    let da = t.windAngle - c.windAngle;
    da = Math.atan2(Math.sin(da), Math.cos(da));
    c.windAngle += da * k;

    // параллакс: небо дальше всего и сдвигается сильнее частиц
    const pk = 1 - Math.exp(-dt / 0.7);
    const px = st.parallax && !st.calm ? this.pointer.nx * 0.035 : 0;
    const py = st.parallax && !st.calm ? -this.pointer.ny * 0.035 : 0;
    this.par.x += (px - this.par.x) * pk;
    this.par.y += (py - this.par.y) * pk;
    this.precip.parallax = this.par;

    // фонарик: луч догоняет курсор с лёгкой инерцией, включается с мерцанием
    const lk = 1 - Math.exp(-dt / 0.07);
    this.lamp.x += (this.pointer.x - this.lamp.x) * lk;
    this.lamp.y += (this.pointer.y - this.lamp.y) * lk;
    const want = st.flashlight ? 1 : 0;
    this.lamp.on += (want - this.lamp.on) * (1 - Math.exp(-dt / (want ? 0.08 : 0.15)));
    let lampOn = this.lamp.on;
    if (want && this.lamp.on < 0.95) lampOn *= 0.75 + 0.25 * Math.sin(this.time * 90);
    const H = viewH(); // высота холста, а не текущего вьюпорта
    const radiusPx = H * (0.18 + st.flashRadius * 0.35);
    const light: [number, number, number, number] = [
      (this.lamp.x - innerWidth / 2) / H,
      (H / 2 - this.lamp.y) / H,
      radiusPx / H,
      lampOn,
    ];

    const night = (1 - c.day) * st.nightDark;
    const flash = this.lightning(dt);

    this.precip.update(dt * speed, this.time, c);
    const dirty = this.precip.render(c, flash, light);
    this.audio.update(dt, c, surfaceOf(c));

    if (this.surface) {
      this.surface.upload('air', this.precip.air);
      if (dirty.wet) this.surface.upload('wet', this.precip.wet);
      if (dirty.snow) this.surface.upload('snow', this.precip.snow);
      this.surface.adapt(dt); // до render — иначе после смены размера на экран уйдёт пустой кадр
      this.surface.render({ time: this.time, scene: c, night, flash, flashPos: this.flashPos, par: this.par, light });
    }
    this.onFrame?.({ night, flash, light: { x: this.lamp.x, y: this.lamp.y, r: radiusPx, on: lampOn } });
  }

  /** Молния: разряд на небе, двойная-тройная вспышка, гром с задержкой. */
  private lightning(dt: number): number {
    const c = this.current!;
    if (c.storm < 0.4) return 0;
    this.nextFlash -= dt;
    if (this.nextFlash <= 0) {
      this.flashStart = this.time;
      this.nextFlash = (this.settings.calm ? 10 : 5) + Math.random() * 10;
      this.flashPos = this.precip.strike();
      this.flashPower = 0.4 + Math.random() * 0.6;
      this.audio.thunder(this.flashPower);
    }
    const e = this.time - this.flashStart;
    if (e < 0 || e > 1.3) return 0;
    const f = (at: number, len: number, amp: number) => (e >= at && e < at + len ? amp * (1 - (e - at) / len) : 0);
    const v = f(0, 0.1, 1) + f(0.14, 0.12, 0.8) + f(0.34, 0.55, 0.6);
    return Math.min(1, v * c.storm * (this.settings.calm ? 0.4 : 1) * (0.6 + this.flashPower * 0.4));
  }
}
