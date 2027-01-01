'use client';

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Circle,
  MapContainer,
  Marker,
  Polyline,
  Popup,
  TileLayer,
  Tooltip,
  useMap,
  useMapEvents,
} from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import {
  CompassIcon,
  LocateIcon,
  MapPinIcon,
  MaximizeIcon,
  MinimizeIcon,
  MoveIcon,
  PlusIcon,
  QrCodeIcon,
  SaveIcon,
  WifiOffIcon,
  XIcon,
} from '@/components/Icons';
import { formatDistance } from '@/lib/distance';
import { plural } from '@/lib/format';
import {
  getBeaconZoneStatus,
  SAN_SICARIO_CENTER,
  SAN_SICARIO_RADIUS_METERS,
} from '@/lib/san-sicario';
import type { AdminBeacon } from '@/lib/types';

export type AdminMapMode =
  | { type: 'view' }
  | { type: 'new' }
  | { type: 'move'; beaconId: string };

interface AdminBeaconsMapProps {
  beacons: AdminBeacon[];
  gpsEdits: Record<string, { lat: string; lng: string }>;
  dirtyGpsIds: Record<string, boolean>;
  selectedBeaconId: string | null;
  focusRequest: { beaconId: string; seq: number } | null;
  mapMode: AdminMapMode;
  newBeaconDraft: { name: string; lat: number | null; lng: number | null };
  savingBeaconId?: string | null;
  onMapModeChange: (mode: AdminMapMode) => void;
  onSelectBeacon: (beaconId: string) => void;
  onPickNewCoords: (lat: number, lng: number) => void;
  onPickMoveCoords: (beaconId: string, lat: number, lng: number) => void;
  onSaveBeaconGps: (beaconId: string) => Promise<void>;
  onCancelBeaconEdit: (beaconId: string) => void;
  onOpenQr: (beacon: AdminBeacon) => void;
}

const DEFAULT_CENTER: [number, number] = [SAN_SICARIO_CENTER.lat, SAN_SICARIO_CENTER.lng];

function parseCoord(raw: string | undefined): number | null {
  if (!raw || raw.trim() === '') return null;
  const val = Number(raw);
  return Number.isFinite(val) && Math.abs(val) <= 180 ? val : null;
}

function getEffectiveCoords(
  beacon: AdminBeacon,
  edit: { lat: string; lng: string } | undefined,
  isDirty: boolean
): { lat: number; lng: number } | null {
  if (isDirty && edit) {
    const lat = parseCoord(edit.lat);
    const lng = parseCoord(edit.lng);
    if (lat !== null && lng !== null && Math.abs(lat) <= 90) {
      return { lat, lng };
    }
  }
  if (
    beacon.latitude != null &&
    beacon.longitude != null &&
    Number.isFinite(beacon.latitude) &&
    Number.isFinite(beacon.longitude)
  ) {
    return { lat: beacon.latitude, lng: beacon.longitude };
  }
  return null;
}

const numberedIconCache = new Map<string, L.DivIcon>();

