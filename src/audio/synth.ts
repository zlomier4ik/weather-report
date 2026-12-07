// Офлайн-синтез того, для чего нет подходящих свободных записей:
// удары града (щелчок + звон поверхности + глухой удар) и «поющий лёд» на морозе.

const rand = (a: number, b: number) => a + Math.random() * (b - a);
const TAU = Math.PI * 2;

function normalize(chs: Float32Array[], peak = 0.9) {
  let m = 1e-6;
  for (const c of chs) for (let i = 0; i < c.length; i++) m = Math.max(m, Math.abs(c[i]));
  const k = peak / m;
  for (const c of chs) for (let i = 0; i < c.length; i++) c[i] *= k;
  return chs;
}

export function toBuffer(ctx: BaseAudioContext, chs: Float32Array[], sr = ctx.sampleRate) {
  const buf = ctx.createBuffer(chs.length, chs[0].length, sr);
  chs.forEach((c, i) => buf.copyToChannel(c as Float32Array<ArrayBuffer>, i));
  return buf;
}

// ---------- одна капля ----------
export interface DropVoice {
  click: number; // доля щелчка удара
  clickLen: [number, number]; // сек
  ring: number; // звон поверхности (стекло, лёд)
  ringF: [number, number];
  ringDecay: [number, number];
  bubble: number; // вероятность пузырька (капля в воду)
  bubbleF: [number, number];
  splash: number; // мягкий шорох брызг
}

export const VOICES: Record<'glass' | 'ice' | 'water' | 'soft' | 'hailGlass' | 'hailIce', DropVoice> = {
  glass: { click: 1, clickLen: [0.0006, 0.0016], ring: 0.5, ringF: [1900, 4800], ringDecay: [0.004, 0.011], bubble: 0, bubbleF: [0, 0], splash: 0.35 },
  ice: { click: 1, clickLen: [0.0004, 0.001], ring: 0.35, ringF: [3600, 7200], ringDecay: [0.002, 0.006], bubble: 0, bubbleF: [0, 0], splash: 0.2 },
  water: { click: 0.5, clickLen: [0.0008, 0.002], ring: 0, ringF: [0, 0], ringDecay: [0, 0], bubble: 0.45, bubbleF: [900, 3200], splash: 0.5 },
  soft: { click: 0.6, clickLen: [0.0015, 0.004], ring: 0, ringF: [0, 0], ringDecay: [0, 0], bubble: 0, bubbleF: [0, 0], splash: 0.6 },
  hailGlass: { click: 1, clickLen: [0.002, 0.004], ring: 0.9, ringF: [900, 3200], ringDecay: [0.018, 0.045], bubble: 0, bubbleF: [0, 0], splash: 0.3 },
  hailIce: { click: 1, clickLen: [0.0015, 0.003], ring: 0.7, ringF: [1800, 5200], ringDecay: [0.01, 0.028], bubble: 0, bubbleF: [0, 0], splash: 0.2 },
};

const scratch = new Float32Array(48000);

