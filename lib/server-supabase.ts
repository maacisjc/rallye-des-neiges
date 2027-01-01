import { createHmac, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { getDistanceMeters } from '@/lib/distance';

export const TEAM_COOKIE_NAME = 'rallye_team_session';
export const ADMIN_COOKIE_NAME = 'rallye_admin_session';

type BeaconRow = {
  id: string;
  name: string;
  token: string;
  latitude: number | null;
  longitude: number | null;
  altitude?: number | null;
  loop_order?: number | null;
  is_start_point?: boolean;
  is_arrival?: boolean;
  created_at: string;
};

type ClueRow = {
  id: string;
  step_number: number;
  content: string;
  category?: 'detail' | 'zone';
  created_at: string;
};

type TeamRow = {
  id: string;
  name: string;
  password: string;
  current_step: number;
  beacon_order: string[];
  is_test: boolean;
  finished_at?: string | null;
  created_at: string;
};

type GameStateRow = {
  id: number;
  status: 'waiting' | 'running' | 'finished';
  is_frozen: boolean;
  is_final_unlocked: boolean;
  started_at: string | null;
  updated_at: string;
};

type GameSettingsRow = {
  id: number;
  phase?: 'preparation' | 'lobby' | 'running' | 'finished';
  planned_start_time: string | null;
  planned_end_time?: string | null;
  is_started: boolean;
  registrations_open: boolean;
  allow_reverse?: boolean;
  broadcast_message?: string | null;
  broadcast_updated_at?: string | null;
  gps_penalty_minutes?: number;
  updated_at: string;
};

type ScanRow = {
  id: string;
  team_id: string;
  beacon_id: string | null;
  step_number: number | null;
  is_arrival_scan?: boolean;
  validated_by_admin: boolean;
  admin_note: string | null;
  scanned_at: string;
  scan_latitude: number | null;
  scan_longitude: number | null;
  scan_accuracy: number | null;
  distance_meters: number | null;
  gps_alert: boolean;
  gps_alert_reason: string | null;
  gps_alert_confirmed?: boolean;
  penalty_minutes?: number;
  client_id?: string | null;
  server_received_at?: string;
};

type MockTables = {
  beacons: BeaconRow[];
  clues: ClueRow[];
  teams: TeamRow[];
  scans: ScanRow[];
  game_state: GameStateRow[];
  game_settings: GameSettingsRow[];
  lobby_teams: Array<{ name: string }>;
};

type TableName = keyof MockTables;
type GenericRow = Record<string, unknown>;

type QueryError = {
  code?: string;
  message: string;
};

type QueryResult<T = unknown> = {
  data: T;
  error: QueryError | null;
};

type RateLimitEntry = {
  count: number;
  resetAt: number;
};

const globalForServer = globalThis as typeof globalThis & {
  __rallyeMockDb?: MockTables;
  __rallyeSessionSecret?: Buffer;
  __rallyeClaimedAdminHash?: string | null;
  __rallyeRateLimitMap?: Map<string, RateLimitEntry>;
  __rallyeServiceSupabase?: { key: string; client: SupabaseClient };
};

export function evaluateScanGps(params: {
  beaconLat: number | null;
  beaconLng: number | null;
  scanLat: number | null;
  scanLng: number | null;
  scanAccuracy: number | null;
  gpsStatus: string | null;
}): {
  distanceMeters: number | null;
  gpsAlert: boolean;
  gpsAlertReason: string | null;
} {
  const { beaconLat, beaconLng, scanLat, scanLng, scanAccuracy, gpsStatus } = params;

  if (
    scanLat === null ||
    scanLng === null ||
    Number.isNaN(scanLat) ||
    Number.isNaN(scanLng)
  ) {
    let reason = 'GPS indisponible lors du scan';
    if (gpsStatus === 'denied') {
      reason = 'GPS refusé par le joueur';
    } else if (gpsStatus === 'timeout') {
      reason = 'GPS trop lent (>5 s)';
    } else if (gpsStatus === 'unsupported') {
      reason = 'GPS non supporté sur cet appareil';
    }
    return {
      distanceMeters: null,
      gpsAlert: true,
      gpsAlertReason: reason,
    };
  }

  if (
    beaconLat !== null &&
    beaconLng !== null &&
    !Number.isNaN(beaconLat) &&
    !Number.isNaN(beaconLng)
  ) {
    const distanceMeters = getDistanceMeters(scanLat, scanLng, beaconLat, beaconLng);
    const rawAccuracy =
      scanAccuracy !== null && !Number.isNaN(scanAccuracy) && scanAccuracy > 0
        ? Math.round(scanAccuracy)
        : 0;
    const accuracyBonus = Math.min(rawAccuracy, 250);
    const thresholdMeters = 200 + accuracyBonus;

    if (scanAccuracy !== null && !Number.isNaN(scanAccuracy) && scanAccuracy > 250) {
      return {
        distanceMeters,
        gpsAlert: true,
        gpsAlertReason: `Précision GPS faible : ±${rawAccuracy} m (plafond 250 m), distance ${distanceMeters} m`,
      };
    }

    if (distanceMeters > thresholdMeters) {
      return {
        distanceMeters,
        gpsAlert: true,
        gpsAlertReason: `Distance suspecte : ${distanceMeters} m (seuil ${thresholdMeters} m)`,
      };
    }

    return {
      distanceMeters,
      gpsAlert: false,
      gpsAlertReason: null,
    };
  }

  if (scanAccuracy !== null && !Number.isNaN(scanAccuracy) && scanAccuracy > 250) {
    return {
      distanceMeters: null,
      gpsAlert: true,
      gpsAlertReason: `Précision GPS faible : ±${Math.round(scanAccuracy)} m (plafond 250 m)`,
    };
  }

  return {
    distanceMeters: null,
    gpsAlert: false,
    gpsAlertReason: null,
  };
}

function createSeededMockDb(): MockTables {
  const now = new Date();
  const ts = (offsetMs: number) => new Date(now.getTime() + offsetMs).toISOString();

  const b1: BeaconRow = {
    id: '11111111-1111-4111-8111-111111111101',
    name: 'Balise 1 — Front de Neige',
    token: 'aaaa1111-1111-4111-8111-111111111101',
    latitude: 44.9582,
    longitude: 6.8031,
    altitude: null,
    loop_order: 1,
    is_start_point: true,
    is_arrival: false,
    created_at: ts(-40000),
  };
  const b2: BeaconRow = {
    id: '11111111-1111-4111-8111-111111111102',
    name: 'Balise 2 — Télésiège Soleil',
    token: 'aaaa1111-1111-4111-8111-111111111102',
    latitude: 44.9615,
    longitude: 6.8085,
    altitude: null,
    loop_order: 2,
    is_start_point: false,
    is_arrival: false,
    created_at: ts(-30000),
  };
  const b3: BeaconRow = {
    id: '11111111-1111-4111-8111-111111111103',
    name: 'Balise 3 — Sapin Piste Bleue',
    token: 'aaaa1111-1111-4111-8111-111111111103',
    latitude: 44.9554,
    longitude: 6.8062,
    altitude: null,
    loop_order: 3,
    is_start_point: false,
    is_arrival: false,
    created_at: ts(-20000),
  };
  const b4: BeaconRow = {
    id: '11111111-1111-4111-8111-111111111104',
    name: 'Balise 4 — Refuge Panorama',
    token: 'aaaa1111-1111-4111-8111-111111111104',
    latitude: 44.9598,
    longitude: 6.7988,
    altitude: null,
    loop_order: 4,
    is_start_point: false,
    is_arrival: false,
    created_at: ts(-10000),
  };

  const team1Id = '22222222-2222-4222-8222-222222222201';

  return {
    beacons: [b1, b2, b3, b4],
    clues: [
      {
        id: '33333333-3333-4333-8333-333333333301',
        step_number: 1,
        content: 'Premier indice : le fût est caché près d’un chalet en bois face aux pistes.',
        category: 'detail',
        created_at: ts(-40000),
      },
      {
        id: '33333333-3333-4333-8333-333333333302',
        step_number: 2,
        content: 'Deuxième indice : regarde du côté de la terrasse ensoleillée du bas de station.',
        category: 'detail',
        created_at: ts(-30000),
      },
      {
        id: '33333333-3333-4333-8333-333333333303',
        step_number: 3,
        content: 'Troisième indice : le mot de passe du barman commence par "San...".',
        category: 'detail',
        created_at: ts(-20000),
      },
      {
        id: '33333333-3333-4333-8333-333333333304',
        step_number: 4,
        content: 'Indice final : rejoignez le QG CSE sous l’arche d’arrivée !',
        category: 'zone',
        created_at: ts(-10000),
      },
    ],
    teams: [
      {
        id: team1Id,
        name: 'Les Bronzés',
        password: hashPassword('ski2026'),
        current_step: 1,
        beacon_order: [b1.id, b2.id, b3.id, b4.id],
        is_test: false,
        finished_at: null,
        created_at: ts(-50000),
      },
    ],
    scans: [
      {
        id: '44444444-4444-4444-8444-444444444401',
        team_id: team1Id,
        beacon_id: b1.id,
        step_number: 1,
        validated_by_admin: false,
        admin_note: null,
        scanned_at: ts(-5000),
        scan_latitude: 44.9582,
        scan_longitude: 6.8031,
        scan_accuracy: 12,
        distance_meters: 0,
        gps_alert: false,
        gps_alert_reason: null,
      },
    ],
    game_state: [
      {
        id: 1,
        status: 'waiting',
        is_frozen: true,
        is_final_unlocked: false,
        started_at: null,
        updated_at: ts(-10000),
      },
    ],
    game_settings: [
      {
        id: 1,
        planned_start_time: ts(30 * 60 * 1000),
        is_started: false,
        registrations_open: true,
        updated_at: ts(-10000),
      },
    ],
    lobby_teams: [],
  };
}

function getMockDb(): MockTables {
  if (!globalForServer.__rallyeMockDb) {
    globalForServer.__rallyeMockDb = createSeededMockDb();
  }
  return globalForServer.__rallyeMockDb;
}

function projectRow(row: GenericRow, columns?: string): GenericRow {
  if (!columns || columns.trim() === '*') {
    return structuredClone(row);
  }
  const cols = columns
    .split(',')
    .map((c) => c.trim())
    .filter(Boolean);
  const out: GenericRow = {};
  for (const col of cols) {
    if (col in row) {
      out[col] = structuredClone(row[col]);
    }
  }
  return out;
}

class MockQueryBuilder implements PromiseLike<QueryResult> {
  private readonly table: TableName;
  private mode: 'select' | 'insert' | 'update' | 'delete' = 'select';
  private selectCols?: string;
  private insertPayload: GenericRow[] = [];
  private updatePatch: GenericRow = {};
  private filters: Array<(row: GenericRow) => boolean> = [];
  private orders: Array<{ column: string; ascending: boolean }> = [];
  private limitCount?: number;
  private singleMode: 'none' | 'single' | 'maybeSingle' = 'none';

  constructor(table: TableName) {
    this.table = table;
  }

  select(columns = '*'): this {
    this.selectCols = columns;
    return this;
  }

  insert(payload: GenericRow | GenericRow[]): this {
    this.mode = 'insert';
    this.insertPayload = Array.isArray(payload) ? payload : [payload];
    return this;
  }

  update(patch: GenericRow): this {
    this.mode = 'update';
    this.updatePatch = patch;
    return this;
  }

  delete(): this {
    this.mode = 'delete';
    return this;
  }

  eq(column: string, value: unknown): this {
    this.filters.push((row) => {
      const current = row[column];
      if (Array.isArray(current)) {
        if (value === '{}') return current.length === 0;
        if (Array.isArray(value)) {
          return (
            current.length === value.length &&
            current.every((item, idx) => item === value[idx])
          );
        }
      }
      return current === value;
    });
    return this;
  }

  is(column: string, value: null | boolean): this {
    this.filters.push((row) => {
      const current = row[column];
      if (value === null) return current === null || current === undefined;
      return current === value;
    });
    return this;
  }

  ilike(column: string, pattern: string): this {
    const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*');
    const regex = new RegExp(`^${escaped}$`, 'i');
    this.filters.push((row) => typeof row[column] === 'string' && regex.test(row[column] as string));
    return this;
  }

  in(column: string, values: unknown[]): this {
    const set = new Set(values);
    this.filters.push((row) => set.has(row[column]));
    return this;
  }

  order(column: string, opts?: { ascending?: boolean }): this {
    this.orders.push({ column, ascending: opts?.ascending ?? true });
    return this;
  }

  limit(count: number): this {
    this.limitCount = count;
    return this;
  }

  single(): this {
    this.singleMode = 'single';
    return this;
  }

  maybeSingle(): this {
    this.singleMode = 'maybeSingle';
    return this;
  }

  private execute(): QueryResult {
    const db = getMockDb();
    const rows =
      this.table === 'lobby_teams'
        ? (db.teams
            .map((t) => ({ name: t.name }))
            .sort((a, b) => a.name.localeCompare(b.name, 'fr', { sensitivity: 'base' })) as unknown as GenericRow[])
        : ((db[this.table] ?? []) as unknown as GenericRow[]);

    try {
      if (this.table === 'lobby_teams' && this.mode !== 'select') {
        return { data: null, error: { code: '42501', message: 'lobby_teams is read-only' } };
      }

      if (this.mode === 'insert') {
        const inserted: GenericRow[] = [];
        for (const item of this.insertPayload) {
          const nowIso = new Date().toISOString();
          const newRow: GenericRow = {
            id: randomUUID(),
            created_at: nowIso,
            ...structuredClone(item),
          };
          if (this.table === 'teams') {
            if (newRow.is_test === undefined) newRow.is_test = false;
            if (newRow.finished_at === undefined) newRow.finished_at = null;
          }
          if (this.table === 'beacons') {
            if (!newRow.token) newRow.token = randomUUID();
            if (newRow.is_arrival === undefined) newRow.is_arrival = false;
            if (newRow.is_start_point === undefined) newRow.is_start_point = false;
          }
          if (this.table === 'scans') {
            if (newRow.validated_by_admin === undefined) newRow.validated_by_admin = false;
            if (newRow.admin_note === undefined) newRow.admin_note = null;
            if (newRow.scanned_at === undefined) newRow.scanned_at = nowIso;
            if (newRow.scan_latitude === undefined) newRow.scan_latitude = null;
            if (newRow.scan_longitude === undefined) newRow.scan_longitude = null;
            if (newRow.scan_accuracy === undefined) newRow.scan_accuracy = null;
            if (newRow.distance_meters === undefined) newRow.distance_meters = null;
            if (newRow.gps_alert === undefined) newRow.gps_alert = false;
            if (newRow.gps_alert_reason === undefined) newRow.gps_alert_reason = null;
          }
          rows.push(newRow);
          inserted.push(projectRow(newRow, this.selectCols));
        }

        if (this.singleMode !== 'none') {
          return { data: inserted[0] ?? null, error: null };
        }
        return { data: this.selectCols ? inserted : null, error: null };
      }

      if (this.mode === 'update') {
        const matched = rows.filter((r) => this.filters.every((fn) => fn(r)));
        const updated: GenericRow[] = [];
        for (const row of matched) {
          Object.assign(row, structuredClone(this.updatePatch));
          updated.push(projectRow(row, this.selectCols));
        }
        if (this.singleMode === 'single') {
          if (updated.length === 0) {
            return { data: null, error: { code: 'PGRST116', message: 'Not found' } };
          }
          return { data: updated[0], error: null };
        }
        if (this.singleMode === 'maybeSingle') {
          return { data: updated[0] ?? null, error: null };
        }
        return { data: this.selectCols ? updated : null, error: null };
      }

      if (this.mode === 'delete') {
        const kept: GenericRow[] = [];
        const removed: GenericRow[] = [];
        for (const row of rows) {
          if (this.filters.every((fn) => fn(row))) {
            removed.push(row);
          } else {
            kept.push(row);
          }
        }
        (db[this.table] as unknown as GenericRow[]) = kept;

        if (this.table === 'teams') {
          const removedIds = new Set(removed.map((r) => r.id));
          db.scans = db.scans.filter((s) => !removedIds.has(s.team_id));
        } else if (this.table === 'beacons') {
          const removedIds = new Set(removed.map((r) => r.id));
          db.scans = db.scans.filter((s) => !s.beacon_id || !removedIds.has(s.beacon_id));
        }

        return { data: null, error: null };
      }

      // SELECT
      let result = rows.filter((r) => this.filters.every((fn) => fn(r)));

      if (this.orders.length > 0) {
        result = [...result].sort((a, b) => {
          for (const ord of this.orders) {
            const va = a[ord.column];
            const vb = b[ord.column];
            if (va === vb) continue;
            if (va === null || va === undefined) return ord.ascending ? -1 : 1;
            if (vb === null || vb === undefined) return ord.ascending ? 1 : -1;
            const cmp = va < vb ? -1 : 1;
            return ord.ascending ? cmp : -cmp;
          }
          return 0;
        });
      }

      if (typeof this.limitCount === 'number') {
        result = result.slice(0, this.limitCount);
      }

      const projected = result.map((r) => projectRow(r, this.selectCols));
      if (this.singleMode === 'single') {
        if (projected.length === 0) {
          return { data: null, error: { code: 'PGRST116', message: 'Not found' } };
        }
        return { data: projected[0], error: null };
      }
      if (this.singleMode === 'maybeSingle') {
        return { data: projected[0] ?? null, error: null };
      }
      return { data: projected, error: null };
    } catch (err) {
      return {
        data: null,
        error: { message: err instanceof Error ? err.message : 'Mock DB error' },
      };
    }
  }

  then<TResult1 = QueryResult, TResult2 = never>(
    onfulfilled?: ((value: QueryResult) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null
  ): Promise<TResult1 | TResult2> {
    return Promise.resolve(this.execute()).then(onfulfilled, onrejected);
  }
}

function executeMockRpc(fnName: string, params: GenericRow = {}): Promise<QueryResult> {
  const db = getMockDb();

  if (fnName === 'get_team_dashboard_state') {
    const teamId = String(params.p_team_id || '');
    const team = db.teams.find((t) => t.id === teamId);
    if (!team) {
      return Promise.resolve({ data: { found: false }, error: null });
    }

    const settings = db.game_settings[0] ?? {
      id: 1,
      planned_start_time: null,
      is_started: false,
      registrations_open: true,
      updated_at: null,
    };
    const state = db.game_state[0] ?? {
      id: 1,
      status: settings.is_started ? ('running' as const) : ('waiting' as const),
      is_frozen: !settings.is_started,
      is_final_unlocked: false,
      started_at: null,
      updated_at: new Date().toISOString(),
    };
    const isTest = Boolean(team.is_test);
    const canAccessGame = settings.is_started || isTest || state.status === 'finished';

    if (!canAccessGame) {
      return Promise.resolve({
        data: {
          found: true,
          team: {
            id: team.id,
            name: team.name,
            current_step: 0,
            total_steps: 0,
            is_test: false,
          },
          activeBeacon: null,
          validatedBeacons: [],
          unlockedClues: [],
          isCompleted: false,
          gameStatus: 'waiting',
          gameSettings: {
            planned_start_time: settings.planned_start_time,
            is_started: settings.is_started,
            registrations_open: settings.registrations_open,
            updated_at: settings.updated_at,
          },
        },
        error: null,
      });
    }

    const totalSteps = team.beacon_order.length;
    const currentStep = Math.min(Math.max(team.current_step, 0), totalSteps);
    const beaconById = new Map(db.beacons.map((b) => [b.id, b]));

    const activeBeaconRow =
      currentStep < totalSteps ? beaconById.get(team.beacon_order[currentStep]) ?? null : null;
    const activeBeacon = activeBeaconRow
      ? {
          id: activeBeaconRow.id,
          name: activeBeaconRow.name,
          latitude: activeBeaconRow.latitude,
          longitude: activeBeaconRow.longitude,
        }
      : null;

    const scanByStep = new Map(
      db.scans
        .filter((s) => s.team_id === team.id && typeof s.step_number === 'number')
        .map((s) => [s.step_number as number, s.scanned_at])
    );

    const validatedBeacons = [];
    for (let i = 0; i < currentStep; i++) {
      const b = beaconById.get(team.beacon_order[i]);
      if (b) {
        validatedBeacons.push({
          id: b.id,
          name: b.name,
          latitude: b.latitude,
          longitude: b.longitude,
          step_number: i + 1,
          scanned_at: scanByStep.get(i + 1),
        });
      }
    }

    const unlockedClues = db.clues
      .filter((c) => c.step_number >= 1 && c.step_number <= currentStep)
      .sort((a, b) => a.step_number - b.step_number)
      .map((c) => ({ step_number: c.step_number, content: c.content }));

    return Promise.resolve({
      data: {
        found: true,
        team: {
          id: team.id,
          name: team.name,
          current_step: currentStep,
          total_steps: totalSteps,
          is_test: isTest,
        },
        activeBeacon,
        validatedBeacons,
        unlockedClues,
        isCompleted: totalSteps > 0 && currentStep >= totalSteps,
        gameStatus: isTest && !settings.is_started ? 'running' : state.status,
        gameSettings: {
          planned_start_time: settings.planned_start_time,
          is_started: settings.is_started,
          registrations_open: settings.registrations_open,
          updated_at: settings.updated_at,
        },
      },
      error: null,
    });
  }

  if (fnName === 'validate_beacon_scan') {
    const teamId = String(params.p_team_id || '');
    const token = String(params.p_token || '');
    const nowDate = new Date();
    const nowIso = nowDate.toISOString();
    const scannedAtRaw =
      typeof params.p_scanned_at === 'string' && params.p_scanned_at
        ? params.p_scanned_at
        : nowIso;
    const scanLat =
      typeof params.p_scan_lat === 'number' && !Number.isNaN(params.p_scan_lat)
        ? params.p_scan_lat
        : null;
    const scanLng =
      typeof params.p_scan_lng === 'number' && !Number.isNaN(params.p_scan_lng)
        ? params.p_scan_lng
        : null;
    const scanAccuracy =
      typeof params.p_scan_accuracy === 'number' && !Number.isNaN(params.p_scan_accuracy)
        ? params.p_scan_accuracy
        : null;
    const gpsStatus = typeof params.p_gps_status === 'string' ? params.p_gps_status : null;
    const clientId = typeof params.p_client_id === 'string' ? params.p_client_id : null;

    const team = db.teams.find((t) => t.id === teamId);
    if (!team) {
      return Promise.resolve({
        data: {
          status: 401,
          requireAuth: true,
          error: 'Équipe introuvable. Reconnecte-toi à ton équipe.',
        },
        error: null,
      });
    }

    const orderLen = team.beacon_order.length;

    if (clientId) {
      const existingScan = db.scans.find(
        (s) => s.team_id === team.id && s.client_id === clientId
      );
      if (existingScan) {
        const existingBeacon = existingScan.beacon_id
          ? db.beacons.find((b) => b.id === existingScan.beacon_id)
          : null;
        if (existingScan.is_arrival_scan) {
          return Promise.resolve({
            data: {
              status: 200,
              success: true,
              idempotent: true,
              isArrival: true,
              stepNumber: team.current_step,
              totalSteps: orderLen,
              beaconName: existingBeacon?.name ?? 'Arrivée — Fût',
              clue: null,
              clueCategory: null,
              nextBeacon: null,
              finishedAt: existingScan.scanned_at,
              isCompleted: true,
            },
            error: null,
          });
        }

        const existingStep = existingScan.step_number ?? 0;
        const existingClueRow = db.clues.find((c) => c.step_number === existingStep);
        const nextRow =
          existingStep > 0 && existingStep < orderLen
            ? db.beacons.find((b) => b.id === team.beacon_order[existingStep]) ?? null
            : null;
        return Promise.resolve({
          data: {
            status: 200,
            success: true,
            idempotent: true,
            isArrival: false,
            stepNumber: existingStep,
            totalSteps: orderLen,
            beaconName: existingBeacon?.name ?? 'Balise',
            clue: existingClueRow?.content ?? null,
            clueCategory: existingClueRow?.category ?? 'detail',
            nextBeacon: nextRow
              ? {
                  id: nextRow.id,
                  name: nextRow.name,
                  latitude: nextRow.latitude,
                  longitude: nextRow.longitude,
                  altitude: nextRow.altitude ?? null,
                }
              : null,
            finishedAt: team.finished_at ?? null,
            isCompleted: existingStep >= orderLen,
          },
          error: null,
        });
      }
    }

    const nowMs = nowDate.getTime();
    const settings = db.game_settings[0];
    const state = db.game_state[0];
    const isStarted = Boolean(settings?.is_started);
    const isFrozen = Boolean(state?.is_frozen);
    const isTest = Boolean(team.is_test);
    if (state?.status === 'finished' && !isTest) {
      return Promise.resolve({
        data: { status: 423, error: 'Le rallye est terminé.' },
        error: null,
      });
    }
    if ((!isStarted || isFrozen) && !isTest) {
      return Promise.resolve({
        data: { status: 423, error: "Le rallye n'a pas encore commencé." },
        error: null,
      });
    }

    const beacon = db.beacons.find((b) => b.token === token);
    if (!beacon) {
      return Promise.resolve({
        data: { status: 404, error: 'Balise inconnue ou puce NFC non reconnue.' },
        error: null,
      });
    }

    if (team.finished_at) {
      return Promise.resolve({
        data: {
          status: 409,
          error: 'Arrivée déjà validée ! Votre chrono est arrêté.',
        },
        error: null,
      });
    }

    if (orderLen === 0) {
      return Promise.resolve({
        data: { status: 400, error: "Aucun parcours n'a encore été généré pour ton équipe." },
        error: null,
      });
    }

    if (!beacon.is_arrival) {
      if (team.current_step >= orderLen) {
        return Promise.resolve({
          data: {
            status: 409,
            error:
              'Toutes vos balises de parcours sont validées ! Utilisez vos indices pour trouver la balise Arrivée (le Fût).',
          },
          error: null,
        });
      }

      const expectedId = team.beacon_order[team.current_step];
      if (beacon.id !== expectedId) {
        const alreadyValidated = team.beacon_order.slice(0, team.current_step).includes(beacon.id);
        return Promise.resolve({
          data: {
            status: alreadyValidated ? 409 : 403,
            error: alreadyValidated
              ? 'Balise déjà validée ! Cherche ta prochaine balise sur la carte.'
              : 'Mauvaise balise ! Cette balise ne correspond pas à votre objectif actuel.',
          },
          error: null,
        });
      }
    }

    // Rate-limit côté DB par équipe (3 s entre deux scans non-admin, après idempotence et contrôles d'état)
    let latestRecentMs = 0;
    for (const s of db.scans) {
      if (s.team_id !== team.id || s.validated_by_admin) continue;
      const srvMs = new Date(s.server_received_at ?? s.scanned_at).getTime();
      if (Number.isFinite(srvMs) && nowMs - srvMs < 3000 && srvMs > latestRecentMs) {
        latestRecentMs = srvMs;
      }
    }
    if (latestRecentMs > 0) {
      const retryAfterSec = Math.max(1, Math.ceil((3000 - (nowMs - latestRecentMs)) / 1000));
      return Promise.resolve({
        data: {
          status: 429,
          code: 'rate_limited',
          retryAfterSec,
          error: 'Scans trop rapprochés. Patiente quelques secondes avant de réessayer.',
        },
        error: null,
      });
    }

    const geoEval = evaluateScanGps({
      beaconLat: beacon.latitude,
      beaconLng: beacon.longitude,
      scanLat,
      scanLng,
      scanAccuracy,
      gpsStatus,
    });

    const parsedScannedMs = new Date(scannedAtRaw).getTime();
    let effectiveScannedAt =
      Number.isFinite(parsedScannedMs) && parsedScannedMs <= nowMs + 15_000
        ? new Date(parsedScannedMs).toISOString()
        : nowIso;
    let gpsAlert = geoEval.gpsAlert;
    let gpsAlertReason = geoEval.gpsAlertReason;
    if (!Number.isFinite(parsedScannedMs) || parsedScannedMs > nowMs + 15_000) {
      effectiveScannedAt = nowIso;
      gpsAlert = true;
      gpsAlertReason = gpsAlertReason
        ? `${gpsAlertReason} • Horodatage client hors bornes`
        : 'Horodatage client hors bornes (remplacé par heure serveur)';
    }

    // Cas spécial : balise Arrivée (Fût), scannable à tout moment du parcours (anticipée ou normale)
    if (beacon.is_arrival) {
      const alreadyArrived = db.scans.some((s) => s.team_id === team.id && s.is_arrival_scan);
      if (alreadyArrived) {
        return Promise.resolve({
          data: {
            status: 409,
            error: 'Arrivée déjà validée ! Votre chrono est arrêté.',
          },
          error: null,
        });
      }

      db.scans.push({
        id: randomUUID(),
        team_id: team.id,
        beacon_id: beacon.id,
        step_number: null,
        is_arrival_scan: true,
        validated_by_admin: false,
        admin_note: null,
        scanned_at: effectiveScannedAt,
        server_received_at: nowIso,
        client_id: clientId,
        scan_latitude: scanLat,
        scan_longitude: scanLng,
        scan_accuracy: scanAccuracy,
        distance_meters: geoEval.distanceMeters,
        gps_alert: gpsAlert,
        gps_alert_reason: gpsAlertReason,
      });

      team.finished_at = effectiveScannedAt;

      return Promise.resolve({
        data: {
          status: 200,
          success: true,
          idempotent: false,
          isArrival: true,
          stepNumber: team.current_step,
          totalSteps: orderLen,
          beaconName: beacon.name,
          clue: null,
          clueCategory: null,
          nextBeacon: null,
          finishedAt: effectiveScannedAt,
          isCompleted: true,
        },
        error: null,
      });
    }

    // Ordre déjà validé avant le rate-limit DB ci-dessus

    const nextStep = team.current_step + 1;
    team.current_step = nextStep;
    db.scans.push({
      id: randomUUID(),
      team_id: team.id,
      beacon_id: beacon.id,
      step_number: nextStep,
      is_arrival_scan: false,
      validated_by_admin: false,
      admin_note: null,
      scanned_at: effectiveScannedAt,
      server_received_at: nowIso,
      client_id: clientId,
      scan_latitude: scanLat,
      scan_longitude: scanLng,
      scan_accuracy: scanAccuracy,
      distance_meters: geoEval.distanceMeters,
      gps_alert: gpsAlert,
      gps_alert_reason: gpsAlertReason,
    });

    const clueRow = db.clues.find((c) => c.step_number === nextStep);
    const nextBeaconRow =
      nextStep < orderLen
        ? db.beacons.find((b) => b.id === team.beacon_order[nextStep]) ?? null
        : null;

    return Promise.resolve({
      data: {
        status: 200,
        success: true,
        idempotent: false,
        isArrival: false,
        stepNumber: nextStep,
        totalSteps: orderLen,
        beaconName: beacon.name,
        clue: clueRow?.content ?? null,
        clueCategory: clueRow?.category ?? null,
        nextBeacon: nextBeaconRow
          ? {
              id: nextBeaconRow.id,
              name: nextBeaconRow.name,
              latitude: nextBeaconRow.latitude,
              longitude: nextBeaconRow.longitude,
              altitude: nextBeaconRow.altitude ?? null,
            }
          : null,
        finishedAt: null,
        isCompleted: nextStep >= orderLen,
      },
      error: null,
    });
  }

  if (fnName === 'force_validate_arrival') {
    const teamId = String(params.p_team_id || '');
    const note =
      typeof params.p_admin_note === 'string' && params.p_admin_note.trim()
        ? params.p_admin_note.trim()
        : 'Validation manuelle Arrivée (admin)';

    const team = db.teams.find((t) => t.id === teamId);
    if (!team) {
      return Promise.resolve({
        data: { status: 404, error: 'Équipe introuvable.' },
        error: null,
      });
    }
    if (team.finished_at) {
      return Promise.resolve({
        data: { status: 409, error: 'Cette équipe a déjà validé son Arrivée.' },
        error: null,
      });
    }
    const orderLen = team.beacon_order.length;
    if (orderLen === 0) {
      return Promise.resolve({
        data: { status: 400, error: 'Aucun parcours attribué à cette équipe.' },
        error: null,
      });
    }
    if (db.scans.some((s) => s.team_id === team.id && s.is_arrival_scan)) {
      return Promise.resolve({
        data: { status: 409, error: "Un scan d'Arrivée existe déjà pour cette équipe." },
        error: null,
      });
    }
    const arrivalBeacon = db.beacons.find((b) => b.is_arrival);
    if (!arrivalBeacon) {
      return Promise.resolve({
        data: {
          status: 400,
          code: 'no_arrival_beacon',
          error:
            "Aucune balise Arrivée (is_arrival = true) n'est configurée. Crée ou définis d'abord une balise Arrivée.",
        },
        error: null,
      });
    }

    const nowIso = new Date().toISOString();
    db.scans.push({
      id: randomUUID(),
      team_id: team.id,
      beacon_id: arrivalBeacon.id,
      step_number: null,
      is_arrival_scan: true,
      validated_by_admin: true,
      admin_note: note,
      scanned_at: nowIso,
      server_received_at: nowIso,
      scan_latitude: null,
      scan_longitude: null,
      scan_accuracy: null,
      distance_meters: null,
      gps_alert: false,
      gps_alert_reason: null,
    });
    team.finished_at = nowIso;

    return Promise.resolve({
      data: {
        status: 200,
        success: true,
        teamId: team.id,
        teamName: team.name,
        beaconName: arrivalBeacon.name,
        finishedAt: nowIso,
        stepNumber: team.current_step,
        totalSteps: orderLen,
      },
      error: null,
    });
  }

  if (fnName === 'swap_clue_steps') {
    const clueA = db.clues.find((c) => c.id === params.p_clue_a);
    const clueB = db.clues.find((c) => c.id === params.p_clue_b);
    if (!clueA || !clueB) {
      return Promise.resolve({ data: null, error: { message: 'Indice introuvable' } });
    }
    const tmp = clueA.step_number;
    clueA.step_number = clueB.step_number;
    clueB.step_number = tmp;
    return Promise.resolve({ data: null, error: null });
  }

  if (fnName === 'assign_team_routes') {
    const routes = Array.isArray(params.p_routes)
      ? (params.p_routes as Array<{ teamId: string; beaconOrder: string[] }>)
      : [];
    db.scans = [];
    for (const item of routes) {
      const team = db.teams.find((t) => t.id === item.teamId);
      if (team) {
        team.beacon_order = [...item.beaconOrder];
        team.current_step = 0;
      }
    }
    return Promise.resolve({ data: null, error: null });
  }

  if (fnName === 'force_advance_step') {
    const teamId = String(params.p_team_id || '');
    const note =
      typeof params.p_admin_note === 'string' && params.p_admin_note.trim()
        ? params.p_admin_note.trim()
        : 'Validation manuelle admin';

    const team = db.teams.find((t) => t.id === teamId);
    if (!team) {
      return Promise.resolve({
        data: { status: 404, error: 'Équipe introuvable.' },
        error: null,
      });
    }

    const orderLen = team.beacon_order.length;
    if (orderLen === 0) {
      return Promise.resolve({
        data: { status: 400, error: 'Aucun parcours attribué à cette équipe.' },
        error: null,
      });
    }
    if (team.current_step >= orderLen) {
      return Promise.resolve({
        data: { status: 409, error: 'Parcours déjà terminé pour cette équipe.' },
        error: null,
      });
    }

    const expectedId = team.beacon_order[team.current_step];
    const nextStep = team.current_step + 1;
    const beaconName = db.beacons.find((b) => b.id === expectedId)?.name ?? 'Balise';
    team.current_step = nextStep;

    db.scans.push({
      id: randomUUID(),
      team_id: team.id,
      beacon_id: expectedId,
      step_number: nextStep,
      validated_by_admin: true,
      admin_note: note,
      scanned_at: new Date().toISOString(),
      scan_latitude: null,
      scan_longitude: null,
      scan_accuracy: null,
      distance_meters: null,
      gps_alert: false,
      gps_alert_reason: null,
    });

    const clue = db.clues.find((c) => c.step_number === nextStep)?.content ?? null;
    return Promise.resolve({
      data: {
        status: 200,
        success: true,
        teamId: team.id,
        teamName: team.name,
        stepNumber: nextStep,
        totalSteps: orderLen,
        beaconName,
        clue,
        isCompleted: nextStep >= orderLen,
      },
      error: null,
    });
  }

  if (fnName === 'delete_beacon_cleanly') {
    const beaconId = String(params.p_beacon_id || '');
    const exists = db.beacons.some((b) => b.id === beaconId);
    if (!exists) {
      return Promise.resolve({
        data: { status: 404, error: 'Balise introuvable.' },
        error: null,
      });
    }

    db.scans = db.scans.filter((s) => s.beacon_id !== beaconId);

    for (const team of db.teams) {
      const removedIndex = team.beacon_order.indexOf(beaconId);
      if (removedIndex === -1) continue;

      const removedPos = removedIndex + 1;
      const oldStep = team.current_step;
      team.beacon_order = team.beacon_order.filter((id) => id !== beaconId);

      if (removedPos <= oldStep) {
        team.current_step = Math.max(0, oldStep - 1);
        db.scans = db.scans.filter(
          (s) => !(s.team_id === team.id && s.step_number === removedPos)
        );
        for (const scan of db.scans) {
          if (scan.team_id === team.id && scan.step_number !== null && scan.step_number > removedPos) {
            scan.step_number -= 1;
          }
        }
      } else {
        team.current_step = Math.min(Math.max(oldStep, 0), team.beacon_order.length);
      }
    }

    db.beacons = db.beacons.filter((b) => b.id !== beaconId);
    return Promise.resolve({
      data: { status: 200, success: true },
      error: null,
    });
  }

  if (fnName === 'set_game_phase') {
    const p = String(params.p_phase || '');
    if (p !== 'preparation' && p !== 'lobby' && p !== 'running' && p !== 'finished') {
      return Promise.resolve({ data: { status: 400, error: 'Phase invalide.' }, error: null });
    }
    const nowIso = new Date().toISOString();
    const isStarted = p === 'running';
    const regOpen = p === 'lobby';
    const status = p === 'running' ? 'running' : p === 'finished' ? 'finished' : 'waiting';
    if (!db.game_settings[0]) {
      db.game_settings.push({
        id: 1,
        phase: p,
        planned_start_time: null,
        planned_end_time: null,
        is_started: isStarted,
        registrations_open: regOpen,
        allow_reverse: true,
        broadcast_message: null,
        broadcast_updated_at: null,
        gps_penalty_minutes: 10,
        updated_at: nowIso,
      });
    } else {
      db.game_settings[0].phase = p;
      db.game_settings[0].is_started = isStarted;
      db.game_settings[0].registrations_open = regOpen;
      db.game_settings[0].updated_at = nowIso;
    }
    db.game_state[0] = {
      id: 1,
      status,
      is_frozen: status !== 'running',
      is_final_unlocked: status === 'finished',
      started_at:
        status === 'running'
          ? db.game_state[0]?.started_at ?? nowIso
          : status === 'waiting'
            ? null
            : db.game_state[0]?.started_at ?? null,
      updated_at: nowIso,
    };
    return Promise.resolve({
      data: {
        status: 200,
        success: true,
        gameState: { status, started_at: db.game_state[0].started_at, updated_at: nowIso },
        gameSettings: db.game_settings[0],
      },
      error: null,
    });
  }

  if (fnName === 'skip_current_beacon') {
    const teamId = String(params.p_team_id || '');
    const team = db.teams.find((t) => t.id === teamId);
    if (!team) {
      return Promise.resolve({ data: { status: 404, error: 'Équipe introuvable.' }, error: null });
    }
    if (team.finished_at) {
      return Promise.resolve({ data: { status: 409, error: 'Arrivée déjà validée.' }, error: null });
    }
    if (team.beacon_order.length - team.current_step < 2) {
      return Promise.resolve({
        data: { status: 409, error: 'Impossible de déplacer la dernière balise restante.' },
        error: null,
      });
    }
    const skippedId = team.beacon_order[team.current_step];
    const nextOrder = [
      ...team.beacon_order.slice(0, team.current_step),
      ...team.beacon_order.slice(team.current_step + 1),
      skippedId,
    ];
    team.beacon_order = nextOrder;
    const skippedName = db.beacons.find((b) => b.id === skippedId)?.name ?? 'Balise';
    const nextName = db.beacons.find((b) => b.id === nextOrder[team.current_step])?.name ?? 'Balise';
    return Promise.resolve({
      data: {
        status: 200,
        success: true,
        teamId: team.id,
        teamName: team.name,
        skippedBeaconName: skippedName,
        nextBeaconName: nextName,
      },
      error: null,
    });
  }

  if (fnName === 'confirm_gps_alert') {
    const scanId = String(params.p_scan_id || '');
    const scan = db.scans.find((s) => s.id === scanId);
    if (!scan) {
      return Promise.resolve({ data: { status: 404, error: 'Scan introuvable.' }, error: null });
    }
    const confirmed = Boolean(params.p_confirmed);
    const defaultPen = db.game_settings[0]?.gps_penalty_minutes ?? 10;
    const applied = confirmed
      ? typeof params.p_penalty_minutes === 'number'
        ? params.p_penalty_minutes
        : defaultPen
      : 0;
    scan.gps_alert_confirmed = confirmed;
    scan.penalty_minutes = applied;
    const total = db.scans
      .filter((s) => s.team_id === scan.team_id && s.gps_alert_confirmed)
      .reduce((acc, s) => acc + (s.penalty_minutes ?? 0), 0);
    return Promise.resolve({
      data: {
        status: 200,
        success: true,
        scanId: scan.id,
        teamId: scan.team_id,
        confirmed,
        penaltyMinutes: applied,
        teamTotalPenaltyMinutes: total,
      },
      error: null,
    });
  }

  if (fnName === 'reorder_beacon_loop') {
    const a = db.beacons.find((b) => b.id === params.p_beacon_a);
    const b = db.beacons.find((x) => x.id === params.p_beacon_b);
    if (!a || !b) {
      return Promise.resolve({ data: { status: 404, error: 'Balise introuvable.' }, error: null });
    }
    const tmp = a.loop_order ?? 0;
    a.loop_order = b.loop_order ?? 0;
    b.loop_order = tmp;
    return Promise.resolve({ data: { status: 200, success: true }, error: null });
  }

  if (fnName === 'delete_clue_cleanly') {
    const clueId = String(params.p_clue_id || '');
    const before = db.clues.length;
    db.clues = db.clues
      .filter((c) => c.id !== clueId)
      .sort((a, b) => a.step_number - b.step_number)
      .map((c, idx) => ({ ...c, step_number: idx + 1 }));
    if (db.clues.length === before) {
      return Promise.resolve({ data: { status: 404, error: 'Indice introuvable.' }, error: null });
    }
    return Promise.resolve({ data: { status: 200, success: true }, error: null });
  }

  if (fnName === 'set_game_settings') {
    const nowIso = new Date().toISOString();
    if (!db.game_settings[0]) {
      db.game_settings.push({
        id: 1,
        planned_start_time: null,
        is_started: false,
        registrations_open: true,
        updated_at: nowIso,
      });
    }
    const row = db.game_settings[0];
    if (typeof params.p_is_started === 'boolean') {
      row.is_started = params.p_is_started;
      if (!db.game_state[0]) {
        db.game_state.push({
          id: 1,
          status: row.is_started ? 'running' : 'waiting',
          is_frozen: !row.is_started,
          is_final_unlocked: false,
          started_at: row.is_started ? nowIso : null,
          updated_at: nowIso,
        });
      } else {
        db.game_state[0].status = row.is_started ? 'running' : 'waiting';
        db.game_state[0].is_frozen = !row.is_started;
        db.game_state[0].is_final_unlocked = false;
        db.game_state[0].started_at = row.is_started
          ? db.game_state[0].started_at ?? nowIso
          : null;
        db.game_state[0].updated_at = nowIso;
      }
    }
    if (typeof params.p_registrations_open === 'boolean') {
      row.registrations_open = params.p_registrations_open;
    }
    if (params.p_clear_planned_start === true) {
      row.planned_start_time = null;
    } else if (typeof params.p_planned_start_time === 'string') {
      row.planned_start_time = params.p_planned_start_time;
    }
    row.updated_at = nowIso;

    return Promise.resolve({
      data: {
        status: 200,
        success: true,
        gameSettings: {
          planned_start_time: row.planned_start_time,
          is_started: row.is_started,
          registrations_open: row.registrations_open,
          updated_at: row.updated_at,
        },
        gameState: {
          status: row.is_started ? 'running' : 'waiting',
          updated_at: nowIso,
        },
      },
      error: null,
    });
  }

  if (fnName === 'set_game_status') {
    const nextStatus = String(params.p_status || '');
    if (nextStatus !== 'waiting' && nextStatus !== 'running' && nextStatus !== 'finished') {
      return Promise.resolve({
        data: { status: 400, error: 'État de partie invalide.' },
        error: null,
      });
    }
    const nowIso = new Date().toISOString();
    const isStarted = nextStatus === 'running';
    db.game_state[0] = {
      id: 1,
      status: nextStatus,
      is_frozen: nextStatus !== 'running',
      is_final_unlocked: nextStatus === 'finished',
      started_at:
        nextStatus === 'running'
          ? db.game_state[0]?.started_at ?? nowIso
          : nextStatus === 'waiting'
            ? null
            : db.game_state[0]?.started_at ?? null,
      updated_at: nowIso,
    };
    if ((nextStatus === 'waiting' || nextStatus === 'running') && db.game_settings[0]) {
      db.game_settings[0].is_started = isStarted;
      db.game_settings[0].updated_at = nowIso;
    }
    return Promise.resolve({
      data: {
        status: 200,
        success: true,
        gameState: { status: nextStatus, updated_at: nowIso },
        isStarted,
      },
      error: null,
    });
  }

  if (fnName === 'set_team_is_test') {
    const teamId = String(params.p_team_id || '');
    const team = db.teams.find((t) => t.id === teamId);
    if (!team) {
      return Promise.resolve({
        data: { status: 404, error: 'Équipe introuvable.' },
        error: null,
      });
    }
    team.is_test = Boolean(params.p_is_test);
    return Promise.resolve({
      data: {
        status: 200,
        success: true,
        team: { id: team.id, name: team.name, is_test: team.is_test },
      },
      error: null,
    });
  }

  if (fnName === 'reset_all_teams_progress') {
    const nowIso = new Date().toISOString();
    const deletedScans = db.scans.length;
    const resetTeams = db.teams.length;
    db.scans = [];
    for (const t of db.teams) {
      t.current_step = 0;
      t.finished_at = null;
    }
    db.game_state[0] = {
      id: 1,
      status: 'waiting',
      is_frozen: true,
      is_final_unlocked: false,
      started_at: null,
      updated_at: nowIso,
    };
    if (db.game_settings[0]) {
      db.game_settings[0].is_started = false;
      db.game_settings[0].updated_at = nowIso;
    }
    return Promise.resolve({
      data: {
        status: 200,
        success: true,
        resetTeams,
        deletedScans,
        gameStatus: 'waiting',
      },
      error: null,
    });
  }

  if (fnName === 'reset_team_progress') {
    const teamId = String(params.p_team_id || '');
    const team = db.teams.find((t) => t.id === teamId);
    if (!team) {
      return Promise.resolve({ data: { status: 404, error: 'Équipe introuvable.' }, error: null });
    }
    const before = db.scans.length;
    db.scans = db.scans.filter((s) => s.team_id !== teamId);
    team.current_step = 0;
    team.finished_at = null;
    return Promise.resolve({
      data: {
        status: 200,
        success: true,
        teamId: team.id,
        teamName: team.name,
        deletedScans: before - db.scans.length,
      },
      error: null,
    });
  }

  if (fnName === 'revert_last_step') {
    const teamId = String(params.p_team_id || '');
    const team = db.teams.find((t) => t.id === teamId);
    if (!team) {
      return Promise.resolve({ data: { status: 404, error: 'Équipe introuvable.' }, error: null });
    }
    if (team.finished_at) {
      const before = db.scans.length;
      db.scans = db.scans.filter((s) => !(s.team_id === team.id && s.is_arrival_scan));
      team.finished_at = null;
      return Promise.resolve({
        data: {
          status: 200,
          success: true,
          teamId: team.id,
          teamName: team.name,
          revertedStep: null,
          revertedArrival: true,
          currentStep: team.current_step,
          deletedScans: before - db.scans.length,
        },
        error: null,
      });
    }
    if (team.current_step <= 0) {
      return Promise.resolve({
        data: { status: 409, error: 'Aucune étape à annuler pour cette équipe.' },
        error: null,
      });
    }
    const deletedStep = team.current_step;
    const before = db.scans.length;
    db.scans = db.scans.filter((s) => !(s.team_id === team.id && s.step_number === deletedStep));
    team.current_step = Math.max(0, deletedStep - 1);
    return Promise.resolve({
      data: {
        status: 200,
        success: true,
        teamId: team.id,
        teamName: team.name,
        revertedStep: deletedStep,
        currentStep: team.current_step,
        deletedScans: before - db.scans.length,
      },
      error: null,
    });
  }

  if (fnName === 'delete_team_cascade') {
    const teamId = String(params.p_team_id || '');
    const team = db.teams.find((t) => t.id === teamId);
    if (!team) {
      return Promise.resolve({ data: { status: 404, error: 'Équipe introuvable.' }, error: null });
    }
    const before = db.scans.length;
    db.scans = db.scans.filter((s) => s.team_id !== teamId);
    db.teams = db.teams.filter((t) => t.id !== teamId);
    return Promise.resolve({
      data: {
        status: 200,
        success: true,
        teamId: team.id,
        teamName: team.name,
        deletedScans: before - db.scans.length,
      },
      error: null,
    });
  }

  return Promise.resolve({
    data: null,
    error: { code: 'PGRST202', message: `Unknown RPC ${fnName}` },
  });
}

function createMockSupabaseClient(): SupabaseClient {
  const client = {
    from: (table: TableName) => new MockQueryBuilder(table),
    rpc: (fnName: string, params?: GenericRow) => executeMockRpc(fnName, params),
  };
  return client as unknown as SupabaseClient;
}

export function getServiceSupabase(): SupabaseClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (url && serviceKey) {
    const cacheKey = `${url}::${serviceKey.slice(0, 12)}`;
    if (globalForServer.__rallyeServiceSupabase?.key === cacheKey) {
      return globalForServer.__rallyeServiceSupabase.client;
    }
    const client = createClient(url, serviceKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    });
    globalForServer.__rallyeServiceSupabase = { key: cacheKey, client };
    return client;
  }
  return createMockSupabaseClient();
}

