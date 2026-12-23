import { getDistanceMeters } from './distance';

// Centre de référence : San Sicario Alto / Domaine Via Lattea
export const SAN_SICARIO_CENTER = {
  lat: 44.958,
  lng: 6.803,
};

// Rayon large autour de la station pour éviter les faux positifs sur les pistes voisines
// tout en détectant clairement des coordonnées de test (Paris, Lyon, 0/0, erreur de saisie).
export const SAN_SICARIO_RADIUS_METERS = 15000;

export type BeaconZoneStatus = {
  hasCoords: boolean;
  inZone: boolean;
  distanceMeters: number | null;
};

export function getBeaconZoneStatus(
  latitude: number | null | undefined,
  longitude: number | null | undefined
): BeaconZoneStatus {
  if (
    latitude == null ||
    longitude == null ||
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude)
  ) {
    return { hasCoords: false, inZone: false, distanceMeters: null };
  }

  const distanceMeters = getDistanceMeters(
    SAN_SICARIO_CENTER.lat,
    SAN_SICARIO_CENTER.lng,
    latitude,
    longitude
  );

  return {
    hasCoords: true,
    inZone: distanceMeters <= SAN_SICARIO_RADIUS_METERS,
    distanceMeters,
  };
}

export function formatTimeShortFR(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}h${mm}`;
}

export function formatDateTimeFR(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('fr-FR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function formatDurationFR(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return '—';
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (hours > 0) {
    return `${hours}h ${String(minutes).padStart(2, '0')}m ${String(seconds).padStart(2, '0')}s`;
  }
  if (minutes > 0) {
    return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
  }
  return `${seconds}s`;
}
