import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { extractBpm, extractKeyIndex, extractStrings } from "./tsaf.js";
import type { Track } from "./types.js";

const UUID_REGEX = /[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}/i;

const KEY_INDEX_TO_CAMELOT: Record<number, string | undefined> = {
  1: "8B", 2: "3B", 3: "10B", 4: "5B", 5: "12B", 6: "7B", 7: "2B", 8: "9B", 9: "4B", 10: "11B", 11: "6B", 12: "1B",
  13: "5A", 14: "12A", 15: "7A", 16: "2A", 17: "9A", 18: "4A", 19: "11A", 20: "6A", 21: "1A", 22: "8A", 23: "3A", 24: "10A",
};

const PAGE_SIZE = 50;

interface TitleMeta {
  title: string;
  artist?: string;
}

export interface DjayPlaylistSummary {
  uuid: string;
  name: string;
  trackCount: number;
}

function dedupeStrings(values: string[]): string[] {
  return [...new Set(values.filter((v) => v && v.trim().length > 0))];
}

function parseTitleMeta(blob: Buffer): TitleMeta {
  const values = extractStrings(blob);
  const titleIdx = values.indexOf("title");
  const artistIdx = values.indexOf("artist");
  return {
    title: titleIdx > 0 ? values[titleIdx - 1] : "Unknown",
    artist: artistIdx > 0 ? values[artistIdx - 1] : undefined,
  };
}

function parsePlaylistItems(db: Database.Database, playlistUuid: string): string[] {
  const rows = db
    .prepare("SELECT key, data FROM database2 WHERE collection = 'mediaItemPlaylistItems'")
    .all() as Array<{ key: string; data: Buffer }>;

  const mediaIds: string[] = [];

  for (const row of rows) {
    const values = extractStrings(row.data);
    const playlistUUIDIdx = values.indexOf("playlistUUID");
    if (playlistUUIDIdx <= 0) continue;
    if (values[playlistUUIDIdx - 1] !== playlistUuid) continue;

    const mediaItemUUIDIdx = values.indexOf("mediaItemUUID");
    if (mediaItemUUIDIdx <= 0) continue;
    const mediaId = values[mediaItemUUIDIdx - 1];
    if (!mediaId) continue;

    mediaIds.push(mediaId);
  }

  return mediaIds;
}

function parsePlaylistName(blob: Buffer): string {
  const values = extractStrings(blob);
  const nameIdx = values.indexOf("name");
  if (nameIdx > 0) return values[nameIdx - 1];
  return "Unnamed Playlist";
}

export function listDjayPlaylists(dbPath: string): DjayPlaylistSummary[] {
  const db = new Database(dbPath, { readonly: true });

  try {
    const rows = db
      .prepare("SELECT key, data FROM database2 WHERE collection = 'mediaItemPlaylists'")
      .all() as Array<{ key: string; data: Buffer }>;

    const playlists: DjayPlaylistSummary[] = [];

    for (const row of rows) {
      if (!UUID_REGEX.test(row.key) || row.key === "mediaItemPlaylist-root") {
        continue;
      }

      const name = parsePlaylistName(row.data);
      const trackCount = parsePlaylistItems(db, row.key).length;
      playlists.push({ uuid: row.key, name, trackCount });
    }

    playlists.sort((a, b) => a.name.localeCompare(b.name, "de"));
    return playlists;
  } finally {
    db.close();
  }
}

interface PlaylistItemRow {
  rowid: number;
  key: string;
  mediaId: string;
  data: Buffer;
}

