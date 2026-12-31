export type ClueCategory = 'detail' | 'zone';

export type GamePhase = 'preparation' | 'lobby' | 'running' | 'finished';

export type PublicBeacon = {
  id: string;
  name: string;
  latitude: number | null;
  longitude: number | null;
  altitude?: number | null;
};

export type ValidatedBeacon = PublicBeacon & {
  step_number: number;
  scanned_at?: string;
};

export type UnlockedClue = {
  step_number: number;
  content: string;
  category?: ClueCategory;
};

export type GameStatus = 'waiting' | 'running' | 'finished';

export type GameState = {
  status: GameStatus;
  started_at?: string | null;
  updated_at: string | null;
};

export type GameSettings = {
  phase?: GamePhase;
  planned_start_time: string | null;
  planned_end_time?: string | null;
  is_started: boolean;
  registrations_open: boolean;
  allow_reverse?: boolean;
  broadcast_message?: string | null;
  broadcast_updated_at?: string | null;
  gps_penalty_minutes?: number;
  updated_at: string | null;
};

export type LobbyResponse = {
  settings: GameSettings;
  teams: string[];
  serverNow: string;
  isAdminPreview?: boolean;
};

export type TeamStateResponse = {
  team: {
    id: string;
    name: string;
    current_step: number;
    total_steps: number;
    is_test?: boolean;
    finished_at?: string | null;
    penalty_minutes?: number;
    net_elapsed_ms?: number | null;
  };
  activeBeacon: PublicBeacon | null;
  validatedBeacons: ValidatedBeacon[];
  unlockedClues: UnlockedClue[];
  isCompleted: boolean;
  isArrivalValidated?: boolean;
  gameStatus: GameStatus;
  gameStartedAt?: string | null;
  gameSettings?: GameSettings;
};

export type AdminBeacon = PublicBeacon & {
  token: string;
  created_at: string;
  loop_order?: number | null;
  is_start_point?: boolean;
  is_arrival?: boolean;
  altitude?: number | null;
};

export type AdminClue = {
  id: string;
  step_number: number;
  content: string;
  category?: ClueCategory;
};

export type AdminTeam = {
  id: string;
  name: string;
  current_step: number;
  beacon_order: string[];
  created_at: string;
  is_test?: boolean;
  finished_at?: string | null;
  penalty_minutes?: number;
  raw_elapsed_ms?: number | null;
  net_elapsed_ms?: number | null;
  started_at?: string | null;
  last_scan_at?: string | null;
  last_beacon_name?: string | null;
  last_beacon_validated_by_admin?: boolean;
  scans_count?: number;
};

export type AdminTeamScan = {
  id: string;
  beacon_id: string | null;
  beacon_name: string;
  step_number: number | null;
  is_arrival_scan?: boolean;
  scanned_at: string;
  validated_by_admin: boolean;
  admin_note: string | null;
  distance_meters?: number | null;
  scan_accuracy?: number | null;
  scan_latitude?: number | null;
  scan_longitude?: number | null;
  gps_alert?: boolean;
  gps_alert_reason?: string | null;
  gps_alert_confirmed?: boolean;
  penalty_minutes?: number;
};

export type AdminTeamRouteItem = {
  step_number: number;
  beacon_id: string;
  beacon_name: string;
  latitude: number | null;
  longitude: number | null;
  status: 'validated' | 'current' | 'upcoming';
  scanned_at: string | null;
  validated_by_admin: boolean;
};

export type AdminTeamLastPosition = {
  latitude: number;
  longitude: number;
  accuracy: number | null;
  scanned_at: string;
  beacon_name: string;
};

export type AdminTeamDetailResponse = {
  team: {
    id: string;
    name: string;
    current_step: number;
    total_steps: number;
    created_at: string;
    is_completed: boolean;
    is_arrival_validated?: boolean;
    finished_at?: string | null;
    active_beacon_name: string | null;
    is_test?: boolean;
  };
  stats: {
    game_started_at?: string | null;
    started_at: string | null;
    last_scan_at: string | null;
    finished_at?: string | null;
    raw_elapsed_ms?: number | null;
    penalty_minutes?: number;
    total_elapsed_ms: number | null;
    scans_count: number;
    last_position?: AdminTeamLastPosition | null;
  };
  route: AdminTeamRouteItem[];
  scans: AdminTeamScan[];
  unlockedClues: UnlockedClue[];
  gameStatus?: GameStatus;
  gpsPenaltyDefault?: number;
};

export type AdminGpsAlert = {
  id: string;
  team_id: string;
  team_name: string;
  beacon_id: string | null;
  beacon_name: string;
  step_number: number | null;
  scanned_at: string;
  distance_meters: number | null;
  scan_accuracy: number | null;
  gps_alert_reason: string | null;
  gps_alert_confirmed?: boolean;
  penalty_minutes?: number;
};