export function getSessionCookieOptions(req: Request, maxAge: number) {
  const proto = req.headers.get('x-forwarded-proto') || '';
  const origin = req.headers.get('origin') || '';
  const referer = req.headers.get('referer') || '';
  const isHttps =
    proto.includes('https') ||
    req.url.startsWith('https://') ||
    origin.startsWith('https://') ||
    referer.startsWith('https://');

  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: isHttps,
    path: '/',
    maxAge,
  };
}

export function isSameOriginRequest(req: Request): boolean {
  const origin = req.headers.get('origin');
  const host = req.headers.get('x-forwarded-host') || req.headers.get('host');
  if (origin && host) {
    try {
      return new URL(origin).host === host;
    } catch {
      return false;
    }
  }
  const referer = req.headers.get('referer');
  if (referer && host) {
    try {
      return new URL(referer).host === host;
    } catch {
      return false;
    }
  }
  return true;
}

export function getClientIp(req: Request): string {
  const vercelIp = req.headers.get('x-vercel-forwarded-for')?.split(',')[0]?.trim();
  if (vercelIp) return vercelIp;
  const cfIp = req.headers.get('cf-connecting-ip')?.trim();
  if (cfIp) return cfIp;
  const realIp = req.headers.get('x-real-ip')?.trim();
  if (realIp) return realIp;
  const forwarded = req.headers.get('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) return first;
  }
  return 'unknown';
}

