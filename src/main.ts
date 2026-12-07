import './style.css';
import { fetchForecast, fetchNowMany, searchPlaces, type Forecast, type Now, type Place } from './data/openmeteo';
import { MAX_PINNED, pinned, samePlace } from './data/pinned';
import { captionFor, describe, sceneFor, PRESETS, type SceneParams } from './data/weather';
import { Atmosphere } from './scene/atmosphere';
import { settings } from './settings';
import { buildPanel, markPreset } from './ui/panel';
import { weatherIcon } from './ui/icons';
import { fillIcons, fmtTemp, renderDaily, renderDetails, renderHero, renderHourly, renderSkeleton, setCaption } from './ui/render';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const STORAGE_KEY = 'atmosfera:place';
const CLOSE_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M17 7 7 17M7 7l10 10"/></svg>';
const DEFAULT_PLACE: Place = { name: 'Москва', country: 'Россия', latitude: 55.7558, longitude: 37.6173 };

const atmosphere = new Atmosphere($<HTMLCanvasElement>('surface'));
settings.subscribe((s, changed) => atmosphere.applySettings(s, changed));

let place: Place = loadPlace();
let forecast: Forecast | null = null;
let previewId: string | null = new URLSearchParams(location.search).get('scene');
let loadCtrl: AbortController | null = null;
let lastScene: SceneParams | null = null;
let pinNow: Now[] = []; // текущая погода закреплённых городов, в их порядке
let pinCtrl: AbortController | null = null;

if (new URLSearchParams(location.search).get('ui') === '0') document.documentElement.classList.add('ui-hidden');
fillIcons();
renderSkeleton();
setupSearch();
setupPins();
setupInstall();
setupLab();
setupToggles();
setupVeil();
$('locate').addEventListener('click', locate);
$('retry').addEventListener('click', () => load());
$('preview-reset').addEventListener('click', () => applyPreview(null));

if (previewId && PRESETS.some((p) => p.id === previewId)) applyPreview(previewId, true);
else {
  previewId = null;
  applyScene(sceneFor(2, 8, true, 3, 225), true);
}
atmosphere.start();
load();
setInterval(() => {
  load(true);
  refreshPins();
}, 15 * 60 * 1000);

function loadPlace(): Place {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return JSON.parse(raw);
  } catch {
    /* повреждённое значение — берём по умолчанию */
  }
  return DEFAULT_PLACE;
}

async function load(silent = false) {
  loadCtrl?.abort();
  loadCtrl = new AbortController();
  const main = $('main');
  if (!silent) main.setAttribute('aria-busy', 'true');
  $('error').hidden = true;
  try {
    forecast = await fetchForecast(place.latitude, place.longitude, loadCtrl.signal);
    render();
  } catch (e) {
    if ((e as Error).name === 'AbortError') return;
    console.error(e);
    $('error-text').textContent = 'Не удалось загрузить прогноз. Проверьте подключение к интернету.';
    $('error').hidden = false;
  } finally {
    main.setAttribute('aria-busy', 'false');
  }
}

function render() {
  if (!forecast) return;
  renderHero(forecast, place.name);
  paintPins();
  renderHourly(forecast);
  renderDaily(forecast);
  renderDetails(forecast);
  $('updated').textContent = new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  reveal();
  if (!previewId) applyScene(realScene());
}

function realScene(): SceneParams {
  const c = forecast!.current;
  const d = forecast!.daily;
  const toMin = (iso: string) => Number(iso.slice(11, 13)) * 60 + Number(iso.slice(14, 16));
  const rise = toMin(d.sunrise[0]);
  const set = toMin(d.sunset[0]);
  const sunK = Math.min(1, Math.max(0, (toMin(c.time) - rise) / Math.max(1, set - rise)));
  return sceneFor(c.code, c.temperature, c.isDay, c.windSpeed, c.windDir, sunK);
}

function applyScene(p: SceneParams, instant = false) {
  lastScene = p;
  atmosphere.setScene(p, instant);
  setCaption(captionFor(p));
  updateTheme();
}

/**
 * Интерфейс не имеет своего цвета — он берёт его у неба за панелью.
 * --tint: акцент с одной работой (текущее, выбранное, активное) — цвет главного света сцены.
 * --glass: тон стекла карточек — затемнённый цвет того же неба, чтобы белый текст читался.
 */
