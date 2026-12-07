// Расшифровка кодов WMO и перевод «погоды» в параметры сцены.

export type Precip = 'none' | 'drizzle' | 'rain' | 'snow' | 'hail' | 'freezing';
export type IconKind =
  | 'clear'
  | 'partly'
  | 'cloudy'
  | 'fog'
  | 'drizzle'
  | 'rain'
  | 'snow'
  | 'sleet'
  | 'storm'
  | 'hail';

export interface Condition {
  label: string;
  icon: IconKind;
  precip: Precip;
  intensity: number; // 0..1
  cloud: number; // 0..1
  fog: number;
  storm: number;
  rime: boolean;
}

const C = (
  label: string,
  icon: IconKind,
  precip: Precip,
  intensity: number,
  cloud: number,
  extra: Partial<Condition> = {},
): Condition => ({ label, icon, precip, intensity, cloud, fog: 0, storm: 0, rime: false, ...extra });

const TABLE: Record<number, Condition> = {
  0: C('Ясно', 'clear', 'none', 0, 0),
  1: C('Преимущественно ясно', 'partly', 'none', 0, 0.2),
  2: C('Переменная облачность', 'partly', 'none', 0, 0.5),
  3: C('Пасмурно', 'cloudy', 'none', 0, 0.9),
  45: C('Туман', 'fog', 'none', 0, 0.6, { fog: 1 }),
  48: C('Туман с изморозью', 'fog', 'none', 0, 0.6, { fog: 1, rime: true }),
  51: C('Слабая морось', 'drizzle', 'drizzle', 0.35, 0.8),
  53: C('Морось', 'drizzle', 'drizzle', 0.6, 0.85),
  55: C('Сильная морось', 'drizzle', 'drizzle', 0.9, 0.9),
  56: C('Ледяная морось', 'sleet', 'freezing', 0.35, 0.85),
  57: C('Сильная ледяная морось', 'sleet', 'freezing', 0.65, 0.9),
  61: C('Небольшой дождь', 'rain', 'rain', 0.35, 0.8),
  63: C('Дождь', 'rain', 'rain', 0.6, 0.85),
  65: C('Сильный дождь', 'rain', 'rain', 1, 0.95),
  66: C('Ледяной дождь', 'sleet', 'freezing', 0.5, 0.9),
  67: C('Сильный ледяной дождь', 'sleet', 'freezing', 0.9, 0.95),
  71: C('Небольшой снег', 'snow', 'snow', 0.35, 0.8),
  73: C('Снег', 'snow', 'snow', 0.6, 0.85),
  75: C('Сильный снег', 'snow', 'snow', 1, 0.95),
  77: C('Снежная крупа', 'snow', 'snow', 0.5, 0.85),
  80: C('Небольшой ливень', 'rain', 'rain', 0.5, 0.75),
  81: C('Ливень', 'rain', 'rain', 0.75, 0.85),
  82: C('Сильный ливень', 'rain', 'rain', 1, 0.95),
  85: C('Снегопад', 'snow', 'snow', 0.6, 0.85),
  86: C('Сильный снегопад', 'snow', 'snow', 1, 0.95),
  95: C('Гроза', 'storm', 'rain', 0.8, 0.95, { storm: 1 }),
  96: C('Гроза с градом', 'hail', 'hail', 0.7, 0.95, { storm: 1 }),
  99: C('Гроза с сильным градом', 'hail', 'hail', 1, 1, { storm: 1 }),
};

export function describe(code: number): Condition {
  return TABLE[code] ?? TABLE[3];
}

/** Параметры сцены — все числа плавно интерполируются при смене погоды. */
export interface SceneParams {
  ice: number; // 1 — лёд, 0 — открытая вода
  melt: number; // насколько подтаял лёд (лужи, мокрый блеск)
  frost: number; // иней/морозные узоры
  snowCover: number; // снежный покров на льду
  cloud: number;
  fog: number;
  day: number;
  storm: number;
  heat: number;
  wind: number; // 0..1
  windAngle: number; // радианы, куда дует
  rain: number; // интенсивности осадков 0..1
  drizzle: number;
  snow: number;
  hail: number;
  freezeRain: number; // капли замерзают на льду
  sunK: number; // 0 — восход, 1 — закат: положение солнца на небе
  temp: number; // для звуков (сверчки, капель)
}

const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));

