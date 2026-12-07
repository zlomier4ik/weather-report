import type { SceneParams } from '../data/weather';
import { frameSize } from './surface';

// Мы смотрим вверх сквозь панель (лёд/стекло) на расстоянии 1. Частица на «глубине» z > 1
// проецируется в x / z: издалека осадки летят из точки схода и растут, пока не коснутся панели.

export type Surface = 'ice' | 'thaw' | 'glass';
export type ImpactKind = 'rain' | 'drizzle' | 'snow' | 'hail' | 'freeze';
export interface Impact {
  kind: ImpactKind;
  pan: number; // -1..1
  strength: number;
  surface: Surface;
}

const enum Kind { Snow, Rain, Drizzle, Hail }

interface Particle {
  kind: Kind;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  size: number;
  rot: number;
  vrot: number;
  seed: number;
  age: number;
  bounces: number;
  sprite: number;
}

interface Drop {
  x: number;
  y: number;
  r: number;
  vx: number;
  vy: number;
  age: number;
  life: number;
  frozen: boolean;
  trail: number;
  dead: boolean;
  spr: number;
  tx: number; // последняя точка мокрого следа
  ty: number;
}

interface Trail {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  w: number;
  age: number;
  life: number;
}

interface Splash {
  x: number;
  y: number;
  r: number;
  age: number;
}

interface Melt {
  x: number;
  y: number;
  size: number;
  rot: number;
  sprite: number;
  age: number;
  dur: number;
}

interface Pellet {
  x: number;
  y: number;
  r: number;
  age: number;
  life: number;
  vx: number; // осколки разлетаются по стеклу
  vy: number;
  spr: number;
  frag: boolean;
}

interface Bolt {
  paths: { pts: number[]; w: number }[];
}

const rand = (a: number, b: number) => a + Math.random() * (b - a);
const Z_FAR = 7;
const CELL = 0.03;

export class Precipitation {
  readonly air = document.createElement('canvas');
  readonly wet = document.createElement('canvas');
  readonly snow = document.createElement('canvas');
  private snowBase = document.createElement('canvas');
  private actx = this.air.getContext('2d')!;
  private wctx = this.wet.getContext('2d')!;
  private sctx = this.snow.getContext('2d')!;
  private bctx = this.snowBase.getContext('2d')!;
  private W = 1;
  private H = 1;

  private particles: Particle[] = [];
  private drops: Drop[] = [];
  private melts: Melt[] = [];
  private pellets: Pellet[] = [];
  private trails: Trail[] = [];
  private splashes: Splash[] = [];
  private bolt: Bolt | null = null;
  private grid = new Map<number, Drop[]>();
  private acc = { snow: 0, rain: 0, drizzle: 0, hail: 0 };
  private fadeAcc = 0;
  private snowDirty = true;
  private wetDirty = true;

  private flakes: HTMLCanvasElement[] = []; // 0..7 — кристаллы, 8..15 — слипшиеся хлопья
  private flakesSoft: HTMLCanvasElement[] = []; // те же, не в фокусе (у самой панели)
  private dropSprites: HTMLCanvasElement[] = [];
  private dot: HTMLCanvasElement;
  private streak: HTMLCanvasElement;
  private hail: HTMLCanvasElement[] = [];
  private stars: HTMLCanvasElement[] = [];
  private patches: HTMLCanvasElement[] = []; // снег, налипший на панель (снизу — мягкие пятна)

  density = 1;
  parallax = { x: 0, y: 0 };
  onImpact?: (i: Impact) => void;

  constructor() {
    for (let i = 0; i < 8; i++) this.flakes.push(makeFlake(i));
    for (let i = 0; i < 8; i++) this.flakes.push(makeClump(i));
    this.flakesSoft = this.flakes.map((f) => blurred(f, 6));
    for (let i = 0; i < 5; i++) this.dropSprites.push(makeDropSprite(i));
    this.dot = makeDot();
    this.streak = makeStreak();
    for (let i = 0; i < 4; i++) this.hail.push(makeHailstone(i));
    for (let i = 0; i < 3; i++) this.stars.push(makeImpactStar(i));
    for (let i = 0; i < 6; i++) this.patches.push(makeSnowPatch(i));
  }

  /** Размер текстур (в пикселях) — общий для воздуха, капель и снега. */
  resize(scale: number) {
    const [w, h] = frameSize(scale);
    if (w === this.W && h === this.H) return;
    const old = document.createElement('canvas');
    old.width = this.snowBase.width;
    old.height = this.snowBase.height;
    old.getContext('2d')!.drawImage(this.snowBase, 0, 0);
    for (const c of [this.air, this.wet, this.snow, this.snowBase]) {
      c.width = w;
      c.height = h;
    }
    this.bctx.drawImage(old, 0, 0, old.width, old.height, (w - old.width * (h / old.height)) / 2, 0, old.width * (h / old.height), h);
    this.W = w;
    this.H = h;
    this.snowDirty = this.wetDirty = true;
  }

  private sx(x: number) {
    return this.W / 2 + x * this.H;
  }
  private sy(y: number) {
    return this.H / 2 - y * this.H;
  }
  private get halfW() {
    return this.W / this.H / 2;
  }

  clear() {
    this.particles.length = 0;
    this.drops.length = 0;
    this.melts.length = 0;
    this.pellets.length = 0;
    this.trails.length = 0;
    this.splashes.length = 0;
    this.bctx.clearRect(0, 0, this.W, this.H);
    this.snowDirty = this.wetDirty = true;
  }

  // ---------------- рождение ----------------
  private spawn(kind: Kind, s: SceneParams, initial = false) {
    const wx = Math.cos(s.windAngle) * s.wind;
    const wy = Math.sin(s.windAngle) * s.wind;
    let vz: number, size: number, drift: number;
    switch (kind) {
      case Kind.Snow: {
        // у нуля снежинки слипаются в крупные хлопья, в мороз — мелкие кристаллы
        const wet = Math.max(0, Math.min(1, (s.temp + 6) / 6));
        vz = -rand(0.7, 1.1) * (1 + s.wind * 0.35) * (1 + wet * 0.25);
        size = (Math.random() < 0.15 ? rand(0.011, 0.016) : rand(0.0045, 0.01)) * (1 + wet * 0.7);
        drift = 0.55; // снег лёгкий — ветер несёт его почти вбок
        break;
      }
      case Kind.Rain:
        vz = -rand(9, 12.5);
        size = rand(0.8, 1.3);
        drift = 3.6; // наклон струй = скорость ветра / скорость падения
        break;
      case Kind.Drizzle:
        vz = -rand(4, 5.5);
        size = rand(0.45, 0.75);
        drift = 2.2;
        break;
      default:
        vz = -rand(6.5, 8.5);
        size = 0.008 + Math.pow(Math.random(), 2.2) * 0.017; // мелких много, крупных мало
        drift = 2;
    }
    const z = initial ? rand(1.05, Z_FAR) : Z_FAR;
    const T = (z - 1) / -vz;
    // порывы: у каждой частицы немного свой снос
    const g = rand(0.8, 1.2);
    const vx = wx * drift * g;
    const vy = wy * drift * g;
    const lx = rand(-this.halfW - 0.04, this.halfW + 0.04);
    const ly = rand(-0.54, 0.54);
    this.particles.push({
      kind, x: lx - vx * T, y: ly - vy * T, z, vx, vy, vz, size,
      rot: Math.random() * 6.28, vrot: rand(-1.2, 1.2), seed: Math.random() * 1000,
      age: initial ? 2 : 0, bounces: 0,
      sprite: kind === Kind.Snow ? snowSprite(s.temp) : (Math.random() * 4) | 0,
    });
  }