function updateTheme() {
  if (!lastScene) return;
  const mode = settings.get().timeMode;
  const p = { ...lastScene, day: mode === 'day' ? 1 : mode === 'night' ? 0 : lastScene.day };
  const root = document.documentElement.style;
  const [tint, glass] = toneFor(p);
  root.setProperty('--tint', tint);
  root.setProperty('--glass', glass);
  const bright = p.day > 0.5 && p.storm < 0.5 && (p.ice > 0.5 || p.fog > 0.5 || p.cloud > 0.6);
  root.setProperty('--glass-a', bright ? '0.58' : '0.46');
}
settings.subscribe((_s, changed) => {
  if (changed.includes('timeMode')) updateTheme();
});

/** [свет сцены, тон стекла] — оба «R G B» для rgb(var(--x) / a). */
function toneFor(p: SceneParams): [string, string] {
  if (p.storm > 0.5) return ['206 196 255', '24 22 34']; // вспышка молнии на грозовой туче
  if (p.day < 0.5) return ['222 224 214', '12 15 22']; // лунный свет на ночном небе
  if (p.ice > 0.5 && p.melt > 0.3) return ['156 208 232', '34 54 66']; // талая вода
  if (p.ice > 0.5) return ['214 236 244', '30 56 76']; // иней на морозном небе
  if (p.rain > 0.05 || p.drizzle > 0.05) return ['170 200 226', '34 42 52']; // мокрое серое небо
  if (p.fog > 0.5) return ['226 224 212', '52 54 56']; // молочный туман
  if (p.heat > 0.2) return ['255 168 92', '64 44 30']; // знойное марево
  if (p.cloud > 0.6) return ['214 220 226', '42 48 56']; // пасмурно
  return ['255 206 112', '22 52 86']; // солнце в глубоком голубом
}

function reveal() {
  const els = document.querySelectorAll<HTMLElement>('[data-reveal]:not(.is-in)');
  requestAnimationFrame(() => els.forEach((el) => el.classList.add('is-in')));
}

// ---------- ночь: вуаль над интерфейсом и пятно фонарика ----------
function setupVeil() {
  const veil = document.querySelector<HTMLElement>('.veil')!;
  const flashEl = document.querySelector<HTMLElement>('.flash')!;
  const hint = $('night-hint');
  let hintShown = false;
  let used = sessionStorage.getItem('atmosfera:lamp-used') === '1';
  settings.subscribe((s, ch) => {
    if (ch.includes('flashlight') && s.flashlight) {
      used = true;
      sessionStorage.setItem('atmosfera:lamp-used', '1');
    }
  });
  atmosphere.onFrame = (f) => {
    // интерфейс темнеет мягче, чем фон, чтобы текст оставался читаемым
    const a = f.night * 0.78;
    veil.style.setProperty('--veil', a.toFixed(3));
    veil.style.setProperty('--lx', `${f.light.x.toFixed(0)}px`);
    veil.style.setProperty('--ly', `${f.light.y.toFixed(0)}px`);
    veil.style.setProperty('--lr', `${(f.light.r * f.light.on).toFixed(0)}px`);
    flashEl.style.opacity = String(f.flash * 0.35);
    const showHint = f.night > 0.3 && !settings.get().flashlight && !used;
    if (showHint !== hintShown) {
      hintShown = showHint;
      hint.hidden = !showHint;
    }
  };
}

// ---------- быстрые кнопки и клавиши ----------
function setupToggles() {
  const lamp = $('lamp-btn');
  const sound = $('sound-btn');
  lamp.addEventListener('click', () => settings.set({ flashlight: !settings.get().flashlight }));
  sound.addEventListener('click', () => settings.set({ sound: !settings.get().sound }));
  settings.subscribe(async (s, changed) => {
    lamp.setAttribute('aria-pressed', String(s.flashlight));
    sound.setAttribute('aria-pressed', String(s.sound));
    document.documentElement.classList.toggle('lamp-on', s.flashlight);
    if (changed.includes('sound')) {
      if (s.sound) await atmosphere.audio.enable().catch(() => settings.set({ sound: false }));
      else atmosphere.audio.disable();
    }
  });
  addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target as HTMLElement;
    if (t.closest('input[type="search"], input[type="text"], textarea, [contenteditable]')) return;
    if (e.code === 'KeyF') {
      settings.set({ flashlight: !settings.get().flashlight });
      e.preventDefault();
    } else if (e.code === 'KeyM') {
      settings.set({ sound: !settings.get().sound });
      e.preventDefault();
    } else if (/^Digit[1-9]$/.test(e.code) && !e.shiftKey) {
      // 1…8 — закреплённые города по порядку
      const p = pinned.all()[Number(e.code.slice(5)) - 1];
      if (p) {
        goTo(p);
        e.preventDefault();
      }
    } else if (e.code === 'KeyH') {
      // режим «только фон»: интерфейс прячется, остаётся атмосфера
      document.documentElement.classList.toggle('ui-hidden');
      e.preventDefault();
    }
  });
}

