// Open-Meteo: открытые данные о погоде, без ключа (CC BY 4.0).
// https://open-meteo.com/

export interface Place {
  name: string;
  region?: string;
  country?: string;
  latitude: number;
  longitude: number;
}

export interface Forecast {
  timezone: string;
  current: {
    time: string;
    temperature: number;
    apparent: number;
    humidity: number;
    isDay: boolean;
    precipitation: number;
    code: number;
    cloudCover: number;
    pressure: number; // гПа
    windSpeed: number; // м/с
    windDir: number; // градусы, откуда дует
    windGusts: number;
    visibility: number; // м
  };
  hourly: {
    time: string[];
    temperature: number[];
    code: number[];
    precipProb: number[];
    isDay: number[];
  };
  daily: {
    time: string[];
    code: number[];
    tMax: number[];
    tMin: number[];
    sunrise: string[];
    sunset: string[];
    uvMax: number[];
    precipProbMax: number[];
    precipSum: number[];
  };
}

const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';
const GEO_URL = 'https://geocoding-api.open-meteo.com/v1/search';

export async function fetchForecast(lat: number, lon: number, signal?: AbortSignal): Promise<Forecast> {
  const params = new URLSearchParams({
    latitude: lat.toFixed(4),
    longitude: lon.toFixed(4),
    current: [
      'temperature_2m',
      'relative_humidity_2m',
      'apparent_temperature',
      'is_day',
      'precipitation',
      'weather_code',
      'cloud_cover',
      'pressure_msl',
      'wind_speed_10m',
      'wind_direction_10m',
      'wind_gusts_10m',
      'visibility',
    ].join(','),
    hourly: 'temperature_2m,weather_code,precipitation_probability,is_day',
    daily: [
      'weather_code',
      'temperature_2m_max',
      'temperature_2m_min',
      'sunrise',
      'sunset',
      'uv_index_max',
      'precipitation_probability_max',
      'precipitation_sum',
    ].join(','),
    timezone: 'auto',
    forecast_days: '7',
    wind_speed_unit: 'ms',
  });
  const res = await fetch(`${FORECAST_URL}?${params}`, { signal });
  if (!res.ok) throw new Error(`Open-Meteo ответил ${res.status}`);
  const j = await res.json();
  const c = j.current;
  return {
    timezone: j.timezone,
    current: {
      time: c.time,
      temperature: c.temperature_2m,
      apparent: c.apparent_temperature,
      humidity: c.relative_humidity_2m,
      isDay: c.is_day === 1,
      precipitation: c.precipitation,
      code: c.weather_code,
      cloudCover: c.cloud_cover,
      pressure: c.pressure_msl,
      windSpeed: c.wind_speed_10m,
      windDir: c.wind_direction_10m,
      windGusts: c.wind_gusts_10m,
      visibility: c.visibility,
    },
    hourly: {
      time: j.hourly.time,
      temperature: j.hourly.temperature_2m,
      code: j.hourly.weather_code,
      precipProb: j.hourly.precipitation_probability,
      isDay: j.hourly.is_day,
    },
    daily: {
      time: j.daily.time,
      code: j.daily.weather_code,
      tMax: j.daily.temperature_2m_max,
      tMin: j.daily.temperature_2m_min,
      sunrise: j.daily.sunrise,
      sunset: j.daily.sunset,
      uvMax: j.daily.uv_index_max,
      precipProbMax: j.daily.precipitation_probability_max,
      precipSum: j.daily.precipitation_sum,
    },
  };
}

export async function searchPlaces(query: string, signal?: AbortSignal): Promise<Place[]> {
  const params = new URLSearchParams({ name: query, count: '6', language: 'ru', format: 'json' });
  const res = await fetch(`${GEO_URL}?${params}`, { signal });
  if (!res.ok) throw new Error(`Поиск городов ответил ${res.status}`);
  const j = await res.json();
  return (j.results ?? []).map((r: any) => ({
    name: r.name,
    region: r.admin1,
    country: r.country,
    latitude: r.latitude,
    longitude: r.longitude,
  }));
}

export interface Now {
  temperature: number;
  code: number;
  isDay: boolean;
}

/** Текущая погода сразу для нескольких мест — одним запросом (для закреплённых городов). */
export async function fetchNowMany(places: readonly Place[], signal?: AbortSignal): Promise<Now[]> {
  if (!places.length) return [];
  const params = new URLSearchParams({
    latitude: places.map((p) => p.latitude.toFixed(4)).join(','),
    longitude: places.map((p) => p.longitude.toFixed(4)).join(','),
    current: 'temperature_2m,weather_code,is_day',
    timezone: 'auto',
  });
  const res = await fetch(`${FORECAST_URL}?${params}`, { signal });
  if (!res.ok) throw new Error(`Open-Meteo ответил ${res.status}`);
  const j = await res.json();
  // на одно место API отвечает объектом, на несколько — массивом
  return (Array.isArray(j) ? j : [j]).map((r: any) => ({
    temperature: r.current.temperature_2m,
    code: r.current.weather_code,
    isDay: r.current.is_day === 1,
  }));
}