  prefill(s: SceneParams) {
    const n = (r: number, per: number) => Math.round(Math.min(2, r) * per * this.density);
    for (let i = 0; i < n(s.snow, 900); i++) this.spawn(Kind.Snow, s, true);
    for (let i = 0; i < n(s.rain, 560); i++) this.spawn(Kind.Rain, s, true);
    for (let i = 0; i < n(s.drizzle, 300); i++) this.spawn(Kind.Drizzle, s, true);
    // немного капель уже лежит на стекле
    const surf = surfaceOf(s);
    if (surf !== 'ice' && (s.rain > 0.05 || s.drizzle > 0.05)) {
      const k = Math.round((s.rain + s.drizzle * 0.6) * 260 * this.density);
      for (let i = 0; i < k; i++) this.addDrop(rand(-this.halfW, this.halfW), rand(-0.5, 0.5), rand(0.0015, 0.007), surf, false);
    }
  }

  // ---------------- капли на панели ----------------
  private key(x: number, y: number) {
    return (Math.floor(x / CELL) + 1000) * 4096 + (Math.floor(y / CELL) + 1000);
  }

  private rebuildGrid() {
    this.grid.clear();
    for (const d of this.drops) {
      if (d.dead) continue;
      const k = this.key(d.x, d.y);
      const cell = this.grid.get(k);
      if (cell) cell.push(d);
      else this.grid.set(k, [d]);
    }
  }

  /** Сливает каплю с соседями; возвращает true, если её поглотили. */
  private mergeInto(d: Drop) {
    const cx = Math.floor(d.x / CELL);
    const cy = Math.floor(d.y / CELL);
    for (let i = -1; i <= 1; i++)
      for (let j = -1; j <= 1; j++) {
        const cell = this.grid.get((cx + i + 1000) * 4096 + (cy + j + 1000));
        if (!cell) continue;
        for (const o of cell) {
          if (o === d || o.dead || o.frozen !== d.frozen) continue;
          const dx = o.x - d.x;
          const dy = o.y - d.y;
          const rr = (o.r + d.r) * 0.85;
          if (dx * dx + dy * dy > rr * rr) continue;
          const big = o.r >= d.r ? o : d;
          const small = big === o ? d : o;
          const a1 = big.r * big.r;
          const a2 = small.r * small.r;
          big.x = (big.x * a1 + small.x * a2) / (a1 + a2);
          big.y = (big.y * a1 + small.y * a2) / (a1 + a2);
          big.r = Math.min(0.016, Math.sqrt(a1 + a2));
          big.age = Math.min(big.age, small.age);
          small.dead = true;
          if (small === d) return true;
        }
      }
    return false;
  }

  private addDrop(x: number, y: number, r: number, surf: Surface, frozen: boolean) {
    const d: Drop = {
      x, y, r, vx: 0, vy: 0, age: 0,
      life: frozen ? rand(80, 140) : surf === 'glass' ? rand(30, 55) : rand(18, 30),
      frozen, trail: 0, dead: false, spr: (Math.random() * 5) | 0, tx: x, ty: y,
    };
    if (!this.mergeInto(d)) {
      this.drops.push(d);
      const k = this.key(x, y);
      const cell = this.grid.get(k);
      if (cell) cell.push(d);
      else this.grid.set(k, [d]);
    }
    this.wetDirty = true;
  }

  // ---------------- молния ----------------
  /** Новая молния; возвращает центр вспышки в мировых координатах. */
  strike(): [number, number] {
    const x0 = rand(-this.halfW * 0.8, this.halfW * 0.8);
    const y0 = rand(-0.35, 0.35);
    const paths: Bolt['paths'] = [];
    const branch = (x: number, y: number, ang: number, n: number, w: number) => {
      const pts = [x, y];
      for (let i = 0; i < n; i++) {
        ang += rand(-0.7, 0.7);
        const len = rand(0.025, 0.06) * (w > 1 ? 1 : 0.7);
        x += Math.cos(ang) * len;
        y += Math.sin(ang) * len;
        pts.push(x, y);
        if (w > 0.6 && Math.random() < 0.18) branch(x, y, ang + rand(-1.2, 1.2), (n - i) >> 1, w * 0.5);
      }
      paths.push({ pts, w });
    };
    const a = Math.random() * Math.PI * 2;
    branch(x0, y0, a, 14, 1.6);
    branch(x0, y0, a + Math.PI + rand(-0.5, 0.5), 9, 1.1);
    this.bolt = { paths };
    return [x0 * 0.9, y0 * 0.9];
  }

