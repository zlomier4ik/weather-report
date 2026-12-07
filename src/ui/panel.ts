import { PRESETS } from '../data/weather';
import { settings, type Settings } from '../settings';

// Панель «Атмосфера»: сцены, осадки, время суток, фонарик, звук, графика.

type Num = { [K in keyof Settings]: Settings[K] extends number ? K : never }[keyof Settings];
type Bool = { [K in keyof Settings]: Settings[K] extends boolean ? K : never }[keyof Settings];

// значки на концах шкалы: слева — «меньше», справа — «больше»
const ico = (d: string) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const I = {
  drop: ico('<path d="M12 7s3.5 3.8 3.5 6.5a3.5 3.5 0 0 1-7 0C8.5 10.8 12 7 12 7z"/>'),
  rain: ico('<path d="M7 14a4 4 0 0 1 .6-8A5 5 0 0 1 17 7a3.5 3.5 0 0 1 0 7z"/><path d="M8 17l-1 3M12 17l-1 3M16 17l-1 3"/>'),
  breeze: ico('<path d="M4 12h10a2.5 2.5 0 1 0-2.5-2.5"/>'),
  gale: ico('<path d="M3 8h11a3 3 0 1 0-3-3"/><path d="M3 12h16a3 3 0 1 1-3 3"/><path d="M3 16h7"/>'),
  dusk: ico('<path d="M17 14.5A6 6 0 0 1 9.5 7a6 6 0 1 0 7.5 7.5z"/>'),
  night: ico('<path fill="currentColor" d="M18 14.5A7 7 0 0 1 9.5 6a7 7 0 1 0 8.5 8.5z"/><path d="M18 4v2M17 5h2"/>'),
  narrow: ico('<path d="M5 12h3"/><path d="M8 10.5l11-1v5l-11-1z"/>'),
  wide: ico('<path d="M5 12h3"/><path d="M8 10.5l11-6v15l-11-6z"/>'),
  quiet: ico('<path d="M5 10v4h3l4 3.5v-11L8 10z"/>'),
  loud: ico('<path d="M4 10v4h3l4 3.5v-11L7 10z"/><path d="M15 9.5a3.5 3.5 0 0 1 0 5"/><path d="M17.5 7a7 7 0 0 1 0 10"/>'),
};

type Theme = 'precip' | 'wind' | 'night' | 'beam' | 'vol';
const range = (
  key: Num, label: string, min: number, max: number, step: number, fmt: (v: number) => string,
  theme: Theme, lo: string, hi: string, norm?: number,
) => `
  <div class="field">
    <div class="field-row"><label for="set-${key}">${label}</label><output id="out-${key}" for="set-${key}"></output></div>
    <div class="slider sl-${theme}">
      <button type="button" class="sl-end" data-end="min" tabindex="-1" aria-hidden="true" title="Минимум">${lo}</button>
      <div class="sl-body">
        <div class="sl-track" aria-hidden="true">
          <div class="sl-fill"></div>
          ${norm != null ? `<span class="sl-norm" style="--m:${(norm - min) / (max - min)}" title="Как в реальной погоде"></span>` : ''}
        </div>
        <input type="range" id="set-${key}" data-num="${key}" min="${min}" max="${max}" step="${step}" data-fmt="${fmtId(fmt)}" />
        <span class="sl-tip" aria-hidden="true"></span>
      </div>
      <button type="button" class="sl-end" data-end="max" tabindex="-1" aria-hidden="true" title="Максимум">${hi}</button>
    </div>
  </div>`;

const sw = (key: Bool, label: string, hint = '') => `
  <div class="field field-switch">
    <span class="switch-label" id="lbl-${key}">${label}${hint ? `<small>${hint}</small>` : ''}</span>
    <button type="button" class="switch" role="switch" data-bool="${key}" aria-labelledby="lbl-${key}"><span></span></button>
  </div>`;

const seg = (key: 'timeMode' | 'quality', label: string, opts: [string, string][]) => `
  <div class="field">
    <span class="field-label" id="lbl-${key}">${label}</span>
    <div class="seg" role="radiogroup" aria-labelledby="lbl-${key}">
      ${opts.map(([v, t]) => `<button type="button" role="radio" data-seg="${key}" data-val="${v}">${t}</button>`).join('')}
    </div>
  </div>`;

const fmts: ((v: number) => string)[] = [];
function fmtId(f: (v: number) => string) {
  fmts.push(f);
  return fmts.length - 1;
}
const pct = (v: number) => `${Math.round(v * 100)}%`;

