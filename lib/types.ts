export type PublicBeacon = {
  id: string;
  name: string;
  latitude: number | null;
  longitude: number | null;
};

export type ValidatedBeacon = PublicBeacon & {
  step_number: number;
  scanned_at?: string;
};

export type UnlockedClue = {
  step_number: number;
  content: string;
};

export type GameStatus = 'waiting' | 'running' | 'finished';

export type GameState = {
  status: GameStatus;
  updated_at: string | null;
};

export type GameSettings = {
  planned_start_time: string | null;
  is_started: boolean;
  registrations_open: boolean;
  updated_at: string | null;
};

export type LobbyResponse = {
  settings: GameSettings;
  teams: string[];
  serverNow: string;
};

export type TeamStateResponse = {
  team: {
    id: string;
    name: string;
    current_step: number;
    total_steps: number;
    is_test?: boolean;
  };
  activeBeacon: PublicBeacon | null;
  validatedBeacons: ValidatedBeacon[];
  unlockedClues: UnlockedClue[];
  isCompleted: boolean;
  gameStatus: GameStatus;
  gameSettings?: GameSettings;
};

export type AdminBeacon = PublicBeacon & {
  token: string;
  created_at: string;
};

export type AdminClue = {
  id: string;
  step_number: number;
  content: string;
};

export type AdminTeam = {
  id: string;
  name: string;
  current_step: number;
  beacon_order: string[];
  created_at: string;
  is_test?: boolean;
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
  scanned_at: string;
  validated_by_admin: boolean;
  admin_note: string | null;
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

export type AdminTeamDetailResponse = {
  team: {
    id: string;
    name: string;
    current_step: number;
    total_steps: number;
    created_at: string;
    is_completed: boolean;
    active_beacon_name: string | null;
    is_test?: boolean;
  };
  stats: {
    started_at: string | null;
    last_scan_at: string | null;
    total_elapsed_ms: number | null;
    scans_count: number;
  };
  route: AdminTeamRouteItem[];
  scans: AdminTeamScan[];
  unlockedClues: UnlockedClue[];
  gameStatus?: GameStatus;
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
};