  // ---------------- кадр: физика ----------------
  update(dt: number, time: number, s: SceneParams) {
    const d = this.density;
    this.acc.snow += s.snow * 130 * d * dt;
    this.acc.rain += s.rain * 620 * d * dt;
    this.acc.drizzle += s.drizzle * 260 * d * dt;
    this.acc.hail += s.hail * 28 * d * dt;
    for (; this.acc.snow >= 1; this.acc.snow--) this.spawn(Kind.Snow, s);
    for (; this.acc.rain >= 1; this.acc.rain--) this.spawn(Kind.Rain, s);
    for (; this.acc.drizzle >= 1; this.acc.drizzle--) this.spawn(Kind.Drizzle, s);
    for (; this.acc.hail >= 1; this.acc.hail--) this.spawn(Kind.Hail, s);

    const surf = surfaceOf(s);
    this.rebuildGrid();

    const ps = this.particles;
    for (let i = ps.length - 1; i >= 0; i--) {
      const p = ps[i];
      p.age += dt;
      if (p.kind === Kind.Snow) {
        p.x += (p.vx + Math.sin(time * 1.1 + p.seed) * 0.02) * dt;
        p.y += (p.vy + Math.cos(time * 0.8 + p.seed * 1.7) * 0.016) * dt;
        p.rot += p.vrot * dt;
      } else {
        p.x += p.vx * dt;
        p.y += p.vy * dt;
      }
      if (p.kind === Kind.Hail && p.bounces > 0) p.vz -= 14 * dt; // тяжесть тянет обратно к панели
      p.z += p.vz * dt;
      if (p.z > 1) continue;

      // ---- касание панели ----
      p.z = 1;
      const pan = Math.max(-1, Math.min(1, p.x / this.halfW));
      let remove = true;
      switch (p.kind) {
        case Kind.Snow:
          // снизу налипшая снежинка — мягкое светлое пятно, а не чёткий узор: её видно сквозь лёд
          if (surf === 'ice') this.stamp(this.patches[(Math.random() * 6) | 0], p.x, p.y, p.size * 1.3, p.rot, rand(0.3, 0.55));
          else this.melts.push({ x: p.x, y: p.y, size: p.size, rot: p.rot, sprite: p.sprite, age: 0, dur: surf === 'glass' ? rand(0.5, 0.9) : rand(1.4, 2.4) });
          this.onImpact?.({ kind: 'snow', pan, strength: p.size * 60, surface: surf });
          break;
        case Kind.Rain:
        case Kind.Drizzle: {
          const big = p.kind === Kind.Rain;
          const r = big ? rand(0.0025, 0.0055) : rand(0.0012, 0.0028);
          const freeze = surf === 'ice' && s.freezeRain > 0.5;
          if (surf === 'ice' && !freeze) {
            // сухой морозный лёд без ледяного дождя: капля разбивается брызгами
            this.addDrop(p.x, p.y, r * 0.6, 'thaw', false);
          } else {
            this.addDrop(p.x, p.y, r, surf, freeze);
            if (freeze) this.stamp(this.stars[(Math.random() * 3) | 0], p.x, p.y, r * 1.6, Math.random() * 6, 0.22);
          }
          if (big && !freeze && surf !== 'ice') this.splashes.push({ x: p.x, y: p.y, r: r * rand(1.6, 2.4), age: 0 });
          // корона брызг: удар разбрасывает мелкие капельки кольцом
          if (big && Math.random() < 0.75) {
            const n = 3 + ((Math.random() * 5) | 0);
            const a0 = Math.random() * 6.28;
            for (let k = 0; k < n; k++) {
              const a = a0 + (k / n) * 6.28 + rand(-0.4, 0.4);
              const dist = rand(0.005, 0.026);
              this.addDrop(p.x + Math.cos(a) * dist, p.y + Math.sin(a) * dist, rand(0.0004, 0.0012), surf, freeze);
            }
          }
          this.onImpact?.({ kind: freeze ? 'freeze' : big ? 'rain' : 'drizzle', pan, strength: big ? 1 : 0.4, surface: surf });
          break;
        }
        case Kind.Hail:
          this.onImpact?.({ kind: 'hail', pan, strength: p.size * 90, surface: surf });
          if (p.bounces === 0) {
            // во льду — белый скол с трещинами; на стекле — облачко ледяной крошки
            if (surf === 'ice') this.stamp(this.stars[(Math.random() * 3) | 0], p.x, p.y, p.size * 2.6, Math.random() * 6, 0.75);
            else this.stamp(this.dot, p.x, p.y, p.size * 0.8, 0, 0.2);
            // осколки разлетаются и катятся по панели
            const nf = Math.random() < 0.65 ? 2 + ((Math.random() * 5) | 0) : 0;
            for (let k = 0; k < nf; k++) {
              const a = Math.random() * 6.28;
              const sp = rand(0.03, 0.14);
              this.pellets.push({
                x: p.x, y: p.y, r: p.size * rand(0.14, 0.32), age: 0, life: rand(0.6, 1.6) * (surf === 'ice' ? 2.5 : 1),
                vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, spr: (Math.random() * 4) | 0, frag: true,
              });
            }
          }
          if (p.bounces < 2) {
            p.bounces++;
            p.z = 1.0001;
            p.vz = rand(2.2, 3.4) / p.bounces;
            p.vx = rand(-0.06, 0.06);
            p.vy = rand(-0.06, 0.06);
            remove = false;
          } else
            this.pellets.push({
              x: p.x, y: p.y, r: p.size, age: 0, life: surf === 'ice' ? rand(10, 16) : rand(4, 7),
              vx: rand(-0.012, 0.012), vy: rand(-0.012, 0.012), spr: p.sprite, frag: false,
            });
          break;
      }
      if (remove) {
        ps[i] = ps[ps.length - 1];
        ps.pop();
      }
    }

    // ---- тающие снежинки → капли ----
    for (let i = this.melts.length - 1; i >= 0; i--) {
      const m = this.melts[i];
      m.age += dt;
      if (m.age >= m.dur) {
        this.addDrop(m.x, m.y, Math.max(0.0015, m.size * 0.42), surf === 'ice' ? 'thaw' : surf, false);
        this.melts[i] = this.melts[this.melts.length - 1];
        this.melts.pop();
      }
    }
    for (let i = this.pellets.length - 1; i >= 0; i--) {
      const p = this.pellets[i];
      p.age += dt * (surf === 'ice' ? 1 : 1.6);
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      const fr = Math.exp(-dt * (p.frag ? 3.5 : 1.2)); // трение о панель
      p.vx *= fr;
      p.vy *= fr;
      if (p.age > p.life) {
        if (surf !== 'ice' && (!p.frag || Math.random() < 0.4)) this.addDrop(p.x, p.y, p.r * 0.5, surf, false);
        this.pellets[i] = this.pellets[this.pellets.length - 1];
        this.pellets.pop();
      }
    }

    // ---- капли: стекают по стеклу, сливаются, испаряются, замерзают ----
    const slideOK = surf === 'glass';
    for (const dr of this.drops) {
      if (dr.dead) continue;
      dr.age += dt;
      if (surf === 'ice' && s.freezeRain < 0.5 && !dr.frozen && dr.r > 0.0015) dr.frozen = true; // мороз — капли застывают
      if (surf !== 'ice' && dr.frozen) {
        dr.frozen = false;
        dr.life = Math.max(dr.life, dr.age + rand(10, 20));
      }
      if (slideOK && !dr.frozen && dr.r > 0.0062) {
        const target = -(dr.r - 0.005) * 22;
        dr.vy += (target - dr.vy) * Math.min(1, dt * 3);
        dr.vx = Math.sin(time * 2.3 + dr.x * 90) * 0.012;
        dr.x += dr.vx * dt;
        dr.y += dr.vy * dt;
        dr.trail += Math.abs(dr.vy * dt);
        if (dr.trail > 0.012) {
          dr.trail = 0;
          if (Math.random() < 0.7) {
            const tr = dr.r * rand(0.18, 0.32);
            const tx = dr.x + rand(-0.001, 0.001);
            const ty = dr.y + dr.r * 1.2;
            this.drops.push({ x: tx, y: ty, r: tr, vx: 0, vy: 0, age: 0, life: rand(6, 14), frozen: false, trail: 0, dead: false, spr: (Math.random() * 5) | 0, tx, ty });
            dr.r = Math.sqrt(Math.max(1e-7, dr.r * dr.r - tr * tr * 0.6));
          }
        }
        // мокрый след: вода заполняет матовую шероховатость, и стекло за каплей становится прозрачным
        const mx = dr.x - dr.tx;
        const my = dr.y - dr.ty;
        if (mx * mx + my * my > 0.004 * 0.004) {
          // след уже капли: вода тянется узкой дорожкой и потом рвётся на бусинки
          this.trails.push({ x1: dr.tx, y1: dr.ty, x2: dr.x, y2: dr.y, w: dr.r * rand(0.5, 0.75), age: 0, life: rand(5, 9) });
          dr.tx = dr.x;
          dr.ty = dr.y;
        }
        if (this.mergeInto(dr)) continue;
        if (dr.y < -0.6) dr.dead = true;
        this.wetDirty = true;
      } else dr.vy = 0;
      if (!dr.frozen && dr.age > dr.life) dr.dead = true;
    }
    if (this.drops.some((x) => x.dead)) {
      this.drops = this.drops.filter((x) => !x.dead);
      this.wetDirty = true;
    }
    for (let i = this.trails.length - 1; i >= 0; i--) {
      const t = this.trails[i];
      t.age += dt;
      if (t.age > t.life) {
        this.trails[i] = this.trails[this.trails.length - 1];
        this.trails.pop();
      }
    }
    if (this.trails.length > 2500) this.trails.splice(0, this.trails.length - 2500);
    for (let i = this.splashes.length - 1; i >= 0; i--) {
      if ((this.splashes[i].age += dt) > 0.16) {
        this.splashes[i] = this.splashes[this.splashes.length - 1];
        this.splashes.pop();
      }
    }
    if (this.trails.length || this.splashes.length) this.wetDirty = true;
    if (this.drops.length > 1400) {
      this.drops.sort((a, b) => b.r - a.r);
      this.drops.length = 1400;
    }

    // ---- налипший снег медленно уходит, при потеплении — быстро ----
    const fadeRate = surf === 'ice' ? (s.snow > 0.05 ? 0.004 : 0.012) : 0.3;
    this.fadeAcc += fadeRate * dt;
    if (this.fadeAcc >= 0.02) {
      this.bctx.save();
      this.bctx.globalCompositeOperation = 'destination-out';
      this.bctx.fillStyle = `rgba(0,0,0,${this.fadeAcc})`;
      this.bctx.fillRect(0, 0, this.W, this.H);
      this.bctx.restore();
      this.fadeAcc = 0;
      this.snowDirty = true;
    }
    if (this.melts.length || this.pellets.length || this.drops.length) this.wetDirty = true;
    if (this.melts.length || this.pellets.length) this.snowDirty = true;
  }

