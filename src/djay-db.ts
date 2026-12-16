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


// ─── Relationship-Edges (YapDatabaseRelationship) ──────────────────────────
// djay löst Titel/Artist eines Playlist-Eintrags über Relationship-Edges auf. Pro Eintrag gibt es drei:
//   mediaItemPlaylistItemMediaItem  Eintrag → mediaItems-Zeile  (rules 4)
//   mediaItemPlaylistItemPlaylist   Eintrag → Playlist           (rules 4)
//   mediaItemPlaylistItem           Playlist → Eintrag           (rules 2)
// Ohne sie zeigt djay die Zeile ohne Text an.

const HAS_RELATIONSHIPS_SQL = "SELECT 1 FROM sqlite_master WHERE type='table' AND name='relationship_relationship'";

function playlistRowid(db: Database.Database, playlistUuid: string): number | undefined {
  const r = db.prepare("SELECT rowid FROM database2 WHERE collection = 'mediaItemPlaylists' AND key = ?").get(playlistUuid) as { rowid: number } | undefined;
  return r?.rowid;
}

function mediaItemRowid(db: Database.Database, mediaId: string): number | undefined {
  const r = db.prepare("SELECT rowid FROM database2 WHERE collection = 'mediaItems' AND key = ?").get(mediaId) as { rowid: number } | undefined;
  return r?.rowid;
}

/** Legt die drei Edges eines Playlist-Eintrags an (nur fehlende). Gibt die Zahl neuer Edges zurück. */
function ensureItemEdges(db: Database.Database, itemRowid: number, playlistRow: number, mediaRow: number): number {
  const exists = db.prepare("SELECT 1 FROM relationship_relationship WHERE name = ? AND src = ? AND dst = ?");
  const insert = db.prepare("INSERT INTO relationship_relationship (name, src, dst, rules, manual) VALUES (?, ?, ?, ?, 0)");
  let created = 0;
  const want: Array<[string, number, number, number]> = [
    ["mediaItemPlaylistItemMediaItem", itemRowid, mediaRow, 4],
    ["mediaItemPlaylistItemPlaylist", itemRowid, playlistRow, 4],
    ["mediaItemPlaylistItem", playlistRow, itemRowid, 2],
  ];
  for (const [name, src, dst, rules] of want) {
    // dst als BigInt binden: Spalte hat BLOB-Affinität, djay erwartet INTEGER
    if (!exists.get(name, BigInt(src), BigInt(dst))) {
      insert.run(name, BigInt(src), BigInt(dst), rules);
      created += 1;
    }
  }
  return created;
}

function deleteItemEdges(db: Database.Database, itemRowid: number): void {
  db.prepare("DELETE FROM relationship_relationship WHERE src = ? OR dst = ?").run(BigInt(itemRowid), BigInt(itemRowid));
}

/** Hat der Track einen nativen djay-Eintrag (mediaItems)? Nur dann kann er sauber in eine Playlist. */
export function hasNativeMediaItem(dbPath: string, mediaId: string): boolean {
  const db = new Database(dbPath, { readonly: true });
  try {
    return mediaItemRowid(db, mediaId) !== undefined;
  } finally {
    db.close();
  }
}

export interface RepairReport {
  playlists: Array<{ uuid: string; name: string; items: number; edgesCreated: number; repairedItems: number; withoutMediaItem: Array<{ id: string; title: string }> }>;
}

