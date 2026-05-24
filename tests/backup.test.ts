import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createRotatingBackup, listBackups, restoreBackup } from "../src/backup.js";
import type { Track } from "../src/types.js";

function sampleTrack(id: string): Track {
  return { id, title: id.toUpperCase(), bpm: 128, camelot: "8A" };
}

describe("backup rotation", () => {
  it("keeps exactly 3 rotating backups", () => {
    const dir = mkdtempSync(join(tmpdir(), "djpro-backup-test-"));

    createRotatingBackup(dir, [sampleTrack("a")], "run-1");
    createRotatingBackup(dir, [sampleTrack("b")], "run-2");
    createRotatingBackup(dir, [sampleTrack("c")], "run-3");
    createRotatingBackup(dir, [sampleTrack("d")], "run-4");

    const backups = listBackups(dir);
    expect(backups.length).toBe(3);

    const restored1 = restoreBackup(dir, 1);
    const restored2 = restoreBackup(dir, 2);
    const restored3 = restoreBackup(dir, 3);

    expect(restored1.playlist[0].id).toBe("d");
    expect(restored2.playlist[0].id).toBe("c");
    expect(restored3.playlist[0].id).toBe("b");
  });
});