  private stamp(img: HTMLCanvasElement, x: number, y: number, size: number, rot: number, alpha: number) {
    const px = Math.max(1.5, size * this.H);
    const c = this.bctx;
    c.save();
    c.globalAlpha = alpha;
    c.translate(this.sx(x), this.sy(y));
    c.rotate(rot);
    c.drawImage(img, -px, -px, px * 2, px * 2);
    c.restore();
    this.snowDirty = true;
  }

  // ---------------- кадр: рисование текстур ----------------
  /** Возвращает, какие текстуры изменились. */
  render(s: SceneParams, flash: number, light: [number, number, number, number]) {
    this.drawAir(s, flash, light);
    let wet = false;
    let snow = false;
    if (this.wetDirty) {
      this.drawWet();
      this.wetDirty = false;
      wet = true;
    }
    if (this.snowDirty) {
      this.drawSnow();
      this.snowDirty = false;
      snow = true;
    }
    return { wet, snow };
  }

  private drawAir(s: SceneParams, flash: number, light: [number, number, number, number]) {
    const c = this.actx;
    const W = this.W;
    const H = this.H;
    c.clearRect(0, 0, W, H);
    const day = s.day;
    // снизу на фоне светлого неба осадки — тёмные силуэты, ночью — светлые
    const tone = (a: number, b: number) => Math.round(a + (b - a) * day);
    const flakeRGB = `${tone(205, 112)},${tone(214, 124)},${tone(232, 142)}`;
    const rainRGB = `${tone(190, 58)},${tone(205, 70)},${tone(230, 88)}`;
    const par = this.parallax;
    const proj = (x: number, z: number, parv: number) => x / z - parv * (1 - 1 / z) / 0.9;
    const [lx, ly, lr, lw] = light;

    // молния — далеко в небе
    if (this.bolt && flash > 0.02) {
      c.lineCap = 'round';
      c.lineJoin = 'round';
      for (const [width, alpha, col] of [[10, 0.06, '160,180,255'], [4, 0.22, '190,205,255'], [1.6, 0.95, '245,248,255']] as const) {
        for (const path of this.bolt.paths) {
          c.beginPath();
          for (let i = 0; i < path.pts.length; i += 2) {
            const x = this.sx(path.pts[i] - par.x / 0.9);
            const y = this.sy(path.pts[i + 1] - par.y / 0.9);
            if (i === 0) c.moveTo(x, y);
            else c.lineTo(x, y);
          }
          c.strokeStyle = `rgba(${col},${alpha * flash})`;
          c.lineWidth = width * path.w * (H / 900);
          c.stroke();
        }
      }
    } else if (flash <= 0.02) this.bolt = null;

    // дождь: каждая капля — смазанный штрих от точки схода к нам.
    // У самой панели капли не в фокусе: шире и прозрачнее; вдали тонкие и тают в дымке.
    const k900 = H / 900;
    const streak = this.tintedSprite('streak', this.streak, rainRGB);
    for (const p of this.particles) {
      if (p.kind !== Kind.Rain && p.kind !== Kind.Drizzle) continue;
      const rain = p.kind === Kind.Rain;
      // длина смаза — инерция зрения (~1/15 с): глаз видит каплю чертой, а не точкой
      const len = rain ? 0.6 : 0.26;
      const x1 = this.sx(proj(p.x, p.z, par.x));
      const y1 = this.sy(proj(p.y, p.z, par.y));
      const z2 = Math.min(Z_FAR, p.z + len);
      const back = (z2 - p.z) / -p.vz;
      const x2 = this.sx(proj(p.x - p.vx * back, z2, par.x));
      const y2 = this.sy(proj(p.y - p.vy * back, z2, par.y));
      const dx = x1 - x2;
      const dy = y1 - y2;
      const L0 = Math.hypot(dx, dy);
      if (L0 < 0.5) continue;
      // смаз не длиннее 12% кадра, а свет капли размазан по всей длине: длинный штрих бледнее.
      // Без этого у панели капли тянутся лучами из точки схода — «гиперпрыжок».
      const L = Math.min(L0, H * 0.12);
      const spread = Math.min(1, Math.sqrt((H * 0.04) / L0));
      const near = Math.min(1, 1.6 / p.z);
      const defocus = smooth(1.5, 1.05, p.z);
      // вдали капли тонут в дождевой дымке; ночью их видно только в отсветах
      const haze = Math.min(1, (Z_FAR - p.z) / 3.5) * Math.min(1, p.age / 0.15);
      const w = (rain ? 2.6 : 1.6) * k900 * (0.4 + near) * (1 + defocus * 2.2);
      const a = ((rain ? 0.7 : 0.42) * (0.25 + 0.75 * near * near) * (1 - defocus * 0.6) * haze) * spread * (0.12 + 0.88 * day) + flash * 0.14 * near * spread;
      const ux = dx / L;
      const uy = dy / L;
      c.globalAlpha = Math.min(1, a);
      c.setTransform(-uy, ux, ux, uy, x1 - ux * L, y1 - uy * L);
      c.drawImage(streak, -w / 2, 0, w, L + w * 0.6);
    }
    c.setTransform(1, 0, 0, 1, 0, 0);

    // снег и град
    const hailTrail = this.tintedSprite('hail', this.streak, `${tone(225, 205)},${tone(232, 212)},${tone(242, 222)}`);
    for (const p of this.particles) {
      if (p.kind !== Kind.Snow && p.kind !== Kind.Hail) continue;
      const x = this.sx(proj(p.x, p.z, par.x));
      const y = this.sy(proj(p.y, p.z, par.y));
      const sz = (p.size / p.z) * H;
      if (x < -sz * 2 || x > W + sz * 2 || y < -sz * 2 || y > H + sz * 2) continue;
      const haze = Math.min(1, (Z_FAR - p.z) / 2.5) * Math.min(1, p.age / 0.4);
      if (p.kind === Kind.Hail) {
        // градина летит быстро: короткий смаз за ней, потом сам ледяной шарик
        if (p.bounces === 0) {
          const z2 = Math.min(Z_FAR, p.z + 0.16);
          const tx = this.sx(proj(p.x, z2, par.x));
          const ty = this.sy(proj(p.y, z2, par.y));
          const dx = x - tx;
          const dy = y - ty;
          const L = Math.hypot(dx, dy);
          if (L > 1) {
            const w = sz * 1.5;
            c.globalAlpha = haze * 0.35;
            c.setTransform(-dy / L, dx / L, dx / L, dy / L, tx, ty);
            c.drawImage(hailTrail, -w / 2, 0, w, L);
            c.setTransform(1, 0, 0, 1, 0, 0);
          }
        }
        c.globalAlpha = haze * (0.55 + 0.45 * day);
        c.save();
        c.translate(x, y);
        c.rotate(p.rot + p.age * p.vrot * 3);
        c.drawImage(this.hail[p.sprite], -sz, -sz, sz * 2, sz * 2);
        c.restore();
        continue;
      }
      // у панели снежинка в луче фонарика вспыхивает
      let a = haze * (0.55 + 0.45 / p.z);
      if (lw > 0 && p.z < 3) {
        const dx = proj(p.x, p.z, par.x) - lx;
        const dy = proj(p.y, p.z, par.y) - ly;
        a = Math.min(1, a + lw * Math.max(0, 1 - Math.sqrt(dx * dx + dy * dy) / lr) * 0.5);
      }
      if (sz < 2.4) {
        // далёкие снежинки — мягкие точки
        const d = Math.max(1.3, sz * 1.4);
        c.globalAlpha = a * Math.min(1, sz / 1.6);
        c.drawImage(this.tintedDot(flakeRGB), x - d, y - d, d * 2, d * 2);
      } else {
        // глубина резкости: у самой панели хлопья крупные и мягкие, дальше — резкие
        const focus = smooth(1.75, 1.08, p.z);
        const r = sz * (1 + focus * 0.45);
        c.globalAlpha = a * (1 - focus * 0.45);
        // снежинка кувыркается: видна то плашмя, то ребром
        const tumble = 0.35 + 0.65 * Math.abs(Math.cos(p.age * (0.9 + (p.seed % 1.3)) + p.seed));
        c.save();
        c.translate(x, y);
        c.rotate(p.rot);
        c.scale(1, tumble);
        c.drawImage(this.tinted(p.sprite, flakeRGB, focus > 0.3), -r, -r, r * 2, r * 2);
        c.restore();
      }
    }
    c.globalAlpha = 1;
  }

