import type { IconKind } from '../data/weather';

// Анимированные погодные иконки (собственная отрисовка, SVG + CSS-анимации в style.css).

const CLOUD = 'M19 47h28a10.5 10.5 0 0 0 1.4-20.9A15 15 0 0 0 20 27.3 9.9 9.9 0 0 0 19 47z';

const sun = (cx = 32, cy = 32, r = 10) => `
  <g class="wi-sun" style="transform-origin:${cx}px ${cy}px">
    <g class="wi-rays" stroke="#EFA43A" stroke-width="3" stroke-linecap="round">
      ${Array.from({ length: 8 }, (_, i) => {
        const a = (i * Math.PI) / 4;
        const r1 = r + 5, r2 = r + 10;
        return `<line x1="${cx + Math.cos(a) * r1}" y1="${cy + Math.sin(a) * r1}" x2="${cx + Math.cos(a) * r2}" y2="${cy + Math.sin(a) * r2}"/>`;
      }).join('')}
    </g>
    <circle cx="${cx}" cy="${cy}" r="${r}" fill="url(#wi-sun-grad)"/>
  </g>`;

const moon = (cx = 32, cy = 30) => `
  <g class="wi-moon">
    <path d="M${cx + 6} ${cy - 15}a15 15 0 1 0 9 22 12 12 0 1 1-9-22z" fill="#ECEAE0"/>
    <circle class="wi-twinkle" cx="${cx - 14}" cy="${cy - 10}" r="1.6" fill="#fff"/>
    <circle class="wi-twinkle wi-d2" cx="${cx + 16}" cy="${cy + 14}" r="1.2" fill="#fff"/>
  </g>`;

const cloud = (cls = '', fill = 'url(#wi-cloud-grad)') => `<path class="wi-cloud ${cls}" d="${CLOUD}" fill="${fill}"/>`;

const drops = (n: number, short = false) =>
  Array.from({ length: n }, (_, i) => {
    const x = 24 + i * 8;
    return `<line class="wi-drop wi-d${i}" x1="${x}" y1="51" x2="${x - 2}" y2="${short ? 54 : 58}" stroke="#9CCBE8" stroke-width="2.6" stroke-linecap="round"/>`;
  }).join('');

const flakes = (n: number) =>
  Array.from({ length: n }, (_, i) => {
    const x = 24 + i * 8;
    return `<g class="wi-flake wi-d${i}" style="transform-origin:${x}px 55px"><path d="M${x} 51v8M${x - 3.5} 53l7 4M${x - 3.5} 57l7-4" stroke="#F7F9F8" stroke-width="1.8" stroke-linecap="round"/></g>`;
  }).join('');

const defs = `<defs>
  <radialGradient id="wi-sun-grad" cx="40%" cy="35%"><stop offset="0" stop-color="#FFE3A1"/><stop offset="1" stop-color="#EFA43A"/></radialGradient>
  <linearGradient id="wi-cloud-grad" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#F4F5F2"/><stop offset="1" stop-color="#C3C9CC"/></linearGradient>
  <linearGradient id="wi-storm-grad" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#8F969A"/><stop offset="1" stop-color="#4E5559"/></linearGradient>
</defs>`;

export function weatherIcon(kind: IconKind, isDay = true, label = ''): string {
  let body = '';
  switch (kind) {
    case 'clear':
      body = isDay ? sun() : moon();
      break;
    case 'partly':
      body = (isDay ? sun(24, 24, 8) : moon(26, 22)) + cloud('wi-drift');
      break;
    case 'cloudy':
      body = `<path class="wi-cloud wi-drift-slow" d="${CLOUD}" transform="translate(-8 -8) scale(.8)" fill="#8F969A" opacity=".7"/>` + cloud('wi-drift');
      break;
    case 'fog':
      body = cloud('', '#C3C9CC') +
        [50, 56, 62].map((y, i) => `<line class="wi-fogline wi-d${i}" x1="16" y1="${y}" x2="48" y2="${y}" stroke="#E1E4E2" stroke-width="3" stroke-linecap="round"/>`).join('');
      break;
    case 'drizzle':
      body = cloud() + drops(3, true);
      break;
    case 'rain':
      body = cloud() + drops(4);
      break;
    case 'snow':
      body = cloud() + flakes(3);
      break;
    case 'sleet':
      body = cloud() + drops(2) + `<g transform="translate(16 0)">${flakes(2)}</g>`;
      break;
    case 'storm':
      body = cloud('', 'url(#wi-storm-grad)') +
        `<path class="wi-bolt" d="M34 44l-7 11h6l-3 9 10-13h-6l4-7z" fill="#F6D25A"/>` + drops(2);
      break;
    case 'hail':
      body = cloud('', 'url(#wi-storm-grad)') +
        [24, 32, 40].map((x, i) => `<circle class="wi-hailstone wi-d${i}" cx="${x}" cy="54" r="2.6" fill="#EEF2F2"/>`).join('');
      break;
  }
  const a11y = label ? `role="img" aria-label="${label}"` : 'aria-hidden="true"';
  return `<svg class="wi wi-${kind}" viewBox="0 0 64 64" ${a11y}>${defs}${body}</svg>`;
}

// ---- интерфейсные иконки в линейном стиле (24×24, stroke) ----
const line = (d: string) =>
  `<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;

export const ui = {
  search: line('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>'),
  locate: line('<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/><circle cx="12" cy="12" r="7"/>'),
  pin: line('<path d="M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>'),
  wind: line('<path d="M3 8h11a3 3 0 1 0-3-3"/><path d="M3 12h16a3 3 0 1 1-3 3"/><path d="M3 16h7"/>'),
  droplet: line('<path d="M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11z"/>'),
  gauge: line('<path d="M4 18a9 9 0 1 1 16 0"/><path d="m12 13 4-4"/><circle cx="12" cy="13" r="1.2"/>'),
  uv: line('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>'),
  sunrise: line('<path d="M4 18h16"/><path d="M7 18a5 5 0 0 1 10 0"/><path d="M12 4v5M9 6.5l3-2.5 3 2.5"/>'),
  eye: line('<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>'),
  umbrella: line('<path d="M12 3a9 9 0 0 1 9 9H3a9 9 0 0 1 9-9z"/><path d="M12 12v6a2 2 0 0 0 4 0"/>'),
  sparkles: line('<path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/>'),
  star: line('<path class="fill-on" d="M12 3.5l2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.2-4.1 5.8-.8z"/>'),
  install: line('<path d="M12 4v11"/><path d="m7 10 5 5 5-5"/><path d="M5 20h14"/>'),
  share: line('<path d="M12 3v12"/><path d="m8 7 4-4 4 4"/><path d="M6 11H5v10h14V11h-1"/>'),
  close: line('<path d="M18 6 6 18M6 6l12 12"/>'),
  refresh: line('<path d="M21 12a9 9 0 1 1-2.6-6.4"/><path d="M21 3v6h-6"/>'),
  arrow: line('<path d="M12 19V5"/><path d="m6 11 6-6 6 6"/>'),
  flashlight: line('<path d="M8 3h8v4l-2 3v10a1 1 0 0 1-1 1h-2a1 1 0 0 1-1-1V10L8 7z"/><path d="M8 7h8"/><path d="M12 13v2"/>'),
  volume: line('<path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16.5 8.5a5 5 0 0 1 0 7"/><path d="M19 6a8.5 8.5 0 0 1 0 12"/>'),
  mute: line('<path d="M4 9v6h4l5 4V5L8 9z"/><path d="m17 9 5 5M22 9l-5 5"/>'),
  sliders: line('<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>'),
};
