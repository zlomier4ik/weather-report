// Шейдер «панели над головой»: мы стоим на земле и смотрим вверх сквозь лёд
// (или матовое стекло, если льда нет). За панелью — небо.
// Мировые координаты: p = (fragCoord - res/2) / res.y, ось y вверх.
// Текстуры (из 2D-канвасов слоя частиц, в тех же координатах):
//   uAir  — осадки и молнии в воздухе за панелью (premultiplied, с мипмапами для размытия)
//   uWet  — капли на панели: rg — нормаль, b — толщина, a — покрытие
//   uSnow — «белое» на панели: налипший снег, градины, сколы (a — плотность)

export const VERT = /* glsl */ `#version 300 es
in vec2 aPos;
void main(){ gl_Position = vec4(aPos, 0.0, 1.0); }
`;

export const FRAG = /* glsl */ `#version 300 es
precision highp float;
out vec4 fragColor;

uniform vec2 uRes;
uniform float uTime;
uniform float uIce, uMelt, uFrost, uSnowCover, uSnowFall, uCloud, uFog, uDay, uStorm, uFlash, uHeat, uRain, uWind, uNight, uSunK, uAirLod;
uniform vec2 uWindDir, uFlashPos, uPar;
uniform vec4 uLight; // xy — центр луча (мир), z — радиус, w — яркость
uniform sampler2D uAir, uWet, uSnow;

// ---------- шум ----------
float hash12(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
vec2 hash22(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973)); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.xx + p3.yz) * p3.zy); }
float noise(vec2 p){
  vec2 i = floor(p); vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1, 0)), u.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), u.x), u.y);
}
const mat2 ROT = mat2(1.6, 1.2, -1.2, 1.6);
float fbm(vec2 p){ float v = 0.0, a = 0.5; for (int i = 0; i < 6; i++){ v += a * noise(p); p = ROT * p; a *= 0.5; } return v; }
float fbm3(vec2 p){ float v = 0.0, a = 0.5; for (int i = 0; i < 3; i++){ v += a * noise(p); p = ROT * p; a *= 0.5; } return v; }
mat2 rot(float a){ float c = cos(a), s = sin(a); return mat2(c, s, -s, c); }

vec3 voronoi(vec2 x){
  vec2 n = floor(x), f = fract(x);
  vec2 mg = vec2(0), mr = vec2(0);
  float md = 8.0;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++){
    vec2 g = vec2(i, j);
    vec2 r = g + hash22(n + g) - f;
    float d = dot(r, r);
    if (d < md){ md = d; mr = r; mg = g; }
  }
  float ed = 8.0;
  for (int j = -2; j <= 2; j++) for (int i = -2; i <= 2; i++){
    vec2 g = mg + vec2(i, j);
    vec2 r = g + hash22(n + g) - f;
    if (dot(mr - r, mr - r) > 1e-5) ed = min(ed, dot(0.5 * (mr + r), normalize(r - mr)));
  }
  return vec3(ed, sqrt(md), hash12(n + mg));
}

float stars(vec2 p, float t, float blur){
  vec2 uv = p * 38.0;
  vec2 id = floor(uv);
  vec2 f = fract(uv) - 0.5;
  float h = hash12(id);
  if (h < 0.9) return 0.0;
  vec2 o = (hash22(id) - 0.5) * 0.6;
  float d = length(f - o);
  float tw = 0.55 + 0.45 * sin(t * (1.2 + h * 4.0) + h * 40.0);
  float b = (h - 0.9) * 10.0;
  float core = mix(smoothstep(0.12, 0.0, d), smoothstep(0.42, 0.0, d) * 0.4, blur);
  return (core + smoothstep(0.35, 0.0, d) * 0.15) * tw * b * b * 1.6;
}

// Круги в лужах на тающем льду (видны снизу как дрожание преломления)
vec2 rainRipples(vec2 uv, float t, float density){
  vec2 grad = vec2(0);
  vec2 c0 = floor(uv);
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++){
    vec2 c = c0 + vec2(i, j);
    vec2 h = hash22(c);
    float ph = t * (0.8 + h.x * 0.5) + h.y * 11.0;
    float tt = fract(ph);
    vec2 hh = hash22(c + floor(ph) * vec2(1.73, 3.11));
    if (hh.x > density) continue;
    vec2 d = uv - (c + hh);
    float dist = length(d);
    float x = dist - tt * 0.9;
    float fade = (1.0 - tt) * (1.0 - tt);
    grad += (d / (dist + 1e-4)) * sin(x * 60.0) * exp(-x * x * 120.0) * fade;
  }
  return grad;
}

// ================= НЕБО =================
// blur 0..1: 0 — резкое (сквозь каплю или чистый лёд), 1 — размытое матовым стеклом
vec3 sky(vec2 q, float blur){
  float t = uTime;
  float r = length(q);
  vec3 zen = mix(vec3(0.01, 0.018, 0.045), vec3(0.13, 0.36, 0.74), uDay);
  vec3 hor = mix(vec3(0.045, 0.06, 0.13), vec3(0.56, 0.75, 0.93), uDay);
  vec3 col = mix(zen, hor, smoothstep(0.0, 1.15, r));
  float clearSky = 1.0 - smoothstep(0.35, 1.0, uCloud);

  // солнце идёт по небу от восхода к закату; у горизонта теплее
  vec2 sunP = vec2(mix(-0.8, 0.8, uSunK), 0.08 + 0.2 * sin(uSunK * 3.14159));
  float low = 1.0 - sin(uSunK * 3.14159);
  if (uDay > 0.01){
    float d = length(q - sunP);
    // резкий диск сквозь каплю/чистый лёд; за матовым стеклом — только мягкое сияние
    float disc = (1.0 - smoothstep(0.036, 0.044, d)) * (1.0 - blur) * (1.0 - blur);
    float soft = exp(-d * d / (0.0018 + 0.0045 * blur)) * blur;
    float glow = exp(-d * mix(9.0, 7.0, blur));
    float halo = exp(-d * 1.9);
    vec3 sunC = mix(vec3(1.0, 0.95, 0.82), vec3(1.0, 0.7, 0.42), low * 0.8);
    sunC = mix(sunC, vec3(1.0, 0.86, 0.62), uHeat * 0.6);
    col += sunC * (disc * 3.2 + soft * 1.25 + glow * 0.5 + halo * (0.12 + 0.22 * uHeat)) * uDay * mix(0.2, 1.0, clearSky);
    // корона: радужное кольцо от рассеяния в зерне стекла / кристаллах инея
    float rr = d - mix(0.2, 0.24, uIce);
    vec3 ring = vec3(exp(-pow((rr - 0.014) / 0.018, 2.0)), exp(-pow(rr / 0.018, 2.0)), exp(-pow((rr + 0.014) / 0.018, 2.0)));
    col += ring * (0.05 + 0.07 * uIce) * blur * uDay * clearSky * (1.0 - uFog);
    col = mix(col, col * vec3(1.08, 0.92, 0.82), low * 0.35 * uDay * smoothstep(0.3, 1.1, r));
  }
  if (uDay < 0.99){
    vec2 moonP = vec2(-0.26, 0.24);
    vec2 mq = q - moonP;
    float d = length(mq);
    float disc = (1.0 - smoothstep(0.034, 0.04, d)) * (1.0 - blur);
    disc += exp(-d * d / (0.006 + 0.02 * blur)) * blur * 0.7;
    float maria = fbm3(mq * 45.0 + 3.0);
    vec3 moonC = vec3(0.92, 0.94, 1.0) * mix(0.68 + 0.32 * smoothstep(0.35, 0.7, maria), 0.85, blur);
    float night = 1.0 - uDay;
    col += moonC * disc * mix(1.1, 0.45, blur) * night * mix(0.12, 1.0, clearSky);
    col += vec3(0.45, 0.55, 0.85) * (exp(-d * mix(8.0, 3.5, blur)) * 0.2 + exp(-d * 2.0) * 0.05) * night * clearSky;
    col += vec3(0.85, 0.9, 1.0) * stars(q + uPar * 0.2, t, blur) * (1.0 - blur * 0.55) * night * clearSky * (1.0 - uFog);
  }

  // облака: ветер гонит их, край со стороны солнца светлее
  vec2 cq = q * mix(1.05, 1.7, smoothstep(0.6, 1.0, uCloud)) + uWindDir * t * (0.01 + uWind * 0.045);
  // кучевые края: поле облаков закручивается и медленно клубится
  cq += (vec2(fbm3(cq * 0.9 + vec2(1.7, t * 0.008)), fbm3(cq * 0.9 + vec2(9.2, -t * 0.006))) - 0.5) * 0.6;
  float cn = mix(fbm(cq + 3.0), fbm3(cq * 0.9 + 3.0), blur);
  cn += 0.08 * fbm3(cq * 3.2 - t * 0.015);
  cn = 0.5 + (cn - 0.5) * mix(1.0, 1.7, smoothstep(0.5, 1.0, uCloud));
  float cov = mix(1.0, 0.18, uCloud);
  float dens = smoothstep(cov - 0.12, cov + 0.22, cn);
  float depth = smoothstep(0.0, 0.45, cn - cov);
  vec2 toSun = normalize(sunP - q + 1e-4);
  float rim = clamp(fbm3(cq + toSun * 0.06 + 3.0) - fbm3(cq + 3.0) + 0.5, 0.0, 1.0);
  vec3 cDay = mix(vec3(0.97, 0.97, 0.99), vec3(0.5, 0.54, 0.6), depth);
  cDay += vec3(1.0, 0.93, 0.8) * (rim - 0.5) * 0.35 * clearSky;
  cDay = mix(cDay, mix(vec3(0.36, 0.38, 0.45), vec3(0.16, 0.17, 0.22), depth), uStorm);
  vec3 cNight = mix(vec3(0.08, 0.09, 0.13), vec3(0.03, 0.035, 0.05), depth);
  cNight = mix(cNight, mix(vec3(0.15, 0.15, 0.19), vec3(0.045, 0.045, 0.065), depth), uStorm * 0.85);
  cNight += vec3(0.07, 0.045, 0.03) * (1.0 - depth * 0.6) * smoothstep(0.2, 1.1, r) * uCloud; // снизу подсвечены огнями города
  vec3 cloudC = mix(cNight, cDay, uDay);
  col = mix(col, cloudC, dens * (0.9 + 0.1 * uCloud));
  col = mix(col, cloudC, smoothstep(0.75, 1.0, uCloud) * 0.5);

  // пелена дождя: тёмные полосы ливня тянутся под тучами
  if (uRain > 0.001){
    vec2 rq = rot(0.3) * q;
    float rv = fbm3(vec2(rq.x * 2.4 + t * 0.06 * (0.3 + uWind), rq.y * 0.8 - t * 0.02));
    col = mix(col, mix(vec3(0.06, 0.065, 0.08), vec3(0.42, 0.45, 0.5), uDay), uRain * 0.22 * smoothstep(0.3, 0.75, rv));
  }
  // зарницы: далёкие вспышки внутри туч, без грома
  if (uStorm > 0.001){
    float slot = floor(t * 0.45);
    float hs = hash12(vec2(slot, 7.1));
    if (hs > 0.45){
      float ph = fract(t * 0.45);
      float env = exp(-ph * 9.0) * (0.55 + 0.45 * sin(ph * 70.0 + hs * 20.0)) + exp(-abs(ph - 0.18) * 30.0) * 0.5;
      vec2 fp = (hash22(vec2(slot, 3.3)) - 0.5) * vec2(1.6, 1.0);
      col += vec3(0.55, 0.6, 0.9) * env * exp(-length(q - fp) * 2.2) * (0.25 + dens) * 0.35 * uStorm;
    }
  }
  // молния подсвечивает облака изнутри
  if (uFlash > 0.001){
    float fd = length(q - uFlashPos);
    col += vec3(0.72, 0.78, 1.0) * uFlash * (0.18 + (1.4 * exp(-fd * 2.6)) * (0.35 + dens));
  }
  // ночью у горизонта тёплое зарево города
  col += vec3(0.22, 0.13, 0.06) * smoothstep(0.35, 1.25, r) * (1.0 - uDay) * (0.35 + 0.65 * uCloud) * 0.35;
  if (uFog > 0.001){
    float fw = fbm3(q * 1.7 + vec2(t * 0.035, t * 0.012)) + 0.5 * fbm3(q * 4.0 - vec2(t * 0.05, 0.0));
    vec3 fogC = mix(vec3(0.09, 0.1, 0.12), vec3(0.76, 0.79, 0.83), uDay) * (0.86 + 0.22 * fw);
    col = mix(col, fogC, uFog * (0.62 + 0.25 * fw));
  }
  if (uHeat > 0.001){
    col = mix(col, col * vec3(1.07, 1.0, 0.86), uHeat * 0.55);
    col = mix(col, vec3(0.98, 0.92, 0.8) * uDay, uHeat * 0.22 * smoothstep(0.15, 1.1, r));
  }
  return col;
}

vec3 airOver(vec3 s, vec2 uv, float lod){
  vec4 a = textureLod(uAir, uv, lod);
  return s * (1.0 - a.a) + a.rgb;
}

void main(){
  vec2 frag = gl_FragCoord.xy;
  vec2 uv = frag / uRes;
  vec2 p = (frag - 0.5 * uRes) / uRes.y;
  vec2 toUv = vec2(uRes.y / uRes.x, 1.0);
  float t = uTime;
  vec2 ps = p;
  vec2 shim = vec2(0);
  if (uHeat > 0.001){
    vec2 hq = p * vec2(7.0, 3.5) + vec2(0.0, -t * 0.9);
    shim = (vec2(noise(hq), noise(hq + 7.3)) - 0.5) * 0.016 * uHeat + uHeat * 0.0025 * vec2(sin(p.y * 40.0 - t * 4.0), 0.0);
  }
  vec2 qSky = (ps + shim) * 0.9 + uPar;

  vec4 wet = texture(uWet, uv);
  float drop = wet.a;
  vec2 dn = (wet.rg - 0.5) * 2.0 * step(0.02, drop);
  float dThick = wet.b;
  vec4 whiteTex = texture(uSnow, uv);
  float white = whiteTex.a;
  vec3 whiteC = whiteTex.rgb; // у градин и осколков своя светотень, у снега — белый

  // свет сверху (небо) на нижней стороне панели; ночью почти нет
  float amb = mix(0.05, 1.0, uDay) * mix(1.0, 0.55, uStorm) * (1.0 - uFog * 0.2) + uFlash * 0.6;

  // фонарик: мягкое пятно с ярким центром
  float lightF = 0.0;
  vec2 ld = vec2(0);
  if (uLight.w > 0.001){
    ld = p - uLight.xy;
    float d = length(ld);
    float r = uLight.z;
    lightF = uLight.w * ((1.0 - smoothstep(r * 0.1, r, d)) * 0.6 + exp(-d * d / (r * r * 0.05)) * 0.25);
  }
  vec3 lampC = vec3(1.0, 0.9, 0.74);

  vec3 n = normalize(vec3(dn * 1.6, 1.0));
  vec3 Lsun = normalize(vec3(-0.35, 0.5, 0.8));
  vec3 base = vec3(0);
  vec3 lamp = vec3(0); // вклад фонарика — не гасится ночной темнотой

  // ================= МАТОВОЕ СТЕКЛО =================
  if (uIce < 0.999){
    float clearAmt = smoothstep(0.1, 0.6, drop);
    // мокрое матовое стекло становится прозрачнее: вода заполняет шероховатость
    // под дождём вся панель покрыта плёнкой воды — матовость заметно уходит
    float fb = (1.0 - clearAmt * 0.97) * (1.0 - uRain * 0.42);
    vec2 off = -dn * 0.11 * clearAmt; // капля — сильная линза: небо в ней сжато и перевёрнуто
    // каустика: капля собирает свет в яркое пятно со стороны, противоположной солнцу
    float caust = drop * smoothstep(0.25, 0.0, length(dn - vec2(0.3, -0.35))) * smoothstep(0.2, 0.6, dThick);
    vec3 s = sky(qSky + off, fb);
    s = airOver(s, uv + off * toUv, uAirLod * fb * mix(1.0, 0.7, uRain));
    float lum = dot(s, vec3(0.3, 0.59, 0.11));
    s = mix(s, mix(s, vec3(lum) * vec3(0.94, 0.97, 1.0) + 0.035 * amb, 0.4), fb);
    // зерно пескоструйного стекла
    float gr = hash12(floor(frag * 0.85)) - 0.5;
    s += gr * 0.04 * fb * (0.25 + lum);
    // неоднородность матирования: чуть светлее/темнее пятнами
    s *= 1.0 + (fbm3(ps * 3.0 + 40.0) - 0.5) * 0.12 * fb;
    // тень кроны над стеклом: размытые пятна листвы качаются на ветру
    float sunVis = uDay * (1.0 - smoothstep(0.45, 0.95, uCloud)) * (1.0 - uFog) * (1.0 - uStorm);
    if (sunVis > 0.01){
      vec2 sw = vec2(sin(t * 0.7) + 0.5 * sin(t * 1.9 + 1.0), cos(t * 0.6) + 0.4 * sin(t * 1.3)) * (0.004 + 0.012 * uWind);
      vec2 corner = (uv - 1.0) * vec2(uRes.x / uRes.y, 1.0);
      float reach = smoothstep(0.85, 0.1, length(corner) + (fbm3(p * 1.6 + 2.0) - 0.5) * 0.45);
      if (reach > 0.0){
        vec2 lp = ps + sw * (0.6 + 0.8 * reach);
        float canopy = fbm3(lp * 3.6 + 17.0) * 0.55 + fbm3(lp * 9.0 + 3.0) * 0.45;
        float sh = smoothstep(0.45, 0.6, canopy + reach * 0.16 - 0.04) * smoothstep(0.0, 0.45, reach);
        float rim = sh * (1.0 - sh) * 4.0;
        s *= 1.0 - sh * 0.36 * sunVis;
        s += vec3(1.0, 0.92, 0.72) * rim * 0.025 * sunVis;
      }
    }
    // конденсат: россыпь мелких капелек при тумане и дожде
    float mist = clamp(uFog * 0.95 + uRain * 0.5, 0.0, 1.0) * (1.0 - uHeat) * (1.0 - clearAmt);
    if (mist > 0.01){
      for (int k = 0; k < 2; k++){
        float sc = k == 0 ? 62.0 : 130.0;
        vec3 vc = voronoi(ps * sc + float(k) * 9.1);
        float rad = 0.16 + 0.24 * fract(vc.z * 7.0);
        float on = step(1.0 - mist * (k == 0 ? 0.55 : 0.85), fract(vc.z * 13.0));
        float bead = on * (1.0 - smoothstep(rad - 0.06, rad, vc.y));
        float rimB = bead * smoothstep(rad * 0.35, rad, vc.y);
        s = mix(s, s * 1.05 + 0.03 * amb, bead * 0.6);
        s *= 1.0 - rimB * 0.16;
        s += vec3(0.85, 0.92, 1.0) * bead * smoothstep(rad * 0.6, 0.0, vc.y) * 0.05 * (0.2 + amb);
      }
    }
    // капля: тёмный край (полное внутреннее отражение), светлая кромка мениска, каустика, блик
    float dl = length(dn);
    float edge = drop * smoothstep(0.5, 0.95, dl);
    s *= 1.0 - edge * 0.62;
    s += vec3(0.9, 0.95, 1.0) * drop * smoothstep(0.84, 1.0, dl) * max(0.0, dot(dn / (dl + 1e-4), vec2(-0.45, 0.6))) * 0.22 * (0.15 + amb);
    s += vec3(0.9, 0.95, 1.0) * pow(max(dot(n, Lsun), 0.0), 36.0) * drop * (0.1 + 0.7 * amb);
    s += s * smoothstep(0.3, 0.9, dThick) * drop * 0.12;
    s += vec3(1.0, 0.97, 0.9) * caust * 0.22 * amb;
    // белое на стекле (тающие снежинки, сколы)
    // лёд и снег на стекле светятся небом сзади: в грозу освещение берём из того, что за ними
    float bgL = dot(s, vec3(0.3, 0.5, 0.2));
    s = mix(s, whiteC * vec3(0.84, 0.9, 0.97) * max(0.25 + 0.75 * amb, 0.12 + 1.5 * bgL), white * 0.9);
    base += s * (1.0 - uIce);
    if (lightF > 0.0){
      float glint = pow(max(dot(n, normalize(vec3(ld * 2.5, 0.6))), 0.0), 28.0) * drop;
      lamp += lampC * lightF * (0.2 * fb + 0.04 + glint * 1.6 + white * 0.6) * (1.0 - uIce);
    }
  }

  // ================= ЛЁД (вид снизу) =================
  if (uIce > 0.001){
    // лужи талой воды сверху делают лёд прозрачнее
    float puddle = 0.0;
    if (uMelt > 0.001){
      float pn = fbm(ps * 2.0 + 11.0) + 0.04 * sin(t * 0.3);
      float thr = 0.74 - uMelt * 0.42;
      puddle = smoothstep(thr, thr + 0.07, pn);
    }
    vec2 q = ps + 0.11 * vec2(fbm3(ps * 2.3), fbm3(ps * 2.3 + 5.2)) + 0.025 * vec2(noise(ps * 18.0), noise(ps * 18.0 + 3.0));
    vec3 v1 = voronoi(q * 2.3);
    vec3 v2 = voronoi(q * 6.5 + 3.7);
    float crackMask = smoothstep(0.42, 0.66, fbm3(ps * 1.4 + 2.0));
    float fineMask = smoothstep(0.5, 0.72, fbm3(ps * 2.1 - 6.0));
    // трещины разной толщины: где шире, где почти волосок
    float cw = mix(0.0018, 0.006, noise(ps * 5.0 + 3.0));
    float c1 = (1.0 - smoothstep(0.0, cw, v1.x)) * (0.55 + 0.45 * noise(ps * 22.0));
    float c2 = (1.0 - smoothstep(0.0, 0.0026, v2.x)) * fineMask * 0.5;
    float crack = max(c1 * (0.2 + 0.8 * crackMask), c2) * (1.0 - uMelt * 0.55);
    float crackHalo = (1.0 - smoothstep(0.0, 0.05, v1.x)) * crackMask;
    float thick = fbm(ps * 1.15 - 4.0);
    // пузырьки воздуха: светлое кольцо, прозрачная середина
    vec3 vb = voronoi(ps * 24.0 + 1.3);
    float bsz = 0.06 + 0.07 * fract(vb.z * 7.0);
    float bubble = step(0.91, vb.z) * smoothstep(bsz + 0.03, bsz, vb.y) * (1.0 - thick * 0.6);
    float bubbleRim = bubble * smoothstep(bsz * 0.45, bsz, vb.y);
    // вертикальные «столбики» пузырей и молочные слои
    float veil = smoothstep(0.52, 0.86, fbm(rot(0.6) * ps * vec2(1.0, 5.5) + 9.0));
    // иней на нижней стороне — перистые узоры от трещин
    float fr = fbm(ps * 5.0 + 1.3) + crackHalo * 0.4 + crack * 0.4;
    float frost = smoothstep(0.95 - uFrost * 0.5, 1.12 - uFrost * 0.5, fr) * uFrost;
    // игольчатые кристаллы: в каждом зерне льда — своё направление
    vec2 nq = rot(v1.z * 6.2832 + fbm3(ps * 3.0) * 1.5) * ps;
    float needles = pow(noise(nq * vec2(190.0, 16.0)), 3.0) * 0.7 + pow(noise(nq * vec2(90.0, 9.0) + 4.0), 4.0) * 0.5;
    float fern = needles * frost * 0.75;

    // преломление: трещины и толщина сдвигают картинку неба
    float hgt = thick * 0.5 - crack * 0.35 + bubble * 0.12;
    vec2 gI = vec2(dFdx(hgt), dFdy(hgt)) * uRes.y * 0.012;
    if (puddle > 0.001 && uRain > 0.001) gI += rainRipples(ps * 9.0, t, uRain) * 0.04 * puddle;
    // по разные стороны трещины лёд чуть сдвинут — картинка неба плавно «ломается», без резкой полосы
    vec2 off = gI * 0.06 + 0.004 * vec2(cos(v1.z * 6.28), sin(v1.z * 6.28)) * crackMask * smoothstep(0.03, 0.0, v1.x) - dn * 0.06 * drop;
    float blur = clamp(0.18 + uFrost * 0.45 + thick * 0.25 + veil * 0.2 - puddle * 0.2 - smoothstep(0.2, 0.7, drop) * 0.25, 0.0, 1.0);
    vec3 s = sky(qSky + off, blur);
    s = airOver(s, uv + off * toUv, uAirLod * blur * 0.8);

    // свет проходит сквозь толщу: голубеет и темнеет
    vec3 tint = mix(vec3(0.8, 0.95, 1.0), vec3(0.42, 0.7, 0.84), smoothstep(0.2, 0.85, thick));
    tint = mix(tint, vec3(0.9, 0.97, 1.0), puddle * 0.5);
    s *= tint;

    // рассеиватели: трещины, пузырьки, слои, иней — светятся отражённым светом
    float scat = clamp(veil * 0.28 + crackHalo * 0.04 + crack * 0.5 + bubbleRim * 0.7 + frost * 0.75 + fern * 0.3, 0.0, 1.0) * (1.0 - puddle * 0.6);
    vec3 scatC = vec3(0.84, 0.93, 1.0) * (0.12 + 0.88 * amb);
    s = mix(s, scatC, scat * 0.65);
    // грань трещины местами бликует
    s += vec3(0.9, 0.97, 1.0) * crack * 0.16 * amb * (0.3 + 0.7 * noise(ps * 30.0 + t * 0.05));

    // снег сверху — снизу это тень с подсвеченными тонкими краями
    vec2 wr = rot(-atan(uWindDir.y, uWindDir.x)) * ps;
    float sn = fbm(ps * 2.4 + 7.0);
    float dr = fbm(wr * vec2(1.5, 3.4) + 2.0);
    float cv = 0.82 - uSnowCover * 0.5;
    float snowP = smoothstep(cv, cv + 0.3, sn * 0.55 + dr * 0.45) * (1.0 - uMelt * 0.8);
    float drift = smoothstep(0.55, 0.92, fbm(wr * vec2(1.1, 2.6) - vec2(t * (0.1 + uWind * 0.5), 0.0))) * uWind * uSnowFall * (1.0 - uMelt);
    float snow = clamp(max(snowP, white) + drift * 0.45, 0.0, 1.0);
    // снизу снег светится на просвет: тонкий — почти белый, толстый — мягкая голубоватая тень
    float grain = noise(ps * 150.0) * 0.35 + noise(ps * 40.0) * 0.65;
    float th = snow * (0.75 + 0.45 * grain);
    vec3 snowThin = vec3(0.88, 0.92, 0.98) * (0.14 + 0.86 * amb); // на просвет снег чуть темнее открытого неба
    vec3 snowThick = vec3(0.74, 0.8, 0.9) * (0.1 + 0.8 * amb);
    vec3 snowBelow = mix(snowThin, snowThick, smoothstep(0.55, 1.25, th));
    s = mix(s, snowBelow, smoothstep(0.0, 0.55, snow) * 0.94);

    // капли талой воды сверху (линзы)
    float edge = drop * smoothstep(0.55, 0.98, length(dn));
    s *= 1.0 - edge * 0.4;
    s += vec3(0.9, 0.95, 1.0) * pow(max(dot(n, Lsun), 0.0), 36.0) * drop * (0.08 + 0.5 * amb);

    // искры инея на солнце
    float glit = step(0.986, hash12(floor(ps * 300.0))) * pow(0.5 + 0.5 * sin(t * 3.0 + hash12(floor(ps * 300.0)) * 60.0), 10.0);
    s += vec3(1.0) * glit * (frost + crack + snow * 0.6) * amb * 0.8;

    base += s * uIce;
    if (lightF > 0.0){
      float glint = pow(max(dot(n, normalize(vec3(ld * 2.5, 0.6))), 0.0), 28.0) * drop;
      float sparkle = step(0.975, hash12(floor(ps * 260.0))) * (frost + crack + snow * 0.5);
      lamp += lampC * lightF * (0.04 + scat * 0.55 + snow * 0.5 + crack * 0.45 + glint * 1.4 + sparkle * 1.5) * uIce;
    }
  }

  // ночь: всё темнеет, фонарик выхватывает пятно
  float dark = mix(1.0, 0.1, uNight);
  vec3 col = base * (dark + lightF * 0.85 * (1.0 - dark)) + lamp;

  // тонмаппинг: вытягиваем тени, белое остаётся белым
  float expo = mix(2.2, 1.25, uDay * (1.0 - uStorm * 0.5));
  col = (1.0 - exp(-col * expo)) / (1.0 - exp(-expo));

  vec2 vq = p * vec2(0.72, 1.0);
  col *= 1.0 - 0.42 * dot(vq, vq);
  col += (hash12(frag + fract(t) * 91.0) - 0.5) / 255.0;
  fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;