  private spriteCache = new Map<string, HTMLCanvasElement>();
  /** Перекрашенная копия белого спрайта (цвет зависит от времени суток) — кешируется. */
  private tintedSprite(name: string, src: HTMLCanvasElement, rgb: string) {
    const step = rgb.split(',').map((v) => Math.round(Number(v) / 10) * 10).join(',');
    const key = `${name}|${step}`;
    let c = this.spriteCache.get(key);
    if (!c) {
      if (this.spriteCache.size > 300) this.spriteCache.clear();
      c = document.createElement('canvas');
      c.width = src.width;
      c.height = src.height;
      const x = c.getContext('2d')!;
      x.drawImage(src, 0, 0);
      x.globalCompositeOperation = 'source-in';
      x.fillStyle = `rgb(${step})`;
      x.fillRect(0, 0, c.width, c.height);
      this.spriteCache.set(key, c);
    }
    return c;
  }

  private dotCache: { key: string; c: HTMLCanvasElement } | null = null;
  private tintedDot(rgb: string) {
    if (this.dotCache?.key === rgb) return this.dotCache.c;
    const c = document.createElement('canvas');
    c.width = c.height = this.dot.width;
    const x = c.getContext('2d')!;
    x.drawImage(this.dot, 0, 0);
    x.globalCompositeOperation = 'source-in';
    x.fillStyle = `rgb(${rgb})`;
    x.fillRect(0, 0, c.width, c.height);
    this.dotCache = { key: rgb, c };
    return c;
  }

  private tinted(i: number, rgb: string, soft = false) {
    return this.tintedSprite(`${soft ? 's' : 'f'}${i}`, soft ? this.flakesSoft[i] : this.flakes[i], rgb);
  }