/** Berechnet (dryRun) oder legt fehlende Relationship-Edges für Playlist-Einträge an. Rein additiv. */
export function repairPlaylistRelationships(dbPath: string, opts: { playlistUuid?: string; dryRun: boolean }): RepairReport {
  const db = new Database(dbPath, opts.dryRun ? { readonly: true } : undefined);
  try {
    if (!db.prepare(HAS_RELATIONSHIPS_SQL).get()) throw new Error("Tabelle relationship_relationship fehlt, Datenbankformat unbekannt.");
    const lists = db
      .prepare("SELECT rowid, key, data FROM database2 WHERE collection = 'mediaItemPlaylists'")
      .all() as Array<{ rowid: number; key: string; data: Buffer }>;
    const report: RepairReport = { playlists: [] };

    const run = () => {
      for (const pl of lists) {
        if (!UUID_REGEX.test(pl.key) || pl.key === "mediaItemPlaylist-root") continue;
        if (opts.playlistUuid && pl.key !== opts.playlistUuid) continue;
        const values = extractStrings(pl.data);
        const nameIdx = values.indexOf("name");
        const items = parsePlaylistItemRows(db, pl.key);
        if (items.length === 0) continue;
        const entry = { uuid: pl.key, name: nameIdx > 0 ? values[nameIdx - 1] : pl.key, items: items.length, edgesCreated: 0, repairedItems: 0, withoutMediaItem: [] as Array<{ id: string; title: string }> };
        const hasEdge = db.prepare("SELECT 1 FROM relationship_relationship WHERE name = 'mediaItemPlaylistItemMediaItem' AND src = ?");
        for (const item of items) {
          const mediaRow = mediaItemRowid(db, item.mediaId);
          if (mediaRow === undefined) {
            const t = db.prepare("SELECT data FROM database2 WHERE collection = 'mediaItemTitleIDs' AND key = ?").get(item.mediaId) as { data: Buffer } | undefined;
            entry.withoutMediaItem.push({ id: item.mediaId, title: t ? parseTitleMeta(t.data).title : item.mediaId });
            continue;
          }
          const missing = !hasEdge.get(BigInt(item.rowid));
          if (opts.dryRun) {
            if (missing) { entry.repairedItems += 1; entry.edgesCreated += 3; }
          } else {
            const n = ensureItemEdges(db, item.rowid, pl.rowid, mediaRow);
            if (n > 0) { entry.repairedItems += 1; entry.edgesCreated += n; }
          }
        }
        report.playlists.push(entry);
      }
    };
    if (opts.dryRun) run();
    else db.transaction(run)();
    return report;
  } finally {
    db.close();
  }
}

interface MembershipPlan {
  orderedRows: PlaylistItemRow[];
  removedRows: PlaylistItemRow[];
  createdRows: Array<{ key: string; mediaId: string; data: Buffer }>;
}

/** Vorlage für leere Playlists: irgendein Playlist-Item aus einer anderen Playlist (mit deren playlistUUID). */
interface ForeignTemplate {
  row: PlaylistItemRow;
  playlistUuid: string;
}

function findForeignTemplate(db: Database.Database, targetPlaylistUuid: string): ForeignTemplate | undefined {
  const rows = db
    .prepare("SELECT rowid, key, data FROM database2 WHERE collection = 'mediaItemPlaylistItems'")
    .all() as Array<{ rowid: number; key: string; data: Buffer }>;
  for (const row of rows) {
    const values = extractStrings(row.data);
    const pi = values.indexOf("playlistUUID");
    const mi = values.indexOf("mediaItemUUID");
    if (pi <= 0 || mi <= 0) continue;
    const playlistUuid = values[pi - 1];
    const mediaId = values[mi - 1];
    if (!playlistUuid || !mediaId || playlistUuid === targetPlaylistUuid) continue;
    if (playlistUuid.length !== targetPlaylistUuid.length) continue;
    return { row: { rowid: row.rowid, key: row.key, mediaId, data: row.data }, playlistUuid };
  }
  return undefined;
}

