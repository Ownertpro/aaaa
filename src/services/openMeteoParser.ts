import type { ParaguayDepartment } from '../data/paraguayRegions';
import { maxSeverity, type HazardSeverity } from '../lib/severity';
import type {
  DailyForecastPoint,
  DepartmentWeather,
  HourlyPoint,
  UserAlertPreferences,
} from './weatherTypes';
import { evaluateDepartmentHazards } from './hazardEvaluator';
import { decodeWmoWeather, formatDayLabel, parseNullableNumber } from './weatherUtils';

export function parseOpenMeteoItem(
  item: Record<string, unknown>,
  aqItem: Record<string, unknown> | undefined,
  dept: ParaguayDepartment,
  prefs: UserAlertPreferences,
  isCustomPoint = false
): DepartmentWeather {
  const current = (item.current ?? {}) as Record<string, unknown>;
  const hourly = (item.hourly ?? {}) as Record<string, unknown[]>;
  const dailyRaw = (item.daily ?? {}) as Record<string, unknown[]>;
  const aqCurrent = (aqItem?.current ?? {}) as Record<string, unknown>;

  const aqAvailable = Boolean(
    aqItem && aqItem.current && aqCurrent.us_aqi !== undefined && aqCurrent.us_aqi !== null
  );

  const rawTimeStr = typeof current.time === 'string' ? current.time : null;
  let modelRunTime: string | null = null;
  if (rawTimeStr) {
    const timeMatch = rawTimeStr.match(/^\d{4}-\d{2}-\d{2}T(\d{2}:\d{2})/);
    if (timeMatch) {
      modelRunTime = `Observación: ${timeMatch[1]} PYST`;
    }
  }

  const nowTime = rawTimeStr ?? new Date().toISOString();
  const currentHourPrefix = nowTime.slice(0, 13);
  const hourlyTimes = (hourly.time ?? []) as string[];
  const currentHourIdx = Math.max(
    0,
    hourlyTimes.findIndex((t) => t.startsWith(currentHourPrefix))
  );

  const hourlyPoints: HourlyPoint[] = [];
  for (let i = 0; i < Math.min(13, hourlyTimes.length - currentHourIdx); i++) {
    const idx = currentHourIdx + i;
    const visRaw = hourly.visibility?.[idx] ?? current.visibility;
    const visMeters = parseNullableNumber(visRaw);
    hourlyPoints.push({
      time: hourlyTimes[idx]?.slice(11, 16) ?? `${idx}:00`,
      fullTime: hourlyTimes[idx] ?? nowTime,
      temperature: parseNullableNumber(hourly.temperature_2m?.[idx] ?? current.temperature_2m),
      apparentTemperature: parseNullableNumber(hourly.apparent_temperature?.[idx] ?? current.apparent_temperature),
      relativeHumidity: parseNullableNumber(hourly.relative_humidity_2m?.[idx] ?? current.relative_humidity_2m),
      dewPoint: parseNullableNumber(hourly.dew_point_2m?.[idx] ?? current.dew_point_2m),
      cloudCover: parseNullableNumber(hourly.cloud_cover?.[idx] ?? current.cloud_cover),
      cloudCoverLow: parseNullableNumber(hourly.cloud_cover_low?.[idx] ?? current.cloud_cover_low),
      cloudCoverMid: parseNullableNumber(hourly.cloud_cover_mid?.[idx] ?? current.cloud_cover_mid),
      cloudCoverHigh: parseNullableNumber(hourly.cloud_cover_high?.[idx] ?? current.cloud_cover_high),
      pressureMsl: parseNullableNumber(hourly.pressure_msl?.[idx] ?? current.pressure_msl),
      windSpeed: parseNullableNumber(hourly.wind_speed_10m?.[idx] ?? current.wind_speed_10m),
      windDirection: parseNullableNumber(hourly.wind_direction_10m?.[idx] ?? current.wind_direction_10m),
      precipitation: parseNullableNumber(hourly.precipitation?.[idx]),
      precipProb: parseNullableNumber(hourly.precipitation_probability?.[idx]),
      windGusts: parseNullableNumber(hourly.wind_gusts_10m?.[idx]),
      cape: parseNullableNumber(hourly.cape?.[idx]),
      uvIndex: parseNullableNumber(hourly.uv_index?.[idx] ?? current.uv_index),
      visibilityKm: visMeters !== null ? Math.max(0.05, visMeters / 1000) : null,
      weatherCode: parseNullableNumber(hourly.weather_code?.[idx] ?? current.weather_code),
    });
  }

  const dailyTimes = (dailyRaw.time ?? []) as string[];
  const dailyPoints: DailyForecastPoint[] = dailyTimes.map((dateStr, idx) => {
    const tMax = parseNullableNumber(dailyRaw.temperature_2m_max?.[idx]);
    const tMin = parseNullableNumber(dailyRaw.temperature_2m_min?.[idx]);
    const appMax = parseNullableNumber(dailyRaw.apparent_temperature_max?.[idx]) ?? tMax;
    const uv = parseNullableNumber(dailyRaw.uv_index_max?.[idx]);
    const rainSum = parseNullableNumber(dailyRaw.precipitation_sum?.[idx]);
    const precipProb = parseNullableNumber(dailyRaw.precipitation_probability_max?.[idx]);
    const windGust = parseNullableNumber(dailyRaw.wind_gusts_10m_max?.[idx]);
    const code = parseNullableNumber(dailyRaw.weather_code?.[idx]);
    const wmo = decodeWmoWeather(code);

    let daySev: HazardSeverity = 'normal';
    const dayAlerts: string[] = [];

    if (wmo.isStorm || code === 95 || code === 96 || code === 99) {
      if (code === 96 || code === 99 || (windGust !== null && windGust >= 80) || (rainSum !== null && rainSum >= 60)) {
        daySev = maxSeverity(daySev, 'extremo');
        dayAlerts.push('Tormenta severa / Granizo');
      } else {
        daySev = maxSeverity(daySev, 'peligro');
        dayAlerts.push('Tormenta eléctrica');
      }
    }

    if (rainSum !== null) {
      if (rainSum >= 50) {
        daySev = maxSeverity(daySev, 'extremo');
        dayAlerts.push(`Lluvia torrencial ${rainSum.toFixed(0)}mm`);
      } else if (rainSum >= prefs.rainThresholdMmh * 2 || rainSum >= 25) {
        daySev = maxSeverity(daySev, 'peligro');
        dayAlerts.push(`Lluvia fuerte ${rainSum.toFixed(0)}mm`);
      } else if (rainSum >= 10 || (precipProb !== null && precipProb >= 70)) {
        daySev = maxSeverity(daySev, 'precaucion');
        dayAlerts.push(`Lluvias (${precipProb ?? 0}% prob)`);
      }
    }

    if (windGust !== null) {
      if (windGust >= 85) {
        daySev = maxSeverity(daySev, 'extremo');
        dayAlerts.push(`Ráfagas huracanadas ${Math.round(windGust)}km/h`);
      } else if (windGust >= prefs.windGustThresholdKmh) {
        daySev = maxSeverity(daySev, 'peligro');
        dayAlerts.push(`Ráfagas ${Math.round(windGust)}km/h`);
      } else if (windGust >= 45) {
        daySev = maxSeverity(daySev, 'precaucion');
      }
    }

    if ((appMax !== null && appMax >= 42) || (tMax !== null && tMax >= 41)) {
      daySev = maxSeverity(daySev, 'extremo');
      dayAlerts.push(`Calor extremo ST ${Math.round(appMax ?? tMax ?? 0)}°C`);
    } else if ((appMax !== null && appMax >= prefs.heatThresholdC) || (tMax !== null && tMax >= prefs.heatThresholdC)) {
      daySev = maxSeverity(daySev, 'peligro');
      dayAlerts.push(`Ola de calor ST ${Math.round(appMax ?? tMax ?? 0)}°C`);
    } else if (appMax !== null && appMax >= 35) {
      daySev = maxSeverity(daySev, 'precaucion');
    }

    if (uv !== null) {
      if (uv >= 11) {
        daySev = maxSeverity(daySev, 'peligro');
        dayAlerts.push(`UV Extremo ${uv.toFixed(1)}`);
      } else if (uv >= prefs.uvThreshold) {
        daySev = maxSeverity(daySev, 'precaucion');
        dayAlerts.push(`UV Alto ${uv.toFixed(1)}`);
      }
    }

    return {
      date: dateStr,
      dayLabel: formatDayLabel(dateStr, idx),
      tempMax: tMax,
      tempMin: tMin,
      apparentTempMax: appMax,
      uvMax: uv,
      precipitationSum: rainSum,
      precipProbMax: precipProb,
      windGustsMax: windGust,
      weatherCode: code,
      weatherLabel: wmo.label,
      severity: daySev,
      alertSummary: dayAlerts.length > 0 ? dayAlerts.join(' · ') : undefined,
      sunrise: String(dailyRaw.sunrise?.[idx] ?? '').slice(11, 16),
      sunset: String(dailyRaw.sunset?.[idx] ?? '').slice(11, 16),
    };
  });

  const currentPressureMsl = parseNullableNumber(current.pressure_msl ?? current.surface_pressure);
  const past3hIdx = currentHourIdx >= 3 ? currentHourIdx - 3 : -1;
  const pastPressure = past3hIdx >= 0 ? parseNullableNumber(hourly.pressure_msl?.[past3hIdx]) : null;
  const pressureTrend3h =
    currentPressureMsl !== null && pastPressure !== null
      ? Number((currentPressureMsl - pastPressure).toFixed(1))
      : hourlyPoints.length >= 4 && hourlyPoints[3].pressureMsl !== null && hourlyPoints[0].pressureMsl !== null
      ? Number((hourlyPoints[3].pressureMsl - hourlyPoints[0].pressureMsl).toFixed(1))
      : null;

  const validRainSlots = hourlyPoints.slice(0, 6).filter((p) => p.precipitation !== null);
  const rain6h =
    validRainSlots.length > 0
      ? validRainSlots.reduce((acc, p) => acc + (p.precipitation ?? 0), 0)
      : null;

  const currentCape = parseNullableNumber(hourly.cape?.[currentHourIdx]);
  const code = parseNullableNumber(current.weather_code);
  const currentVisRaw = current.visibility ?? hourly.visibility?.[currentHourIdx];
  const currentVisMeters = parseNullableNumber(currentVisRaw);

  return evaluateDepartmentHazards(
    {
      department: dept,
      timestamp: nowTime,
      modelRunTime,
      temperature: parseNullableNumber(current.temperature_2m),
      apparentTemperature: parseNullableNumber(current.apparent_temperature ?? current.temperature_2m),
      relativeHumidity: parseNullableNumber(current.relative_humidity_2m),
      dewPoint: parseNullableNumber(current.dew_point_2m),
      precipitation: parseNullableNumber(current.precipitation),
      rain: parseNullableNumber(current.rain ?? current.precipitation),
      weatherCode: code,
      weatherLabel: decodeWmoWeather(code).label,
      cloudCover: parseNullableNumber(current.cloud_cover),
      cloudCoverLow: parseNullableNumber(current.cloud_cover_low),
      cloudCoverMid: parseNullableNumber(current.cloud_cover_mid),
      cloudCoverHigh: parseNullableNumber(current.cloud_cover_high),
      surfacePressure: parseNullableNumber(current.surface_pressure),
      pressureMsl: currentPressureMsl,
      pressureTrend3h,
      windSpeed: parseNullableNumber(current.wind_speed_10m),
      windGusts: parseNullableNumber(current.wind_gusts_10m),
      windDirection: parseNullableNumber(current.wind_direction_10m),
      cape: currentCape,
      uvIndex: parseNullableNumber(current.uv_index ?? hourly.uv_index?.[currentHourIdx]),
      visibilityKm: currentVisMeters !== null ? Math.max(0.05, currentVisMeters / 1000) : null,
      usAqi: aqAvailable ? parseNullableNumber(aqCurrent.us_aqi) : null,
      pm25: aqAvailable ? parseNullableNumber(aqCurrent.pm2_5) : null,
      pm10: aqAvailable ? parseNullableNumber(aqCurrent.pm10) : null,
      airQualityAvailable: aqAvailable,
      rain6hAccumulated: rain6h,
      hourly: hourlyPoints,
      daily: dailyPoints,
      isCustomPoint,
    },
    prefs
  );
}