  private drawWet() {
    const c = this.wctx;
    c.clearRect(0, 0, this.W, this.H);
    // плёнка воды: нормаль плоская (128,128), толщина 0 — только прозрачность
    c.lineCap = 'round';
    for (const t of this.trails) {
      const k = t.age / t.life;
      c.strokeStyle = `rgba(128,128,0,${(0.5 * (1 - k * k)).toFixed(3)})`;
      c.lineWidth = Math.max(0.8, t.w * this.H * 2 * (1 - k * 0.55)); // высыхает с краёв
      c.beginPath();
      c.moveTo(this.sx(t.x1), this.sy(t.y1));
      c.lineTo(this.sx(t.x2), this.sy(t.y2));
      c.stroke();
    }
    // удар капли: она расплющивается и разлетается кольцом
    for (const sp of this.splashes) {
      const k = sp.age / 0.16;
      const r = sp.r * this.H * (0.5 + 1.3 * Math.sqrt(k));
      c.globalAlpha = (1 - k) * 0.85;
      c.drawImage(this.dropSprites[0], this.sx(sp.x) - r, this.sy(sp.y) - r * 0.9, r * 2, r * 1.8);
    }
    c.globalAlpha = 1;
    for (const d of this.drops) {
      const px = d.r * this.H;
      if (px < 0.6) continue;
      // при испарении капля сжимается
      const k = d.frozen ? 1 : Math.min(1, (d.life - d.age) / (d.life * 0.3));
      const r = px * Math.max(0.35, k);
      const stretch = d.vy < -0.01 ? 1 + Math.min(0.5, -d.vy * 3) : 1;
      // крупные капли растекаются неровно; мелкие почти круглые
      const spr = d.r > 0.004 ? 1 + (d.spr % 4) : 0;
      c.drawImage(this.dropSprites[spr], this.sx(d.x) - r, this.sy(d.y) - r * stretch * 0.8, r * 2, r * 2 * stretch);
    }
  }

  private drawSnow() {
    const c = this.sctx;
    c.clearRect(0, 0, this.W, this.H);
    c.drawImage(this.snowBase, 0, 0);
    for (const m of this.melts) {
      const k = m.age / m.dur;
      const px = Math.max(1.5, m.size * this.H * (1 - k * 0.5));
      c.save();
      c.globalAlpha = (1 - k) * 0.9;
      c.translate(this.sx(m.x), this.sy(m.y));
      c.rotate(m.rot);
      c.drawImage(this.patches[m.sprite % 6], -px, -px, px * 2, px * 2); // тающий снег — мокрая каша
      c.restore();
    }
    for (const p of this.pellets) {
      const k = p.age / p.life;
      const px = Math.max(1, p.r * this.H * (1 - k * 0.6));
      c.globalAlpha = 1 - k * k;
      c.drawImage(this.hail[p.spr], this.sx(p.x) - px, this.sy(p.y) - px, px * 2, px * 2);
    }
    c.globalAlpha = 1;
  }
}

/** Чем холоднее, тем чаще отдельные кристаллы; у нуля — только слипшиеся хлопья. */
function snowSprite(temp: number) {
  const cold = Math.max(0, Math.min(1, (-temp - 3) / 10));
  return Math.random() < 0.12 + 0.5 * cold ? (Math.random() * 8) | 0 : 8 + ((Math.random() * 8) | 0);
}

export function surfaceOf(s: SceneParams): Surface {
  if (s.ice <= 0.5) return 'glass';
  return s.melt < 0.3 ? 'ice' : 'thaw';
}

// ---------------- спрайты ----------------
// Всё рисуется один раз при запуске в 2–4 раза крупнее, чем видно на экране,
// поэтому и на 2K-экране спрайты остаются резкими.
function canvas(size: number, h = size) {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = h;
  return [c, c.getContext('2d')!] as const;
}

function rng(seed: number) {
  let s = (seed * 9301 + 49297) % 233280;
  return () => (s = (s * 9301 + 49297) % 233280) / 233280;
}

/** Размытая копия спрайта (глубина резкости): уменьшаем по шагам и растягиваем обратно — работает в любом браузере. */
function blurred(src: HTMLCanvasElement, k: number) {
  let cur: HTMLCanvasElement = src;
  let size = src.width;
  while (size / 2 >= src.width / k && size > 8) {
    size = Math.round(size / 2);
    const [c, x] = canvas(size);
    x.imageSmoothingQuality = 'high';
    x.drawImage(cur, 0, 0, size, size);
    cur = c;
  }
  const [c, x] = canvas(src.width);
  x.imageSmoothingQuality = 'high';
  x.drawImage(cur, 0, 0, src.width, src.width);
  return c;
}

/**
 * Звёздчатый дендрит: шесть рук с боковыми ветками второго и третьего порядка.
 * Руки чуть различаются, одна бывает обломана — как у настоящих кристаллов.
 */
function makeFlake(seed: number) {
  const N = 192;
  const [c, x] = canvas(N);
  const r = rng(seed + 1);
  x.translate(N / 2, N / 2);
  x.strokeStyle = '#fff';
  x.fillStyle = '#fff';
  x.lineCap = 'round';
  x.lineJoin = 'round';
  const arm = N * 0.44;
  const plate = seed % 4 === 3; // широкие «секторные» пластинки
  const side = Array.from({ length: 3 + Math.floor(r() * 3) }, () => ({ at: 0.22 + r() * 0.62, len: 0.18 + r() * 0.32 }));
  side.sort((a, b) => a.at - b.at);
  const broken = r() < 0.4 ? Math.floor(r() * 6) : -1;
  const twig = (len: number, w: number, depth: number) => {
    x.lineWidth = w;
    x.beginPath();
    x.moveTo(0, 0);
    x.lineTo(0, -len);
    x.stroke();
    if (depth <= 0) return;
    const n = 2 + Math.floor(len / 14);
    for (let k = 1; k <= n; k++) {
      const y = -len * (k / (n + 1));
      const l = len * 0.32 * (1 - k / (n + 2));
      for (const sgn of [-1, 1]) {
        x.save();
        x.translate(0, y);
        x.rotate(sgn * (Math.PI / 3));
        twig(l, w * 0.6, depth - 1);
        x.restore();
      }
    }
  };
  for (let i = 0; i < 6; i++) {
    x.save();
    x.rotate((i * Math.PI) / 3 + (r() - 0.5) * 0.05);
    const L = arm * (i === broken ? 0.45 + r() * 0.2 : 0.9 + r() * 0.1);
    if (plate) {
      x.globalAlpha = 0.28;
      x.beginPath();
      x.moveTo(0, 0);
      x.lineTo(-L * 0.28, -L * 0.62);
      x.lineTo(0, -L * 0.98);
      x.lineTo(L * 0.28, -L * 0.62);
      x.closePath();
      x.fill();
      x.globalAlpha = 1;
    }
    x.lineWidth = 3.2;
    x.beginPath();
    x.moveTo(0, 0);
    x.lineTo(0, -L);
    x.stroke();
    for (const b of side) {
      if (b.at > L / arm) continue;
      const len = arm * b.len * (plate ? 0.55 : 1);
      for (const sgn of [-1, 1]) {
        x.save();
        x.translate(0, -arm * b.at);
        x.rotate(sgn * (Math.PI / 3));
        twig(len, 2.2, plate ? 0 : 1);
        x.restore();
      }
    }
    // изморозь: крошечные капельки, намёрзшие на руку
    x.globalAlpha = 0.8;
    for (let k = 0; k < 5; k++) {
      x.beginPath();
      x.arc((r() - 0.5) * 7, -r() * L, 0.8 + r() * 1.4, 0, Math.PI * 2);
      x.fill();
    }
    x.globalAlpha = 1;
    x.restore();
  }
  // гексагональная серединка
  x.globalAlpha = 0.55;
  x.beginPath();
  for (let i = 0; i < 6; i++) x.lineTo(Math.cos((i * Math.PI) / 3) * 9, Math.sin((i * Math.PI) / 3) * 9);
  x.closePath();
  x.fill();
  x.globalAlpha = 1;
  // мягкое свечение: лёд рассеивает свет вокруг тонких рук
  const [g, gx] = canvas(N);
  gx.drawImage(blurred(c, 10), 0, 0);
  gx.globalAlpha = 0.9;
  gx.drawImage(c, 0, 0);
  return g;
}

