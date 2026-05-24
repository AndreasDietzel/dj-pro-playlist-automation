export interface Track {
  id: string;
  title: string;
  artist?: string;
  bpm: number;
  camelot?: string;
  energy?: number;
  locked?: boolean;
  bridgeStart?: boolean;
  bridgeEnd?: boolean;
}

export interface PlaylistChangeSet {
  added: Track[];
  removedIds: string[];
}

export interface ApplyResult {
  playlist: Track[];
  inserted: Array<{ trackId: string; index: number }>;
  removed: string[];
  warnings: string[];
}

export interface BackupEnvelope {
  timestamp: string;
  reason: string;
  checksum: string;
  trackCount: number;
  playlist: Track[];
}

export interface PlaylistSortReport {
  playlistUuid: string;
  playlistName: string;
  trackCount: number;
  moves: number;
  beforePenalty: number;
  afterPenalty: number;
  improved: boolean;
  skippedReason?: string;
}

export interface BatchSortReport {
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  dryRun: boolean;
  selectedPlaylists: number;
  processedPlaylists: number;
  changedPlaylists: number;
  reports: PlaylistSortReport[];
  iso25010: {
    reliability: string;
    security: string;
    maintainability: string;
    functionalSuitability: string;
  };
}
