export function getDistanceMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const R = 6371e3;
  const toRad = (deg: number) => (deg * Math.PI) / 180;

  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);

  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);

  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c);
}

export type MapCheckpoint = {
  id: string;
  name: string;
  lat: number;
  lng: number;
  points: number;
  is_final?: boolean;
  is_public?: boolean;
};

export type TargetZone = {
  lat: number;
  lng: number;
  radius: number;
  label?: string;
};

export function getFinalZoneRadius(validatedCount: number): number {
  if (validatedCount >= 8) return 30;
  if (validatedCount >= 5) return 100;
  return 300;
}
