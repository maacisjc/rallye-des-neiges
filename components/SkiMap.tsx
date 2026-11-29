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

const publicIcon = new L.DivIcon({
  className: 'custom-public-marker',
  html: `<div style="background:#10b981;width:18px;height:18px;border-radius:50%;border:3px solid white;box-shadow:0 0 12px rgba(16,185,129,0.9);"></div>`,
  iconSize: [18, 18],
  iconAnchor: [9, 9],
});

const revealedIcon = new L.DivIcon({
  className: 'custom-revealed-marker',
  html: `<div style="background:#a855f7;width:20px;height:20px;border-radius:50%;border:3px solid #fef08a;box-shadow:0 0 14px rgba(168,85,247,0.95);"></div>`,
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
  validatedCheckpoints: MapCheckpoint[];
  publicCheckpoints?: MapCheckpoint[];
  revealedCheckpoints?: MapCheckpoint[];
  nextTarget?: { lat: number; lng: number; name?: string } | null;
  finalZone?: TargetZone | null;
}

function MapControls({
  userPos,
  focusTarget,
}: {
  userPos: [number, number] | null;
  focusTarget: [number, number] | null;
}) {
  const map = useMap();

  return (
    <div className="absolute bottom-4 right-3 z-[1000] flex flex-col gap-1.5">
      {focusTarget && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            map.flyTo(focusTarget, 15);
          }}
          className="bg-slate-900/90 text-white text-xs font-semibold px-3 py-1.5 rounded-xl border border-slate-700 shadow-lg active:scale-95 transition"
        >
          🎯 Balises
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

export default function SkiMap({
  validatedCheckpoints,
  publicCheckpoints = [],
  revealedCheckpoints = [],
  nextTarget,
  finalZone,
}: SkiMapProps) {
  const [userPos, setUserPos] = useState<[number, number] | null>(null);
  const sanSicarioCenter: [number, number] = [44.958, 6.803];

  const firstActiveTarget =
    revealedCheckpoints[0] || publicCheckpoints[0] || validatedCheckpoints[0] || null;
  const initialCenter: [number, number] = firstActiveTarget
    ? [firstActiveTarget.lat, firstActiveTarget.lng]
    : sanSicarioCenter;
  const focusTarget: [number, number] | null = firstActiveTarget
    ? [firstActiveTarget.lat, firstActiveTarget.lng]
    : null;

  useEffect(() => {
    if (!navigator.geolocation) return;
    const watchId = navigator.geolocation.watchPosition(
      (pos) => setUserPos([pos.coords.latitude, pos.coords.longitude]),
      () => {},
      { enableHighAccuracy: true }
    );
    return () => navigator.geolocation.clearWatch(watchId);
  }, []);

  const hasLegend =
    publicCheckpoints.length > 0 ||
    revealedCheckpoints.length > 0 ||
    Boolean(nextTarget) ||
    Boolean(finalZone);

  return (
    <div className="relative w-full h-80 rounded-2xl overflow-hidden border border-slate-800 shadow-inner">
      <MapContainer
        center={initialCenter}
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
          <Marker key={`val-${cp.id}`} position={[cp.lat, cp.lng]} icon={checkpointIcon}>
            <Popup>
              <strong>✅ {cp.name}</strong> (+{cp.points} pts)
            </Popup>
          </Marker>
        ))}

        {/* Balises publiques à trouver dès le départ */}
        {publicCheckpoints.map((cp) => (
          <Marker key={`pub-${cp.id}`} position={[cp.lat, cp.lng]} icon={publicIcon}>
            <Popup>
              <strong>🌍 {cp.name}</strong> (Balise publique)
              <br />+{cp.points} pts — Scanne le QR / NFC sur place !
            </Popup>
          </Marker>
        ))}

        {/* Balises privées révélées après scan d'un QR / NFC lié */}
        {revealedCheckpoints.map((cp) => (
          <div key={`rev-${cp.id}`}>
            <Circle
              center={[cp.lat, cp.lng]}
              radius={75}
              pathOptions={{
                color: '#a855f7',
                fillColor: '#a855f7',
                fillOpacity: 0.2,
                weight: 2,
              }}
            />
            <Marker position={[cp.lat, cp.lng]} icon={revealedIcon}>
              <Popup>
                <strong>🔓 {cp.name}</strong> (Révélée !)
                <br />+{cp.points} pts — Zone de validation 75m
              </Popup>
            </Marker>
          </div>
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

        <MapControls userPos={userPos} focusTarget={focusTarget} />
      </MapContainer>

      {/* Légende compacte */}
      {hasLegend && (
        <div className="absolute bottom-4 left-3 z-[1000] bg-slate-950/85 backdrop-blur-sm border border-slate-800 rounded-xl px-2.5 py-1.5 text-[11px] text-slate-200 space-y-0.5 pointer-events-none">
          {publicCheckpoints.length > 0 && (
            <div className="flex items-center gap-1.5">
              <span className="inline-block w-2.5 h-2.5 rounded-full bg-emerald-500 border border-white" />
              <span>Balise publique</span>
            </div>
          )}
          {revealedCheckpoints.length > 0 && (
            <div className="flex items-center gap-1.5">
              <span className="inline-block w-2.5 h-2.5 rounded-full bg-purple-500 border border-yellow-200" />
              <span>Balise révélée</span>
            </div>
          )}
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
