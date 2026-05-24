import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { listDjayPlaylists } from "../src/djay-db.js";

function tsafStrings(...values: string[]): Buffer {
  const chunks: Buffer[] = [];
  for (const v of values) {
    chunks.push(Buffer.from([0x08]));
    chunks.push(Buffer.from(v, "utf8"));
    chunks.push(Buffer.from([0x00]));
  }
  return Buffer.concat(chunks);
}

describe("listDjayPlaylists", () => {
  it("detects playlist names, uuids and track counts", () => {
    const dbPath = join(mkdtempSync(join(tmpdir(), "djay-playlist-list-")), "test.db");
    const db = new Database(dbPath);

    db.exec(`
      CREATE TABLE database2 (rowid INTEGER PRIMARY KEY, collection CHAR NOT NULL, key CHAR NOT NULL, data BLOB, metadata BLOB);
    `);

    const playlistA = "AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA";
    const playlistB = "BBBBBBBB-BBBB-BBBB-BBBB-BBBBBBBBBBBB";

    db.prepare("INSERT INTO database2 (collection, key, data) VALUES ('mediaItemPlaylists', ?, ?)")
      .run(playlistA, tsafStrings("ADCMediaItemPlaylist", playlistA, "uuid", "House Set", "name"));
    db.prepare("INSERT INTO database2 (collection, key, data) VALUES ('mediaItemPlaylists', ?, ?)")
      .run(playlistB, tsafStrings("ADCMediaItemPlaylist", playlistB, "uuid", "DnB Set", "name"));

    db.prepare("INSERT INTO database2 (collection, key, data) VALUES ('mediaItemPlaylistItems', ?, ?)")
      .run("ITEM-1", tsafStrings("ITEM-1", "uuid", playlistA, "playlistUUID", "11111111-1111-1111-1111-111111111111", "mediaItemUUID"));
    db.prepare("INSERT INTO database2 (collection, key, data) VALUES ('mediaItemPlaylistItems', ?, ?)")
      .run("ITEM-2", tsafStrings("ITEM-2", "uuid", playlistA, "playlistUUID", "22222222-2222-2222-2222-222222222222", "mediaItemUUID"));
    db.prepare("INSERT INTO database2 (collection, key, data) VALUES ('mediaItemPlaylistItems', ?, ?)")
      .run("ITEM-3", tsafStrings("ITEM-3", "uuid", playlistB, "playlistUUID", "33333333-3333-3333-3333-333333333333", "mediaItemUUID"));

    db.close();

    const result = listDjayPlaylists(dbPath);
    expect(result.length).toBe(2);

    const house = result.find((p) => p.uuid === playlistA);
    const dnb = result.find((p) => p.uuid === playlistB);

    expect(house?.name).toBe("House Set");
    expect(house?.trackCount).toBe(2);
    expect(dnb?.name).toBe("DnB Set");
    expect(dnb?.trackCount).toBe(1);
  });
});
