import { FRAG, VERT } from './surface.glsl';
import type { SceneParams } from '../data/weather';
import type { Quality } from '../settings';

const UNIFORMS = [
  'uRes', 'uTime', 'uIce', 'uMelt', 'uFrost', 'uSnowCover', 'uSnowFall', 'uCloud', 'uFog', 'uDay', 'uStorm', 'uFlash',
  'uHeat', 'uRain', 'uWind', 'uNight', 'uSunK', 'uAirLod', 'uWindDir', 'uFlashPos', 'uPar', 'uLight',
  'uAir', 'uWet', 'uSnow',
] as const;
type U = (typeof UNIFORMS)[number];

export interface FrameInput {
  time: number;
  scene: SceneParams;
  night: number;
  flash: number;
  flashPos: [number, number];
  par: { x: number; y: number };
  light: [number, number, number, number];
}

const SCALE: Record<Exclude<Quality, 'auto'>, number> = { high: 1, medium: 0.75, low: 0.5 };
/** Потолок кадра — 2K (2560×1440): выше глаз разницы не видит, а видеокарта платит вчетверо. */
export const MAX_PX = 2560 * 1440;

let probe: HTMLDivElement | null = null;
/** Высота фона в CSS-пикселях — по «большому» вьюпорту (100lvh, адресная строка спрятана).
 *  На телефоне innerHeight прыгает, когда при прокрутке появляется и прячется адресная строка;
 *  если по нему менять размер холста, каждый такой прыжок стирает кадр — фон мигает. */
export function viewH() {
  if (!probe) {
    probe = document.createElement('div');
    probe.style.cssText = 'position:fixed;top:0;left:0;width:0;height:100lvh;visibility:hidden;pointer-events:none';
    document.body.appendChild(probe);
  }
  return Math.max(innerHeight, probe.offsetHeight);
}

/** Размер буфера в пикселях: плотность экрана до 2×, но не больше 2K по площади. */
export function frameSize(scale: number) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  let w = innerWidth * dpr * scale;
  let h = viewH() * dpr * scale;
  const over = Math.sqrt((w * h) / MAX_PX);
  if (over > 1) {
    w /= over;
    h /= over;
  }
  return [Math.max(2, Math.round(w)), Math.max(2, Math.round(h))] as const;
}

/** Полноэкранный WebGL2-шейдер: небо за льдом / матовым стеклом. */
export class Surface {
  private gl: WebGL2RenderingContext;
  private u = {} as Record<U, WebGLUniformLocation | null>;
  private tex: { air: WebGLTexture; wet: WebGLTexture; snow: WebGLTexture };
  private texSize = new Map<WebGLTexture, string>();
  scale = 1;
  private airH = 700;
  private quality: Quality = 'auto';
  private frameTimes: number[] = [];
  private goodRuns = 0;
  private ceiling = 1; // выше этого масштаба пока не поднимаемся: там уже не справлялись
  private ceilingUntil = 0;
  private lockMs = 30_000;

