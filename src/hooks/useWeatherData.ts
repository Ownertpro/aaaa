import { useCallback, useEffect, useRef, useState } from 'react';
import {
  fetchCustomPointWeather,
  fetchParaguayLiveWeather,
  fetchRainViewerRadar,
  type DepartmentWeather,
  type RainViewerData,
  type UserAlertPreferences,
} from '../services/weatherService';
import { getOpenMeteoCooldownMs, HttpStatusError } from '../services/openMeteoClient';

export const WEATHER_CACHE_KEY = 'alertapy_weather_cache_v2';
const FRESH_CACHE_MS = 5 * 60 * 1000;
const MAX_STALE_CACHE_MS = 24 * 60 * 60 * 1000;
const POLL_INTERVAL_MS = 5 * 60 * 1000;

interface CachedWeatherPayload {
  weather: DepartmentWeather[];
  updatedAt: string;
  timestamp: number;
}

function loadCachedWeather(): CachedWeatherPayload | null {
  try {
    const raw = localStorage.getItem(WEATHER_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const age = Date.now() - (typeof parsed.timestamp === 'number' ? parsed.timestamp : 0);
    if (
      Array.isArray(parsed.weather) &&
      parsed.weather.length > 0 &&
      parsed.weather[0]?.department?.id &&
      age >= 0 &&
      age < MAX_STALE_CACHE_MS
    ) {
      return {
        weather: parsed.weather,
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '--:--',
        timestamp: parsed.timestamp,
      };
    }
  } catch {
    // Ignore invalid cache
  }
  return null;
}

export function useWeatherData(prefs: UserAlertPreferences) {
  const initialCacheRef = useRef<CachedWeatherPayload | null | undefined>(undefined);
  if (initialCacheRef.current === undefined) {
    initialCacheRef.current = loadCachedWeather();
  }
  const initialCache = initialCacheRef.current;
  const initialAge = initialCache ? Date.now() - initialCache.timestamp : Infinity;

  const [rawWeather, setRawWeather] = useState<DepartmentWeather[]>(() => initialCache?.weather ?? []);
  const [radarData, setRadarData] = useState<RainViewerData | null>(null);
  const [customPoint, setCustomPoint] = useState<DepartmentWeather | null>(null);
  const [loadingPoint, setLoadingPoint] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(() => (initialCache?.weather.length ?? 0) === 0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<string>(() => initialCache?.updatedAt ?? '--:--');
  const [staleWarning, setStaleWarning] = useState<string | null>(() => {
    if (initialCache && initialAge >= FRESH_CACHE_MS) {
      const mins = Math.max(1, Math.round(initialAge / 60000));
      return `Mostrando reporte guardado de hace ${mins} min mientras se actualiza en segundo plano.`;
    }
    return null;
  });

  const lastValidTimestampRef = useRef<number | null>(initialCache?.timestamp ?? null);
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const pointReqSeqRef = useRef<number>(0);
  const retryTimerRef = useRef<number | null>(null);
  const radarLoadedRef = useRef<boolean>(false);

  const clearRetryTimer = useCallback(() => {
    if (retryTimerRef.current !== null) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
  }, []);

  const loadLiveTelemetry = useCallback(async (force = false) => {
    if (document.hidden && !force) return;

    // Skip automatic Open-Meteo fetch if cache is still fresh (< 5 min),
    // but still load RainViewer radar frames if not yet populated
    if (!force && lastValidTimestampRef.current) {
      const age = Date.now() - lastValidTimestampRef.current;
      if (age < FRESH_CACHE_MS) {
        setLoading(false);
        if (!radarLoadedRef.current) {
          fetchRainViewerRadar()
            .then((rv) => {
              if (rv) {
                radarLoadedRef.current = true;
                setRadarData(rv);
              }
            })
            .catch(() => {});
        }
        return;
      }
    }

    if (!navigator.onLine) {
      if (lastValidTimestampRef.current) {
        const mins = Math.max(1, Math.round((Date.now() - lastValidTimestampRef.current) / 60000));
        setStaleWarning(`Sin conexión a internet: mostrando último reporte válido de hace ${mins} min.`);
      }
      setLoading(false);
      return;
    }

    const cooldownMs = getOpenMeteoCooldownMs();
    if (cooldownMs > 0) {
      const secs = Math.max(1, Math.ceil(cooldownMs / 1000));
      if (lastValidTimestampRef.current) {
        const mins = Math.max(1, Math.round((Date.now() - lastValidTimestampRef.current) / 60000));
        setStaleWarning(
          `Datos meteorológicos desactualizados: mostrando último reporte válido de hace ${mins} min. (Límite temporal de Open-Meteo 429; próximo intento en ${secs}s)`
        );
      } else {
        setErrorMsg(
          `Límite temporal de consultas de Open-Meteo (HTTP 429). Reintentaremos automáticamente en ${secs}s.`
        );
      }
      clearRetryTimer();
      retryTimerRef.current = window.setTimeout(() => {
        loadLiveTelemetry(true);
      }, cooldownMs + 1000);
      setLoading(false);
      return;
    }

    setLoading(true);
    setErrorMsg(null);
    try {
      const results = await Promise.allSettled([
        fetchParaguayLiveWeather(prefsRef.current),
        fetchRainViewerRadar(),
      ]);

      const weatherResult = results[0];
      const radarResult = results[1];

      if (weatherResult.status === 'fulfilled') {
        clearRetryTimer();
        const weatherList = weatherResult.value;
        const now = Date.now();
        const updatedLabel = new Date(now).toLocaleTimeString('es-PY', {
          hour: '2-digit',
          minute: '2-digit',
          timeZone: 'America/Asuncion',
        });
        setRawWeather(weatherList);
        setLastUpdated(updatedLabel);
        lastValidTimestampRef.current = now;
        setStaleWarning(null);
        try {
          localStorage.setItem(
            WEATHER_CACHE_KEY,
            JSON.stringify({ weather: weatherList, updatedAt: updatedLabel, timestamp: now })
          );
        } catch {
          // Ignore storage quota errors
        }
      } else {
        const err = weatherResult.reason;
        const is429 = err instanceof HttpStatusError && err.status === 429;
        const msg = err instanceof Error ? err.message : 'Error al conectar con Open-Meteo';

        if (is429) {
          const waitMs = err.retryAfterMs ?? 60_000;
          const secs = Math.max(1, Math.ceil(waitMs / 1000));
          clearRetryTimer();
          retryTimerRef.current = window.setTimeout(() => {
            loadLiveTelemetry(true);
          }, waitMs + 1000);

          if (lastValidTimestampRef.current) {
            const mins = Math.max(1, Math.round((Date.now() - lastValidTimestampRef.current) / 60000));
            setStaleWarning(
              `Datos meteorológicos desactualizados: mostrando último reporte válido de hace ${mins} min. (Límite temporal Open-Meteo 429; reintento en ${secs}s)`
            );
          } else {
            setErrorMsg(
              `Límite temporal de consultas de Open-Meteo alcanzado (HTTP 429). Reintentando automáticamente en ${secs}s.`
            );
          }
        } else if (lastValidTimestampRef.current) {
          const mins = Math.max(1, Math.round((Date.now() - lastValidTimestampRef.current) / 60000));
          setStaleWarning(
            `Datos meteorológicos desactualizados: mostrando último reporte válido de hace ${mins} min. (${msg})`
          );
        } else {
          setErrorMsg(`No se pudo conectar con el servicio meteorológico tras 3 reintentos: ${msg}`);
        }
      }

      if (radarResult.status === 'fulfilled' && radarResult.value) {
        radarLoadedRef.current = true;
        setRadarData(radarResult.value);
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'No se pudo conectar con el servicio meteorológico.'
      );
    } finally {
      setLoading(false);
    }
  }, [clearRetryTimer]);

  useEffect(() => {
    loadLiveTelemetry(false);
    const interval = window.setInterval(() => {
      if (!document.hidden) {
        loadLiveTelemetry(false);
      }
    }, POLL_INTERVAL_MS);
    return () => {
      clearInterval(interval);
      clearRetryTimer();
    };
  }, [loadLiveTelemetry, clearRetryTimer]);

  const inspectPoint = useCallback(
    async (lat: number, lon: number): Promise<string | null> => {
      if (rawWeather.length === 0) return null;
      const reqId = ++pointReqSeqRef.current;
      let nearest = rawWeather[0].department;
      let minDist = Infinity;
      for (const dw of rawWeather) {
        const dist = Math.hypot(dw.department.lat - lat, dw.department.lon - lon);
        if (dist < minDist) {
          minDist = dist;
          nearest = dw.department;
        }
      }
      setLoadingPoint(true);
      try {
        const ptWeather = await fetchCustomPointWeather(lat, lon, nearest, prefsRef.current);
        if (pointReqSeqRef.current === reqId) {
          setCustomPoint(ptWeather);
        }
      } catch {
        if (pointReqSeqRef.current === reqId) {
          setCustomPoint(null);
        }
      } finally {
        if (pointReqSeqRef.current === reqId) {
          setLoadingPoint(false);
        }
      }
      return nearest.id;
    },
    [rawWeather]
  );

  const clearCustomPoint = useCallback(() => {
    pointReqSeqRef.current += 1;
    setCustomPoint(null);
  }, []);

  return {
    rawWeather,
    radarData,
    customPoint,
    loadingPoint,
    loading,
    errorMsg,
    lastUpdated,
    staleWarning,
    loadLiveTelemetry,
    inspectPoint,
    clearCustomPoint,
  };
}
