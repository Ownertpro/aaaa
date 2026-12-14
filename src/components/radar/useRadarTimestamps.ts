import { useCallback, useEffect, useMemo, useState } from 'react';
import type { RainViewerData } from '../../services/weatherService';
import type { SatelliteProduct, TimelineMode } from './radarTypes';

export function useRadarTimestamps(params: {
  satelliteProduct: SatelliteProduct;
  forecastHourOffset: number;
  timelineMode: TimelineMode;
  showRadarOverlay: boolean;
  isPlaying: boolean;
  isFuturePlaying: boolean;
  radarData: RainViewerData | null;
  onForecastHourChange: (offset: number) => void;
}) {
  const {
    satelliteProduct,
    forecastHourOffset,
    timelineMode,
    showRadarOverlay,
    isPlaying,
    isFuturePlaying,
    radarData,
    onForecastHourChange,
  } = params;

  const [satTimestampLabel, setSatTimestampLabel] = useState<string | null>(null);
  const [satCacheBucket, setSatCacheBucket] = useState<number>(() => Math.floor(Date.now() / 300000));
  const [frameSelection, setFrameSelection] = useState<{
    source: RainViewerData | null;
    index: number;
  }>({ source: null, index: 0 });

  const defaultFrameIndex = useMemo(() => {
    if (!radarData || radarData.frames.length === 0) return 0;
    return radarData.frames.reduce((acc, f, idx) => (!f.isForecast ? idx : acc), 0);
  }, [radarData]);

  const frameIndex =
    frameSelection.source === radarData ? frameSelection.index : defaultFrameIndex;

  const setFrameIndex = useCallback(
    (updater: number | ((prev: number) => number)) => {
      setFrameSelection((prev) => {
        const base = prev.source === radarData ? prev.index : defaultFrameIndex;
        const nextIndex = typeof updater === 'function' ? updater(base) : updater;
        return { source: radarData, index: nextIndex };
      });
    },
    [radarData, defaultFrameIndex]
  );

  useEffect(() => {
    const id = window.setInterval(() => {
      if (!document.hidden) setSatCacheBucket(Math.floor(Date.now() / 300000));
    }, 300000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const prod =
      satelliteProduct === 'infrared'
        ? 'G19-ABI-FD-BAND13'
        : satelliteProduct === 'infrared_color'
        ? 'G19-ABI-FD-BAND13-GRAD'
        : 'G19-ABI-FD-geo-color';
    fetch(`https://realearth.ssec.wisc.edu/api/times?products=${prod}&v=${satCacheBucket}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (cancelled || !json) return;
        const arr = json[prod];
        if (!Array.isArray(arr) || arr.length === 0) return;
        const m = String(arr[arr.length - 1]).match(/^(\d{4})(\d{2})(\d{2})\.(\d{2})(\d{2})(\d{2})$/);
        if (!m) return;
        const utc = new Date(
          Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]))
        );
        const pyst = utc.toLocaleTimeString('es-PY', {
          hour: '2-digit',
          minute: '2-digit',
          timeZone: 'America/Asuncion',
        });
        setSatTimestampLabel(`${pyst} PYST`);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [satelliteProduct, satCacheBucket]);

  useEffect(() => {
    if (timelineMode !== 'en_vivo' || !showRadarOverlay || !isPlaying || !radarData || radarData.frames.length <= 1) {
      return;
    }
    const timer = window.setInterval(() => {
      if (!document.hidden) setFrameIndex((prev) => (prev + 1) % radarData.frames.length);
    }, 900);
    return () => clearInterval(timer);
  }, [timelineMode, showRadarOverlay, isPlaying, radarData, setFrameIndex]);

  useEffect(() => {
    if (timelineMode !== 'futuro_12h' || !isFuturePlaying) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) onForecastHourChange((forecastHourOffset + 1) % 13);
    }, 1100);
    return () => clearInterval(timer);
  }, [timelineMode, isFuturePlaying, forecastHourOffset, onForecastHourChange]);

  return { satTimestampLabel, satCacheBucket, frameIndex, setFrameIndex };
}