export function getResolvedClientIp(req: Request): string | null {
  const ip = getClientIp(req);
  return ip && ip !== 'unknown' ? ip : null;
}

function getRateLimitStore(): Map<string, RateLimitEntry> {
  if (!globalForServer.__rallyeRateLimitMap) {
    globalForServer.__rallyeRateLimitMap = new Map<string, RateLimitEntry>();
  }
  return globalForServer.__rallyeRateLimitMap;
}

export function checkLoginRateLimit(
  key: string,
  maxAttempts = 8,
  windowMs = 5 * 60 * 1000
): { allowed: boolean; retryAfterSec: number } {
  const store = getRateLimitStore();
  const now = Date.now();

  if (store.size > 5000) {
    for (const [k, entry] of store.entries()) {
      if (now >= entry.resetAt) store.delete(k);
    }
  }

  const current = store.get(key);
  if (!current || now >= current.resetAt) {
    store.set(key, { count: 1, resetAt: now + windowMs });
    return { allowed: true, retryAfterSec: 0 };
  }

  if (current.count >= maxAttempts) {
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((current.resetAt - now) / 1000)),
    };
  }

  current.count += 1;
  return { allowed: true, retryAfterSec: 0 };
}

export function resetLoginRateLimit(key: string): void {
  getRateLimitStore().delete(key);
}