export function sceneFor(
  code: number,
  temp: number,
  isDay: boolean,
  windMs: number,
  windFromDeg: number,
  sunK = 0.45,
): SceneParams {
  const cond = describe(code);
  const p: SceneParams = {
    ice: 0,
    melt: 0,
    frost: 0,
    snowCover: 0,
    cloud: cond.cloud,
    fog: cond.fog,
    day: isDay ? 1 : 0,
    storm: cond.storm,
    heat: clamp((temp - 26) / 10),
    wind: clamp(windMs / 14),
    // метеорологическое направление — откуда дует; нам нужно «куда», в экранных осях (y вверх = север)
    windAngle: ((90 - (windFromDeg + 180)) * Math.PI) / 180,
    rain: 0,
    drizzle: 0,
    snow: 0,
    hail: 0,
    freezeRain: 0,
    sunK,
    temp,
  };

  // Поверхность зависит от температуры
  if (cond.precip === 'freezing') {
    p.ice = 1;
  } else if (temp <= -1) {
    p.ice = 1;
  } else if (temp <= 2.5) {
    p.ice = 1;
    p.melt = 0.25 + 0.65 * clamp((temp + 1) / 3.5);
  }

  if (p.ice > 0 && p.melt < 0.2) p.frost = clamp((-temp - 2) / 12);
  if (cond.rime) p.frost = Math.max(p.frost, 0.6);

  switch (cond.precip) {
    case 'snow':
      p.snow = cond.intensity;
      break;
    case 'rain':
      p.rain = cond.intensity;
      break;
    case 'drizzle':
      p.drizzle = cond.intensity;
      break;
    case 'freezing':
      if (code === 56 || code === 57) p.drizzle = cond.intensity;
      else p.rain = cond.intensity;
      p.freezeRain = 1;
      break;
    case 'hail':
      p.hail = cond.intensity;
      p.rain = cond.intensity * 0.6;
      break;
  }

  if (p.ice > 0 && p.melt < 0.2 && (p.rain > 0 || p.drizzle > 0)) p.freezeRain = 1;

  if (p.ice > 0) {
    if (p.snow > 0 && p.melt < 0.3) p.snowCover = 0.3 + 0.5 * p.snow;
    else if (p.melt < 0.3) p.snowCover = 0.12;
    else p.snowCover = 0.06;
  }
  return p;
}

export function captionFor(p: SceneParams): string {
  const onIce = p.ice > 0.5;
  const thaw = onIce && p.melt > 0.3;
  const pane = onIce ? 'льдом' : 'стеклом';
  if (p.hail > 0.1) return onIce ? 'Град бьёт по льду и отскакивает' : 'Град стучит по стеклу';
  if (p.storm > 0.5) return `Молнии вспыхивают за ${pane}`;
  if (p.snow > 0.05) {
    if (thaw) return 'Снежинки тают на подтаявшем льду';
    if (onIce) return p.wind > 0.5 ? 'Метёт: позёмка гонит снег по льду' : 'Снег ложится на лёд над головой';
    return 'Мокрый снег тает на стекле';
  }
  if (p.freezeRain > 0.5 && (p.rain > 0.05 || p.drizzle > 0.05)) return 'Капли замерзают, коснувшись льда';
  if (p.rain > 0.05) return thaw ? 'Дождь размывает тающий лёд' : 'Дождь стекает по стеклу';
  if (p.drizzle > 0.05) return thaw ? 'Морось оседает на мокром льду' : 'Морось оседает на стекле';
  if (p.fog > 0.5) return `Туман прячет небо за ${pane}`;
  if (p.heat > 0.2) return 'Небо дрожит от жары';
  if (p.cloud > 0.6) return `Облака плывут над ${pane}`;
  if (p.day < 0.5) return onIce ? 'Звёзды мерцают сквозь лёд' : 'Луна светит сквозь стекло';
  if (thaw) return 'Солнце подтапливает лёд';
  if (onIce) return p.frost > 0.4 ? 'Мороз рисует узоры на льду' : 'Солнце просвечивает сквозь лёд';
  return 'Солнце за матовым стеклом';
}

/** Набор сцен для «лаборатории атмосферы» — посмотреть все анимации. */
export const PRESETS: { id: string; label: string; code: number; temp: number; day: boolean; wind: number }[] = [
  { id: 'snow', label: 'Снег на льду', code: 73, temp: -8, day: true, wind: 3 },
  { id: 'blizzard', label: 'Метель', code: 75, temp: -14, day: true, wind: 13 },
  { id: 'thaw', label: 'Тающий снег', code: 73, temp: 1, day: true, wind: 2 },
  { id: 'freezing', label: 'Ледяной дождь', code: 66, temp: -2, day: true, wind: 3 },
  { id: 'frost', label: 'Мороз и солнце', code: 0, temp: -18, day: true, wind: 1 },
  { id: 'rain', label: 'Дождь', code: 63, temp: 12, day: true, wind: 4 },
  { id: 'drizzle', label: 'Морось', code: 53, temp: 9, day: true, wind: 2 },
  { id: 'storm', label: 'Гроза', code: 95, temp: 22, day: false, wind: 9 },
  { id: 'hail', label: 'Град', code: 99, temp: 18, day: true, wind: 7 },
  { id: 'fog', label: 'Туман', code: 45, temp: 6, day: true, wind: 0 },
  { id: 'clouds', label: 'Облачно', code: 3, temp: 15, day: true, wind: 5 },
  { id: 'clear', label: 'Ясный день', code: 0, temp: 21, day: true, wind: 3 },
  { id: 'heat', label: 'Жара', code: 0, temp: 34, day: true, wind: 1 },
  { id: 'night', label: 'Ясная ночь', code: 0, temp: 14, day: false, wind: 1 },
];