  static create(canvas: HTMLCanvasElement): Surface | null {
    const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, powerPreference: 'high-performance' });
    if (!gl) return null;
    try {
      return new Surface(canvas, gl);
    } catch (e) {
      console.warn('[surface] шейдер не собрался, будет запасной фон', e);
      return null;
    }
  }

  private constructor(private canvas: HTMLCanvasElement, gl: WebGL2RenderingContext) {
    this.gl = gl;
    const prog = gl.createProgram()!;
    gl.attachShader(prog, this.compile(gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, this.compile(gl.FRAGMENT_SHADER, FRAG));
    gl.bindAttribLocation(prog, 0, 'aPos');
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) ?? 'link');
    gl.useProgram(prog);
    for (const name of UNIFORMS) this.u[name] = gl.getUniformLocation(prog, name);

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    this.tex = { air: this.makeTex(true), wet: this.makeTex(false), snow: this.makeTex(false) };
    gl.uniform1i(this.u.uAir, 0);
    gl.uniform1i(this.u.uWet, 1);
    gl.uniform1i(this.u.uSnow, 2);
  }

  private compile(type: number, src: string) {
    const gl = this.gl;
    const sh = gl.createShader(type)!;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh) ?? 'compile');
    return sh;
  }

  private makeTex(mips: boolean) {
    const gl = this.gl;
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mips ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    return t;
  }

  /** Загрузка канваса в текстуру. Воздух — premultiplied + мипмапы (размытие матовым стеклом). */
  upload(which: 'air' | 'wet' | 'snow', src: HTMLCanvasElement) {
    const gl = this.gl;
    const t = this.tex[which];
    const unit = which === 'air' ? 0 : which === 'wet' ? 1 : 2;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, which === 'air');
    const size = `${src.width}x${src.height}`;
    if (which === 'air') this.airH = src.height;
    if (this.texSize.get(t) !== size) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
      this.texSize.set(t, size);
    } else {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, src);
    }
    if (which === 'air') gl.generateMipmap(gl.TEXTURE_2D);
  }

  setQuality(q: Quality) {
    this.quality = q;
    if (q !== 'auto') this.scale = SCALE[q];
    this.resize();
  }

  resize() {
    const [w, h] = frameSize(this.scale);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
      this.gl.viewport(0, 0, w, h);
    }
  }

  /** «Авто»: держим около 60 fps, подстраивая разрешение.
   *  Вызывать ДО render: смена размера стирает буфер, и после отрисовки на экран ушёл бы пустой кадр.
   *  Вниз — сразу; вверх — только после ~5 с стабильно быстрых кадров и не выше масштаба,
   *  на котором уже тормозили (запрет на 30 с, при каждой новой неудаче — вдвое дольше). Иначе
   *  на телефоне у порога масштаб качается туда-обратно каждую секунду. */
  adapt(dt: number) {
    if (this.quality !== 'auto') return;
    this.frameTimes.push(dt);
    if (this.frameTimes.length < 60) return;
    const sorted = [...this.frameTimes].sort((a, b) => a - b);
    const med = sorted[sorted.length >> 1];
    this.frameTimes.length = 0;
    const now = performance.now();
    const prev = this.scale;
    if (med > 1 / 48) {
      this.scale = Math.max(0.45, this.scale - 0.08);
      if (prev !== this.scale) {
        if (now < this.ceilingUntil + this.lockMs) this.lockMs = Math.min(this.lockMs * 2, 600_000);
        this.ceiling = this.scale;
        this.ceilingUntil = now + this.lockMs;
      }
      this.goodRuns = 0;
    } else if (med < 1 / 57) {
      const top = now < this.ceilingUntil ? this.ceiling : 1;
      if (++this.goodRuns >= 5 && this.scale < top) {
        this.scale = Math.min(top, this.scale + 0.04);
        this.goodRuns = 0;
      }
    } else this.goodRuns = 0;
    if (prev !== this.scale) this.resize();
  }

  render(f: FrameInput) {
    const gl = this.gl;
    const u = this.u;
    const s = f.scene;
    gl.uniform2f(u.uRes, this.canvas.width, this.canvas.height);
    gl.uniform1f(u.uTime, f.time);
    gl.uniform1f(u.uIce, s.ice);
    gl.uniform1f(u.uMelt, s.melt);
    gl.uniform1f(u.uFrost, s.frost);
    gl.uniform1f(u.uSnowCover, s.snowCover);
    gl.uniform1f(u.uSnowFall, Math.min(1, s.snow));
    gl.uniform1f(u.uCloud, s.cloud);
    gl.uniform1f(u.uFog, s.fog);
    gl.uniform1f(u.uDay, s.day);
    gl.uniform1f(u.uStorm, s.storm);
    gl.uniform1f(u.uFlash, f.flash);
    gl.uniform1f(u.uHeat, s.heat);
    gl.uniform1f(u.uRain, Math.min(1, s.rain + s.drizzle * 0.6));
    gl.uniform1f(u.uWind, Math.min(1, s.wind));
    gl.uniform1f(u.uNight, f.night);
    gl.uniform1f(u.uSunK, s.sunK);
    // размытие матовым стеклом одинаково по физическому размеру при любом разрешении текстуры
    gl.uniform1f(u.uAirLod, Math.max(0, 3.2 + Math.log2(this.airH / 700)));
    gl.uniform2f(u.uWindDir, Math.cos(s.windAngle), Math.sin(s.windAngle));
    gl.uniform2f(u.uFlashPos, f.flashPos[0], f.flashPos[1]);
    gl.uniform2f(u.uPar, f.par.x, f.par.y);
    gl.uniform4f(u.uLight, ...f.light);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}
