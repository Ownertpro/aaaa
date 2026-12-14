import { useCallback, useEffect, useRef, type MutableRefObject } from 'react';
import L from 'leaflet';
import type { DepartmentWeather, RainViewerData } from '../../services/weatherService';
import {
  NEIGHBOR_LABELS,
  PARAGUAY_BORDER,
  REGIONAL_BORDERS,
  RIO_PARANA,
  RIO_PARAGUAY,
} from '../../data/paraguayGeo';
import { buildPopupHtml } from './radarMarkers';
import {
  TRANSPARENT_TILE,
  type SatelliteProduct,
  type TimelineMode,
} from './radarTypes';

interface UseRadarLeafletParams {
  mapContainerRef: MutableRefObject<HTMLDivElement | null>;
  satelliteProduct: SatelliteProduct;
  satCacheBucket: number;
  forecastHourOffset: number;
  timelineMode: TimelineMode;
  showRadarOverlay: boolean;
  radarData: RainViewerData | null;
  frameIndex: number;
  customPoint: DepartmentWeather | null;
  onInspectPointRef: MutableRefObject<(lat: number, lon: number) => void>;
  forecastHourOffsetRef: MutableRefObject<number>;
}

export function useRadarLeaflet({
  mapContainerRef,
  satelliteProduct,
  satCacheBucket,
  forecastHourOffset,
  timelineMode,
  showRadarOverlay,
  radarData,
  frameIndex,
  customPoint,
  onInspectPointRef,
  forecastHourOffsetRef,
}: UseRadarLeafletParams) {
  const fieldCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const windCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const baseLayersRef = useRef<L.LayerGroup | null>(null);
  const satelliteLayerRef = useRef<L.LayerGroup | null>(null);
  const bordersLayerRef = useRef<L.LayerGroup | null>(null);
  const radarLayerRef = useRef<L.TileLayer | null>(null);
  const markersLayerRef = useRef<L.LayerGroup | null>(null);
  const customMarkerRef = useRef<L.CircleMarker | null>(null);
  const userMarkerRef = useRef<L.CircleMarker | null>(null);
  const popupRef = useRef<L.Popup | null>(null);
  const lastCustomPointIdRef = useRef<string | null>(null);

  const openSafePopup = useCallback(
    (dw: DepartmentWeather, hourOffset: number, shouldPan = true) => {
      const map = mapRef.current;
      const popup = popupRef.current;
      if (!map || !popup || !map.getContainer()) return;
      popup.options.autoPan = shouldPan;
      popup
        .setLatLng([dw.department.lat, dw.department.lon])
        .setContent(buildPopupHtml(dw, hourOffset))
        .openOn(map);
    },
    []
  );

  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return;
    const map = L.map(mapContainerRef.current, {
      center: [-23.5, -57.7],
      zoom: 6,
      minZoom: 5,
      maxZoom: 14,
      zoomControl: false,
      attributionControl: false,
      preferCanvas: true,
    });
    L.control.zoom({ position: 'bottomright' }).addTo(map);

    const createPane = (name: string, z: string) => {
      const p = map.createPane(name);
      p.style.zIndex = z;
      p.style.pointerEvents = 'none';
      return p;
    };
    createPane('satIrPane', '250');
    const forecastPane = createPane('forecastIrPane', '260');
    createPane('radarPane', '300');
    const windPane = createPane('windPane', '320');
    createPane('refPane', '350');
    createPane('bordersPane', '360');

    const attachCanvas = (pane: HTMLElement) => {
      const c = document.createElement('canvas');
      c.style.cssText = 'position:absolute;top:0;left:0;pointer-events:none;';
      pane.appendChild(c);
      return c;
    };
    fieldCanvasRef.current = attachCanvas(forecastPane);
    windCanvasRef.current = attachCanvas(windPane);

    baseLayersRef.current = L.layerGroup().addTo(map);
    satelliteLayerRef.current = L.layerGroup().addTo(map);
    const bordersGroup = L.layerGroup().addTo(map);
    bordersLayerRef.current = bordersGroup;

    REGIONAL_BORDERS.forEach((line) => {
      L.polyline(line, { pane: 'bordersPane', color: '#020617', weight: 2.6, opacity: 0.55, interactive: false }).addTo(bordersGroup);
      L.polyline(line, { pane: 'bordersPane', color: '#94A3B8', weight: 1.2, dashArray: '5 4', opacity: 0.72, interactive: false }).addTo(bordersGroup);
    });
    L.polyline(RIO_PARAGUAY, { pane: 'bordersPane', color: '#38BDF8', weight: 1.2, opacity: 0.45, interactive: false }).addTo(bordersGroup);
    L.polyline(RIO_PARANA, { pane: 'bordersPane', color: '#38BDF8', weight: 1.2, opacity: 0.45, interactive: false }).addTo(bordersGroup);
    L.polygon(PARAGUAY_BORDER, { pane: 'bordersPane', color: '#020617', weight: 3.6, opacity: 0.65, fill: false, interactive: false }).addTo(bordersGroup);
    L.polygon(PARAGUAY_BORDER, { pane: 'bordersPane', color: '#E2E8F0', weight: 1.75, opacity: 0.88, fill: false, interactive: false }).addTo(bordersGroup);

    NEIGHBOR_LABELS.forEach((n) => {
      L.marker(n.pos, {
        pane: 'bordersPane',
        interactive: false,
        icon: L.divIcon({
          className: 'bg-transparent border-0',
          iconSize: [110, 18],
          iconAnchor: [55, 9],
          html: `<div style="font-family:'Plus Jakarta Sans',sans-serif;font-size:10px;font-weight:700;letter-spacing:0.2em;color:rgba(226,232,240,0.68);text-shadow:0 1px 4px rgba(2,6,23,0.95);text-align:center;pointer-events:none;">${n.name}</div>`,
        }),
      }).addTo(bordersGroup);
    });

    markersLayerRef.current = L.layerGroup().addTo(map);
    popupRef.current = L.popup({ maxWidth: 280, autoPanPaddingTopLeft: [16, 16], autoPanPaddingBottomRight: [16, 48] });
    mapRef.current = map;
    map.on('click', (e: L.LeafletMouseEvent) => onInspectPointRef.current(e.latlng.lat, e.latlng.lng));

    const observer = new ResizeObserver(() => map.invalidateSize({ animate: false }));
    observer.observe(mapContainerRef.current);

    return () => {
      observer.disconnect();
      map.closePopup();
      map.remove();
      mapRef.current = null;
      baseLayersRef.current = null;
      satelliteLayerRef.current = null;
      bordersLayerRef.current = null;
      radarLayerRef.current = null;
      markersLayerRef.current = null;
      popupRef.current = null;
      fieldCanvasRef.current = null;
      windCanvasRef.current = null;
    };
  }, [mapContainerRef, onInspectPointRef]);

  useEffect(() => {
    const map = mapRef.current;
    const baseGroup = baseLayersRef.current;
    const satGroup = satelliteLayerRef.current;
    if (!map || !baseGroup || !satGroup) return;
    baseGroup.clearLayers();
    satGroup.clearLayers();

    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}', {
      maxZoom: 16,
      zIndex: 1,
      errorTileUrl: TRANSPARENT_TILE,
    }).addTo(baseGroup);

    const satPane = map.getPane('satIrPane');
    if (satPane) satPane.style.mixBlendMode = satelliteProduct === 'geocolor' ? 'normal' : 'screen';

    if (forecastHourOffset === 0) {
      const satUrl =
        satelliteProduct === 'infrared'
          ? `https://realearth.ssec.wisc.edu/tiles/G19-ABI-FD-BAND13/{z}/{x}/{y}.png?v=${satCacheBucket}`
          : satelliteProduct === 'infrared_color'
          ? `https://realearth.ssec.wisc.edu/tiles/G19-ABI-FD-BAND13-GRAD/{z}/{x}/{y}.png?v=${satCacheBucket}`
          : `https://realearth.ssec.wisc.edu/tiles/G19-ABI-FD-geo-color/{z}/{x}/{y}.png?v=${satCacheBucket}`;

      const satLayer = L.tileLayer(satUrl, {
        pane: 'satIrPane',
        maxNativeZoom: 7,
        maxZoom: 14,
        opacity: satelliteProduct === 'geocolor' ? 0.9 : 1,
        errorTileUrl: TRANSPARENT_TILE,
      }).addTo(satGroup);

      const container = satLayer.getContainer();
      if (container) {
        container.style.filter =
          satelliteProduct === 'infrared'
            ? 'brightness(1.22) contrast(2.65)'
            : satelliteProduct === 'infrared_color'
            ? 'brightness(0.78) contrast(2.25)'
            : 'none';
      }
    }

    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}', {
      pane: 'refPane',
      maxZoom: 16,
      opacity: 0.96,
      errorTileUrl: TRANSPARENT_TILE,
    }).addTo(satGroup);
  }, [satelliteProduct, forecastHourOffset, satCacheBucket]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (radarLayerRef.current) {
      map.removeLayer(radarLayerRef.current);
      radarLayerRef.current = null;
    }
    if (timelineMode === 'en_vivo' && forecastHourOffset === 0 && showRadarOverlay && radarData && radarData.frames.length > 0) {
      const frame = radarData.frames[frameIndex] ?? radarData.frames[radarData.frames.length - 1];
      if (frame) {
        radarLayerRef.current = L.tileLayer(`${radarData.host}${frame.path}/256/{z}/{x}/{y}/6/1_1.png`, {
          pane: 'radarPane',
          opacity: 0.68,
          maxNativeZoom: 7,
          maxZoom: 14,
          errorTileUrl: TRANSPARENT_TILE,
        }).addTo(map);
      }
    }
  }, [radarData, frameIndex, showRadarOverlay, timelineMode, forecastHourOffset]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (customMarkerRef.current) {
      map.removeLayer(customMarkerRef.current);
      customMarkerRef.current = null;
    }
    if (customPoint) {
      const marker = L.circleMarker([customPoint.department.lat, customPoint.department.lon], {
        radius: 8,
        color: '#FFFFFF',
        weight: 2.5,
        fillColor: '#06B6D4',
        fillOpacity: 1,
      }).addTo(map);
      marker.on('click', (e) => {
        L.DomEvent.stopPropagation(e);
        openSafePopup(customPoint, forecastHourOffsetRef.current, true);
      });
      customMarkerRef.current = marker;
      const isNewPoint = lastCustomPointIdRef.current !== customPoint.department.id;
      lastCustomPointIdRef.current = customPoint.department.id;
      if (isNewPoint || popupRef.current?.isOpen()) openSafePopup(customPoint, forecastHourOffset, isNewPoint);
    } else if (lastCustomPointIdRef.current !== null) {
      lastCustomPointIdRef.current = null;
      if (popupRef.current?.isOpen()) map.closePopup(popupRef.current);
    }
  }, [customPoint, forecastHourOffset, openSafePopup, forecastHourOffsetRef]);

  return {
    mapRef,
    fieldCanvasRef,
    windCanvasRef,
    markersLayerRef,
    userMarkerRef,
    openSafePopup,
  };
}
