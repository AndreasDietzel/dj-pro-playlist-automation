import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { applyFullPlaylistToDjay, applyPlaylistOrderToDjay, repairPlaylistRelationships } from "../src/djay-db.js";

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

  it("schreibt in eine leere Playlist mit Vorlage aus einer anderen Playlist", () => {
    const dbPath = join(mkdtempSync(join(tmpdir(), "djaydb-empty-test-")), "test.db");
    const db = new Database(dbPath);
    db.exec(`
      CREATE TABLE database2 (rowid INTEGER PRIMARY KEY, collection CHAR NOT NULL, key CHAR NOT NULL, data BLOB, metadata BLOB);
      CREATE TABLE view_mediaItemPlaylistView_page (pageKey CHAR NOT NULL PRIMARY KEY, "group" CHAR NOT NULL, prevPageKey CHAR, count INTEGER, data BLOB);
      CREATE TABLE view_mediaItemPlaylistView_map (rowid INTEGER PRIMARY KEY, pageKey CHAR NOT NULL);
    `);
    const other = "EEEEEEEE-EEEE-EEEE-EEEE-EEEEEEEEEEEE";
    const empty = "FFFFFFFF-FFFF-FFFF-FFFF-FFFFFFFFFFFF";
    const trackA = "AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA";
    const trackB = "BBBBBBBB-BBBB-BBBB-BBBB-BBBBBBBBBBBB";
    const trackC = "CCCCCCCC-CCCC-CCCC-CCCC-CCCCCCCCCCCC";
    db.prepare("INSERT INTO database2 (rowid, collection, key, data) VALUES (301, 'mediaItemPlaylists', ?, ?)").run(empty, tsafStrings("Neu", "name"));
    db.prepare("INSERT INTO database2 (rowid, collection, key, data) VALUES (302, 'mediaItemPlaylistItems', ?, ?)")
      .run("ITEM-X", tsafStrings("ITEM-X", "uuid", other, "playlistUUID", trackA, "mediaItemUUID"));
    db.close();

    const result = applyFullPlaylistToDjay(dbPath, empty, [trackB, trackC]);
    expect(result.createdEntries).toBe(2);

    const verify = new Database(dbPath, { readonly: true });
    const rows = verify.prepare("SELECT data FROM database2 WHERE collection = 'mediaItemPlaylistItems'").all() as Array<{ data: Buffer }>;
    const texts = rows.map((r) => r.data.toString("utf8"));
    expect(texts.filter((t) => t.includes(empty))).toHaveLength(2);
    expect(texts.filter((t) => t.includes(other))).toHaveLength(1); // Vorlage der anderen Playlist bleibt unberührt
    const pages = verify.prepare('SELECT count FROM view_mediaItemPlaylistView_page WHERE "group" = ?').all(empty) as Array<{ count: number }>;
    expect(pages.reduce((n, p) => n + p.count, 0)).toBe(2);
    verify.close();
  });

  it("verweigert Schreiben in eine nicht existierende leere Playlist", () => {
    const dbPath = join(mkdtempSync(join(tmpdir(), "djaydb-missing-test-")), "test.db");
    const db = new Database(dbPath);
    db.exec(`
      CREATE TABLE database2 (rowid INTEGER PRIMARY KEY, collection CHAR NOT NULL, key CHAR NOT NULL, data BLOB, metadata BLOB);
      CREATE TABLE view_mediaItemPlaylistView_page (pageKey CHAR NOT NULL PRIMARY KEY, "group" CHAR NOT NULL, prevPageKey CHAR, count INTEGER, data BLOB);
      CREATE TABLE view_mediaItemPlaylistView_map (rowid INTEGER PRIMARY KEY, pageKey CHAR NOT NULL);
    `);
    db.close();
    expect(() => applyFullPlaylistToDjay(dbPath, "FFFFFFFF-FFFF-FFFF-FFFF-FFFFFFFFFFFF", ["AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA"])).toThrow(/existiert in djay nicht/);
  });

  describe("Relationship-Edges", () => {
    const PL = "11111111-1111-1111-1111-111111111111";
    const tA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const tB = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const tC = "cccccccccccccccccccccccccccccccc"; // ohne nativen mediaItems-Eintrag

    function setup(): string {
      const dbPath = join(mkdtempSync(join(tmpdir(), "djaydb-rel-test-")), "test.db");
      const db = new Database(dbPath);
      db.exec(`
        CREATE TABLE database2 (rowid INTEGER PRIMARY KEY, collection CHAR NOT NULL, key CHAR NOT NULL, data BLOB, metadata BLOB);
        CREATE TABLE view_mediaItemPlaylistView_page (pageKey CHAR NOT NULL PRIMARY KEY, "group" CHAR NOT NULL, prevPageKey CHAR, count INTEGER, data BLOB);
        CREATE TABLE view_mediaItemPlaylistView_map (rowid INTEGER PRIMARY KEY, pageKey CHAR NOT NULL);
        CREATE TABLE relationship_relationship ("rowid" INTEGER PRIMARY KEY, "name" CHAR NOT NULL, "src" INTEGER NOT NULL, "dst" BLOB NOT NULL, "rules" INTEGER, "manual" INTEGER);
      `);
      const ins = db.prepare("INSERT INTO database2 (rowid, collection, key, data) VALUES (?, ?, ?, ?)");
      ins.run(1, "mediaItemPlaylists", PL, tsafStrings("Test", "name"));
      ins.run(10, "mediaItems", tA, tsafStrings(tA, "uuid"));
      ins.run(11, "mediaItems", tB, tsafStrings(tB, "uuid"));
      ins.run(20, "mediaItemPlaylistItems", "ITEM-A", tsafStrings("ITEM-A", "uuid", PL, "playlistUUID", tA, "mediaItemUUID"));
      ins.run(21, "mediaItemPlaylistItems", "ITEM-C", tsafStrings("ITEM-C", "uuid", PL, "playlistUUID", tC, "mediaItemUUID"));
      db.prepare('INSERT INTO view_mediaItemPlaylistView_page (pageKey, "group", prevPageKey, count, data) VALUES (?, ?, ?, ?, ?)').run("P", PL, null, 2, makePageData([20, 21]));
      db.prepare("INSERT INTO view_mediaItemPlaylistView_map (rowid, pageKey) VALUES (20, 'P')").run();
      db.prepare("INSERT INTO view_mediaItemPlaylistView_map (rowid, pageKey) VALUES (21, 'P')").run();
      db.close();
      return dbPath;
    }

    it("Dry-Run ändert nichts und meldet Reparaturbedarf und Tracks ohne nativen Eintrag", () => {
      const dbPath = setup();
      const r = repairPlaylistRelationships(dbPath, { dryRun: true });
      expect(r.playlists[0].repairedItems).toBe(1);
      expect(r.playlists[0].withoutMediaItem.map((t) => t.id)).toEqual([tC]);
      const v = new Database(dbPath, { readonly: true });
      expect((v.prepare("SELECT count(*) n FROM relationship_relationship").get() as { n: number }).n).toBe(0);
      v.close();
    });

    it("legt die drei Edges mit INTEGER-Typ an und ist idempotent", () => {
      const dbPath = setup();
      repairPlaylistRelationships(dbPath, { dryRun: false });
      const again = repairPlaylistRelationships(dbPath, { dryRun: false });
      expect(again.playlists[0].edgesCreated).toBe(0);
      const v = new Database(dbPath, { readonly: true });
      const edges = v.prepare("SELECT name, src, typeof(dst) t, dst, rules FROM relationship_relationship ORDER BY name").all() as Array<{ name: string; src: number; t: string; dst: number; rules: number }>;
      expect(edges).toHaveLength(3);
      expect(edges.every((e) => e.t === "integer")).toBe(true);
      expect(edges.find((e) => e.name === "mediaItemPlaylistItemMediaItem")).toMatchObject({ src: 20, dst: 10, rules: 4 });
      expect(edges.find((e) => e.name === "mediaItemPlaylistItemPlaylist")).toMatchObject({ src: 20, dst: 1, rules: 4 });
      expect(edges.find((e) => e.name === "mediaItemPlaylistItem")).toMatchObject({ src: 1, dst: 20, rules: 2 });
      v.close();
    });

    it("Schreiben verknüpft neue Einträge und räumt Edges entfernter Einträge ab", () => {
      const dbPath = setup();
      repairPlaylistRelationships(dbPath, { dryRun: false });
      // ITEM-C (kein nativer Eintrag) fliegt raus, tB kommt neu dazu
      applyFullPlaylistToDjay(dbPath, PL, [tB, tA]);
      const v = new Database(dbPath, { readonly: true });
      const n = (v.prepare("SELECT count(*) n FROM relationship_relationship WHERE name='mediaItemPlaylistItemMediaItem'").get() as { n: number }).n;
      expect(n).toBe(2);
      v.close();
    });

    it("verweigert neue Einträge ohne nativen djay-Eintrag", () => {
      const dbPath = setup();
      expect(() => applyFullPlaylistToDjay(dbPath, PL, [tA, tC, "dddddddddddddddddddddddddddddddd"])).toThrow(/keinen nativen djay-Eintrag/);
    });

    it("bereinigt doppelte Zeilen desselben Tracks, behält eine verknüpfte und räumt die Edges der anderen ab", () => {
      const dbPath = setup();
      const w = new Database(dbPath);
      // zweite Zeile desselben Tracks A (wie nach erneutem Hinzufügen in djay)
      w.prepare("INSERT INTO database2 (rowid, collection, key, data) VALUES (22, 'mediaItemPlaylistItems', 'ITEM-A2', ?)")
        .run(tsafStrings("ITEM-A2", "uuid", PL, "playlistUUID", tA, "mediaItemUUID"));
      w.prepare("INSERT INTO relationship_relationship (name, src, dst, rules, manual) VALUES ('mediaItemPlaylistItemMediaItem', 22, 10, 4, 0)").run();
      w.close();

      // gewünscht: jeder Track genau einmal
      applyFullPlaylistToDjay(dbPath, PL, [tA, tC]);

      const v = new Database(dbPath, { readonly: true });
      const rows = v.prepare("SELECT rowid, key FROM database2 WHERE collection = 'mediaItemPlaylistItems'").all() as Array<{ rowid: number; key: string }>;
      expect(rows).toHaveLength(2);
      const keptA = rows.find((r) => r.key.startsWith("ITEM-A"))!;
      const mediaEdges = v.prepare("SELECT src FROM relationship_relationship WHERE name = 'mediaItemPlaylistItemMediaItem'").all() as Array<{ src: number }>;
      expect(mediaEdges.map((e) => e.src)).toContain(keptA.rowid); // übrig gebliebene Zeile ist verknüpft
      const orphaned = v.prepare("SELECT count(*) n FROM relationship_relationship r WHERE r.src NOT IN (SELECT rowid FROM database2) OR r.dst NOT IN (SELECT rowid FROM database2)").get() as { n: number };
      expect(orphaned.n).toBe(0);
      v.close();
    });
  });
});
