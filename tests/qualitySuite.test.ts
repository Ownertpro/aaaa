import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PARAGUAY_DEPARTMENTS } from '../src/data/paraguayRegions';
import { sanitizePreferences } from '../src/hooks/usePreferences';
import { evaluateDepartmentHazards, type RawDepartmentWeather } from '../src/services/hazardEvaluator';
import { DEFAULT_PREFERENCES } from '../src/services/weatherUtils';
import { buildPersonalizedAlertMessage } from '../src/services/pushService';
import {
  ALERT_COOLDOWN_STORAGE_KEY,
  evaluateAlertDispatch,
  loadPersistedAlertTracks,
  savePersistedAlertTracks,
  type StorageLike,
} from '../src/services/alertDispatchState';
import { validateOpenMeteoResponse } from '../src/services/openMeteoValidator';

const ASUNCION = PARAGUAY_DEPARTMENTS[0];

function makeRawWeather(overrides: Partial<RawDepartmentWeather> = {}): RawDepartmentWeather {
  return {
    department: ASUNCION,
    timestamp: '2026-12-14T15:00',
    modelRunTime: 'Observación: 15:00 PYST',
    temperature: 28,
    apparentTemperature: 29,
    relativeHumidity: 62,
    dewPoint: 19,
    precipitation: 0,
    rain: 0,
    weatherCode: 1,
    weatherLabel: 'Mayormente despejado',
    cloudCover: 20,
    cloudCoverLow: 10,
    cloudCoverMid: 10,
    cloudCoverHigh: 0,
    surfacePressure: 1012,
    pressureMsl: 1012,
    pressureTrend3h: 0,
    windSpeed: 14,
    windGusts: 22,
    windDirection: 180,
    cape: 200,
    uvIndex: 3,
    visibilityKm: 10,
    usAqi: 28,
    pm25: 6,
    pm10: 12,
    airQualityAvailable: true,
    rain6hAccumulated: 0,
    hourly: [],
    daily: [],
    ...overrides,
  };
}

function createMemoryStorage(): StorageLike & { store: Record<string, string> } {
  const store: Record<string, string> = {};
  return {
    store,
    getItem: (key) => (key in store ? store[key] : null),
    setItem: (key, value) => {
      store[key] = value;
    },
  };
}

describe('sanitizePreferences (preferencias fuera de rango y migración)', () => {
  it('acota valores fuera de rango, reemplaza NaN/Infinity y migra alertWind', () => {
    const clean = sanitizePreferences({
      monitoredDepartmentIds: ['asuncion', 'departamento_inexistente', 'asuncion', 'central'],
      windGustThresholdKmh: 999,
      rainThresholdMmh: -10,
      heatThresholdC: Number.NaN,
      uvThreshold: Number.POSITIVE_INFINITY,
      aqiThreshold: 15,
      sirenVolume: 5,
      sirenTone: 'tono_desconocido' as never,
      // Omitimos alertWind para validar migración desde v1/v2 antiguo
    });

    assert.deepEqual(clean.monitoredDepartmentIds, ['asuncion', 'central']);
    assert.equal(clean.windGustThresholdKmh, 120);
    assert.equal(clean.rainThresholdMmh, 5);
    assert.equal(clean.heatThresholdC, DEFAULT_PREFERENCES.heatThresholdC);
    assert.equal(clean.uvThreshold, DEFAULT_PREFERENCES.uvThreshold);
    assert.equal(clean.aqiThreshold, 60);
    assert.equal(clean.sirenVolume, 1);
    assert.equal(clean.sirenTone, DEFAULT_PREFERENCES.sirenTone);
    assert.equal(clean.alertWind, true);
  });
});

