import type { SceneParams } from '../data/weather';
import type { Impact } from '../scene/particles';
import { VOICES, renderHits, renderIceSing, toBuffer } from './synth';

// Звук погоды: настоящие полевые записи (CC0 / общественное достояние, см. public/sounds/CREDITS.md).
// Подложки (дождь, ветер, птицы, сверчки, капель) — бесшовные петли: запись перекрещивается сама с собой
// со случайного места, поэтому повтор не слышен. Гром — отдельные раскаты, выбираются случайно.
// Синтез остался только для града по стеклу/льду и редкого «поющего льда».
// Группы громкости: осадки (precip), ветер (wind), эффекты (fx: гром, капель, живность).

type Surf = 'ice' | 'thaw' | 'glass';
type Group = 'precip' | 'wind' | 'fx';

const rand = (a: number, b: number) => a + Math.random() * (b - a);
const pick = <T,>(a: T[]) => a[(Math.random() * a.length) | 0];
const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

const BASE = `${import.meta.env.BASE_URL}sounds/`;
const THUNDERS = Array.from({ length: 11 }, (_, i) => `thunder-${i + 1}`);

/** Бесшовная петля из записи: перекрывающиеся отрезки с плавным переходом. */
class Loop {
  readonly out: GainNode;
  private buf: AudioBuffer | null = null;
  private loading = false;
  private nextAt = 0;
  private target = 0;
  private live = false;

  constructor(private ctx: AudioContext, private name: string, private load: (n: string) => Promise<AudioBuffer>, dest: AudioNode, private xf = 3) {
    this.out = ctx.createGain();
    this.out.gain.value = 0;
    this.out.connect(dest);
  }

  set(v: number, tau = 0.6) {
    this.target = v;
    if (v > 0.0005 && !this.buf && !this.loading) {
      this.loading = true;
      this.load(this.name)
        .then((b) => (this.buf = b))
        .catch(() => (this.loading = false));
    }
    this.out.gain.setTargetAtTime(v, this.ctx.currentTime, tau);
  }

  /** Вызывать каждый кадр: подкладывает следующий отрезок заранее. */
  tick() {
    const now = this.ctx.currentTime;
    if (!this.buf) return;
    if (this.target <= 0.0005) {
      // тишина: новые отрезки не заводим, текущие доиграют под нулевой громкостью
      if (now > this.nextAt) this.live = false;
      return;
    }
    if (this.live && now < this.nextAt - 0.4) return;
    const dur = this.buf.duration;
    const xf = Math.min(this.xf, dur * 0.2);
    const len = rand(Math.min(dur - xf, Math.max(dur * 0.45, 8)), dur - xf);
    const offset = rand(0, Math.max(0, dur - len - xf));
    const start = this.live ? this.nextAt : now + 0.02;
    const src = this.ctx.createBufferSource();
    src.buffer = this.buf;
    const g = this.ctx.createGain();
    const fadeIn = this.live ? xf : 0.4; // при первом запуске вход короче
    g.gain.setValueAtTime(0, start);
    g.gain.linearRampToValueAtTime(1, start + fadeIn);
    g.gain.setValueAtTime(1, start + len);
    g.gain.linearRampToValueAtTime(0, start + len + xf);
    src.connect(g).connect(this.out);
    src.start(start, offset, len + xf + 0.05);
    this.nextAt = start + len;
    this.live = true;
  }
}

type LoopName = 'rainLight' | 'rainMedium' | 'rainHeavy' | 'drizzle' | 'wind' | 'birds1' | 'birds2' | 'crickets' | 'drips';

export class WeatherAudio {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private groups!: Record<Group, GainNode>;
  private vol = { master: 0.7, precip: 0.8, wind: 0.6, fx: 0.7 };
  private enabled = false;

  private cache = new Map<string, Promise<AudioBuffer>>();
  private loops!: Record<LoopName, Loop>;
  private rainTone!: BiquadFilterNode;
  private windTone!: BiquadFilterNode;
  private hits: Record<string, AudioBuffer[]> = {};
  private impactBudget = 0;
  private timers = { ice: 8, birdSwap: 40 };
  private birdA = true;
  private lastThunder = '';
  private thunderPrefetched = false;

  get on() {
    return this.enabled;
  }

  /** Вызывать только из обработчика жеста пользователя. */
  async enable() {
    if (!this.ctx) this.build();
    await this.ctx!.resume();
    this.enabled = true;
    this.master.gain.setTargetAtTime(this.vol.master, this.ctx!.currentTime, 0.6);
  }

