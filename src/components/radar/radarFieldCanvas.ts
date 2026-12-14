import L from 'leaflet';
import type { DepartmentWeather } from '../../services/weatherService';
import type { SatelliteMetricFocus, SatelliteProduct } from './radarTypes';

export function getNormalizedMetric(
  dw: DepartmentWeather,
  focus: SatelliteMetricFocus,
  rainThreshold: number,
  windThreshold: number,
  heatThreshold = 38,
  uvThreshold = 8,
  aqiThreshold = 120
): number {
  if (focus === 'calor_uv') {
    const temp = dw.temperature ?? 25;
    const appTemp = dw.apparentTemperature ?? temp;
    const heatMetric = Math.max(appTemp, temp);
    const heatScore = Math.max(0, Math.min(1, (heatMetric - 28) / Math.max(12, heatThreshold - 22)));
    const uvVal = dw.uvIndex ?? 0;
    const uvScore = Math.max(0, Math.min(1, uvVal / Math.max(11, uvThreshold + 2)));
    return Math.max(heatScore, uvScore);
  }
  if (focus === 'aire_humo') {
    if (!dw.airQualityAvailable || dw.usAqi === null) return 0;
    const aqiScore = Math.max(0, Math.min(1, (dw.usAqi - 25) / Math.max(100, aqiThreshold + 40)));
    const vis = dw.visibilityKm ?? 10;
    const visScore = vis <= 4 ? Math.min(1, (4.5 - vis) / 4) : 0;
    return Math.max(aqiScore, visScore);
  }
  if (focus === 'ciclones_tornados') {
    const tornadoScore =
      dw.tornadoPotentialLabel === 'Extremo'
        ? 95
        : dw.tornadoPotentialLabel === 'Elevado'
        ? 72
        : dw.tornadoPotentialLabel === 'Bajo'
        ? 35
        : 0;
    const gustVal = dw.windGusts ?? 0;
    const gustScore = Math.min(100, (gustVal / Math.max(95, windThreshold + 25)) * 85);
    return Math.min(1, Math.max(dw.cycloneRiskScore ?? 0, tornadoScore, gustScore) / 100);
  }
  if (focus === 'electrocucion') {
    return Math.min(1, (dw.electrocutionRiskScore ?? 0) / 100);
  }
  if (focus === 'raudales') {
    const precipVal = dw.precipitation ?? 0;
    const instantRatio = precipVal / Math.max(20, rainThreshold * 1.4);
    const accumRatio = (dw.rain6hAccumulated ?? 0) / 60;
    return Math.min(1, Math.max(instantRatio, accumRatio));
  }
  const precipVal = dw.precipitation ?? 0;
  const precipScore = Math.min(1, precipVal / Math.max(24, rainThreshold * 1.5));
  const stormFloor = (dw.weatherCode ?? 0) >= 96 ? 0.85 : dw.weatherCode === 95 ? 0.58 : 0;
  const drizzleFloor = precipVal >= 0.2 ? 0.24 : 0;
  return Math.max(precipScore, stormFloor, drizzleFloor);
}

export function interpolateFieldAtLatLon(
  lat: number,
  lon: number,
  depts: DepartmentWeather[],
  focus: SatelliteMetricFocus,
  rainThreshold: number,
  windThreshold: number,
  heatThreshold = 38,
  uvThreshold = 8,
  aqiThreshold = 120
) {
  if (depts.length === 0) {
    return {
      u: 0,
      v: 0,
      gusts: 0,
      cloud: 0,
      cloudHigh: 0,
      cloudMid: 0,
      cloudLow: 0,
      stormCloud: 0,
      value: 0,
      fade: 0,
    };
  }

  let wSum = 0;
  let uSum = 0;
  let vSum = 0;
  let gSum = 0;
  let cloudSum = 0;
  let highSum = 0;
  let midSum = 0;
  let lowSum = 0;
  let stormSum = 0;
  let valSum = 0;
  let minDistSq = Infinity;

  for (let i = 0; i < depts.length; i++) {
    const d = depts[i];
    const dLat = lat - d.department.lat;
    const dLon = lon - d.department.lon;
    const distSq = dLat * dLat + dLon * dLon;
    if (distSq < minDistSq) minDistSq = distSq;

    const w = 1 / (distSq + 0.24);
    const rad = (((d.windDirection ?? 0) + 180) * Math.PI) / 180;
    const spd = Math.max(6, d.windSpeed ?? 6);
    const val = getNormalizedMetric(d, focus, rainThreshold, windThreshold, heatThreshold, uvThreshold, aqiThreshold);
    const precipVal = d.precipitation ?? 0;
    const capeVal = d.cape ?? 0;
    const isStorm = (d.weatherCode ?? 0) >= 95 || precipVal >= 10 || capeVal >= 2000 ? 1 : 0;

    wSum += w;
    uSum += Math.sin(rad) * spd * w;
    vSum += Math.cos(rad) * spd * w;
    gSum += (d.windGusts ?? 0) * w;
    cloudSum += (d.cloudCover ?? 0) * w;
    highSum += (d.cloudCoverHigh ?? 0) * w;
    midSum += (d.cloudCoverMid ?? 0) * w;
    lowSum += (d.cloudCoverLow ?? 0) * w;
    stormSum += isStorm * w;
    valSum += val * w;
  }

  const fade = minDistSq <= 1.5 ? 1 : Math.max(0, 1 - (minDistSq - 1.5) / 4.0);

  return {
    u: uSum / wSum,
    v: vSum / wSum,
    gusts: gSum / wSum,
    cloud: cloudSum / wSum,
    cloudHigh: highSum / wSum,
    cloudMid: midSum / wSum,
    cloudLow: lowSum / wSum,
    stormCloud: stormSum / wSum,
    value: valSum / wSum,
    fade,
  };
}

