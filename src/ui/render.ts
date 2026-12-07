import type { Forecast } from '../data/openmeteo';
import { describe } from '../data/weather';
import { weatherIcon, ui } from './icons';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

export const fmtTemp = (t: number) => {
  const r = Math.round(t);
  return (r < 0 ? '−' : '') + Math.abs(r);
};

const timeOf = (iso: string) => iso.slice(11, 16);

function parseLocal(iso: string) {
  const [d, t = '00:00'] = iso.split('T');
  const [y, m, day] = d.split('-').map(Number);
  const [hh, mm] = t.split(':').map(Number);
  return new Date(y, m - 1, day, hh, mm);
}

const COMPASS = ['Северный', 'Северо-восточный', 'Восточный', 'Юго-восточный', 'Южный', 'Юго-западный', 'Западный', 'Северо-западный'];
const compass = (deg: number) => COMPASS[Math.round(deg / 45) % 8];

/** Цвет температуры для полосок недельного прогноза. */
export function tempColor(t: number) {
  const stops: [number, [number, number, number]][] = [
    // шкала синоптической карты: фиолетовый мороз → синий холод → зелень → жёлтое тепло → красная жара
    [-25, [160, 146, 214]],
    [-10, [104, 152, 212]],
    [0, [168, 208, 228]],
    [10, [140, 200, 168]],
    [18, [230, 198, 90]],
    [26, [232, 138, 74]],
    [35, [208, 72, 60]],
  ];
  if (t <= stops[0][0]) return `rgb(${stops[0][1]})`;
  for (let i = 1; i < stops.length; i++) {
    if (t <= stops[i][0]) {
      const [t0, c0] = stops[i - 1];
      const [t1, c1] = stops[i];
      const k = (t - t0) / (t1 - t0);
      return `rgb(${c0.map((v, j) => Math.round(v + (c1[j] - v) * k)).join(',')})`;
    }
  }
  return `rgb(${stops[stops.length - 1][1]})`;
}

/** Плавный счётчик числа (температура «докручивается»). */
let tempAnim = 0;
let shownTemp: number | null = null;
function animateTemp(el: HTMLElement, to: number) {
  cancelAnimationFrame(tempAnim);
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  // при первом показе — сразу настоящее число; плавно только при смене города или обновлении
  const from = shownTemp ?? to;
  shownTemp = to;
  if (reduced || from === to) {
    el.textContent = fmtTemp(to);
    return;
  }
  const start = performance.now();
  const dur = 1100;
  const step = (now: number) => {
    const k = Math.min(1, (now - start) / dur);
    const e = 1 - Math.pow(2, -10 * k);
    el.textContent = fmtTemp(from + (to - from) * e);
    if (k < 1) tempAnim = requestAnimationFrame(step);
  };
  tempAnim = requestAnimationFrame(step);
}

export function renderHero(f: Forecast, placeName: string) {
  const c = f.current;
  const cond = describe(c.code);
  $('place').textContent = placeName;
  const d = parseLocal(c.time);
  const dateStr = d.toLocaleDateString('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' });
  $('local-time').textContent = `${dateStr[0].toUpperCase()}${dateStr.slice(1)}, ${timeOf(c.time)} по местному времени`;
  animateTemp($('temp'), c.temperature);
  $('hero-icon').innerHTML = weatherIcon(cond.icon, c.isDay, cond.label);
  $('condition').textContent = cond.label;
  const today = 0;
  $('feels').textContent =
    `Ощущается как ${fmtTemp(c.apparent)}°, ` +
    `за день от ${fmtTemp(f.daily.tMin[today])}° до ${fmtTemp(f.daily.tMax[today])}°`;
}

export function setCaption(text: string) {
  const el = $('caption');
  if (el.textContent === text) return;
  el.classList.remove('is-in');
  void el.offsetWidth;
  el.textContent = text;
  el.classList.add('is-in');
}