function buildNumberedIcon(
  orderNum: number,
  variant: 'ok' | 'out' | 'dirty' | 'selected' | 'move' | 'start' | 'arrival'
): L.DivIcon {
  const cacheKey = variant === 'arrival' ? 'arrival' : `${orderNum}:${variant}`;
  const cached = numberedIconCache.get(cacheKey);
  if (cached) return cached;

  let icon: L.DivIcon;
  if (variant === 'arrival') {
    icon = new L.DivIcon({
      className: 'admin-beacon-arrival-marker',
      html: `<div style="width:34px;height:34px;border-radius:9999px;background:#7c3aed;border:3px solid #fde047;color:#ffffff;font-weight:900;font-size:13px;display:flex;align-items:center;justify-content:center;box-shadow:0 0 0 2px #0f172a,0 4px 14px rgba(124,58,237,0.65);cursor:pointer;">FIN</div>`,
      iconSize: [34, 34],
      iconAnchor: [17, 17],
      popupAnchor: [0, -17],
    });
  } else {
    const palette = {
      ok: { bg: '#059669', ring: '#ffffff', shadow: 'rgba(5,150,105,0.45)', size: 28 },
      start: { bg: '#0284c7', ring: '#fde047', shadow: 'rgba(2,132,199,0.6)', size: 32 },
      out: { bg: '#ea580c', ring: '#ffffff', shadow: 'rgba(234,88,12,0.55)', size: 28 },
      dirty: { bg: '#d97706', ring: '#fef08a', shadow: 'rgba(217,119,6,0.6)', size: 30 },
      selected: { bg: '#2563eb', ring: '#ffffff', shadow: 'rgba(37,99,235,0.65)', size: 34 },
      move: { bg: '#FF3B00', ring: '#ffffff', shadow: 'rgba(255,59,0,0.75)', size: 36 },
    }[variant];

    const half = Math.round(palette.size / 2);
    const pulse =
      variant === 'move'
        ? 'box-shadow:0 0 0 4px rgba(255,59,0,0.35),0 6px 16px rgba(14,14,14,0.5);'
        : `box-shadow:0 0 0 2px #0f172a,0 4px 12px ${palette.shadow};`;

    const label = variant === 'start' ? `★${orderNum}` : String(orderNum);

    icon = new L.DivIcon({
      className: 'admin-beacon-marker',
      html: `<div style="width:${palette.size}px;height:${palette.size}px;border-radius:9999px;background:${palette.bg};border:2.5px solid ${palette.ring};color:#ffffff;font-weight:800;font-size:${variant === 'start' ? 10 : variant === 'selected' || variant === 'move' ? 13 : 11}px;display:flex;align-items:center;justify-content:center;${pulse}cursor:${variant === 'move' ? 'grab' : 'pointer'};">${label}</div>`,
      iconSize: [palette.size, palette.size],
      iconAnchor: [half, half],
      popupAnchor: [0, -half],
    });
  }

  numberedIconCache.set(cacheKey, icon);
  return icon;
}

function buildDraftIcon(): L.DivIcon {
  return new L.DivIcon({
    className: 'admin-beacon-draft-marker',
    html: `<div style="width:32px;height:32px;border-radius:9999px;background:#0891b2;border:3px dashed #ffffff;color:#ffffff;font-weight:900;font-size:18px;line-height:1;display:flex;align-items:center;justify-content:center;box-shadow:0 0 0 2px #0f172a,0 6px 16px rgba(8,145,178,0.6);">+</div>`,
    iconSize: [32, 32],
    iconAnchor: [16, 16],
    popupAnchor: [0, -16],
  });
}

const playerIcon = new L.DivIcon({
  className: 'admin-user-marker',
  html: `<div style="background:#1d4ed8;width:14px;height:14px;border-radius:50%;border:3px solid #ffffff;box-shadow:0 0 0 2px #0f172a,0 2px 10px rgba(29,78,216,0.6);"></div>`,
  iconSize: [14, 14],
  iconAnchor: [7, 7],
});

interface PlacedBeacon {
  beacon: AdminBeacon;
  index: number;
  lat: number;
  lng: number;
  isDirty: boolean;
  hasSavedCoords: boolean;
  zone: ReturnType<typeof getBeaconZoneStatus>;
}

function MapClickHandler({
  mapMode,
  onPickNewCoords,
  onPickMoveCoords,
}: {
  mapMode: AdminMapMode;
  onPickNewCoords: (lat: number, lng: number) => void;
  onPickMoveCoords: (beaconId: string, lat: number, lng: number) => void;
}) {
  useMapEvents({
    click(e) {
      if (mapMode.type === 'new') {
        onPickNewCoords(Number(e.latlng.lat.toFixed(6)), Number(e.latlng.lng.toFixed(6)));
      } else if (mapMode.type === 'move') {
        onPickMoveCoords(
          mapMode.beaconId,
          Number(e.latlng.lat.toFixed(6)),
          Number(e.latlng.lng.toFixed(6))
        );
      }
    },
  });
  return null;
}