function getConfiguredAdminPassword(): string | null {
  const envPass = process.env.ADMIN_PASSWORD?.trim();
  return envPass ? envPass : null;
}

export function isAdminPasswordMissingInProduction(): boolean {
  return process.env.NODE_ENV === 'production' && !getConfiguredAdminPassword();
}

export function getAdminAuthStatus(): {
  configuredByEnv: boolean;
  needsSetup: boolean;
  missingInProd: boolean;
} {
  const configuredByEnv = Boolean(getConfiguredAdminPassword());
  if (process.env.NODE_ENV === 'production') {
    return {
      configuredByEnv,
      needsSetup: false,
      missingInProd: !configuredByEnv,
    };
  }
  const hasClaimed = Boolean(globalForServer.__rallyeClaimedAdminHash);
  return {
    configuredByEnv,
    needsSetup: !configuredByEnv && !hasClaimed,
    missingInProd: false,
  };
}

export function claimInitialAdminPassword(password: string): boolean {
  if (process.env.NODE_ENV === 'production') {
    return false;
  }
  if (getConfiguredAdminPassword() || globalForServer.__rallyeClaimedAdminHash) {
    return false;
  }
  globalForServer.__rallyeClaimedAdminHash = hashPassword(password);
  return true;
}

export type AdminPasswordCheckResult =
  | 'ok'
  | 'invalid'
  | 'missing_in_production'
  | 'needs_setup';