export function renderHourly(f: Forecast) {
  const h = f.hourly;
  const nowHour = f.current.time.slice(0, 13);
  let start = h.time.findIndex((t) => t.slice(0, 13) >= nowHour);
  if (start < 0) start = 0;
  const n = Math.min(24, h.time.length - start);
  const temps = h.temperature.slice(start, start + n);
  const min = Math.min(...temps);
  const max = Math.max(...temps);
  const span = Math.max(1, max - min);
  const W = 68;
  const H = 46;
  const pts = temps.map((t, i) => [i * W + W / 2, 6 + (1 - (t - min) / span) * (H - 12)] as const);
  // сглаженная кривая (Catmull-Rom → Безье)
  let d = `M${pts[0][0]},${pts[0][1]}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] ?? pts[i];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[i + 2] ?? p2;
    d += ` C${p1[0] + (p2[0] - p0[0]) / 6},${p1[1] + (p2[1] - p0[1]) / 6} ${p2[0] - (p3[0] - p1[0]) / 6},${p2[1] - (p3[1] - p1[1]) / 6} ${p2[0]},${p2[1]}`;
  }
  const area = `${d} L${pts[pts.length - 1][0]},${H} L${pts[0][0]},${H} Z`;
  const svg = `<svg class="hourly-curve" width="${n * W}" height="${H}" viewBox="0 0 ${n * W} ${H}" aria-hidden="true">
    <defs><linearGradient id="hc-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="rgb(var(--tint))" stop-opacity=".35"/><stop offset="1" stop-color="rgb(var(--tint))" stop-opacity="0"/></linearGradient></defs>
    <path d="${area}" fill="url(#hc-fill)"/>
    <path class="hc-line" d="${d}" fill="none" stroke="rgb(var(--tint))" stroke-width="2" pathLength="1"/>
    ${pts.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="2.5" fill="#fff"/>`).join('')}
  </svg>`;
  const items = temps
    .map((t, j) => {
      const i = start + j;
      const cond = describe(h.code[i]);
      const label = j === 0 ? 'Сейчас' : timeOf(h.time[i]);
      const pp = h.precipProb[i] ?? 0;
      return `<div class="hour" style="--j:${j}">
        <span class="hour-time">${label}</span>
        ${weatherIcon(cond.icon, h.isDay[i] === 1, cond.label)}
        <span class="hour-temp">${fmtTemp(t)}°</span>
        <span class="hour-pp${pp >= 30 ? ' is-wet' : ''}">${pp > 0 ? `${pp}%` : '&nbsp;'}</span>
      </div>`;
    })
    .join('');
  $('hourly').innerHTML = `${svg}<div class="hour-row">${items}</div>`;
}

export function renderDaily(f: Forecast) {
  const d = f.daily;
  const lo = Math.min(...d.tMin);
  const hi = Math.max(...d.tMax);
  const span = Math.max(1, hi - lo);
  $('daily').innerHTML = d.time
    .map((date, i) => {
      const cond = describe(d.code[i]);
      const dt = parseLocal(date);
      const name = i === 0 ? 'Сегодня' : dt.toLocaleDateString('ru-RU', { weekday: 'short' }).replace('.', '');
      const sub = dt.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' }).replace('.', '');
      const left = ((d.tMin[i] - lo) / span) * 100;
      const width = Math.max(4, ((d.tMax[i] - d.tMin[i]) / span) * 100);
      const pp = d.precipProbMax[i] ?? 0;
      return `<li class="day" style="--j:${i}">
        <span class="day-name">${name}<small>${sub}</small></span>
        <span class="day-icon">${weatherIcon(cond.icon, true, cond.label)}</span>
        <span class="day-pp">${pp >= 20 ? `${ui.umbrella}${pp}%` : ''}</span>
        <span class="day-min">${fmtTemp(d.tMin[i])}°</span>
        <span class="day-bar" aria-hidden="true"><span style="left:${left}%;width:${width}%;--c0:${tempColor(d.tMin[i])};--c1:${tempColor(d.tMax[i])}"></span></span>
        <span class="day-max">${fmtTemp(d.tMax[i])}°</span>
        <span class="sr-only">${cond.label}, от ${fmtTemp(d.tMin[i])} до ${fmtTemp(d.tMax[i])} градусов</span>
      </li>`;
    })
    .join('');
}

function uvLabel(uv: number) {
  if (uv < 3) return 'Низкий';
  if (uv < 6) return 'Умеренный';
  if (uv < 8) return 'Высокий';
  if (uv < 11) return 'Очень высокий';
  return 'Экстремальный';
}

const fmt1 = (v: number) => v.toFixed(1).replace('.', ',');
const hm = (min: number) => `${Math.floor(min / 60)} ч ${min % 60} мин`;

// Дуга неба: квадратичная кривая от восхода (слева) до заката (справа).
// Ширина 560 — пропорции карточки, чтобы дуга шла от края до края над подписями восхода и заката.
const P0 = [24, 128], P1 = [280, -48], P2 = [536, 128];
const arcPoint = (t: number) => [P0[0] + 512 * t, 128 - 352 * t * (1 - t)];

/** Путь солнца: где оно сейчас на дуге над панелью, когда восход и закат, сколько УФ. */
function renderSky(f: Forecast) {
  const c = f.current;
  const d = f.daily;
  if (!d.sunrise[0] || !d.sunset[0]) {
    $('sky').innerHTML = '<p class="sky-note">Сегодня солнце не восходит и не заходит.</p>';
    return;
  }
  const sunrise = parseLocal(d.sunrise[0]).getTime();
  const sunset = parseLocal(d.sunset[0]).getTime();
  const now = parseLocal(c.time).getTime();
  const dayLen = Math.round((sunset - sunrise) / 60000);
  const before = now < sunrise;
  const after = now > sunset;
  const t = before ? 0 : after ? 1 : (now - sunrise) / (sunset - sunrise);

  let note: string;
  if (before) note = `Солнце взойдёт в ${timeOf(d.sunrise[0])}`;
  else if (after) note = d.sunrise[1] ? `Солнце уже село, взойдёт завтра в ${timeOf(d.sunrise[1])}` : 'Солнце уже село';
  else note = `До заката ${hm(Math.round((sunset - now) / 60000))}`;

  const [sx, sy] = arcPoint(t);
  const q = [P0[0] + t * (P1[0] - P0[0]), P0[1] + t * (P1[1] - P0[1])];
  const up = !before && !after;
  const uv = d.uvMax[0] ?? 0;

  $('sky').innerHTML = `
    <svg class="sky-arc" viewBox="0 0 560 150" aria-hidden="true">
      <path d="M${P0} Q${P1} ${P2}" class="arc-bg"/>
      ${t > 0 ? `<path d="M${P0} Q${q} ${sx},${sy}" class="arc-fg"/>` : ''}
      <line x1="0" y1="128" x2="560" y2="128" class="arc-horizon"/>
      <circle cx="${sx}" cy="${up ? sy : 138}" r="${up ? 9 : 7}" class="arc-sun${up ? '' : ' is-down'}"/>
    </svg>
    <div class="sky-times">
      <span>Восход<b>${timeOf(d.sunrise[0])}</b></span>
      <span class="sky-len">Световой день<b>${hm(dayLen)}</b></span>
      <span>Закат<b>${timeOf(d.sunset[0])}</b></span>
    </div>
    <p class="sky-note">${note}</p>
    <div class="uv">
      <p class="uv-text">УФ-индекс днём <b>${Math.round(uv)}</b>, ${uvLabel(uv).toLowerCase()}</p>
      <div class="uv-bar" aria-hidden="true"><span style="--x:${((Math.min(11, Math.round(uv)) + 0.5) / 12) * 100}%"></span></div>
    </div>`;
}

function visNote(m: number) {
  if (m >= 20000) return 'Отличная';
  if (m >= 4000) return 'Хорошая';
  if (m >= 1000) return 'Дымка';
  return 'Туман';
}

/** Воздух: показания «метеостанции» одним списком — как недельный прогноз рядом. */
function renderAir(f: Forecast) {
  const c = f.current;
  const d = f.daily;
  const mmHg = Math.round(c.pressure * 0.750062);
  const vis = c.visibility >= 1000 ? `${Math.round(c.visibility / 1000)} км` : `${Math.round(c.visibility)} м`;
  const pp = d.precipProbMax[0] ?? 0;
  const rows = [
    {
      icon: ui.wind,
      name: 'Ветер',
      value: `${fmt1(c.windSpeed)} <small>м/с</small>`,
      note: `${compass(c.windDir)}, порывы до <span class="nowrap">${Math.round(c.windGusts)} м/с</span>`,
      viz: `<span class="wind-arrow" style="--deg:${(c.windDir + 180) % 360}deg">${ui.arrow}</span>`,
    },
    {
      icon: ui.droplet,
      name: 'Влажность',
      value: `${Math.round(c.humidity)} <small>%</small>`,
      note: c.humidity > 80 ? 'Очень влажно' : c.humidity < 35 ? 'Сухой воздух' : 'Комфортно',
    },
    {
      icon: ui.gauge,
      name: 'Давление',
      value: `${mmHg} <small>мм рт. ст.</small>`,
      note: mmHg < 745 ? 'Ниже нормы' : mmHg > 765 ? 'Выше нормы' : 'Около нормы',
    },
    { icon: ui.eye, name: 'Видимость', value: vis, note: visNote(c.visibility) },
    {
      icon: ui.umbrella,
      name: 'Осадки сегодня',
      value: `${fmt1(d.precipSum[0] ?? 0)} <small>мм</small>`,
      note: pp > 0 ? `Вероятность ${pp}%` : 'Не ожидаются',
    },
  ];
  $('air').innerHTML = rows
    .map(
      (r) => `<div class="air-row">
        <dt>${r.icon}${r.name}</dt>
        <dd class="air-note">${r.note}</dd>
        <dd class="air-value">${r.viz ?? ''}<span>${r.value}</span></dd>
      </div>`,
    )
    .join('');
}

export function renderDetails(f: Forecast) {
  renderSky(f);
  renderAir(f);
}

export function renderSkeleton() {
  $('hourly').innerHTML = `<div class="hour-row">${'<div class="hour skeleton"></div>'.repeat(10)}</div>`;
  $('daily').innerHTML = '<li class="day skeleton"></li>'.repeat(7);
  $('sky').innerHTML = '<div class="skeleton sky-skeleton"></div>';
  $('air').innerHTML = '<div class="air-row skeleton"></div>'.repeat(5);
}

export function fillIcons(root: ParentNode = document) {
  root.querySelectorAll<HTMLElement>('[data-icon]').forEach((el) => {
    const name = el.dataset.icon as keyof typeof ui;
    if (ui[name] && !el.querySelector('svg')) el.insertAdjacentHTML('afterbegin', ui[name]);
  });
}