function parsePlaylistItemRows(db: Database.Database, playlistUuid: string): PlaylistItemRow[] {
  const rows = db
    .prepare("SELECT rowid, key, data FROM database2 WHERE collection = 'mediaItemPlaylistItems'")
    .all() as Array<{ rowid: number; key: string; data: Buffer }>;

  const parsed: PlaylistItemRow[] = [];

  for (const row of rows) {
    const values = extractStrings(row.data);
    const playlistUUIDIdx = values.indexOf("playlistUUID");
    if (playlistUUIDIdx <= 0) continue;
    if (values[playlistUUIDIdx - 1] !== playlistUuid) continue;

    const mediaItemUUIDIdx = values.indexOf("mediaItemUUID");
    if (mediaItemUUIDIdx <= 0) continue;
    const mediaId = values[mediaItemUUIDIdx - 1];
    if (!mediaId) continue;

    parsed.push({
      rowid: row.rowid,
      key: row.key,
      mediaId,
      data: row.data,
    });
  }

  return parsed;
}

function buildPageData(rowids: number[]): Buffer {
  const buf = Buffer.alloc(rowids.length * 8);
  for (let i = 0; i < rowids.length; i += 1) {
    buf.writeBigInt64LE(BigInt(rowids[i]), i * 8);
  }
  return buf;
}

function chunk<T>(arr: T[], size: number): T[][] {
  const result: T[][] = [];
  for (let i = 0; i < arr.length; i += size) {
    result.push(arr.slice(i, i + size));
  }
  return result;
}

function buildOrderedRowids(items: PlaylistItemRow[], orderedTrackIds: string[]): number[] {
  const rowidsByMediaId = new Map<string, number[]>();

  for (const item of items) {
    const list = rowidsByMediaId.get(item.mediaId) ?? [];
    list.push(item.rowid);
    rowidsByMediaId.set(item.mediaId, list);
  }

  const orderedRowids: number[] = [];

  for (const trackId of orderedTrackIds) {
    const candidates = rowidsByMediaId.get(trackId);
    if (!candidates || candidates.length === 0) {
      throw new Error(`Track ${trackId} is missing in playlist membership. Add/remove write is not supported yet.`);
    }
    const rowid = candidates.shift();
    if (rowid === undefined) {
      throw new Error(`Could not resolve rowid for track ${trackId}`);
    }
    orderedRowids.push(rowid);
  }

  const leftovers = [...rowidsByMediaId.values()].flat();
  if (leftovers.length > 0) {
    throw new Error(
      `Playlist membership mismatch: ${leftovers.length} existing entries were not present in the requested order.`
    );
  }

  return orderedRowids;
}

function replaceAsciiAll(source: Buffer, from: string, to: string): Buffer {
  if (from.length !== to.length) {
    throw new Error(`Cannot replace '${from}' with '${to}': length mismatch`);
  }

  const out = Buffer.from(source);
  const fromBuf = Buffer.from(from, "utf8");
  const toBuf = Buffer.from(to, "utf8");

  let idx = out.indexOf(fromBuf);
  let replacements = 0;
  while (idx >= 0) {
    toBuf.copy(out, idx);
    replacements += 1;
    idx = out.indexOf(fromBuf, idx + toBuf.length);
  }

  if (replacements === 0) {
    throw new Error(`Expected to replace token '${from}' in playlist item blob but no occurrence was found.`);
  }

  return out;
}

function createPlaylistItemBlob(
  templateBlob: Buffer,
  templateItemKey: string,
  templateMediaId: string,
  newItemKey: string,
  newMediaId: string
): Buffer {
  let blob = replaceAsciiAll(templateBlob, templateItemKey, newItemKey);
  blob = replaceAsciiAll(blob, templateMediaId, newMediaId);
  return blob;
}