/** Добавляет звук одной капли в канал(ы) с позиции at (с переносом через конец — для бесшовных петель). */
function addDrop(chs: Float32Array[], sr: number, at: number, amp: number, pan: number, v: DropVoice, wrap: boolean) {
  const buf = scratch.length >= sr * 0.4 ? scratch : new Float32Array(Math.ceil(sr * 0.4));
  let len = 0;
  const touch = (n: number) => {
    if (n > len) {
      buf.fill(0, len, n);
      len = n;
    }
  };
  // щелчок: короткий всплеск продифференцированного шума — яркий «тик»
  const cl = Math.max(4, Math.round(rand(v.clickLen[0], v.clickLen[1]) * sr));
  touch(cl * 4);
  let prev = 0;
  let env = amp * v.click * 0.5;
  const kc = Math.exp(-1 / cl);
  for (let i = 0; i < cl * 4; i++) {
    const w = Math.random() * 2 - 1;
    buf[i] += (w - prev) * env;
    prev = w;
    env *= kc;
  }
  // звон: 2–3 затухающих негармонических моды (рекуррентный резонатор — без sin на каждый сэмпл)
  if (v.ring > 0 && amp > 0.05 && Math.random() < 0.7) {
    const modes = 2 + ((Math.random() * 2) | 0);
    const f0 = rand(v.ringF[0], v.ringF[1]);
    const d = rand(v.ringDecay[0], v.ringDecay[1]);
    for (let m = 0; m < modes; m++) {
      const f = f0 * [1, 1.59, 2.31][m] * rand(0.97, 1.03);
      if (f > sr * 0.45) continue;
      const dm = d / (1 + m * 0.6);
      const n = Math.min(buf.length, Math.round(dm * 5 * sr));
      touch(n);
      const w = (TAU * f) / sr;
      const r = Math.exp(-1 / (dm * sr));
      const c = 2 * r * Math.cos(w);
      const r2 = r * r;
      const a = amp * v.ring * [1, 0.55, 0.3][m] * 0.6;
      const ph = Math.random() * TAU;
      let y1 = a * Math.sin(ph - w) / r;
      let y0 = a * Math.sin(ph);
      for (let i = 0; i < n; i++) {
        buf[i] += y0;
        const y = c * y0 - r2 * y1;
        y1 = y0;
        y0 = y;
      }
    }
  }
  // пузырёк Миннарта: затухающий тон с растущей частотой — «плик» капли в воде
  if (v.bubble > 0 && amp > 0.03 && Math.random() < v.bubble) {
    const f0 = rand(v.bubbleF[0], v.bubbleF[1]);
    const d = rand(0.006, 0.02) * (2200 / f0) ** 0.5;
    const off = Math.round(rand(0.002, 0.008) * sr);
    const n = Math.min(buf.length - off, Math.round(d * 5 * sr));
    touch(off + n);
    const sigma = rand(8, 14); // частота пузырька растёт, пока он всплывает
    const kd = Math.exp(-1 / (d * sr));
    let x = 0, y = amp * 0.55, e = 1, cw = 1, sw = 0;
    for (let i = 0; i < n; i++) {
      if ((i & 15) === 0) {
        const w = (TAU * f0 * (1 + (i / sr) * sigma)) / sr;
        cw = Math.cos(w);
        sw = Math.sin(w);
      }
      const nx = x * cw - y * sw;
      y = x * sw + y * cw;
      x = nx;
      buf[off + i] += x * e;
      e *= kd;
    }
  }
  // брызги: мягкий шумовой хвост
  if (v.splash > 0) {
    const n = Math.round(rand(0.008, 0.025) * sr);
    touch(n);
    let lp = 0;
    let e = amp * v.splash * 0.35;
    const ks = Math.exp(-4 / n);
    for (let i = 0; i < n; i++) {
      lp += 0.35 * (Math.random() * 2 - 1 - lp);
      buf[i] += lp * e;
      e *= ks;
    }
  }
  // раскладываем по каналам с панорамой
  const L = chs[0].length;
  const gains = chs.length === 2 ? [Math.cos(((pan + 1) * Math.PI) / 4), Math.sin(((pan + 1) * Math.PI) / 4)] : [1];
  for (let c = 0; c < chs.length; c++) {
    const ch = chs[c];
    const g = gains[c];
    const first = Math.min(len, L - at);
    for (let i = 0; i < first; i++) ch[at + i] += buf[i] * g;
    if (wrap) for (let i = first; i < len; i++) ch[at + i - L] += buf[i] * g;
  }
}

/** Набор отдельных близких ударов (моно) — их играем в такт с каплями на экране. */
export function renderHits(sr: number, v: DropVoice, count: number, thud = 0) {
  const out: Float32Array[] = [];
  for (let k = 0; k < count; k++) {
    const len = Math.round(sr * (v.ringDecay[1] * 6 + 0.06));
    const c = new Float32Array(len);
    addDrop([c], sr, 0, 1, 0, v, false);
    if (thud > 0) {
      // градина: глухой удар корпуса
      const f = rand(160, 280);
      const n = Math.round(0.08 * sr);
      for (let i = 0; i < n; i++) c[i] += Math.sin((TAU * f * i) / sr) * Math.exp(-i / (0.018 * sr)) * thud;
    }
    out.push(normalize([c], 0.9)[0]);
  }
  return out;
}

/** «Поющий лёд»: дисперсионный свист — высокие частоты приходят первыми, и несколько эхо. */
export function renderIceSing(sr: number) {
  const dur = rand(0.6, 1.1);
  const L = Math.round(sr * (dur + 0.5));
  const c = new Float32Array(L);
  const f1 = rand(2600, 4200);
  const f2 = rand(250, 500);
  for (const [delay, gain] of [[0, 1], [rand(0.07, 0.12), 0.45], [rand(0.16, 0.24), 0.22], [rand(0.28, 0.36), 0.1]]) {
    const s0 = Math.round(sr * delay);
    const n = Math.round(sr * dur);
    let ph = 0;
    for (let i = 0; i < n; i++) {
      const k = i / n;
      const f = f2 + (f1 - f2) * Math.pow(1 - k, 2.6);
      ph += (TAU * f) / sr;
      const env = Math.min(1, k * 60) * Math.pow(1 - k, 1.5);
      c[s0 + i] += Math.sin(ph) * env * gain;
    }
  }
  return normalize([c], 0.9)[0];
}