  disable() {
    this.enabled = false;
    if (!this.ctx) return;
    this.master.gain.setTargetAtTime(0, this.ctx.currentTime, 0.15);
    const ctx = this.ctx;
    setTimeout(() => {
      if (!this.enabled) ctx.suspend();
    }, 700);
  }

  setVolumes(v: { master: number; precip: number; wind: number; fx: number }) {
    this.vol = v;
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    if (this.enabled) this.master.gain.setTargetAtTime(v.master, t, 0.1);
    this.groups.precip.gain.setTargetAtTime(v.precip, t, 0.1);
    this.groups.wind.gain.setTargetAtTime(v.wind, t, 0.1);
    this.groups.fx.gain.setTargetAtTime(v.fx, t, 0.1);
  }

  /** Записи грузятся по мере надобности и кешируются. */
  private load = (name: string) => {
    let p = this.cache.get(name);
    if (!p) {
      p = fetch(`${BASE}${name}.mp3`)
        .then((r) => {
          if (!r.ok) throw new Error(`${name}: ${r.status}`);
          return r.arrayBuffer();
        })
        .then((a) => this.ctx!.decodeAudioData(a));
      p.catch(() => this.cache.delete(name));
      this.cache.set(name, p);
    }
    return p;
  };

  private build() {
    const ctx = new AudioContext();
    this.ctx = ctx;

    // мастер: мягкий компрессор, чтобы близкий гром не перегружал
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -10;
    comp.knee.value = 8;
    comp.ratio.value = 3;
    comp.attack.value = 0.005;
    comp.release.value = 0.3;
    comp.connect(ctx.destination);
    this.master = ctx.createGain();
    this.master.gain.value = 0;
    this.master.connect(comp);
    const group = (v: number) => {
      const n = ctx.createGain();
      n.gain.value = v;
      n.connect(this.master);
      return n;
    };
    this.groups = { precip: group(this.vol.precip), wind: group(this.vol.wind), fx: group(this.vol.fx) };

    // дождь записан у окна; по льду звучит звонче, по лужам тающего льда — мягче
    this.rainTone = ctx.createBiquadFilter();
    this.rainTone.type = 'highshelf';
    this.rainTone.frequency.value = 3500;
    this.rainTone.gain.value = 0;
    this.rainTone.connect(this.groups.precip);
    // слабый ветер — глухой шелест, сильный — открытый рёв
    this.windTone = ctx.createBiquadFilter();
    this.windTone.type = 'lowpass';
    this.windTone.frequency.value = 1200;
    this.windTone.Q.value = 0.5;
    this.windTone.connect(this.groups.wind);

    const L = (name: string, dest: AudioNode, xf = 3) => new Loop(ctx, name, this.load, dest, xf);
    this.loops = {
      rainLight: L('rain-light', this.rainTone),
      rainMedium: L('rain-medium', this.rainTone),
      rainHeavy: L('rain-heavy', this.rainTone),
      drizzle: L('drizzle', this.rainTone),
      wind: L('wind', this.windTone, 4),
      birds1: L('birds-1', this.groups.fx, 4),
      birds2: L('birds-2', this.groups.fx, 4),
      crickets: L('crickets', this.groups.fx, 2),
      drips: L('drips', this.groups.fx, 2),
    };

    // град: синтез ударов (подходящих свободных записей нет)
    const mono = (arr: Float32Array[]) => arr.map((c) => toBuffer(ctx, [c]));
    this.hits.hailGlass = mono(renderHits(ctx.sampleRate, VOICES.hailGlass, 8, 0.5));
    this.hits.hailIce = mono(renderHits(ctx.sampleRate, VOICES.hailIce, 8, 0.3));
  }

