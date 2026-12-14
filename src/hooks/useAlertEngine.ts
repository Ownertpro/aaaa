import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  evaluateDepartmentHazards,
  projectDepartmentWeatherAtHour,
  type DepartmentWeather,
  type HazardSeverity,
  type HazardType,
  type SimulationScenario,
  type UserAlertPreferences,
} from '../services/weatherService';
import { sirenAudio } from '../services/sirenAudio';
import {
  buildPersonalizedAlertMessage,
  getNotificationPermissionState,
  registerAlertServiceWorker,
  requestPushPermission,
  sendBrowserPushNotification,
  type AlertLogItem,
} from '../services/pushService';

const ALERT_LOG_KEY = 'alertapy_alert_log_v1';
const MAX_LOG_ENTRIES = 50;

function loadCachedAlertLog(): AlertLogItem[] {
  try {
    const raw = localStorage.getItem(ALERT_LOG_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(0, MAX_LOG_ENTRIES) : [];
  } catch {
    return [];
  }
}

export function useAlertEngine(
  rawWeather: DepartmentWeather[],
  customPoint: DepartmentWeather | null,
  selectedDeptId: string,
  forecastHourOffset: number,
  simulation: SimulationScenario | null,
  simulatedDepartments: DepartmentWeather[],
  prefs: UserAlertPreferences,
  updatePrefs: (next: UserAlertPreferences) => void
) {
  const [sirenPlaying, setSirenPlaying] = useState<boolean>(false);
  const [sirenBlocked, setSirenBlocked] = useState<boolean>(false);
  const [pushPermission, setPushPermission] = useState<NotificationPermission | 'unsupported'>(() =>
    getNotificationPermissionState()
  );
  const [alertLog, setAlertLog] = useState<AlertLogItem[]>(loadCachedAlertLog);
  const [toastNotice, setToastNotice] = useState<{ title: string; body: string } | null>(null);

  const lastDispatchedKeysRef = useRef<Record<string, number>>({});
  const lastManualSirenAtRef = useRef<number>(0);

  useEffect(() => {
    registerAlertServiceWorker();
    const unsubPlay = sirenAudio.subscribe(setSirenPlaying);
    const unsubBlock = sirenAudio.subscribeBlocked(setSirenBlocked);
    return () => {
      unsubPlay();
      unsubBlock();
    };
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(ALERT_LOG_KEY, JSON.stringify(alertLog.slice(0, MAX_LOG_ENTRIES)));
    } catch {
      // Ignore storage quota errors
    }
  }, [alertLog]);

  const evaluatedLiveWeather = useMemo(() => {
    if (rawWeather.length === 0) return [];
    return rawWeather.map((dw) => evaluateDepartmentHazards(dw, prefs));
  }, [rawWeather, prefs]);

  const liveOrSimDepartments = simulation ? simulatedDepartments : evaluatedLiveWeather;

  const departments = useMemo(() => {
    if (forecastHourOffset <= 0) return liveOrSimDepartments;
    return liveOrSimDepartments.map((dw) =>
      projectDepartmentWeatherAtHour(dw, forecastHourOffset, prefs)
    );
  }, [liveOrSimDepartments, forecastHourOffset, prefs]);

  const projectedCustomPoint = useMemo(() => {
    if (!customPoint) return null;
    if (forecastHourOffset <= 0) return evaluateDepartmentHazards(customPoint, prefs);
    return projectDepartmentWeatherAtHour(customPoint, forecastHourOffset, prefs);
  }, [customPoint, forecastHourOffset, prefs]);

  useEffect(() => {
    if (liveOrSimDepartments.length === 0) return;

    const now = Date.now();
    const cooldownMs = simulation ? 3000 : 10 * 60 * 1000;

    liveOrSimDepartments.forEach((deptWeather) => {
      const msg = buildPersonalizedAlertMessage(deptWeather, prefs);
      if (!msg) return;

      const key = `${deptWeather.department.id}_${deptWeather.overallSeverity}_${simulation ?? 'live'}`;
      const prevTime = lastDispatchedKeysRef.current[key] ?? 0;
      if (now - prevTime < cooldownMs) return;

      lastDispatchedKeysRef.current[key] = now;
      const timeLabel = new Date().toLocaleTimeString('es-PY', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        timeZone: 'America/Asuncion',
      });

      sendBrowserPushNotification(msg.title, msg.body, `alertapy-${deptWeather.department.id}`).then(
        (sent) => {
          setAlertLog((prev) =>
            [
              {
                id: `${key}-${now}`,
                timestamp: timeLabel,
                departmentId: deptWeather.department.id,
                departmentName: deptWeather.department.name,
                severity: deptWeather.overallSeverity,
                title: msg.title,
                body: msg.body,
                hazards: msg.matchedHazards,
                pushDispatched: sent,
                sirenTriggered: msg.shouldSiren,
              },
              ...prev,
            ].slice(0, MAX_LOG_ENTRIES)
          );
        }
      );

      setToastNotice({ title: msg.title, body: msg.body });

      if (msg.shouldSiren && Date.now() - lastManualSirenAtRef.current > 1500) {
        sirenAudio.start(prefs.sirenTone, prefs.sirenVolume, 20000);
      }
    });
  }, [liveOrSimDepartments, prefs, simulation]);

  const handleRequestPush = useCallback(async () => {
    await sirenAudio.unlockAudio();
    const res = await requestPushPermission();
    setPushPermission(res);
    if (res === 'granted') {
      updatePrefs({ ...prefs, pushEnabled: true });
      await sendBrowserPushNotification(
        'AlertaPy · Avisos en Pantalla Activados',
        'Recibirás avisos en pantalla con la app abierta para tormentas, raudales, ráfagas fuertes y riesgos estimados de tornado y electrocución.',
        'alertapy-welcome'
      );
      setToastNotice({
        title: 'Avisos en Pantalla Activados',
        body: 'Tu dispositivo recibirá avisos mientras la aplicación esté abierta para los departamentos seleccionados.',
      });
    }
  }, [prefs, updatePrefs]);

  const handleSendTestPush = useCallback(async () => {
    await sirenAudio.unlockAudio();
    const target =
      departments.find((d) => d.department.id === selectedDeptId) ?? departments[0];
    const deptName = target ? target.department.name : 'Asunción';
    const title = `[PRUEBA] AlertaPy · ${deptName}`;
    const body =
      'Ráfagas de 82 km/h y riesgo estimado alto de electrocución por cables caídos en raudales. Aléjese de postes y agua acumulada (ANDE 160).';
    const sent = await sendBrowserPushNotification(title, body, 'alertapy-test');
    setToastNotice({
      title: sent ? 'Aviso enviado al sistema' : 'Aviso en pantalla (sin permiso del navegador)',
      body,
    });
    setAlertLog((prev) =>
      [
        {
          id: `test-${Date.now()}`,
          timestamp: new Date().toLocaleTimeString('es-PY', {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            timeZone: 'America/Asuncion',
          }),
          departmentId: target?.department.id ?? 'asuncion',
          departmentName: deptName,
          severity: 'peligro' as HazardSeverity,
          title,
          body,
          hazards: ['Prueba de Aviso en Pantalla'],
          pushDispatched: sent,
          sirenTriggered: false,
        },
        ...prev,
      ].slice(0, MAX_LOG_ENTRIES)
    );
  }, [departments, selectedDeptId]);

  const handleDispatchAlarm = useCallback(
    async (params: {
      targetId: string;
      targetName: string;
      hazardType: HazardType | 'general';
      severity: HazardSeverity;
      title: string;
      body: string;
      soundSiren: boolean;
    }): Promise<boolean> => {
      await sirenAudio.unlockAudio();
      let sent = false;
      if (pushPermission === 'granted') {
        sent = await sendBrowserPushNotification(
          params.title,
          params.body,
          `alarm-dispatch-${Date.now()}`
        );
      }

      if (params.soundSiren && prefs.sirenEnabled) {
        lastManualSirenAtRef.current = Date.now();
        sirenAudio.start(prefs.sirenTone, prefs.sirenVolume, 25000);
      }

      const logItem: AlertLogItem = {
        id: `dispatch-${Date.now()}`,
        timestamp: new Date().toLocaleTimeString('es-PY', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
          timeZone: 'America/Asuncion',
        }),
        departmentId: params.targetId,
        departmentName: params.targetName,
        severity: params.severity,
        title: params.title,
        body: params.body,
        hazards: [params.hazardType],
        pushDispatched: sent,
        sirenTriggered: params.soundSiren,
      };

      setAlertLog((prev) => [logItem, ...prev].slice(0, MAX_LOG_ENTRIES));
      setToastNotice({
        title: `Alarma Probada: ${params.title}`,
        body: `Registrada en este dispositivo para ${params.targetName} con severidad ${params.severity.toUpperCase()}${params.soundSiren ? ' y sirena activa' : ''}.`,
      });
      return true;
    },
    [prefs.sirenEnabled, prefs.sirenTone, prefs.sirenVolume, pushPermission]
  );

  const handleToggleSiren = useCallback(async () => {
    if (sirenPlaying) {
      sirenAudio.stop();
    } else {
      await sirenAudio.unlockAudio();
      sirenAudio.start(prefs.sirenTone, prefs.sirenVolume, 20000);
    }
  }, [sirenPlaying, prefs.sirenTone, prefs.sirenVolume]);

  const resetSimCooldowns = useCallback((scenario: SimulationScenario) => {
    Object.keys(lastDispatchedKeysRef.current).forEach((k) => {
      if (k.includes(scenario)) delete lastDispatchedKeysRef.current[k];
    });
  }, []);

  return {
    evaluatedLiveWeather,
    liveOrSimDepartments,
    departments,
    projectedCustomPoint,
    sirenPlaying,
    sirenBlocked,
    pushPermission,
    alertLog,
    toastNotice,
    setToastNotice,
    clearAlertLog: () => setAlertLog([]),
    handleRequestPush,
    handleSendTestPush,
    handleDispatchAlarm,
    handleToggleSiren,
    resetSimCooldowns,
  };
}