describe('evaluateAlertDispatch (escalado, antioscilación y cooldown persistido)', () => {
  const COOLDOWN_MS = 10 * 60 * 1000;

  it('dispara solo al aparecer peligro nuevo o subir gravedad y suprime oscilación dentro del cooldown', () => {
    const t0 = 1_000_000;

    // 1. Primer evento en precaución -> dispara
    const step1 = evaluateAlertDispatch({
      severity: 'precaucion',
      hazardTypes: ['rafagas'],
      prevTrack: undefined,
      now: t0,
      cooldownMs: COOLDOWN_MS,
    });
    assert.equal(step1.shouldDispatch, true);
    assert.ok(step1.nextTrack);

    // 2. Se mantiene en precaución con el mismo peligro -> suprime
    const step2 = evaluateAlertDispatch({
      severity: 'precaucion',
      hazardTypes: ['rafagas'],
      prevTrack: step1.nextTrack ?? undefined,
      now: t0 + 60_000,
      cooldownMs: COOLDOWN_MS,
    });
    assert.equal(step2.shouldDispatch, false);

    // 3. Escala a peligro -> dispara
    const step3 = evaluateAlertDispatch({
      severity: 'peligro',
      hazardTypes: ['rafagas'],
      prevTrack: step2.nextTrack ?? undefined,
      now: t0 + 120_000,
      cooldownMs: COOLDOWN_MS,
    });
    assert.equal(step3.shouldDispatch, true);

    // 4. Baja temporalmente a normal (oscilación) -> no dispara pero mantiene peakSeverityInWindow=peligro
    const step4 = evaluateAlertDispatch({
      severity: 'normal',
      hazardTypes: [],
      prevTrack: step3.nextTrack ?? undefined,
      now: t0 + 180_000,
      cooldownMs: COOLDOWN_MS,
    });
    assert.equal(step4.shouldDispatch, false);
    assert.equal(step4.nextTrack?.peakSeverityInWindow, 'peligro');

    // 5. Vuelve a subir de normal a peligro dentro del cooldown -> suprime porque no superó el pico (peligro)
    const step5 = evaluateAlertDispatch({
      severity: 'peligro',
      hazardTypes: ['rafagas'],
      prevTrack: step4.nextTrack ?? undefined,
      now: t0 + 240_000,
      cooldownMs: COOLDOWN_MS,
    });
    assert.equal(step5.shouldDispatch, false);

    // 6. Escala por encima del pico a extremo -> sí dispara
    const step6 = evaluateAlertDispatch({
      severity: 'extremo',
      hazardTypes: ['rafagas'],
      prevTrack: step5.nextTrack ?? undefined,
      now: t0 + 300_000,
      cooldownMs: COOLDOWN_MS,
    });
    assert.equal(step6.shouldDispatch, true);

    // 7. Aparece un peligro nuevo en el mismo nivel -> sí dispara
    const step7 = evaluateAlertDispatch({
      severity: 'extremo',
      hazardTypes: ['rafagas', 'electrocucion'],
      prevTrack: step6.nextTrack ?? undefined,
      now: t0 + 360_000,
      cooldownMs: COOLDOWN_MS,
    });
    assert.equal(step7.shouldDispatch, true);
  });

  it('conserva los tiempos de espera entre recargas al persistir en storage', () => {
    const storage = createMemoryStorage();
    const t0 = 5_000_000;

    const first = evaluateAlertDispatch({
      severity: 'peligro',
      hazardTypes: ['inundacion'],
      prevTrack: undefined,
      now: t0,
      cooldownMs: COOLDOWN_MS,
    });
    assert.equal(first.shouldDispatch, true);
    assert.ok(first.nextTrack);

    savePersistedAlertTracks({ asuncion: first.nextTrack }, storage);
    assert.ok(storage.store[ALERT_COOLDOWN_STORAGE_KEY]);

    // Simula recarga de página leyendo desde storage
    const reloadedTracks = loadPersistedAlertTracks(storage);
    const afterReload = evaluateAlertDispatch({
      severity: 'peligro',
      hazardTypes: ['inundacion'],
      prevTrack: reloadedTracks.asuncion,
      now: t0 + 120_000,
      cooldownMs: COOLDOWN_MS,
    });
    assert.equal(afterReload.shouldDispatch, false);

    // Si tras recarga sube a extremo, debe disparar inmediatamente
    const escalatedAfterReload = evaluateAlertDispatch({
      severity: 'extremo',
      hazardTypes: ['inundacion'],
      prevTrack: afterReload.nextTrack ?? undefined,
      now: t0 + 180_000,
      cooldownMs: COOLDOWN_MS,
    });
    assert.equal(escalatedAfterReload.shouldDispatch, true);
  });
});