function generateItemKeyLike(templateKey: string): string {
  if (UUID_REGEX.test(templateKey)) {
    return randomUUID().toUpperCase();
  }

  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  let out = "";
  for (let i = 0; i < templateKey.length; i += 1) {
    out += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return out;
}

interface MembershipPlan {
  orderedRows: PlaylistItemRow[];
  removedRows: PlaylistItemRow[];
  createdRows: Array<{ key: string; mediaId: string; data: Buffer }>;
}

function buildMembershipPlan(items: PlaylistItemRow[], desiredTrackIds: string[]): MembershipPlan {
  const rowsByTrack = new Map<string, PlaylistItemRow[]>();
  for (const item of items) {
    const list = rowsByTrack.get(item.mediaId) ?? [];
    list.push(item);
    rowsByTrack.set(item.mediaId, list);
  }

  const orderedRows: PlaylistItemRow[] = [];
  const createdRows: Array<{ key: string; mediaId: string; data: Buffer }> = [];

  const template = items[0];
  if (!template && desiredTrackIds.length > 0) {
    throw new Error("Playlist is empty and no template row is available to create playlist membership blobs.");
  }

  for (const trackId of desiredTrackIds) {
    const candidates = rowsByTrack.get(trackId);
    if (candidates && candidates.length > 0) {
      const row = candidates.shift();
      if (row) {
        orderedRows.push(row);
        continue;
      }
    }

    const newKey = generateItemKeyLike(template.key);
    const blob = createPlaylistItemBlob(template.data, template.key, template.mediaId, newKey, trackId);
    createdRows.push({ key: newKey, mediaId: trackId, data: blob });
    orderedRows.push({ rowid: -1, key: newKey, mediaId: trackId, data: blob });
  }

  const removedRows = [...rowsByTrack.values()].flat();

  return {
    orderedRows,
    removedRows,
    createdRows,
  };
}

function verifyMembershipIntegrity(
  db: Database.Database,
  playlistUuid: string,
  desiredTrackIds: string[]
): void {
  const current = parsePlaylistItems(db, playlistUuid);
  if (current.length !== desiredTrackIds.length) {
    throw new Error(
      `Integrity check failed: expected ${desiredTrackIds.length} membership rows but found ${current.length}.`
    );
  }

  const desired = [...desiredTrackIds].sort();
  const actual = [...current].sort();

  for (let i = 0; i < desired.length; i += 1) {
    if (desired[i] !== actual[i]) {
      throw new Error("Integrity check failed: playlist membership set does not match requested track IDs.");
    }
  }

  const pageRows = db
    .prepare("SELECT count, data FROM view_mediaItemPlaylistView_page WHERE [group] = ?")
    .all(playlistUuid) as Array<{ count: number; data: Buffer }>;

  const viewCount = pageRows.reduce((sum, row) => sum + (row.count ?? 0), 0);
  if (viewCount !== desiredTrackIds.length) {
    throw new Error(
      `Integrity check failed: playlist view count ${viewCount} does not match expected ${desiredTrackIds.length}.`
    );
  }
}

function rebuildPlaylistView(
  db: Database.Database,
  playlistUuid: string,
  orderedRowids: number[]
): void {
  const existingPages = db
    .prepare("SELECT pageKey FROM view_mediaItemPlaylistView_page WHERE [group] = ?")
    .all(playlistUuid) as Array<{ pageKey: string }>;

  const deleteMapForPage = db.prepare("DELETE FROM view_mediaItemPlaylistView_map WHERE pageKey = ?");
  for (const page of existingPages) {
    deleteMapForPage.run(page.pageKey);
  }

  db.prepare("DELETE FROM view_mediaItemPlaylistView_page WHERE [group] = ?").run(playlistUuid);

  const insertPage = db.prepare(
    "INSERT INTO view_mediaItemPlaylistView_page (pageKey, [group], prevPageKey, count, data) VALUES (?, ?, ?, ?, ?)"
  );
  const insertMap = db.prepare("INSERT OR REPLACE INTO view_mediaItemPlaylistView_map (rowid, pageKey) VALUES (?, ?)");

  const chunks = chunk(orderedRowids, PAGE_SIZE);
  let prevPageKey: string | null = null;

  for (const rowidChunk of chunks) {
    const pageKey = randomUUID().toUpperCase();
    insertPage.run(pageKey, playlistUuid, prevPageKey, rowidChunk.length, buildPageData(rowidChunk));

    for (const rowid of rowidChunk) {
      insertMap.run(rowid, pageKey);
    }

    prevPageKey = pageKey;
  }
}

function parseTrackMeta(db: Database.Database, mediaId: string): Track {
  const titleRow = db
    .prepare("SELECT data FROM database2 WHERE collection = 'mediaItemTitleIDs' AND key = ?")
    .get(mediaId) as { data: Buffer } | undefined;

  const analyzedRow = db
    .prepare("SELECT data FROM database2 WHERE collection = 'mediaItemAnalyzedData' AND key = ?")
    .get(mediaId) as { data: Buffer } | undefined;

  const meta = titleRow ? parseTitleMeta(titleRow.data) : { title: "Unknown" };
  const bpm = analyzedRow ? extractBpm(analyzedRow.data) ?? 0 : 0;
  const keyIndex = analyzedRow ? extractKeyIndex(analyzedRow.data) : 0;

  return {
    id: mediaId,
    title: meta.title,
    artist: meta.artist,
    bpm,
    camelot: KEY_INDEX_TO_CAMELOT[keyIndex],
  };
}

export function exportPlaylistFromDjay(dbPath: string, playlistUuid: string): Track[] {
  const db = new Database(dbPath, { readonly: true });

  try {
    const mediaIds = parsePlaylistItems(db, playlistUuid);
    return mediaIds.map((id) => parseTrackMeta(db, id));
  } finally {
    db.close();
  }
}

export function applyPlaylistOrderToDjay(
  dbPath: string,
  playlistUuid: string,
  orderedTrackIds: string[]
): { updatedEntries: number } {
  const db = new Database(dbPath);

  try {
    const tx = db.transaction(() => {
      const playlistItems = parsePlaylistItemRows(db, playlistUuid);
      const orderedRowids = buildOrderedRowids(playlistItems, orderedTrackIds);
      rebuildPlaylistView(db, playlistUuid, orderedRowids);
      return orderedRowids.length;
    });

    const updatedEntries = tx();
    return { updatedEntries };
  } finally {
    db.close();
  }
}

export function applyFullPlaylistToDjay(
  dbPath: string,
  playlistUuid: string,
  orderedTrackIds: string[]
): { updatedEntries: number; createdEntries: number; removedEntries: number } {
  const db = new Database(dbPath);

  try {
    const tx = db.transaction(() => {
      const playlistItems = parsePlaylistItemRows(db, playlistUuid);
      const plan = buildMembershipPlan(playlistItems, orderedTrackIds);

      const deleteRowStmt = db.prepare("DELETE FROM database2 WHERE rowid = ? AND collection = 'mediaItemPlaylistItems'");
      for (const row of plan.removedRows) {
        deleteRowStmt.run(row.rowid);
      }

      const insertStmt = db.prepare(
        "INSERT INTO database2 (collection, key, data, metadata) VALUES ('mediaItemPlaylistItems', ?, ?, NULL)"
      );
      for (const created of plan.createdRows) {
        const insert = insertStmt.run(created.key, created.data);
        const rowid = Number(insert.lastInsertRowid);
        const target = plan.orderedRows.find((r) => r.key === created.key && r.rowid === -1);
        if (!target) {
          throw new Error(`Internal error: could not map newly created row for key ${created.key}`);
        }
        target.rowid = rowid;
      }

      const orderedRowids = plan.orderedRows.map((r) => r.rowid);
      if (orderedRowids.some((id) => id <= 0)) {
        throw new Error("Internal error: unresolved row IDs detected before rebuilding playlist view.");
      }

      rebuildPlaylistView(db, playlistUuid, orderedRowids);
      verifyMembershipIntegrity(db, playlistUuid, orderedTrackIds);

      return {
        updatedEntries: orderedRowids.length,
        createdEntries: plan.createdRows.length,
        removedEntries: plan.removedRows.length,
      };
    });

    return tx();
  } finally {
    db.close();
  }
}