export function buildPanel(root: HTMLElement, onPreset: (id: string | null) => void) {
  root.innerHTML = `
    <section class="lab-sec">
      <h3>Сцена</h3>
      <div class="lab-grid" id="lab-grid">
        <button type="button" class="chip chip-wide" data-id="" aria-pressed="true">Реальная погода сейчас</button>
        ${PRESETS.map((p) => `<button type="button" class="chip" data-id="${p.id}" aria-pressed="false">${p.label}<small>${p.temp > 0 ? '+' : p.temp < 0 ? '−' : ''}${Math.abs(p.temp)}°</small></button>`).join('')}
      </div>
    </section>
    <section class="lab-sec">
      <h3>Осадки и ветер</h3>
      ${range('precip', 'Количество осадков', 0, 2, 0.05, pct, 'precip', I.drop, I.rain, 1)}
      ${range('wind', 'Сила ветра', 0, 2, 0.05, pct, 'wind', I.breeze, I.gale, 1)}
    </section>
    <section class="lab-sec">
      <h3>Время суток</h3>
      ${seg('timeMode', 'Освещение', [['auto', 'Как сейчас'], ['day', 'День'], ['night', 'Ночь']])}
      ${range('nightDark', 'Темнота ночью', 0, 1, 0.05, pct, 'night', I.dusk, I.night)}
    </section>
    <section class="lab-sec">
      <h3>Фонарик</h3>
      ${sw('flashlight', 'Фонарик', 'Клавиша F, луч следует за курсором')}
      ${range('flashRadius', 'Ширина луча', 0, 1, 0.05, pct, 'beam', I.narrow, I.wide)}
    </section>
    <section class="lab-sec">
      <h3>Звук</h3>
      ${sw('sound', 'Звуки погоды', 'Клавиша M')}
      ${range('volume', 'Общая громкость', 0, 1, 0.05, pct, 'vol', I.quiet, I.loud)}
      ${range('volPrecip', 'Дождь, снег, град', 0, 1, 0.05, pct, 'vol', I.quiet, I.loud)}
      ${range('volWind', 'Ветер', 0, 1, 0.05, pct, 'vol', I.quiet, I.loud)}
      ${range('volFx', 'Гром, лёд, капель, сверчки', 0, 1, 0.05, pct, 'vol', I.quiet, I.loud)}
    </section>
    <section class="lab-sec">
      <h3>Графика</h3>
      ${seg('quality', 'Качество', [['auto', 'Авто'], ['high', 'Высокое'], ['medium', 'Среднее'], ['low', 'Эконом']])}
      ${sw('parallax', 'Глубина за курсором', 'Небо и осадки слегка смещаются')}
      ${sw('calm', 'Меньше движения', 'Медленнее, без вспышек')}
      <ul class="lab-keys" aria-label="Клавиши"><li><kbd>F</kbd> фонарик</li><li><kbd>M</kbd> звук</li><li><kbd>H</kbd> скрыть интерфейс</li></ul>
    </section>
    <button type="button" class="btn-ghost" id="settings-reset">Сбросить настройки</button>
  `;

  // события
  root.addEventListener('input', (e) => {
    const el = e.target as HTMLInputElement;
    if (el.dataset.num) settings.set({ [el.dataset.num]: Number(el.value) } as Partial<Settings>);
  });
  root.addEventListener('click', (e) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>('button');
    if (!el) return;
    if (el.dataset.end) {
      // значок на конце шкалы — сразу в минимум или максимум
      const input = el.parentElement!.querySelector<HTMLInputElement>('input')!;
      settings.set({ [input.dataset.num!]: Number(el.dataset.end === 'min' ? input.min : input.max) } as Partial<Settings>);
    } else if (el.dataset.bool) {
      const k = el.dataset.bool as Bool;
      settings.set({ [k]: !settings.get()[k] } as Partial<Settings>);
    } else if (el.dataset.seg) settings.set({ [el.dataset.seg]: el.dataset.val } as Partial<Settings>);
    else if (el.classList.contains('chip')) onPreset(el.dataset.id || null);
    else if (el.id === 'settings-reset') settings.reset();
  });
  // стрелки внутри радиогруппы
  root.addEventListener('keydown', (e) => {
    const el = e.target as HTMLElement;
    if (!el.dataset.seg || !['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    const group = [...el.parentElement!.querySelectorAll<HTMLElement>('[data-seg]')];
    const i = group.indexOf(el) + (e.key === 'ArrowRight' ? 1 : -1);
    const next = group[(i + group.length) % group.length];
    next.click();
    next.focus();
    e.preventDefault();
  });

  settings.subscribe((s) => sync(root, s));
}

function sync(root: HTMLElement, s: Settings) {
  root.querySelectorAll<HTMLInputElement>('[data-num]').forEach((el) => {
    const k = el.dataset.num as Num;
    if (Number(el.value) !== s[k]) el.value = String(s[k]);
    const text = fmts[Number(el.dataset.fmt)](s[k]);
    root.querySelector(`#out-${k}`)!.textContent = text;
    el.setAttribute('aria-valuetext', text);
    const slider = el.closest<HTMLElement>('.slider')!;
    slider.style.setProperty('--p', String((s[k] - Number(el.min)) / (Number(el.max) - Number(el.min))));
    slider.querySelector('.sl-tip')!.textContent = text;
  });
  root.querySelectorAll<HTMLElement>('[data-bool]').forEach((el) => el.setAttribute('aria-checked', String(s[el.dataset.bool as Bool])));
  root.querySelectorAll<HTMLElement>('[data-seg]').forEach((el) => {
    const on = s[el.dataset.seg as 'timeMode' | 'quality'] === el.dataset.val;
    el.setAttribute('aria-checked', String(on));
    el.tabIndex = on ? 0 : -1;
  });
  // зависимые поля приглушаем
  const dim = (key: string, off: boolean) => root.querySelector(`#set-${key}`)?.closest('.field')?.classList.toggle('is-dim', off);
  dim('flashRadius', !s.flashlight);
  for (const k of ['volume', 'volPrecip', 'volWind', 'volFx']) dim(k, !s.sound);
}

export function markPreset(root: HTMLElement, id: string | null) {
  root.querySelectorAll<HTMLElement>('.chip').forEach((c) => c.setAttribute('aria-pressed', String((c.dataset.id || null) === id)));
}