describe('validateOpenMeteoResponse (validación de respuesta incompleta)', () => {
  it('rechaza payloads con cantidad de puntos incorrecta o campos obligatorios faltantes', () => {
    assert.throws(() => validateOpenMeteoResponse(null, 1), /inválida/i);
    assert.throws(() => validateOpenMeteoResponse({ error: true, reason: 'rate limit' }, 1), /rate limit/i);
    assert.throws(
      () =>
        validateOpenMeteoResponse(
          [
            {
              current: { time: '2026-12-14T15:00', temperature_2m: 30 },
              hourly: { time: ['2026-12-14T15:00'] },
              daily: { time: ['2026-12-14'] },
            },
          ],
          19
        ),
      /incompleta/i
    );
    assert.throws(
      () =>
        validateOpenMeteoResponse(
          {
            current: { time: '2026-12-14T15:00' },
            hourly: { time: ['2026-12-14T15:00'] },
            daily: { time: ['2026-12-14'] },
          },
          1
        ),
      /insuficientes/i
    );
    assert.throws(
      () =>
        validateOpenMeteoResponse(
          {
            current: { time: '2026-12-14T15:00', temperature_2m: 30 },
            hourly: { time: [] },
            daily: { time: ['2026-12-14'] },
          },
          1
        ),
      /horaria/i
    );
  });

  it('acepta respuesta completa con los puntos esperados', () => {
    const valid = validateOpenMeteoResponse(
      [
        {
          current: { time: '2026-12-14T15:00', temperature_2m: 31 },
          hourly: { time: ['2026-12-14T15:00'] },
          daily: { time: ['2026-12-14'] },
        },
      ],
      1
    );
    assert.equal(valid.length, 1);
  });
});

describe('aviso de calor solo con temperatura y preferencia alertWind', () => {
  it('emite aviso y activa sirena cuando temperature >= 41 incluso si apparentTemperature es null', () => {
    const evaluated = evaluateDepartmentHazards(
      makeRawWeather({
        temperature: 41.5,
        apparentTemperature: null,
      }),
      DEFAULT_PREFERENCES
    );
    assert.equal(evaluated.overallSeverity, 'extremo');
    assert.equal(evaluated.hazards.some((h) => h.type === 'calor_extremo'), true);

    const msg = buildPersonalizedAlertMessage(evaluated, {
      ...DEFAULT_PREFERENCES,
      monitoredDepartmentIds: [ASUNCION.id],
      sirenEnabled: true,
      autoSirenOnExtreme: true,
    });
    assert.ok(msg);
    if (!msg) throw new Error('Expected heat alert message');
    assert.ok(msg.body.includes('41.5°C'));
    assert.equal(msg.matchedHazardTypes.includes('calor_extremo'), true);
    assert.equal(msg.shouldSiren, true);
  });

  it('respeta alertWind=false y no genera aviso de ráfagas aunque superen el umbral', () => {
    const evaluated = evaluateDepartmentHazards(
      makeRawWeather({
        windGusts: 85,
      }),
      DEFAULT_PREFERENCES
    );
    const msg = buildPersonalizedAlertMessage(evaluated, {
      ...DEFAULT_PREFERENCES,
      monitoredDepartmentIds: [ASUNCION.id],
      alertWind: false,
    });
    assert.equal(msg, null);
  });
});
