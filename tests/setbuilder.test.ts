import { describe, expect, it } from "vitest";
import { buildSet } from "../src/setbuilder.js";
import { camelotDistance } from "../src/camelot.js";
import { evaluateSortQuality } from "../src/sorter.js";
import type { Track } from "../src/types.js";

const mk = (id: string, bpm: number, camelot: string, artist = id): Track => ({ id, title: id, artist, bpm, camelot });

function pool(): Track[] {
  const keys = ["7A", "8A", "9A", "10A", "11A", "12A", "8B", "9B", "10B"];
  const out: Track[] = [];
  for (let i = 0; i < 60; i += 1) out.push(mk(`p${i}`, 122 + (i % 10), keys[i % keys.length], `artist${i}`));
  return out;
}

describe("buildSet", () => {
  const seeds = [mk("s1", 124, "7A"), mk("s2", 128, "10A"), mk("s3", 130, "12A")];

  it("liefert die gewünschte Länge, Seeds in Reihenfolge, keine Duplikate", () => {
    const r = buildSet(seeds, pool(), { length: 15 });
    expect(r.tracks).toHaveLength(15);
    expect(new Set(r.tracks.map((t) => t.id)).size).toBe(15);
    expect(r.tracks.filter((t) => ["s1", "s2", "s3"].includes(t.id)).map((t) => t.id)).toEqual(["s1", "s2", "s3"]);
    expect(r.tracks[0].id).toBe("s1");
    expect(r.tracks[14].id).toBe("s3");
  });

  it("baut harmonische Brücken (Key-Distanz ≤ 2 zwischen Nachbarn)", () => {
    const r = buildSet(seeds, pool(), { length: 15 });
    for (let i = 1; i < r.tracks.length; i += 1) {
      expect(camelotDistance(r.tracks[i - 1].camelot, r.tracks[i].camelot)).toBeLessThanOrEqual(2);
    }
    expect(evaluateSortQuality(r.tracks).averagePenalty).toBeLessThan(3.5);
  });

  it("begrenzt Tracks je Artist und respektiert exclude", () => {
    const same = pool().map((t, i) => (i % 2 === 0 ? { ...t, artist: "Dauergast" } : t));
    const exclude = new Set(["p1", "p3"]);
    const r = buildSet(seeds, same, { length: 15, maxPerArtist: 2, excludeIds: exclude });
    expect(r.tracks.filter((t) => t.artist === "Dauergast").length).toBeLessThanOrEqual(2);
    expect(r.tracks.some((t) => exclude.has(t.id))).toBe(false);
  });

  it("füllt mit nur einem Seed Richtung endBpm auf", () => {
    const r = buildSet([mk("s", 120, "8A")], pool(), { length: 10, endBpm: 128, bpmTolerance: 10 });
    expect(r.tracks).toHaveLength(10);
    expect(r.tracks[0].id).toBe("s");
    expect(r.tracks[9].bpm).toBeGreaterThan(r.tracks[1].bpm - 1);
  });

  it("warnt bei zu kleinem Pool und zu weit entfernten Seeds", () => {
    const r = buildSet([mk("a", 124, "1A"), mk("b", 124, "7A")], pool().slice(0, 3), { length: 12 });
    expect(r.warnings.length).toBeGreaterThan(0);
  });

  it("ist deterministisch", () => {
    const ids = (x: Track[]) => x.map((t) => t.id).join();
    expect(ids(buildSet(seeds, pool(), { length: 12 }).tracks)).toBe(ids(buildSet(seeds, pool(), { length: 12 }).tracks));
  });
});