// ---------- поиск ----------
function setupSearch() {
  const form = $<HTMLFormElement>('search');
  const input = $<HTMLInputElement>('search-input');
  const list = $<HTMLUListElement>('search-results');
  let results: Place[] = [];
  let active = -1;
  let timer = 0;
  let ctrl: AbortController | null = null;

  const close = () => {
    list.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    active = -1;
  };
  const choose = (p: Place) => {
    input.value = '';
    close();
    input.blur();
    goTo(p);
  };
  const paint = () => {
    list.innerHTML = results.length
      ? results
          .map(
            (r, i) => `<li role="option" id="opt-${i}" aria-selected="${i === active}" data-i="${i}">
              <span class="opt-name">${escapeHtml(r.name)}</span>
              <span class="opt-sub">${escapeHtml([r.region, r.country].filter(Boolean).join(', '))}</span>
            </li>`,
          )
          .join('')
      : '<li class="opt-empty" role="option" aria-disabled="true">Ничего не нашлось</li>';
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    if (active >= 0) input.setAttribute('aria-activedescendant', `opt-${active}`);
  };

  input.addEventListener('input', () => {
    clearTimeout(timer);
    const q = input.value.trim();
    if (q.length < 2) return close();
    timer = window.setTimeout(async () => {
      ctrl?.abort();
      ctrl = new AbortController();
      try {
        results = await searchPlaces(q, ctrl.signal);
        active = results.length ? 0 : -1;
        paint();
      } catch (e) {
        if ((e as Error).name !== 'AbortError') console.error(e);
      }
    }, 280);
  });
  input.addEventListener('keydown', (e) => {
    if (list.hidden) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!results.length) return;
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length;
      paint();
    } else if (e.key === 'Escape') close();
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (active >= 0 && results[active]) choose(results[active]);
  });
  list.addEventListener('pointerdown', (e) => {
    const li = (e.target as HTMLElement).closest<HTMLElement>('li[data-i]');
    if (li) {
      e.preventDefault();
      choose(results[Number(li.dataset.i)]);
    }
  });
  input.addEventListener('blur', () => setTimeout(close, 120));
}

function goTo(p: Place) {
  place = p;
  localStorage.setItem(STORAGE_KEY, JSON.stringify(p));
  applyPreview(null);
  paintPins();
  load();
}

// ---------- закреплённые города ----------
function setupPins() {
  const toggle = $<HTMLButtonElement>('pin-toggle');
  toggle.addEventListener('click', () => {
    if (pinned.has(place)) pinned.remove(place);
    else pinned.add(place);
  });
  $('pins-list').addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>('button[data-i]');
    if (!btn) return;
    const p = pinned.all()[Number(btn.dataset.i)];
    if (!p) return;
    if (btn.classList.contains('pin-del')) pinned.remove(p);
    else if (!samePlace(p, place)) goTo(p);
  });
  pinned.subscribe(() => {
    pinNow = []; // порядок изменился — старые температуры больше не совпадают с городами
    paintPins();
    refreshPins();
  });
  paintPins();
  refreshPins();
}

async function refreshPins() {
  pinCtrl?.abort();
  pinCtrl = new AbortController();
  try {
    pinNow = await fetchNowMany(pinned.all(), pinCtrl.signal);
    paintPins();
  } catch (e) {
    if ((e as Error).name !== 'AbortError') console.error(e);
  }
}