export function checkAdminPassword(password: string): AdminPasswordCheckResult {
  const envPass = getConfiguredAdminPassword();
  if (envPass) {
    return password && safeEqualStrings(password, envPass) ? 'ok' : 'invalid';
  }
  if (process.env.NODE_ENV === 'production') {
    return 'missing_in_production';
  }
  const claimedHash = globalForServer.__rallyeClaimedAdminHash;
  if (!claimedHash) {
    return 'needs_setup';
  }
  return password && verifyPassword(password, claimedHash) ? 'ok' : 'invalid';
}

export function verifyAdminPassword(password: string): boolean {
  return checkAdminPassword(password) === 'ok';
}

function getSessionSecret(): Buffer {
  const custom = process.env.SESSION_SECRET?.trim();
  if (custom) {
    return createHmac('sha256', custom).update('rallye-des-neiges').digest();
  }
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (serviceKey) {
    return createHmac('sha256', serviceKey).update('rallye-des-neiges-session').digest();
  }
  if (!globalForServer.__rallyeSessionSecret) {
    globalForServer.__rallyeSessionSecret = randomBytes(32);
  }
  return globalForServer.__rallyeSessionSecret;
}

export function safeEqualStrings(a: string, b: string): boolean {
  if (!a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function signPayload(payload: Record<string, unknown>): string {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = createHmac('sha256', getSessionSecret()).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

function verifyPayload<T extends { exp?: number }>(token: string | null): T | null {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;

  const expectedSig = createHmac('sha256', getSessionSecret()).update(encoded).digest('base64url');
  if (!safeEqualStrings(sig, expectedSig)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as T;
    if (typeof parsed.exp === 'number' && Date.now() > parsed.exp) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function createTeamSessionToken(teamId: string): string {
  return signPayload({
    role: 'team',
    teamId,
    exp: Date.now() + 1000 * 60 * 60 * 24 * 7,
  });
}

export function getAuthenticatedTeamId(req: Request): string | null {
  const cookieToken = readCookieValue(req, TEAM_COOKIE_NAME);
  const payload = verifyPayload<{ role?: string; teamId?: string; exp?: number }>(cookieToken);
  if (!payload || payload.role !== 'team' || !payload.teamId) return null;
  return payload.teamId;
}

export function createAdminSessionToken(): string {
  return signPayload({
    role: 'admin',
    exp: Date.now() + 1000 * 60 * 60 * 24,
  });
}

export function verifyAdminSessionToken(token: string | null | undefined): boolean {
  if (!token) return false;
  const payload = verifyPayload<{ role?: string; exp?: number }>(token);
  return Boolean(payload && payload.role === 'admin');
}

export function hasValidAdminSessionCookie(req: Request): boolean {
  const cookieToken = readCookieValue(req, ADMIN_COOKIE_NAME);
  return verifyAdminSessionToken(cookieToken);
}

export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export function isAdminAuthorized(req: Request): boolean {
  return hasValidAdminSessionCookie(req);
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  if (!stored) return false;
  if (stored.startsWith('scrypt:')) {
    const [, salt, hashHex] = stored.split(':');
    if (!salt || !hashHex) return false;
    const derived = scryptSync(password, salt, 64);
    const storedBuf = Buffer.from(hashHex, 'hex');
    if (derived.length !== storedBuf.length) return false;
    return timingSafeEqual(derived, storedBuf);
  }
  return safeEqualStrings(password, stored);
}

export function readCookieValue(req: Request, cookieName: string): string | null {
  const cookieHeader = req.headers.get('cookie');
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k === cookieName) {
      return decodeURIComponent(v);
    }
  }
  return null;
}