export function colorForRadarValue(v: number): [number, number, number, number] | null {
  if (v < 0.16) return null;
  if (v < 0.44) {
    const t = (v - 0.16) / 0.28;
    return [34, 197, 94, Math.round(58 + t * 72)];
  }
  if (v < 0.7) {
    const t = (v - 0.44) / 0.26;
    const r = Math.round(230 + t * 20);
    const g = Math.round(204 - t * 65);
    const b = Math.round(21 + t * 1);
    return [r, g, b, Math.round(130 + t * 44)];
  }
  const t = Math.min(1, (v - 0.7) / 0.3);
  const r = Math.round(249 - t * 10);
  const g = Math.round(115 - t * 55);
  const b = Math.round(22 + t * 46);
  return [r, g, b, Math.round(174 + t * 42)];
}

export interface DrawFieldParams {
  map: L.Map;
  canvas: HTMLCanvasElement;
  offscreen: HTMLCanvasElement;
  depts: DepartmentWeather[];
  hourOffset: number;
  focus: SatelliteMetricFocus;
  radarOn: boolean;
  satelliteProduct: SatelliteProduct;
  rainThreshold: number;
  windThreshold: number;
  heatThreshold: number;
  uvThreshold: number;
  aqiThreshold: number;
}

export function drawRadarFieldCanvas({
  map,
  canvas,
  offscreen,
  depts,
  hourOffset,
  focus,
  radarOn,
  satelliteProduct,
  rainThreshold,
  windThreshold,
  heatThreshold,
  uvThreshold,
  aqiThreshold,
}: DrawFieldParams): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const container = map.getContainer();
  const w = container.clientWidth;
  const h = container.clientHeight;
  if (w === 0 || h === 0) return;

  const topLeft = map.containerPointToLayerPoint([0, 0]);
  L.DomUtil.setPosition(canvas, topLeft);

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  if ((hourOffset === 0 && focus === 'resumen') || depts.length === 0) return;

  const gridW = 112;
  const gridH = Math.max(66, Math.round((h / w) * gridW));
  offscreen.width = gridW;
  offscreen.height = gridH;
  const offCtx = offscreen.getContext('2d');
  if (!offCtx) return;

  const imgData = offCtx.createImageData(gridW, gridH);
  const data = imgData.data;

  for (let gy = 0; gy < gridH; gy++) {
    const py = ((gy + 0.5) / gridH) * h;
    for (let gx = 0; gx < gridW; gx++) {
      const px = ((gx + 0.5) / gridW) * w;
      const ll = map.containerPointToLatLng([px, py]);
      const f = interpolateFieldAtLatLon(
        ll.lat,
        ll.lng,
        depts,
        focus,
        rainThreshold,
        windThreshold,
        heatThreshold,
        uvThreshold,
        aqiThreshold
      );

      if (f.fade <= 0.02) continue;

      let outR = 0;
      let outG = 0;
      let outB = 0;
      let outA = 0;

      if (hourOffset > 0) {
        const irWeight = Math.min(
          1,
          Math.max(f.cloudHigh * 0.0095, f.cloudMid * 0.0062, f.cloudLow * 0.0034, f.cloud * 0.0048)
        );
        if (irWeight >= 0.08) {
          const coldTopBoost = Math.min(1, f.cloudHigh / 100 + f.stormCloud * 0.65);
          if (satelliteProduct === 'infrared_color' && coldTopBoost >= 0.68) {
            const t = Math.min(1, (coldTopBoost - 0.68) / 0.32);
            if (t < 0.45) {
              outR = Math.round(56 + (t / 0.45) * 199);
              outG = 215;
              outB = Math.round(248 - (t / 0.45) * 200);
            } else {
              const t2 = (t - 0.45) / 0.55;
              outR = 255;
              outG = Math.round(215 - t2 * 165);
              outB = Math.round(48 - t2 * 28);
            }
            outA = Math.min(0.88, 0.56 + t * 0.32) * f.fade;
          } else {
            const lum = Math.round(145 + coldTopBoost * 106);
            outR = lum;
            outG = Math.min(255, lum + 3);
            outB = Math.min(255, lum + 8);
            outA = Math.min(0.84, irWeight * (0.48 + coldTopBoost * 0.36)) * f.fade;
          }
        }
      }

      if ((hourOffset > 0 && radarOn) || focus !== 'resumen') {
        const color = colorForRadarValue(f.value);
        if (color) {
          const fgA = (color[3] / 255) * f.fade * (hourOffset === 0 ? 0.65 : 0.85);
          const combinedA = fgA + outA * (1 - fgA);
          if (combinedA > 0.005) {
            outR = (color[0] * fgA + outR * outA * (1 - fgA)) / combinedA;
            outG = (color[1] * fgA + outG * outA * (1 - fgA)) / combinedA;
            outB = (color[2] * fgA + outB * outA * (1 - fgA)) / combinedA;
            outA = combinedA;
          }
        }
      }

      const idx = (gy * gridW + gx) * 4;
      data[idx] = Math.round(outR);
      data[idx + 1] = Math.round(outG);
      data[idx + 2] = Math.round(outB);
      data[idx + 3] = Math.round(Math.min(1, outA) * 255);
    }
  }

  offCtx.putImageData(imgData, 0, 0);
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(offscreen, 0, 0, w, h);
  ctx.restore();
}