function MapViewportManager({
  placedBeacons,
  newDraftCoords,
  focusRequest,
  fitAllSeq,
  isFullscreen,
  markerRefs,
}: {
  placedBeacons: PlacedBeacon[];
  newDraftCoords: { lat: number; lng: number } | null;
  focusRequest: { beaconId: string; seq: number } | null;
  fitAllSeq: number;
  isFullscreen: boolean;
  markerRefs: React.MutableRefObject<Record<string, L.Marker | null>>;
}) {
  const map = useMap();
  const lastFitSignatureRef = useRef<string | null>(null);
  const lastFocusSeqRef = useRef<number>(0);
  const lastFitAllSeqRef = useRef<number>(0);

  const fitPoints = useCallback(
    (points: Array<[number, number]>, animate = true) => {
      if (points.length === 0) {
        map.setView(DEFAULT_CENTER, 13, { animate });
        return;
      }
      if (points.length === 1) {
        map.flyTo(points[0], Math.max(map.getZoom(), 14), { duration: animate ? 0.5 : 0 });
        return;
      }
      const bounds = L.latLngBounds(points);
      map.fitBounds(bounds, {
        padding: [46, 46],
        maxZoom: 15,
        animate,
        duration: 0.55,
      });
    },
    [map]
  );

  // Recadrage automatique uniquement quand la liste/positions sauvegardées changent réellement
  // (jamais à chaque rafraîchissement silencieux de 18 s)
  const savedSignature = useMemo(() => {
    return placedBeacons
      .map((p) => `${p.beacon.id}:${p.beacon.latitude ?? ''}:${p.beacon.longitude ?? ''}`)
      .sort()
      .join('|');
  }, [placedBeacons]);

  useEffect(() => {
    if (savedSignature === lastFitSignatureRef.current) return;
    const isFirstFit = lastFitSignatureRef.current === null;
    lastFitSignatureRef.current = savedSignature;

    const points: Array<[number, number]> = placedBeacons.map((p) => [p.lat, p.lng]);
    if (isFirstFit && newDraftCoords) {
      points.push([newDraftCoords.lat, newDraftCoords.lng]);
    }

    fitPoints(points, !isFirstFit);
  }, [savedSignature, placedBeacons, newDraftCoords, fitPoints]);

  // Bouton explicite "Tout voir"
  useEffect(() => {
    if (fitAllSeq === lastFitAllSeqRef.current) return;
    lastFitAllSeqRef.current = fitAllSeq;
    const points: Array<[number, number]> = placedBeacons.map((p) => [p.lat, p.lng]);
    if (newDraftCoords) {
      points.push([newDraftCoords.lat, newDraftCoords.lng]);
    }
    fitPoints(points, true);
  }, [fitAllSeq, placedBeacons, newDraftCoords, fitPoints]);

  // Focus explicite depuis la liste des balises
  useEffect(() => {
    if (!focusRequest || focusRequest.seq === lastFocusSeqRef.current) return;
    lastFocusSeqRef.current = focusRequest.seq;

    const target = placedBeacons.find((p) => p.beacon.id === focusRequest.beaconId);
    if (!target) return;

    map.flyTo([target.lat, target.lng], Math.max(map.getZoom(), 15), { duration: 0.55 });
    const marker = markerRefs.current[target.beacon.id];
    if (marker) {
      setTimeout(() => {
        marker.openPopup();
      }, 280);
    }
  }, [focusRequest, placedBeacons, map, markerRefs]);

  // Redimensionnement propre (changement plein écran ou montage dans un onglet)
  useEffect(() => {
    const timer = setTimeout(() => {
      map.invalidateSize();
    }, 150);
    return () => clearTimeout(timer);
  }, [isFullscreen, map]);

  return null;
}

function AdminPositionControl({
  userPos,
  onUserPos,
  onGpsError,
}: {
  userPos: [number, number] | null;
  onUserPos: (pos: [number, number]) => void;
  onGpsError: (msg: string) => void;
}) {
  const map = useMap();
  const [locating, setLocating] = useState(false);
  const btnRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (btnRef.current) {
      L.DomEvent.disableClickPropagation(btnRef.current);
      L.DomEvent.disableScrollPropagation(btnRef.current);
    }
  }, []);

  const handleLocate = () => {
    if (userPos) {
      map.flyTo(userPos, Math.max(map.getZoom(), 15), { duration: 0.5 });
    }
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      onGpsError('Géolocalisation indisponible sur cet appareil.');
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const coords: [number, number] = [pos.coords.latitude, pos.coords.longitude];
        onUserPos(coords);
        map.flyTo(coords, 15, { duration: 0.5 });
        setLocating(false);
      },
      () => {
        onGpsError('Impossible de récupérer ta position GPS.');
        setLocating(false);
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 5000 }
    );
  };

  return (
    <div ref={btnRef} className="absolute bottom-6 left-2.5 z-[1000] flex flex-col gap-2">
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          handleLocate();
        }}
        aria-label="Ma position GPS"
        title="Centrer sur ma position"
        className="min-h-[42px] min-w-[42px] bg-[#FF3B00] hover:bg-[#D93200] text-white border border-white/80 rounded-xl shadow-md flex items-center justify-center active:scale-95 transition"
      >
        <LocateIcon size={17} className={locating ? 'animate-pulse' : ''} />
      </button>
    </div>
  );
}

