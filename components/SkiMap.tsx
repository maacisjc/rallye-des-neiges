'use client';

import { useEffect, useState } from 'react';
import { MapContainer, TileLayer, Marker, Popup, Circle, useMap } from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { MapCheckpoint, TargetZone } from '@/lib/geo';

// Fix des icônes Leaflet par défaut sous Next.js (avec support Retina mobile)
const checkpointIcon = new L.Icon({
  iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
  iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
  shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png',
  iconSize: [25, 41],
  iconAnchor: [12, 41],
  popupAnchor: [1, -34],
});

const playerIcon = new L.DivIcon({
  className: 'custom-player-marker',
  html: `<div style="background:#3b82f6;width:16px;height:16px;border-radius:50%;border:3px solid white;box-shadow:0 0 10px rgba(59,130,246,0.8);"></div>`,
  iconSize: [16, 16],
  iconAnchor: [8, 8],
});

interface SkiMapProps {
  validatedCheckpoints: MapCheckpoint[];
  nextTarget?: { lat: number; lng: number; name?: string } | null;
  finalZone?: TargetZone | null;
}

function RecenterButton({ position }: { position: [number, number] | null }) {
  const map = useMap();
  if (!position) return null;
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        map.flyTo(position, 15);
      }}
      className="absolute bottom-4 right-4 z-[1000] bg-slate-900/90 text-white text-xs font-semibold px-3 py-2 rounded-xl border border-slate-700 shadow-lg active:scale-95 transition"
    >
      📍 Ma position
    </button>
  );
}

export default function SkiMap({
  validatedCheckpoints,
  nextTarget,
  finalZone,
}: SkiMapProps) {
  const [userPos, setUserPos] = useState<[number, number] | null>(null);
  const sanSicarioCenter: [number, number] = [44.958, 6.803];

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
        center={sanSicarioCenter}
        zoom={14}
        className="w-full h-full z-0"
        zoomControl={false}
      >
        {/* Fond topographique */}
        <TileLayer
          attribution='&copy; OpenTopoMap'
          url="https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png"
        />

        {/* Calque transparent des pistes et remontées mécaniques */}
        <TileLayer
          attribution='&copy; OpenSnowMap'
          url="https://tiles.opensnowmap.org/pistes/{z}/{x}/{y}.png"
          opacity={0.85}
        />

        {/* Position actuelle du joueur */}
        {userPos && (
          <Marker position={userPos} icon={playerIcon}>
            <Popup>Ton équipe</Popup>
          </Marker>
        )}

        {/* Balises déjà validées */}
        {validatedCheckpoints.map((cp) => (
          <Marker key={cp.id} position={[cp.lat, cp.lng]} icon={checkpointIcon}>
            <Popup>
              <strong>{cp.name}</strong> (+{cp.points} pts)
            </Popup>
          </Marker>
        ))}

        {/* Zone indicative de la prochaine balise cible (cercle bleu 150m) */}
        {nextTarget && (
          <Circle
            center={[nextTarget.lat, nextTarget.lng]}
            radius={150}
            pathOptions={{
              color: '#3b82f6',
              fillColor: '#3b82f6',
              fillOpacity: 0.16,
              weight: 2,
              dashArray: '6 4',
            }}
          >
            <Popup>
              <strong>Prochaine balise cible</strong>
              <br />
              Zone de recherche (~150m)
            </Popup>
          </Circle>
        )}

        {/* Zone du Sprint Final (cercle orange à rayon variable) */}
        {finalZone && (
          <Circle
            center={[finalZone.lat, finalZone.lng]}
            radius={finalZone.radius}
            pathOptions={{
              color: '#f97316',
              fillColor: '#f97316',
              fillOpacity: 0.25,
              weight: 2.5,
            }}
          >
            <Popup>
              <strong>🔥 Sprint Final — Zone du Fût</strong>
              <br />
              Rayon de recherche : {finalZone.radius}m
            </Popup>
          </Circle>
        )}

        <RecenterButton position={userPos} />
      </MapContainer>

      {/* Légende compacte */}
      {(nextTarget || finalZone) && (
        <div className="absolute bottom-4 left-3 z-[1000] bg-slate-950/85 backdrop-blur-sm border border-slate-800 rounded-xl px-2.5 py-1.5 text-[11px] text-slate-200 space-y-0.5 pointer-events-none">
          {nextTarget && (
            <div className="flex items-center gap-1.5">
              <span className="inline-block w-2.5 h-2.5 rounded-full bg-blue-500/70 border border-blue-400" />
              <span>Cible (~150m)</span>
            </div>
          )}
          {finalZone && (
            <div className="flex items-center gap-1.5">
              <span className="inline-block w-2.5 h-2.5 rounded-full bg-orange-500/70 border border-orange-400" />
              <span>Sprint Final ({finalZone.radius}m)</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
