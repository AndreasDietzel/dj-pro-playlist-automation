import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { applyFullPlaylistToDjay, applyPlaylistOrderToDjay } from "../src/djay-db.js";

function tsafStrings(...values: string[]): Buffer {
  const chunks: Buffer[] = [];
  for (const v of values) {
    chunks.push(Buffer.from([0x08]));
    chunks.push(Buffer.from(v, "utf8"));
    chunks.push(Buffer.from([0x00]));
  }
  return Buffer.concat(chunks);
}

function makePageData(rowids: number[]): Buffer {
  const buf = Buffer.alloc(rowids.length * 8);
  rowids.forEach((rowid, idx) => buf.writeBigInt64LE(BigInt(rowid), idx * 8));
  return buf;
}

describe("applyPlaylistOrderToDjay", () => {
  it("rebuilds playlist view pages in requested order", () => {
    const dbPath = join(mkdtempSync(join(tmpdir(), "djaydb-test-")), "test.db");
    const db = new Database(dbPath);

    db.exec(`
      CREATE TABLE database2 (rowid INTEGER PRIMARY KEY, collection CHAR NOT NULL, key CHAR NOT NULL, data BLOB, metadata BLOB);
      CREATE TABLE view_mediaItemPlaylistView_page (pageKey CHAR NOT NULL PRIMARY KEY, "group" CHAR NOT NULL, prevPageKey CHAR, count INTEGER, data BLOB);
      CREATE TABLE view_mediaItemPlaylistView_map (rowid INTEGER PRIMARY KEY, pageKey CHAR NOT NULL);
    `);

    const playlistUuid = "PLAYLIST-UUID-0000-0000-0000-000000000000";
    const trackA = "AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA";
    const trackB = "BBBBBBBB-BBBB-BBBB-BBBB-BBBBBBBBBBBB";
    const trackC = "CCCCCCCC-CCCC-CCCC-CCCC-CCCCCCCCCCCC";

    db.prepare("INSERT INTO database2 (rowid, collection, key, data) VALUES (?, 'mediaItemPlaylistItems', ?, ?)")
      .run(101, "ITEM-A", tsafStrings("ITEM-A", "uuid", playlistUuid, "playlistUUID", trackA, "mediaItemUUID"));
    db.prepare("INSERT INTO database2 (rowid, collection, key, data) VALUES (?, 'mediaItemPlaylistItems', ?, ?)")
      .run(102, "ITEM-B", tsafStrings("ITEM-B", "uuid", playlistUuid, "playlistUUID", trackB, "mediaItemUUID"));
    db.prepare("INSERT INTO database2 (rowid, collection, key, data) VALUES (?, 'mediaItemPlaylistItems', ?, ?)")
      .run(103, "ITEM-C", tsafStrings("ITEM-C", "uuid", playlistUuid, "playlistUUID", trackC, "mediaItemUUID"));

    db.prepare("INSERT INTO view_mediaItemPlaylistView_page (pageKey, \"group\", prevPageKey, count, data) VALUES (?, ?, ?, ?, ?)")
      .run("OLD-PAGE", playlistUuid, null, 3, makePageData([101, 102, 103]));
    db.prepare("INSERT INTO view_mediaItemPlaylistView_map (rowid, pageKey) VALUES (?, ?)").run(101, "OLD-PAGE");
    db.prepare("INSERT INTO view_mediaItemPlaylistView_map (rowid, pageKey) VALUES (?, ?)").run(102, "OLD-PAGE");
    db.prepare("INSERT INTO view_mediaItemPlaylistView_map (rowid, pageKey) VALUES (?, ?)").run(103, "OLD-PAGE");

    db.close();

    const result = applyPlaylistOrderToDjay(dbPath, playlistUuid, [trackC, trackA, trackB]);
    expect(result.updatedEntries).toBe(3);

    const verify = new Database(dbPath, { readonly: true });
    const pages = verify
      .prepare("SELECT pageKey, count, data FROM view_mediaItemPlaylistView_page WHERE \"group\" = ?")
      .all(playlistUuid) as Array<{ pageKey: string; count: number; data: Buffer }>;

    expect(pages.length).toBe(1);
    expect(pages[0].count).toBe(3);

    const r1 = Number(pages[0].data.readBigInt64LE(0));
    const r2 = Number(pages[0].data.readBigInt64LE(8));
    const r3 = Number(pages[0].data.readBigInt64LE(16));
    expect([r1, r2, r3]).toEqual([103, 101, 102]);

    verify.close();
  });

  it("supports full membership sync with add/remove and keeps integrity", () => {
    const dbPath = join(mkdtempSync(join(tmpdir(), "djaydb-full-test-")), "test.db");
    const db = new Database(dbPath);

    db.exec(`
      CREATE TABLE database2 (rowid INTEGER PRIMARY KEY, collection CHAR NOT NULL, key CHAR NOT NULL, data BLOB, metadata BLOB);
      CREATE TABLE view_mediaItemPlaylistView_page (pageKey CHAR NOT NULL PRIMARY KEY, "group" CHAR NOT NULL, prevPageKey CHAR, count INTEGER, data BLOB);
      CREATE TABLE view_mediaItemPlaylistView_map (rowid INTEGER PRIMARY KEY, pageKey CHAR NOT NULL);
    `);

    const playlistUuid = "DDDDDDDD-DDDD-DDDD-DDDD-DDDDDDDDDDDD";
    const trackA = "AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA";
    const trackB = "BBBBBBBB-BBBB-BBBB-BBBB-BBBBBBBBBBBB";
    const trackC = "CCCCCCCC-CCCC-CCCC-CCCC-CCCCCCCCCCCC";

    db.prepare("INSERT INTO database2 (rowid, collection, key, data) VALUES (?, 'mediaItemPlaylistItems', ?, ?)")
      .run(201, "ITEM-A", tsafStrings("ITEM-A", "uuid", playlistUuid, "playlistUUID", trackA, "mediaItemUUID"));
    db.prepare("INSERT INTO database2 (rowid, collection, key, data) VALUES (?, 'mediaItemPlaylistItems', ?, ?)")
      .run(202, "ITEM-B", tsafStrings("ITEM-B", "uuid", playlistUuid, "playlistUUID", trackB, "mediaItemUUID"));

    db.prepare("INSERT INTO view_mediaItemPlaylistView_page (pageKey, \"group\", prevPageKey, count, data) VALUES (?, ?, ?, ?, ?)")
      .run("OLD-PAGE", playlistUuid, null, 2, makePageData([201, 202]));
    db.prepare("INSERT INTO view_mediaItemPlaylistView_map (rowid, pageKey) VALUES (?, ?)").run(201, "OLD-PAGE");
    db.prepare("INSERT INTO view_mediaItemPlaylistView_map (rowid, pageKey) VALUES (?, ?)").run(202, "OLD-PAGE");
    db.close();

    const result = applyFullPlaylistToDjay(dbPath, playlistUuid, [trackC, trackA]);
    expect(result.updatedEntries).toBe(2);
    expect(result.createdEntries).toBe(1);
    expect(result.removedEntries).toBe(1);

    const verify = new Database(dbPath, { readonly: true });
    const membershipRows = verify
      .prepare("SELECT key, data FROM database2 WHERE collection = 'mediaItemPlaylistItems'")
      .all() as Array<{ key: string; data: Buffer }>;

    const trackIds = membershipRows
      .map((r) => r.data.toString("utf8"))
      .filter((text) => text.includes(playlistUuid))
      .map((text) => (text.includes(trackA) ? trackA : text.includes(trackC) ? trackC : ""))
      .filter((v) => v.length > 0)
      .sort();

    expect(trackIds).toEqual([trackA, trackC].sort());

    const pages = verify
      .prepare("SELECT count FROM view_mediaItemPlaylistView_page WHERE \"group\" = ?")
      .all(playlistUuid) as Array<{ count: number }>;
    expect(pages.reduce((sum, p) => sum + p.count, 0)).toBe(2);

    verify.close();
  });
});