function paintPins() {
  const list = pinned.all();
  const on = pinned.has(place);
  const toggle = $<HTMLButtonElement>('pin-toggle');
  toggle.setAttribute('aria-pressed', String(on));
  const full = !on && pinned.isFull();
  toggle.disabled = full;
  const label = on ? 'Открепить город' : full ? `Закрепить можно не больше ${MAX_PINNED} городов` : 'Закрепить город';
  toggle.setAttribute('aria-label', label);
  toggle.title = label;

  const nav = $('pins');
  nav.hidden = list.length === 0;
  $('pins-list').innerHTML = list
    .map((p, i) => {
      const now = pinNow[i];
      const cur = samePlace(p, place);
      const cond = now ? describe(now.code) : null;
      const where = [p.region, p.country].filter(Boolean).join(', ');
      return `<li class="pin">
        <button type="button" class="pin-go" data-i="${i}"${cur ? ' aria-current="page"' : ''} title="${escapeHtml(where ? `${p.name}, ${where}` : p.name)}${i < 9 ? ` — клавиша ${i + 1}` : ''}">
          <span class="pin-name">${escapeHtml(p.name)}</span>
          ${now && cond ? `<span class="pin-now">${weatherIcon(cond.icon, now.isDay, cond.label)}<span class="pin-temp">${fmtTemp(now.temperature)}°</span></span>` : ''}
        </button>
        <button type="button" class="pin-del" data-i="${i}" aria-label="Открепить ${escapeHtml(p.name)}" title="Открепить">${CLOSE_ICON}</button>
      </li>`;
    })
    .join('');
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);
}

// ---------- установка как приложение ----------
interface InstallPrompt extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

function setupInstall() {
  // без сети приложение открывается из кэша (в режиме разработки воркер не нужен — мешал бы правкам)
  if ('serviceWorker' in navigator && import.meta.env.PROD) {
    addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(console.error));
  }
  const btn = $<HTMLButtonElement>('install-btn');
  const standalone = matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;
  if (standalone) return; // уже открыто как приложение

  let deferred: InstallPrompt | null = null;
  // Chrome, Edge, Android: браузер сам предлагает установку — показываем кнопку, когда он готов
  addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e as InstallPrompt;
    btn.hidden = false;
  });
  addEventListener('appinstalled', () => {
    deferred = null;
    btn.hidden = true;
  });
  // Safari на iPhone/iPad не умеет предлагать установку — покажем, как добавить на экран «Домой»
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (ios) btn.hidden = false;

  btn.addEventListener('click', async () => {
    if (deferred) {
      await deferred.prompt();
      const { outcome } = await deferred.userChoice;
      if (outcome === 'accepted') btn.hidden = true;
      deferred = null;
    } else if (ios) $<HTMLDialogElement>('install-ios').showModal();
  });
}

// ---------- геолокация ----------
function locate() {
  const btn = $('locate');
  if (!navigator.geolocation) return;
  btn.classList.add('is-busy');
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      btn.classList.remove('is-busy');
      goTo({ name: 'Моё местоположение', latitude: pos.coords.latitude, longitude: pos.coords.longitude });
    },
    () => {
      btn.classList.remove('is-busy');
      $('error-text').textContent = 'Не удалось определить местоположение. Найдите город через поиск.';
      $('error').hidden = false;
    },
    { timeout: 10000, maximumAge: 10 * 60 * 1000 },
  );
}

// ---------- панель «Атмосфера» ----------
function setupLab() {
  const toggle = $('lab-toggle');
  const lab = $('lab');
  const body = $('lab-body');
  buildPanel(body, (id) => applyPreview(id));
  markPreset(body, previewId);
  const open = (v: boolean) => {
    lab.hidden = !v;
    toggle.setAttribute('aria-expanded', String(v));
    if (v) $('lab-close').focus();
    else toggle.focus();
  };
  toggle.addEventListener('click', () => open(lab.hidden));
  $('lab-close').addEventListener('click', () => open(false));
  lab.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') open(false);
  });
}

function applyPreview(id: string | null, instant = false) {
  const preset = PRESETS.find((p) => p.id === id);
  previewId = preset ? preset.id : null;
  markPreset($('lab-body'), previewId);
  $('preview-chip').hidden = !preset;
  const url = new URL(location.href);
  if (preset) url.searchParams.set('scene', preset.id);
  else url.searchParams.delete('scene');
  history.replaceState(null, '', url);
  // у сцены своё время суток: снимаем ручное «День/Ночь», иначе «Ясная ночь» покажет день
  if (preset && settings.get().timeMode !== 'auto') settings.set({ timeMode: 'auto' });
  if (preset) applyScene(sceneFor(preset.code, preset.temp, preset.day, preset.wind, 225, 0.4), instant);
  else if (forecast) applyScene(realScene());
}

