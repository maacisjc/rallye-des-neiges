export interface LoopBeaconInput {
  id: string;
  loop_order?: number | null;
  is_start_point?: boolean | null;
  is_arrival?: boolean | null;
  created_at?: string | null;
}

export interface RouteFlow {
  startBeaconId: string;
  startIndex: number;
  direction: 1 | -1;
  beaconOrder: string[];
}

export function sortCourseBeacons<T extends LoopBeaconInput>(beacons: T[]): T[] {
  return beacons
    .filter((b) => !b.is_arrival)
    .slice()
    .sort((a, b) => {
      const ordA = typeof a.loop_order === 'number' ? a.loop_order : Number.MAX_SAFE_INTEGER;
      const ordB = typeof b.loop_order === 'number' ? b.loop_order : Number.MAX_SAFE_INTEGER;
      if (ordA !== ordB) return ordA - ordB;
      const tsA = a.created_at ? new Date(a.created_at).getTime() : 0;
      const tsB = b.created_at ? new Date(b.created_at).getTime() : 0;
      if (tsA !== tsB) return tsA - tsB;
      return a.id.localeCompare(b.id);
    });
}

export function getLoopStartIndices(orderedBeacons: LoopBeaconInput[]): number[] {
  const n = orderedBeacons.length;
  if (n === 0) return [];

  const marked: number[] = [];
  for (let i = 0; i < n; i++) {
    if (orderedBeacons[i].is_start_point) {
      marked.push(i);
    }
  }
  if (marked.length > 0) {
    return marked.slice(0, 4);
  }

  // Fallback équitable si l'admin n'a pas encore coché de points de départ : jusqu'à 4 points espacés
  const count = Math.min(4, n);
  const auto: number[] = [];
  for (let k = 0; k < count; k++) {
    auto.push(Math.floor((k * n) / count));
  }
  return auto;
}

export function buildLoopOrder(
  orderedBeaconIds: string[],
  startIndex: number,
  direction: 1 | -1
): string[] {
  const n = orderedBeaconIds.length;
  if (n === 0) return [];
  const result: string[] = [];
  for (let offset = 0; offset < n; offset++) {
    const idx =
      direction === 1
        ? (startIndex + offset) % n
        : (startIndex - offset + n * 2) % n;
    result.push(orderedBeaconIds[idx]);
  }
  return result;
}

export function buildAvailableFlows(
  beacons: LoopBeaconInput[],
  allowReverse: boolean
): RouteFlow[] {
  const ordered = sortCourseBeacons(beacons);
  const ids = ordered.map((b) => b.id);
  const n = ids.length;
  if (n === 0) return [];

  const startIndices = getLoopStartIndices(ordered);
  const flows: RouteFlow[] = [];

  // Tour 1 : tous les points de départ en sens horaire (+1)
  for (const s of startIndices) {
    flows.push({
      startBeaconId: ids[s],
      startIndex: s,
      direction: 1,
      beaconOrder: buildLoopOrder(ids, s, 1),
    });
  }

  // Tour 2 : tous les points de départ en sens anti-horaire (-1) si autorisé et boucle >= 3 balises
  if (allowReverse && n >= 3) {
    for (const s of startIndices) {
      flows.push({
        startBeaconId: ids[s],
        startIndex: s,
        direction: -1,
        beaconOrder: buildLoopOrder(ids, s, -1),
      });
    }
  }

  return flows;
}

export function detectRouteDirection(
  orderedBeaconIds: string[],
  teamOrder: string[]
): 1 | -1 | null {
  if (orderedBeaconIds.length < 3 || teamOrder.length < 2) return null;
  const firstIdx = orderedBeaconIds.indexOf(teamOrder[0]);
  const secondIdx = orderedBeaconIds.indexOf(teamOrder[1]);
  if (firstIdx === -1 || secondIdx === -1) return null;
  const n = orderedBeaconIds.length;
  if ((firstIdx + 1) % n === secondIdx) return 1;
  if ((firstIdx - 1 + n) % n === secondIdx) return -1;
  return null;
}

export function pickLeastUsedFlow(
  flows: RouteFlow[],
  existingTeamOrders: string[][],
  orderedBeaconIds: string[]
): RouteFlow {
  const counts = new Map<string, number>();
  for (const f of flows) {
    counts.set(`${f.startBeaconId}:${f.direction}`, 0);
  }

  for (const ord of existingTeamOrders) {
    if (!Array.isArray(ord) || ord.length === 0) continue;
    const startId = ord[0];
    const dir = detectRouteDirection(orderedBeaconIds, ord) ?? 1;
    const key = `${startId}:${dir}`;
    if (counts.has(key)) {
      counts.set(key, (counts.get(key) ?? 0) + 1);
    } else {
      const cwKey = `${startId}:1`;
      if (counts.has(cwKey)) {
        counts.set(cwKey, (counts.get(cwKey) ?? 0) + 1);
      }
    }
  }

  let bestFlow = flows[0];
  let bestCount = Number.POSITIVE_INFINITY;
  for (const f of flows) {
    const c = counts.get(`${f.startBeaconId}:${f.direction}`) ?? 0;
    if (c < bestCount) {
      bestCount = c;
      bestFlow = f;
    }
  }
  return bestFlow;
}
