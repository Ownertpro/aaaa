import { useCallback, useEffect, useState } from 'react';
import { DEFAULT_PREFERENCES, type UserAlertPreferences } from '../services/weatherService';

const PREFS_STORAGE_KEY = 'alertapy_user_prefs_v2';
const LEGACY_PREFS_KEY = 'alertapy_prefs_v1';

function sanitizePreferences(raw: Partial<UserAlertPreferences>): UserAlertPreferences {
  return {
    monitoredDepartmentIds: Array.isArray(raw.monitoredDepartmentIds)
      ? raw.monitoredDepartmentIds.filter((x): x is string => typeof x === 'string')
      : DEFAULT_PREFERENCES.monitoredDepartmentIds,
    windGustThresholdKmh:
      typeof raw.windGustThresholdKmh === 'number'
        ? Math.min(120, Math.max(35, raw.windGustThresholdKmh))
        : DEFAULT_PREFERENCES.windGustThresholdKmh,
    rainThresholdMmh:
      typeof raw.rainThresholdMmh === 'number'
        ? Math.min(60, Math.max(5, raw.rainThresholdMmh))
        : DEFAULT_PREFERENCES.rainThresholdMmh,
    heatThresholdC:
      typeof raw.heatThresholdC === 'number'
        ? Math.min(48, Math.max(32, raw.heatThresholdC))
        : DEFAULT_PREFERENCES.heatThresholdC,
    uvThreshold:
      typeof raw.uvThreshold === 'number'
        ? Math.min(13, Math.max(5, raw.uvThreshold))
        : DEFAULT_PREFERENCES.uvThreshold,
    aqiThreshold:
      typeof raw.aqiThreshold === 'number'
        ? Math.min(250, Math.max(60, raw.aqiThreshold))
        : DEFAULT_PREFERENCES.aqiThreshold,
    alertElectrocution:
      typeof raw.alertElectrocution === 'boolean' ? raw.alertElectrocution : DEFAULT_PREFERENCES.alertElectrocution,
    alertTornado:
      typeof raw.alertTornado === 'boolean' ? raw.alertTornado : DEFAULT_PREFERENCES.alertTornado,
    alertFlood:
      typeof raw.alertFlood === 'boolean' ? raw.alertFlood : DEFAULT_PREFERENCES.alertFlood,
    alertHeat:
      typeof raw.alertHeat === 'boolean' ? raw.alertHeat : DEFAULT_PREFERENCES.alertHeat,
    alertUv:
      typeof raw.alertUv === 'boolean' ? raw.alertUv : DEFAULT_PREFERENCES.alertUv,
    alertAirQuality:
      typeof raw.alertAirQuality === 'boolean' ? raw.alertAirQuality : DEFAULT_PREFERENCES.alertAirQuality,
    sirenEnabled:
      typeof raw.sirenEnabled === 'boolean' ? raw.sirenEnabled : DEFAULT_PREFERENCES.sirenEnabled,
    sirenTone:
      raw.sirenTone === 'defensa_civil' ||
      raw.sirenTone === 'tornado_wail' ||
      raw.sirenTone === 'pulso_electrico'
        ? raw.sirenTone
        : DEFAULT_PREFERENCES.sirenTone,
    sirenVolume:
      typeof raw.sirenVolume === 'number'
        ? Math.min(1, Math.max(0.1, raw.sirenVolume))
        : DEFAULT_PREFERENCES.sirenVolume,
    pushEnabled:
      typeof raw.pushEnabled === 'boolean' ? raw.pushEnabled : DEFAULT_PREFERENCES.pushEnabled,
    autoSirenOnExtreme:
      typeof raw.autoSirenOnExtreme === 'boolean' ? raw.autoSirenOnExtreme : DEFAULT_PREFERENCES.autoSirenOnExtreme,
  };
}

function loadStoredPreferences(): UserAlertPreferences {
  try {
    const saved = localStorage.getItem(PREFS_STORAGE_KEY) ?? localStorage.getItem(LEGACY_PREFS_KEY);
    if (!saved) return DEFAULT_PREFERENCES;
    return sanitizePreferences(JSON.parse(saved) as Partial<UserAlertPreferences>);
  } catch {
    return DEFAULT_PREFERENCES;
  }
}

export function usePreferences() {
  const [prefs, setPrefs] = useState<UserAlertPreferences>(loadStoredPreferences);

  useEffect(() => {
    try {
      localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefs));
    } catch {
      // Ignore storage quota errors
    }
  }, [prefs]);

  const updatePreferences = useCallback(
    (updater: UserAlertPreferences | Partial<UserAlertPreferences> | ((prev: UserAlertPreferences) => UserAlertPreferences)) => {
      setPrefs((prev) => (typeof updater === 'function' ? updater(prev) : { ...prev, ...updater }));
    },
    []
  );

  return { prefs, updatePreferences };
}