  // ---------------- кадр ----------------
  update(dt: number, s: SceneParams, surface: Surf) {
    if (!this.ctx || !this.enabled) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const lp = this.loops;

    // ---- дождь: три силы записей перетекают друг в друга ----
    const a = Math.min(1.6, s.rain + s.hail * 0.6);
    lp.rainLight.set(clamp01(1 - Math.abs(a - 0.3) / 0.4) * 1.1);
    lp.rainMedium.set(clamp01(1 - Math.abs(a - 0.8) / 0.45) * 1.3);
    lp.rainHeavy.set(clamp01((a - 0.85) / 0.5) * 1.4);
    lp.drizzle.set(Math.min(1, s.drizzle) * 0.55);
    this.rainTone.gain.setTargetAtTime(surface === 'ice' ? 3 : surface === 'thaw' ? -3 : 0, t, 0.5);

    // ---- ветер: запись порывов на холме ----
    const w = Math.min(1.6, s.wind);
    lp.wind.set(0.15 + w * 0.85 + s.storm * 0.2, 1.2);
    this.windTone.frequency.setTargetAtTime(600 + w * 5000, t, 1.2);

    // ---- капель при оттепели ----
    lp.drips.set(surface === 'thaw' ? 0.25 + s.melt * 0.5 : 0, 1);

    // ---- живность в тихую погоду ----
    const calm = s.rain + s.drizzle + s.snow + s.hail < 0.05 && s.storm < 0.1 && s.wind < 0.9;
    const birds = calm && s.day > 0.6 && s.temp > 4 && s.cloud < 0.85 ? 0.55 * (1 - s.cloud * 0.4) : 0;
    this.timers.birdSwap -= dt;
    if (this.timers.birdSwap <= 0) {
      this.timers.birdSwap = rand(40, 90);
      this.birdA = !this.birdA; // разные «соседи» сменяют друг друга
    }
    lp.birds1.set(this.birdA ? birds : birds * 0.25, 3);
    lp.birds2.set(this.birdA ? birds * 0.25 : birds, 3);
    lp.crickets.set(calm && s.day < 0.35 && s.temp > 10 ? 0.4 + clamp01((s.temp - 10) / 15) * 0.3 : 0, 2);

    for (const l of Object.values(lp)) l.tick();
    // раскаты — заранее, чтобы гром не опоздал за вспышкой
    if (s.storm > 0.05 && !this.thunderPrefetched) {
      this.thunderPrefetched = true;
      THUNDERS.forEach((n) => this.load(n).catch(() => (this.thunderPrefetched = false)));
    }

    this.impactBudget = Math.min(16, this.impactBudget + dt * 16);

    // «поющий лёд» — редкий звук сильного мороза
    this.timers.ice -= dt;
    if (this.timers.ice <= 0) {
      this.timers.ice = rand(10, 24);
      if (surface === 'ice' && s.temp < -3) this.oneShot(toBuffer(ctx, [renderIceSing(ctx.sampleRate)]), rand(0.03, 0.06), rand(-0.7, 0.7), 'fx');
    }
  }

  private oneShot(buf: AudioBuffer, gain: number, pan: number, group: Group = 'precip', rate = 1, when = 0, filter?: BiquadFilterNode) {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = rate;
    const g = ctx.createGain();
    g.gain.value = gain;
    const p = ctx.createStereoPanner();
    p.pan.value = pan;
    let node: AudioNode = src;
    if (filter) node = node.connect(filter);
    node.connect(g).connect(p).connect(this.groups[group]);
    src.start(ctx.currentTime + when);
  }

  /** Отдельные удары: дождь уже есть в записи, остаётся только град. */
  impact(i: Impact) {
    if (!this.ctx || !this.enabled || i.kind !== 'hail' || this.impactBudget < 1) return;
    this.impactBudget--;
    this.oneShot(pick(i.surface === 'glass' ? this.hits.hailGlass : this.hits.hailIce), Math.min(0.4, 0.08 + i.strength * 0.2), i.pan * 0.85, 'precip', rand(0.85, 1.2));
  }

  /** Гром: чем ближе молния (power), тем раньше, громче и ярче; далёкий — глухой и запаздывает. */
  thunder(power: number) {
    if (!this.ctx || !this.enabled) return;
    const ctx = this.ctx;
    const at = ctx.currentTime + 0.15 + (1 - power) * 4 + Math.random() * 0.8; // ~3 с на километр
    let name = pick(THUNDERS);
    if (name === this.lastThunder) name = pick(THUNDERS);
    this.lastThunder = name;
    this.load(name)
      .then((buf) => {
        if (!this.ctx || !this.enabled) return;
        const f = ctx.createBiquadFilter();
        f.type = 'lowpass';
        f.frequency.value = 400 + power * power * 12000;
        this.oneShot(buf, 0.35 + power * 0.65, rand(-0.4, 0.4), 'fx', rand(0.94, 1.03), Math.max(0, at - ctx.currentTime), f);
      })
      .catch(() => {});
  }

  click(on: boolean) {
    if (!this.ctx || !this.enabled) return;
    this.oneShot(this.hits.hailIce[0], 0.1, 0, 'fx', on ? 1.5 : 1.2);
  }
}
