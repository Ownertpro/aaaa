import type { DepartmentWeather, UserAlertPreferences } from './weatherTypes';

export interface AlertLogItem {
  id: string;
  timestamp: string;
  departmentId: string;
  departmentName: string;
  severity: DepartmentWeather['overallSeverity'];
  title: string;
  body: string;
  hazards: string[];
  pushDispatched: boolean;
  sirenTriggered: boolean;
}

let swRegistration: ServiceWorkerRegistration | null = null;

export async function registerAlertServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return null;
  try {
    swRegistration = await navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' });
    await swRegistration.update().catch(() => {});
    return swRegistration;
  } catch {
    return null;
  }
}

export function getNotificationPermissionState(): NotificationPermission | 'unsupported' {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
  return Notification.permission;
}

export async function requestPushPermission(): Promise<NotificationPermission | 'unsupported'> {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
  const result = await Notification.requestPermission();
  if (result === 'granted') {
    await registerAlertServiceWorker();
  }
  return result;
}

export async function sendBrowserPushNotification(
  title: string,
  body: string,
  tag = 'alertapy-alert'
): Promise<boolean> {
  if (typeof window === 'undefined' || !('Notification' in window)) return false;
  if (Notification.permission !== 'granted') return false;

  const options: NotificationOptions = {
    body,
    icon: '/pwa-192x192.png',
    badge: '/pwa-192x192.png',
    tag,
    requireInteraction: true,
  };

  try {
    if (swRegistration && 'showNotification' in swRegistration) {
      await swRegistration.showNotification(title, options);
      return true;
    }
    new Notification(title, options);
    return true;
  } catch {
    try {
      new Notification(title, options);
      return true;
    } catch {
      return false;
    }
  }
}

export function buildPersonalizedAlertMessage(
  deptWeather: DepartmentWeather,
  prefs: UserAlertPreferences
): { title: string; body: string; matchedHazards: string[]; shouldSiren: boolean } | null {
  if (!prefs.monitoredDepartmentIds.includes(deptWeather.department.id)) return null;

  const matched: string[] = [];
  let shouldSiren = false;

  const hasWind = deptWeather.windGusts !== null && deptWeather.windGusts >= prefs.windGustThresholdKmh;
  const hasRain = prefs.alertFlood && deptWeather.precipitation !== null && deptWeather.precipitation >= prefs.rainThresholdMmh;
  const hasElec = prefs.alertElectrocution && deptWeather.electrocutionRiskScore !== null && deptWeather.electrocutionRiskScore >= 50;
  const hasTornado =
    prefs.alertTornado &&
    (deptWeather.tornadoPotentialLabel === 'Elevado' ||
      deptWeather.tornadoPotentialLabel === 'Extremo' ||
      (deptWeather.cycloneRiskScore !== null && deptWeather.cycloneRiskScore >= 50));
  const heatMetric = Math.max(deptWeather.apparentTemperature ?? 0, deptWeather.temperature ?? 0);
  const hasHeat =
    prefs.alertHeat &&
    (deptWeather.apparentTemperature !== null || deptWeather.temperature !== null) &&
    heatMetric >= prefs.heatThresholdC;
  const hasUv = prefs.alertUv && deptWeather.uvIndex !== null && deptWeather.uvIndex >= prefs.uvThreshold;
  const hasAir =
    prefs.alertAirQuality &&
    deptWeather.airQualityAvailable &&
    deptWeather.usAqi !== null &&
    (deptWeather.usAqi >= prefs.aqiThreshold || (deptWeather.pm25 !== null && deptWeather.pm25 >= 55));
  const hasStorm = deptWeather.weatherCode !== null && deptWeather.weatherCode >= 95;

  if (hasTornado) {
    const label =
      deptWeather.cyclonePotentialLabel !== 'Nulo' && deptWeather.cyclonePotentialLabel !== 'Sin datos'
        ? `${deptWeather.cyclonePotentialLabel} (${deptWeather.pressureMsl !== null ? Math.round(deptWeather.pressureMsl) : '--'} hPa)`
        : `Riesgo estimado de tornado (${deptWeather.tornadoPotentialLabel})`;
    matched.push(label);
    shouldSiren = true;
  }
  if (hasElec && deptWeather.electrocutionRiskScore !== null) {
    matched.push(
      `Riesgo estimado de electrocución ${deptWeather.electrocutionRiskLabel.toLowerCase()} (${deptWeather.electrocutionRiskScore}/100)`
    );
    if (deptWeather.electrocutionRiskScore >= 75) shouldSiren = true;
  }
  if (hasWind && deptWeather.windGusts !== null) {
    matched.push(`Ráfagas de ${Math.round(deptWeather.windGusts)} km/h`);
    if (deptWeather.windGusts >= prefs.windGustThresholdKmh + 20) shouldSiren = true;
  }
  if (hasRain && deptWeather.precipitation !== null) {
    matched.push(`Lluvia intensa ${deptWeather.precipitation.toFixed(1)} mm/h (riesgo estimado de raudales)`);
    if (deptWeather.precipitation >= prefs.rainThresholdMmh * 1.8) shouldSiren = true;
  }
  if (hasHeat && deptWeather.apparentTemperature !== null) {
    matched.push(`Calor excesivo (ST ${deptWeather.apparentTemperature.toFixed(1)}°C)`);
    if (deptWeather.apparentTemperature >= 45) shouldSiren = true;
  }
  if (hasAir && deptWeather.usAqi !== null) {
    matched.push(`Humo / Aire ${deptWeather.airQualityLabel} (AQI ${Math.round(deptWeather.usAqi)})`);
    if (deptWeather.usAqi >= 201) shouldSiren = true;
  }
  if (hasUv && deptWeather.uvIndex !== null) {
    matched.push(`Índice UV ${deptWeather.uvIndex.toFixed(1)} (${deptWeather.uvRiskLabel})`);
  }
  if (hasStorm && matched.length === 0) {
    matched.push(deptWeather.weatherLabel);
  }

  if (matched.length === 0) return null;

  const prefix = deptWeather.isSimulated
    ? '[SIMULACRO] '
    : deptWeather.overallSeverity === 'extremo'
    ? 'EMERGENCIA CRÍTICA · '
    : deptWeather.overallSeverity === 'peligro'
    ? 'ALERTA METEOROLÓGICA · '
    : 'AVISO PREVENTIVO · ';

  const title = `${prefix}${deptWeather.department.name}`;
  const safetyNote = hasElec
    ? ' Aléjese de raudales, postes y cables caídos (ANDE 160).'
    : hasWind
    ? ' Resguárdese de chapas, carteles y árboles.'
    : hasAir
    ? ' Cierre ventanas, evite actividad física al aire libre y use mascarilla N95 si hay humo.'
    : hasHeat || hasUv
    ? ' Hidrátese constantemente y evite exposición solar directa entre 10:00 y 16:00.'
    : '';

  const simBodyPrefix = deptWeather.isSimulated ? '[SIMULACRO] ' : '';
  const body = `${simBodyPrefix}${matched.join(' · ')}.${safetyNote}`;

  return {
    title,
    body,
    matchedHazards: matched,
    shouldSiren: !deptWeather.isSimulated && shouldSiren && prefs.sirenEnabled && prefs.autoSirenOnExtreme,
  };
}
