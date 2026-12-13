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

export type TeamStateResponse = {
  team: {
    id: string;
    name: string;
    current_step: number;
    total_steps: number;
  };
  activeBeacon: PublicBeacon | null;
  validatedBeacons: ValidatedBeacon[];
  unlockedClues: UnlockedClue[];
  isCompleted: boolean;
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