export default function AdminBeaconsMap({
  beacons,
  gpsEdits,
  dirtyGpsIds,
  selectedBeaconId,
  focusRequest,
  mapMode,
  newBeaconDraft,
  savingBeaconId,
  onMapModeChange,
  onSelectBeacon,
  onPickNewCoords,
  onPickMoveCoords,
  onSaveBeaconGps,
  onCancelBeaconEdit,
  onOpenQr,
}: AdminBeaconsMapProps) {
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showPistes, setShowPistes] = useState(true);
  const [useOsmBase, setUseOsmBase] = useState(false);
  const [tileOfflineError, setTileOfflineError] = useState(false);
  const [userPos, setUserPos] = useState<[number, number] | null>(null);
  const [gpsErrorMsg, setGpsErrorMsg] = useState<string | null>(null);
  const [fitAllSeq, setFitAllSeq] = useState(0);

  const topoErrorCountRef = useRef(0);
  const osmErrorCountRef = useRef(0);
  const markerRefs = useRef<Record<string, L.Marker | null>>({});

  const placedBeacons = useMemo<PlacedBeacon[]>(() => {
    const list: PlacedBeacon[] = [];
    let courseIndex = 0;
    beacons.forEach((beacon) => {
      if (!beacon.is_arrival) {
        courseIndex += 1;
      }
      const isDirty = Boolean(dirtyGpsIds[beacon.id]);
      const coords = getEffectiveCoords(beacon, gpsEdits[beacon.id], isDirty);
      if (!coords) return;
      list.push({
        beacon,
        index: beacon.is_arrival ? 0 : courseIndex,
        lat: coords.lat,
        lng: coords.lng,
        isDirty,
        hasSavedCoords: beacon.latitude != null && beacon.longitude != null,
        zone: getBeaconZoneStatus(coords.lat, coords.lng),
      });
    });
    return list;
  }, [beacons, gpsEdits, dirtyGpsIds]);

  const loopPolylinePositions = useMemo<Array<[number, number]>>(() => {
    const coursePlaced = placedBeacons.filter((p) => !p.beacon.is_arrival);
    if (coursePlaced.length < 2) return [];
    const pts: Array<[number, number]> = coursePlaced.map((p) => [p.lat, p.lng]);
    if (coursePlaced.length >= 3) {
      pts.push(pts[0]); // Fermer la boucle
    }
    return pts;
  }, [placedBeacons]);

  const unplacedBeacons = useMemo(
    () =>
      beacons.filter((b) => {
        const isDirty = Boolean(dirtyGpsIds[b.id]);
        return getEffectiveCoords(b, gpsEdits[b.id], isDirty) === null;
      }),
    [beacons, gpsEdits, dirtyGpsIds]
  );

  const outOfZoneCount = useMemo(
    () => placedBeacons.filter((p) => !p.zone.inZone).length,
    [placedBeacons]
  );

  const newDraftCoords = useMemo(() => {
    if (
      newBeaconDraft.lat != null &&
      newBeaconDraft.lng != null &&
      Number.isFinite(newBeaconDraft.lat) &&
      Number.isFinite(newBeaconDraft.lng) &&
      Math.abs(newBeaconDraft.lat) <= 90 &&
      Math.abs(newBeaconDraft.lng) <= 180
    ) {
      return { lat: newBeaconDraft.lat, lng: newBeaconDraft.lng };
    }
    return null;
  }, [newBeaconDraft.lat, newBeaconDraft.lng]);

  const movingBeacon =
    mapMode.type === 'move'
      ? beacons.find((b) => b.id === mapMode.beaconId) ?? null
      : null;

  const movingBeaconPlaced = movingBeacon
    ? placedBeacons.find((p) => p.beacon.id === movingBeacon.id) ?? null
    : null;

  const draftIcon = useMemo(() => buildDraftIcon(), []);

  return (
    <div className="space-y-3">
      {/* Barre d'état & raccourcis au-dessus de la carte */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-medium text-slate-300 tabular-nums">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-500" />
            {plural(placedBeacons.length, 'balise placée', 'balises placées')}
          </span>
          {unplacedBeacons.length > 0 && (
            <span className="inline-flex items-center gap-1.5 text-amber-300">
              <span className="w-2.5 h-2.5 rounded-full bg-amber-400" />
              {unplacedBeacons.length} sans GPS
            </span>
          )}
          {outOfZoneCount > 0 && (
            <span className="inline-flex items-center gap-1.5 text-orange-300">
              <span className="w-2.5 h-2.5 rounded-full bg-orange-500" />
              {outOfZoneCount} hors zone
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() =>
              onMapModeChange(mapMode.type === 'new' ? { type: 'view' } : { type: 'new' })
            }
            className={`min-h-[38px] px-3 rounded-xl text-xs font-bold border transition inline-flex items-center gap-1.5 ${
              mapMode.type === 'new'
                ? 'bg-cyan-600 text-white border-cyan-400'
                : 'bg-[#23252C] hover:bg-[#2F323B] text-slate-100 border-white/[0.12]'
            }`}
          >
            {mapMode.type === 'new' ? (
              <>
                <XIcon size={14} /> Quitter placement
              </>
            ) : (
              <>
                <PlusIcon size={14} /> Placer sur la carte
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => setShowPistes((v) => !v)}
            className={`min-h-[38px] px-2.5 rounded-xl text-xs font-semibold border transition ${
              showPistes
                ? 'bg-[#FF3B00]/15 text-[#FF9E80] border-[#FF3B00]/40'
                : 'bg-[#181A1F] text-slate-400 border-white/[0.12] hover:text-white'
            }`}
          >
            Pistes
          </button>

          <button
            type="button"
            onClick={() => {
              topoErrorCountRef.current = 0;
              osmErrorCountRef.current = 0;
              setTileOfflineError(false);
              setUseOsmBase((v) => !v);
            }}
            className="min-h-[38px] px-2.5 rounded-xl text-xs font-semibold border bg-[#181A1F] hover:bg-[#23252C] text-slate-300 border-white/[0.12] transition"
          >
            {useOsmBase ? 'Topo' : 'Plan'}
          </button>

          <button
            type="button"
            onClick={() => setFitAllSeq((s) => s + 1)}
            title="Ajuster la vue à toutes les balises"
            className="min-h-[38px] px-2.5 rounded-xl text-xs font-semibold border bg-[#181A1F] hover:bg-[#23252C] text-slate-200 border-white/[0.12] transition inline-flex items-center gap-1"
          >
            <CompassIcon size={14} /> Tout voir
          </button>
        </div>
      </div>

      {/* Carte Leaflet */}
      <div
        className={
          isFullscreen
            ? 'fixed inset-0 z-[90] w-screen h-dvh bg-[#111214] pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]'
            : `relative z-0 isolate w-full h-[380px] sm:h-[460px] rounded-2xl overflow-hidden border shadow-inner bg-[#111214] ${
                mapMode.type === 'move'
                  ? 'border-[#FF3B00]/80'
                  : mapMode.type === 'new'
                    ? 'border-cyan-400/70'
                    : 'border-white/[0.12]'
              }`
        }
      >
        <MapContainer
          center={DEFAULT_CENTER}
          zoom={13}
          minZoom={11}
          maxZoom={18}
          preferCanvas={true}
          dragging={true}
          scrollWheelZoom={true}
          zoomControl={false}
          className={`w-full h-full z-0 ${mapMode.type !== 'view' ? '!cursor-crosshair' : ''}`}
        >
          <MapClickHandler
            mapMode={mapMode}
            onPickNewCoords={onPickNewCoords}
            onPickMoveCoords={onPickMoveCoords}
          />
          <MapViewportManager
            placedBeacons={placedBeacons}
            newDraftCoords={newDraftCoords}
            focusRequest={focusRequest}
            fitAllSeq={fitAllSeq}
            isFullscreen={isFullscreen}
            markerRefs={markerRefs}
          />

          {useOsmBase ? (
            <TileLayer
              attribution='&copy; OpenStreetMap'
              url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
              crossOrigin="anonymous"
              maxNativeZoom={19}
              maxZoom={18}
              updateWhenIdle={true}
              updateWhenZooming={false}
              keepBuffer={4}
              eventHandlers={{
                tileerror: () => {
                  osmErrorCountRef.current += 1;
                  if (osmErrorCountRef.current >= 2) {
                    setTileOfflineError(true);
                  }
                },
                tileload: () => {
                  osmErrorCountRef.current = 0;
                  setTileOfflineError(false);
                },
              }}
            />
          ) : (
            <TileLayer
              attribution='&copy; OpenTopoMap'
              url="https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png"
              crossOrigin="anonymous"
              maxNativeZoom={17}
              maxZoom={18}
              updateWhenIdle={true}
              updateWhenZooming={false}
              keepBuffer={4}
              eventHandlers={{
                tileerror: () => {
                  topoErrorCountRef.current += 1;
                  if (topoErrorCountRef.current >= 2) {
                    setUseOsmBase(true);
                  }
                },
                tileload: () => {
                  topoErrorCountRef.current = 0;
                },
              }}
            />
          )}

          {showPistes && (
            <TileLayer
              attribution='&copy; OpenSnowMap'
              url="https://tiles.opensnowmap.org/pistes/{z}/{x}/{y}.png"
              crossOrigin="anonymous"
              minZoom={11}
              maxNativeZoom={18}
              maxZoom={18}
              updateWhenIdle={true}
              updateWhenZooming={false}
              keepBuffer={3}
              opacity={0.85}
            />
          )}

          {/* Cercle zone San Sicario discret uniquement si une balise est hors zone */}
          {outOfZoneCount > 0 && (
            <Circle
              center={DEFAULT_CENTER}
              radius={SAN_SICARIO_RADIUS_METERS}
              pathOptions={{
                color: '#f97316',
                weight: 1.5,
                dashArray: '6 6',
                fillColor: '#f97316',
                fillOpacity: 0.04,
              }}
            />
          )}

          {/* Position admin */}
          {userPos && (
            <Marker position={userPos} icon={playerIcon}>
              <Popup>
                <span className="text-xs font-bold text-slate-900">Ta position GPS</span>
              </Popup>
            </Marker>
          )}

          {/* Tracé de la boucle ordonnée (balises de parcours uniquement) */}
          {loopPolylinePositions.length >= 2 && (
            <Polyline
              positions={loopPolylinePositions}
              pathOptions={{
                color: '#38bdf8',
                weight: 3,
                opacity: 0.75,
                dashArray: '8 6',
              }}
            />
          )}

          {/* Toutes les balises placées */}
          {placedBeacons.map((item) => {
            const isMovingThis =
              mapMode.type === 'move' && mapMode.beaconId === item.beacon.id;
            const isSelected = selectedBeaconId === item.beacon.id;
            const variant = isMovingThis
              ? 'move'
              : item.isDirty
                ? 'dirty'
                : item.beacon.is_arrival
                  ? 'arrival'
                  : isSelected
                    ? 'selected'
                    : item.beacon.is_start_point
                      ? 'start'
                      : item.zone.inZone
                        ? 'ok'
                        : 'out';

            const icon = buildNumberedIcon(item.index, variant);
            const hasOriginalPos =
              item.isDirty &&
              item.beacon.latitude != null &&
              item.beacon.longitude != null &&
              (item.beacon.latitude !== item.lat || item.beacon.longitude !== item.lng);

            return (
              <Fragment key={item.beacon.id}>
                {hasOriginalPos && (
                  <Polyline
                    positions={[
                      [item.beacon.latitude as number, item.beacon.longitude as number],
                      [item.lat, item.lng],
                    ]}
                    pathOptions={{
                      color: '#f59e0b',
                      weight: 2.5,
                      dashArray: '6 6',
                    }}
                  />
                )}

                <Marker
                  ref={(el) => {
                    markerRefs.current[item.beacon.id] = el;
                  }}
                  position={[item.lat, item.lng]}
                  icon={icon}
                  draggable={isMovingThis}
                  eventHandlers={{
                    click: () => {
                      if (mapMode.type === 'view') {
                        onSelectBeacon(item.beacon.id);
                      }
                    },
                    dragend: (e) => {
                      const pos = (e.target as L.Marker).getLatLng();
                      onPickMoveCoords(
                        item.beacon.id,
                        Number(pos.lat.toFixed(6)),
                        Number(pos.lng.toFixed(6))
                      );
                    },
                  }}
                >
                  <Tooltip
                    direction="top"
                    offset={[0, -16]}
                    opacity={0.95}
                    className="!font-bold !text-xs !px-2 !py-0.5 !rounded-md !border-slate-200 !shadow-sm"
                  >
                    {item.beacon.name}
                  </Tooltip>

                  <Popup minWidth={200}>
                    <div className="space-y-2 text-slate-900 min-w-[190px]">
                      <div>
                        <p className="font-extrabold text-sm leading-tight">
                          #{item.index} {item.beacon.name}
                        </p>
                        <p className="text-[11px] font-mono text-slate-600 tabular-nums mt-0.5">
                          {item.lat.toFixed(5)}, {item.lng.toFixed(5)}
                        </p>
                        <p
                          className={`text-[11px] font-bold mt-1 ${
                            item.isDirty
                              ? 'text-amber-700'
                              : item.zone.inZone
                                ? 'text-emerald-700'
                                : 'text-orange-700'
                          }`}
                        >
                          {item.isDirty
                            ? 'Position modifiée (non enregistrée)'
                            : item.zone.inZone
                              ? 'GPS OK — zone San Sicario'
                              : `Hors zone (${item.zone.distanceMeters != null ? formatDistance(item.zone.distanceMeters) : '—'})`}
                        </p>
                      </div>

                      <div className="flex flex-wrap gap-1.5 pt-1 border-t border-slate-200">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectBeacon(item.beacon.id);
                            onMapModeChange({ type: 'move', beaconId: item.beacon.id });
                          }}
                          className="px-2.5 py-1.5 rounded-lg bg-[#FF3B00] hover:bg-[#D93200] text-white text-[11px] font-bold inline-flex items-center gap-1"
                        >
                          <MoveIcon size={12} /> Déplacer
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenQr(item.beacon);
                          }}
                          className="px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-bold inline-flex items-center gap-1"
                        >
                          <QrCodeIcon size={12} /> QR
                        </button>
                        {item.isDirty && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void onSaveBeaconGps(item.beacon.id);
                            }}
                            className="w-full px-2.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-bold inline-flex items-center justify-center gap-1"
                          >
                            <SaveIcon size={12} /> Enregistrer GPS
                          </button>
                        )}
                      </div>
                    </div>
                  </Popup>
                </Marker>
              </Fragment>
            );
          })}

          {/* Aperçu en direct d'une nouvelle balise en cours de création */}
          {newDraftCoords && (
            <Marker position={[newDraftCoords.lat, newDraftCoords.lng]} icon={draftIcon}>
              <Tooltip permanent direction="top" offset={[0, -18]} opacity={0.95}>
                <span className="font-bold text-xs text-cyan-800">
                  {newBeaconDraft.name.trim() || 'Nouvelle balise'}
                </span>
              </Tooltip>
              <Popup>
                <div className="text-slate-900 space-y-1">
                  <p className="font-bold text-xs">
                    {newBeaconDraft.name.trim() || 'Nouvelle balise'} (aperçu)
                  </p>
                  <p className="text-[11px] font-mono text-slate-600 tabular-nums">
                    {newDraftCoords.lat.toFixed(5)}, {newDraftCoords.lng.toFixed(5)}
                  </p>
                </div>
              </Popup>
            </Marker>
          )}

          {/* Bouton localisation bas-gauche */}
          <AdminPositionControl
            userPos={userPos}
            onUserPos={(pos) => {
              setUserPos(pos);
              setGpsErrorMsg(null);
            }}
            onGpsError={(msg) => setGpsErrorMsg(msg)}
          />
        </MapContainer>

        {/* Bouton plein écran haut-droit (frère de MapContainer pour éviter toute propagation de clic carte) */}
        <div className="absolute top-2.5 right-2.5 z-[1000] flex flex-col gap-2">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setIsFullscreen((v) => !v);
            }}
            aria-label={isFullscreen ? 'Quitter le plein écran' : 'Ouvrir en plein écran'}
            title={isFullscreen ? 'Réduire' : 'Plein écran'}
            className="min-h-[42px] min-w-[42px] bg-white/95 hover:bg-white text-slate-900 border border-slate-300 rounded-xl shadow-md flex items-center justify-center active:scale-95 transition"
          >
            {isFullscreen ? <MinimizeIcon size={17} /> : <MaximizeIcon size={17} />}
          </button>
        </div>

        {/* Bandeau contextuel : placement nouvelle balise */}
        {mapMode.type === 'new' && (
          <div className="absolute top-2.5 left-2.5 right-16 z-[1000] bg-[#111214]/95 border border-cyan-400/60 text-white rounded-xl px-3 py-2 shadow-lg flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 min-w-0">
              <MapPinIcon size={15} className="text-cyan-300 shrink-0" />
              <span className="font-semibold">
                {newDraftCoords
                  ? `Position choisie (${newDraftCoords.lat.toFixed(4)}, ${newDraftCoords.lng.toFixed(4)}) — clique ailleurs pour ajuster.`
                  : 'Clique sur la carte pour placer la nouvelle balise.'}
              </span>
            </div>
            <button
              type="button"
              onClick={() => onMapModeChange({ type: 'view' })}
              className="px-2.5 py-1 rounded-lg bg-[#23252C] hover:bg-[#2F323B] text-slate-200 font-bold shrink-0"
            >
              OK
            </button>
          </div>
        )}

        {/* Bandeau contextuel : déplacement d'une balise existante */}
        {mapMode.type === 'move' && movingBeacon && (
          <div className="absolute top-2.5 left-2.5 right-16 z-[1000] bg-[#0E0E0E]/95 border border-[#FF3B00]/80 text-white rounded-xl px-3 py-2 shadow-lg flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 min-w-0">
              <MoveIcon size={15} className="text-[#FF3B00] shrink-0" />
              <span className="font-semibold truncate">
                Clique sur la carte ou glisse « {movingBeacon.name} »
              </span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {dirtyGpsIds[movingBeacon.id] && movingBeaconPlaced && (
                <button
                  type="button"
                  disabled={savingBeaconId === movingBeacon.id}
                  onClick={() => void onSaveBeaconGps(movingBeacon.id)}
                  className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-bold inline-flex items-center gap-1"
                >
                  <SaveIcon size={12} />
                  {savingBeaconId === movingBeacon.id ? '…' : 'Enregistrer'}
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  onCancelBeaconEdit(movingBeacon.id);
                  onMapModeChange({ type: 'view' });
                }}
                className="px-2.5 py-1.5 rounded-lg bg-[#23252C] hover:bg-[#2F323B] text-slate-200 font-bold"
              >
                Fermer
              </button>
            </div>
          </div>
        )}

        {/* Alerte hors-ligne discrète */}
        {(tileOfflineError || gpsErrorMsg) && (
          <div className="absolute bottom-6 right-2.5 z-[1000] max-w-[240px] bg-[#111214]/92 text-white border border-white/[0.12] rounded-xl px-2.5 py-1.5 text-[11px] font-semibold shadow flex items-center gap-1.5 pointer-events-none">
            <WifiOffIcon size={13} className="shrink-0 text-amber-300" />
            <span>{gpsErrorMsg || 'Fond de carte indisponible.'}</span>
          </div>
        )}
      </div>

      {/* Raccourci rapide pour placer les balises sans coordonnées GPS */}
      {unplacedBeacons.length > 0 && (
        <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl px-3.5 py-2.5 flex flex-wrap items-center gap-2 text-xs">
          <span className="font-bold text-amber-200 shrink-0">À placer sur la carte :</span>
          {unplacedBeacons.map((b) => {
            const active = mapMode.type === 'move' && mapMode.beaconId === b.id;
            return (
              <button
                key={b.id}
                type="button"
                onClick={() => {
                  onSelectBeacon(b.id);
                  onMapModeChange(active ? { type: 'view' } : { type: 'move', beaconId: b.id });
                }}
                className={`px-2.5 py-1 rounded-lg border font-semibold transition inline-flex items-center gap-1 ${
                  active
                    ? 'bg-[#FF3B00] text-white border-[#FF3B00]'
                    : 'bg-[#111214]/85 hover:bg-[#181A1F] text-amber-100 border-amber-500/40'
                }`}
              >
                <MapPinIcon size={12} /> {b.name}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