/**
 * Хлопья: у нуля и в лёгкий мороз снег идёт не кристаллами, а комками из десятков
 * слипшихся кристалликов — неровное полупрозрачное тело с колючим краем.
 */
function makeClump(seed: number) {
  const N = 192;
  const [c, x] = canvas(N);
  const r = rng(seed * 7 + 3);
  x.translate(N / 2, N / 2);
  const R = N * (0.27 + r() * 0.1);
  const sq = 0.7 + r() * 0.3; // хлопья обычно приплюснуты
  // тело
  const lobes = 4 + Math.floor(r() * 4);
  for (let i = 0; i < lobes; i++) {
    const a = r() * Math.PI * 2;
    const d = R * 0.45 * Math.sqrt(r());
    const px = Math.cos(a) * d;
    const py = Math.sin(a) * d * sq;
    const rad = R * (0.45 + r() * 0.3);
    const g = x.createRadialGradient(px, py, 0, px, py, rad);
    g.addColorStop(0, 'rgba(255,255,255,0.42)');
    g.addColorStop(0.7, 'rgba(255,255,255,0.2)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    x.fillStyle = g;
    x.fillRect(px - rad, py - rad, rad * 2, rad * 2);
  }
  // кристаллики, из которых он слипся
  x.strokeStyle = '#fff';
  x.lineCap = 'round';
  const n = 40 + Math.floor(r() * 30);
  for (let i = 0; i < n; i++) {
    const a = r() * Math.PI * 2;
    const d = R * Math.pow(r(), 0.6);
    const cx = Math.cos(a) * d;
    const cy = Math.sin(a) * d * sq;
    const len = 3 + r() * (d > R * 0.7 ? 14 : 8);
    const rot = r() * Math.PI;
    x.globalAlpha = 0.35 + r() * 0.55;
    x.lineWidth = 0.9 + r() * 1.2;
    x.beginPath();
    for (let k = 0; k < 3; k++) {
      const aa = rot + (k * Math.PI) / 3;
      const l = len * (0.5 + r() * 0.5);
      x.moveTo(cx - Math.cos(aa) * l, cy - Math.sin(aa) * l);
      x.lineTo(cx + Math.cos(aa) * l, cy + Math.sin(aa) * l);
    }
    x.stroke();
  }
  // иглы, торчащие наружу
  for (let i = 0; i < 9; i++) {
    const a = r() * Math.PI * 2;
    const d0 = R * (0.75 + r() * 0.2);
    const l = 6 + r() * 16;
    x.globalAlpha = 0.5 + r() * 0.4;
    x.lineWidth = 1 + r() * 0.8;
    x.beginPath();
    x.moveTo(Math.cos(a) * d0, Math.sin(a) * d0 * sq);
    x.lineTo(Math.cos(a) * (d0 + l), Math.sin(a) * (d0 + l) * sq);
    x.stroke();
  }
  x.globalAlpha = 1;
  const [g, gx] = canvas(N);
  gx.globalAlpha = 0.7;
  gx.drawImage(blurred(c, 8), 0, 0);
  gx.globalAlpha = 1;
  gx.drawImage(c, 0, 0);
  return g;
}

/**
 * Капля-линза: rg — нормаль, b — толщина, a — покрытие.
 * Вариант 0 — круглая, остальные — с неровным краем и смещённым «центром тяжести», как растёкшаяся вода.
 */
function makeDropSprite(variant: number) {
  const N = 160;
  const [c, x] = canvas(N);
  const img = x.createImageData(N, N);
  const ph = [variant * 1.7, variant * 2.9 + 1, variant * 0.7 + 2];
  const amp = variant === 0 ? 0 : 1;
  const R = (a: number) => 0.86 + amp * (0.07 * Math.sin(2 * a + ph[0]) + 0.045 * Math.sin(3 * a + ph[1]) + 0.025 * Math.sin(5 * a + ph[2]));
  const cy = variant === 0 ? 0 : 0.06; // вода собирается к нижнему краю
  for (let j = 0; j < N; j++)
    for (let i = 0; i < N; i++) {
      const dx = (i + 0.5 - N / 2) / (N / 2);
      const dy = (j + 0.5 - N / 2) / (N / 2) - cy;
      const q = Math.sqrt(dx * dx + dy * dy) / R(Math.atan2(dy, dx));
      const o = (j * N + i) * 4;
      if (q > 1) continue;
      const len = Math.sqrt(dx * dx + dy * dy) || 1;
      // профиль сплюснутой капли: плоская середина, крутой край
      const slope = Math.pow(q, 2.2);
      const h = Math.sqrt(Math.max(0, 1 - Math.pow(q, 3)));
      img.data[o] = Math.round((0.5 + (dx / len) * slope * 0.5) * 255);
      img.data[o + 1] = Math.round((0.5 - (dy / len) * slope * 0.5) * 255);
      img.data[o + 2] = Math.round(h * 255);
      img.data[o + 3] = Math.round(Math.min(1, (1 - q) * N * 0.35) * 255);
    }
  x.putImageData(img, 0, 0);
  return c;
}

/** Налипший снег снизу: неровное мягкое пятно с зернистой серединой, без узора кристалла. */
function makeSnowPatch(seed: number) {
  const N = 96;
  const [c, x] = canvas(N);
  const r = rng(seed * 17 + 9);
  x.translate(N / 2, N / 2);
  for (let i = 0; i < 6; i++) {
    const a = r() * Math.PI * 2;
    const d = N * 0.14 * Math.sqrt(r());
    const px = Math.cos(a) * d;
    const py = Math.sin(a) * d;
    const rad = N * (0.16 + r() * 0.14);
    const g = x.createRadialGradient(px, py, 0, px, py, rad);
    g.addColorStop(0, 'rgba(255,255,255,0.55)');
    g.addColorStop(0.6, 'rgba(255,255,255,0.25)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    x.fillStyle = g;
    x.fillRect(px - rad, py - rad, rad * 2, rad * 2);
  }
  x.fillStyle = '#fff';
  for (let i = 0; i < 40; i++) {
    const a = r() * Math.PI * 2;
    const d = N * 0.3 * Math.pow(r(), 0.8);
    x.globalAlpha = 0.25 + r() * 0.35;
    x.beginPath();
    x.arc(Math.cos(a) * d, Math.sin(a) * d, 0.8 + r() * 2, 0, Math.PI * 2);
    x.fill();
  }
  return blurred(c, 3);
}

/** Мягкая точка для далёких снежинок. */
function makeDot() {
  const [c, x] = canvas(32);
  const g = x.createRadialGradient(16, 16, 0, 16, 16, 16);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.4, 'rgba(255,255,255,0.7)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  x.fillStyle = g;
  x.fillRect(0, 0, 32, 32);
  return c;
}

/**
 * Штрих падающей капли (смаз за время «выдержки» глаза): ярче у головы — ближе к нам,
 * сужается и гаснет к хвосту. Голова внизу спрайта.
 */
function makeStreak() {
  const W = 24;
  const H = 256;
  const [c, x] = canvas(W, H);
  const img = x.createImageData(W, H);
  for (let j = 0; j < H; j++) {
    const t = j / (H - 1); // 0 — хвост, 1 — голова
    // ровная черта: мягко проявляется от хвоста, к голове чуть плотнее, конец скруглён
    const along = smooth(0, 0.35, t) * (0.55 + 0.45 * t) * Math.min(1, (1 - t) * 18);
    const half = 0.32 + 0.68 * t; // хвост тоньше головы
    for (let i = 0; i < W; i++) {
      const u = (i + 0.5 - W / 2) / (W / 2) / half;
      const across = Math.exp(-u * u * 3.2);
      const o = (j * W + i) * 4;
      img.data[o] = img.data[o + 1] = img.data[o + 2] = 255;
      img.data[o + 3] = Math.round(255 * along * across);
    }
  }
  x.putImageData(img, 0, 0);
  return c;
}

/**
 * Градина: неровный ледяной шарик. Внутри — мутное ядро со слоями намерзания,
 * снаружи — прозрачная оболочка с тёмным краем (преломление) и бликом.
 */
function makeHailstone(seed: number) {
  const N = 128;
  const [c, x] = canvas(N);
  const img = x.createImageData(N, N);
  const r = rng(seed * 13 + 5);
  const ph = [r() * 6.28, r() * 6.28, r() * 6.28];
  const lump = 0.015 + r() * 0.025;
  const R = (a: number) => 0.9 + lump * Math.sin(3 * a + ph[0]) + lump * 0.6 * Math.sin(5 * a + ph[1]) + lump * 0.4 * Math.sin(8 * a + ph[2]);
  const coreR = 0.45 + r() * 0.2;
  const bands = 11 + r() * 7;
  const wob = r() * 6.28;
  const cx = (r() - 0.5) * 0.12;
  const cy = (r() - 0.5) * 0.12;
  for (let j = 0; j < N; j++)
    for (let i = 0; i < N; i++) {
      const dx = (i + 0.5 - N / 2) / (N / 2);
      const dy = (j + 0.5 - N / 2) / (N / 2);
      const q = Math.hypot(dx, dy) / R(Math.atan2(dy, dx));
      if (q > 1.02) continue;
      const aa = Math.min(1, Math.max(0, (1 - q) * N * 0.45));
      const rim = smooth(0.72, 1, q);
      // прозрачная оболочка
      let a = 0.22 + rim * 0.5;
      let l = 0.7 - rim * 0.45 + smooth(0.93, 0.99, q) * 0.5; // тёмный пояс преломления и светлая кромка
      // мутное ядро со слоями
      const qc = Math.hypot(dx - cx, dy - cy) / coreR;
      const core = 1 - smooth(0.75, 1.05, qc);
      // слои намерзания: неровные, едва заметные — не мишень
      const ang = Math.atan2(dy - cy, dx - cx);
      const layer = 0.5 + 0.5 * Math.sin(qc * bands + Math.sin(ang * 3 + wob) * 0.8);
      a = a + (0.86 - a) * core;
      l = l + (0.84 + layer * 0.06 - l) * core;
      // пузырьки воздуха в ядре
      if (core > 0.5 && r() < 0.012) l = 1;
      // блик
      const hl = Math.exp(-((dx + 0.34) ** 2 + (dy + 0.38) ** 2) / 0.018);
      l = Math.min(1, l + hl * 0.8);
      a = Math.min(1, a + hl * 0.5);
      const o = (j * N + i) * 4;
      img.data[o] = Math.round(225 * l + 20);
      img.data[o + 1] = Math.round(232 * l + 18);
      img.data[o + 2] = Math.round(240 * l + 15);
      img.data[o + 3] = Math.round(255 * a * aa);
    }
  x.putImageData(img, 0, 0);
  return c;
}

function smooth(a: number, b: number, v: number) {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/**
 * След удара градины во льду: белая раздавленная точка и тонкие ломаные трещины,
 * которые ветвятся и гаснут к концам.
 */
function makeImpactStar(seed: number) {
  const N = 128;
  const [c, x] = canvas(N);
  const r = rng(seed * 31 + 11);
  x.translate(N / 2, N / 2);
  x.strokeStyle = '#fff';
  x.lineCap = 'round';
  const crack = (x0: number, y0: number, ang: number, len: number, w: number, depth: number) => {
    let px = x0;
    let py = y0;
    const steps = 4 + Math.floor(len / 8);
    for (let k = 0; k < steps; k++) {
      ang += (r() - 0.5) * 0.6;
      const nx = px + Math.cos(ang) * (len / steps);
      const ny = py + Math.sin(ang) * (len / steps);
      x.globalAlpha = 0.9 * (1 - k / steps);
      x.lineWidth = w * (1 - (k / steps) * 0.7);
      x.beginPath();
      x.moveTo(px, py);
      x.lineTo(nx, ny);
      x.stroke();
      if (depth > 0 && r() < 0.25) crack(nx, ny, ang + (r() < 0.5 ? -1 : 1) * (0.5 + r() * 0.6), len * 0.45, w * 0.6, depth - 1);
      px = nx;
      py = ny;
    }
  };
  const n = 5 + Math.floor(r() * 4);
  for (let i = 0; i < n; i++) crack(0, 0, (i / n) * Math.PI * 2 + r() * 0.6, 24 + r() * 30, 1.6, 2);
  x.globalAlpha = 1;
  const g = x.createRadialGradient(0, 0, 0, 0, 0, 12);
  g.addColorStop(0, 'rgba(255,255,255,0.95)');
  g.addColorStop(0.5, 'rgba(255,255,255,0.6)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  x.fillStyle = g;
  x.beginPath();
  x.arc(0, 0, 12, 0, Math.PI * 2);
  x.fill();
  return c;
}
