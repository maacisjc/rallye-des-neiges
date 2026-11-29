'use client';

import { useEffect, useState } from 'react';
import { MapContainer, TileLayer, Marker, Popup, Circle, useMap } from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { PublicBeacon, ValidatedBeacon } from '@/lib/types';

const validatedIcon = new L.Icon({
  iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
  iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
  shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png',
  iconSize: [25, 41],
  iconAnchor: [12, 41],
  popupAnchor: [1, -34],
});

const targetIcon = new L.DivIcon({
  className: 'custom-target-marker',
  html: `<div style="background:#f97316;width:20px;height:20px;border-radius:50%;border:3px solid white;box-shadow:0 0 14px rgba(249,115,22,0.95);"></div>`,
  iconSize: [20, 20],
  iconAnchor: [10, 10],
});

const playerIcon = new L.DivIcon({
  className: 'custom-player-marker',
  html: `<div style="background:#3b82f6;width:16px;height:16px;border-radius:50%;border:3px solid white;box-shadow:0 0 10px rgba(59,130,246,0.8);"></div>`,
  iconSize: [16, 16],
  iconAnchor: [8, 8],
});

interface SkiMapProps {
  activeBeacon: PublicBeacon | null;
  validatedBeacons: ValidatedBeacon[];
}

function hasCoords<T extends PublicBeacon>(
  b: T | null | undefined
): b is T & {
  latitude: number;
  longitude: number;
} {
  return Boolean(
    b &&
      typeof b.latitude === 'number' &&
      !Number.isNaN(b.latitude) &&
      typeof b.longitude === 'number' &&
      !Number.isNaN(b.longitude)
  );
}

function MapControls({
  userPos,
  targetPos,
}: {
  userPos: [number, number] | null;
  targetPos: [number, number] | null;
}) {
  const map = useMap();

  return (
    <div className="absolute bottom-4 right-3 z-[1000] flex flex-col gap-1.5">
      {targetPos && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            map.flyTo(targetPos, 15);
          }}
          className="bg-slate-900/90 text-white text-xs font-semibold px-3 py-1.5 rounded-xl border border-slate-700 shadow-lg active:scale-95 transition"
        >
          🎯 Objectif
        </button>
      )}
      {userPos && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            map.flyTo(userPos, 15);
          }}
          className="bg-slate-900/90 text-white text-xs font-semibold px-3 py-1.5 rounded-xl border border-slate-700 shadow-lg active:scale-95 transition"
        >
          📍 Ma position
        </button>
      )}
    </div>
  );
}

export default function SkiMap({ activeBeacon, validatedBeacons }: SkiMapProps) {
  const [userPos, setUserPos] = useState<[number, number] | null>(null);
  const sanSicarioCenter: [number, number] = [44.958, 6.803];

  const locatedActive = hasCoords(activeBeacon) ? activeBeacon : null;
  const locatedValidated = validatedBeacons.filter(hasCoords);

  const targetPos: [number, number] | null = locatedActive
    ? [locatedActive.latitude, locatedActive.longitude]
    : locatedValidated.length > 0
      ? [locatedValidated[locatedValidated.length - 1].latitude, locatedValidated[locatedValidated.length - 1].longitude]
      : null;

  const initialCenter: [number, number] = targetPos || sanSicarioCenter;

  useEffect(() => {
    if (!navigator.geolocation) return;
    const watchId = navigator.geolocation.watchPosition(
      (pos) => setUserPos([pos.coords.latitude, pos.coords.longitude]),
      () => {},
      { enableHighAccuracy: true }
    );
    return () => navigator.geolocation.clearWatch(watchId);
  }, []);

  return (
    <div className="relative w-full h-80 rounded-2xl overflow-hidden border border-slate-800 shadow-inner">
      <MapContainer
        center={initialCenter}
        zoom={14}
        className="w-full h-full z-0"
        zoomControl={false}
      >
        <TileLayer
          attribution='&copy; OpenTopoMap'
          url="https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png"
        />

        <TileLayer
          attribution='&copy; OpenSnowMap'
          url="https://tiles.opensnowmap.org/pistes/{z}/{x}/{y}.png"
          opacity={0.85}
        />

        {userPos && (
          <Marker position={userPos} icon={playerIcon}>
            <Popup>Ton équipe</Popup>
          </Marker>
        )}

        {locatedValidated.map((b) => (
          <Marker
            key={`val-${b.id}`}
            position={[b.latitude, b.longitude]}
            icon={validatedIcon}
          >
            <Popup>
              <strong>✅ Étape {b.step_number} : {b.name}</strong>
            </Popup>
          </Marker>
        ))}

        {locatedActive && (
          <>
            <Circle
              center={[locatedActive.latitude, locatedActive.longitude]}
              radius={100}
              pathOptions={{
                color: '#f97316',
                fillColor: '#f97316',
                fillOpacity: 0.2,
                weight: 2,
              }}
            />
            <Marker
              position={[locatedActive.latitude, locatedActive.longitude]}
              icon={targetIcon}
            >
              <Popup>
                <strong>🎯 Objectif actuel : {locatedActive.name}</strong>
                <br />
                Scanne la puce NFC ou le QR Code sur place !
              </Popup>
            </Marker>
          </>
        )}

        <MapControls userPos={userPos} targetPos={targetPos} />
      </MapContainer>

      {/* Bandeau si la balise active n'a pas encore de coordonnées GPS */}
      {activeBeacon && !locatedActive && (
        <div className="absolute top-3 left-3 right-3 z-[1000] bg-slate-950/90 backdrop-blur-sm border border-amber-500/40 rounded-xl px-3 py-2 text-xs text-amber-200 pointer-events-none">
          🎯 <strong>{activeBeacon.name}</strong> — Coordonnées GPS en attente
        </div>
      )}

      {/* Légende */}
      {(locatedActive || locatedValidated.length > 0) && (
        <div className="absolute bottom-4 left-3 z-[1000] bg-slate-950/85 backdrop-blur-sm border border-slate-800 rounded-xl px-2.5 py-1.5 text-[11px] text-slate-200 space-y-0.5 pointer-events-none">
          {locatedActive && (
            <div className="flex items-center gap-1.5">
              <span className="inline-block w-2.5 h-2.5 rounded-full bg-orange-500 border border-white" />
              <span>Balise cible</span>
            </div>
          )}
          {locatedValidated.length > 0 && (
            <div className="flex items-center gap-1.5">
              <span className="inline-block w-2.5 h-2.5 rounded-full bg-sky-500 border border-white" />
              <span>Validée</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