function buildMembershipPlan(
  items: PlaylistItemRow[],
  desiredTrackIds: string[],
  fallback?: { template: ForeignTemplate; targetPlaylistUuid: string }
): MembershipPlan {
  const rowsByTrack = new Map<string, PlaylistItemRow[]>();
  for (const item of items) {
    const list = rowsByTrack.get(item.mediaId) ?? [];
    list.push(item);
    rowsByTrack.set(item.mediaId, list);
  }

  const orderedRows: PlaylistItemRow[] = [];
  const createdRows: Array<{ key: string; mediaId: string; data: Buffer }> = [];

  const template = items[0] ?? fallback?.template.row;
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
    let blob = createPlaylistItemBlob(template.data, template.key, template.mediaId, newKey, trackId);
    if (!items[0] && fallback) {
      // Vorlage stammt aus einer anderen Playlist: deren UUID gegen die Ziel-UUID tauschen (gleiche Länge)
      blob = replaceAsciiAll(blob, fallback.template.playlistUuid, fallback.targetPlaylistUuid);
    }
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

/** Reihenfolge, wie djay sie anzeigt: View-Pages (verkettet über prevPageKey), Rowids little-endian. */
function orderedMediaIds(db: Database.Database, playlistUuid: string): string[] {
  const items = parsePlaylistItemRows(db, playlistUuid);
  const byRowid = new Map(items.map((i) => [i.rowid, i.mediaId] as const));

  const pages = db
    .prepare("SELECT pageKey, prevPageKey, data FROM view_mediaItemPlaylistView_page WHERE [group] = ?")
    .all(playlistUuid) as Array<{ pageKey: string; prevPageKey: string | null; data: Buffer }>;

  const byPrev = new Map<string | null, (typeof pages)[number]>();
  for (const p of pages) byPrev.set(p.prevPageKey ?? null, p);

  const ordered: string[] = [];
  const seen = new Set<number>();
  let page = byPrev.get(null);
  let guard = 0;
  while (page && guard++ < pages.length + 1) {
    for (let off = 0; off + 8 <= page.data.length; off += 8) {
      const rowid = Number(page.data.readBigInt64LE(off));
      const id = byRowid.get(rowid);
      if (id !== undefined && !seen.has(rowid)) {
        ordered.push(id);
        seen.add(rowid);
      }
    }
    page = byPrev.get(page.pageKey);
  }

  // Zeilen ohne View-Eintrag (sollte nicht vorkommen) hinten anhängen
  for (const item of items) {
    if (!seen.has(item.rowid)) ordered.push(item.mediaId);
  }
  return ordered;
}

export function exportPlaylistFromDjay(dbPath: string, playlistUuid: string): Track[] {
  const db = new Database(dbPath, { readonly: true });

  try {
    const mediaIds = orderedMediaIds(db, playlistUuid);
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
      let fallback: { template: ForeignTemplate; targetPlaylistUuid: string } | undefined;
      if (playlistItems.length === 0 && orderedTrackIds.length > 0) {
        const exists = db
          .prepare("SELECT 1 FROM database2 WHERE collection = 'mediaItemPlaylists' AND key = ?")
          .get(playlistUuid);
        if (!exists) throw new Error("Ziel-Playlist existiert in djay nicht. Bitte zuerst in djay anlegen (leer).");
        const template = findForeignTemplate(db, playlistUuid);
        if (template) fallback = { template, targetPlaylistUuid: playlistUuid };
      }
      const plan = buildMembershipPlan(playlistItems, orderedTrackIds, fallback);

      const deleteRowStmt = db.prepare("DELETE FROM database2 WHERE rowid = ? AND collection = 'mediaItemPlaylistItems'");
      const hasRel = Boolean(db.prepare(HAS_RELATIONSHIPS_SQL).get());
      for (const row of plan.removedRows) {
        if (hasRel) deleteItemEdges(db, row.rowid);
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

      // Relationship-Edges für alle Einträge der Playlist (neue und bisher unverknüpfte), sonst zeigt djay keinen Text
      if (hasRel) {
        const plRow = playlistRowid(db, playlistUuid);
        if (plRow !== undefined) {
          for (const r of plan.orderedRows) {
            const mediaRow = mediaItemRowid(db, r.mediaId);
            if (mediaRow === undefined) {
              if (plan.createdRows.some((c) => c.key === r.key)) {
                throw new Error(`Track ${r.mediaId} hat keinen nativen djay-Eintrag (mediaItems). Erst in djay einmal zur Playlist hinzufügen oder laden.`);
              }
              continue;
            }
            ensureItemEdges(db, r.rowid, plRow, mediaRow);
          }
        }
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

export interface LibraryHit extends Track {}

/** Sucht Tracks in der djay-Library (Titel/Artist, case-insensitive, alle Suchwörter müssen passen). */
export function searchDjayLibrary(dbPath: string, query: string, limit = 20): LibraryHit[] {
  const db = new Database(dbPath, { readonly: true });
  try {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (words.length === 0) return [];
    const rows = db
      .prepare("SELECT key, data FROM database2 WHERE collection = 'mediaItemTitleIDs'")
      .all() as Array<{ key: string; data: Buffer }>;
    const hits: LibraryHit[] = [];
    for (const row of rows) {
      const meta = parseTitleMeta(row.data);
      const hay = `${meta.title} ${meta.artist ?? ""}`.toLowerCase();
      if (words.every((w) => hay.includes(w))) {
        hits.push(parseTrackMeta(db, row.key));
        if (hits.length >= limit) break;
      }
    }
    return hits;
  } finally {
    db.close();
  }
}

export interface LibraryTrack extends LibraryHit {
  /** Wie oft der Track in djay-Sessions aufgelegt wurde. */
  playedCount: number;
  /** Liegt in mindestens einer djay-Playlist. */
  inPlaylist: boolean;
}

/** Media-IDs aus der Spielhistorie (Tracks, die wirklich aufgelegt wurden) mit Anzahl. */
function playedCounts(db: Database.Database): Map<string, number> {
  const counts = new Map<string, number>();
  const rows = db
    .prepare("SELECT data FROM database2 WHERE collection = 'historySessionItems'")
    .all() as Array<{ data: Buffer }>;
  for (const row of rows) {
    const values = extractStrings(row.data);
    const ti = values.indexOf("title");
    const id = ti >= 2 ? values[ti - 2] : undefined;
    if (id && /^[0-9a-f]{32}$/i.test(id)) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

function playlistMediaIds(db: Database.Database): Set<string> {
  const ids = new Set<string>();
  const rows = db
    .prepare("SELECT data FROM database2 WHERE collection = 'mediaItemPlaylistItems'")
    .all() as Array<{ data: Buffer }>;
  for (const row of rows) {
    const values = extractStrings(row.data);
    const mi = values.indexOf("mediaItemUUID");
    if (mi > 0 && values[mi - 1]) ids.add(values[mi - 1]);
  }
  return ids;
}

/** Alle analysierten Tracks (BPM + Key) der djay-Library, optional nach BPM-Fenster gefiltert, mit Nutzungssignalen. */
export function listLibraryTracks(
  dbPath: string,
  opts: { minBpm?: number; maxBpm?: number } = {}
): { tracks: LibraryTrack[]; unanalyzed: number } {
  const db = new Database(dbPath, { readonly: true });
  try {
    const rows = db
      .prepare("SELECT key FROM database2 WHERE collection = 'mediaItemTitleIDs'")
      .all() as Array<{ key: string }>;
    const played = playedCounts(db);
    const inLists = playlistMediaIds(db);
    const tracks: LibraryTrack[] = [];
    let unanalyzed = 0;
    for (const row of rows) {
      const t = parseTrackMeta(db, row.key);
      if (!t.bpm || !t.camelot) { unanalyzed += 1; continue; }
      if (opts.minBpm !== undefined && t.bpm < opts.minBpm) continue;
      if (opts.maxBpm !== undefined && t.bpm > opts.maxBpm) continue;
      tracks.push({ ...t, playedCount: played.get(row.key) ?? 0, inPlaylist: inLists.has(row.key) });
    }
    return { tracks, unanalyzed };
  } finally {
    db.close();
  }
}

export function getLibraryTrack(dbPath: string, mediaId: string): Track | undefined {
  const db = new Database(dbPath, { readonly: true });
  try {
    const row = db
      .prepare("SELECT 1 FROM database2 WHERE collection = 'mediaItemTitleIDs' AND key = ?")
      .get(mediaId);
    return row ? parseTrackMeta(db, mediaId) : undefined;
  } finally {
    db.close();
  }
}
