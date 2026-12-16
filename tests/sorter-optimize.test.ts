import { describe, expect, it } from "vitest";
import { optimizePlaylistOrder } from "../src/sorter.js";
import type { Track } from "../src/types.js";

describe("optimizePlaylistOrder", () => {
  it("keeps anchors fixed while improving local penalty", () => {
    const tracks: Track[] = [
      { id: "a", title: "A", bpm: 124, camelot: "8A" },
      { id: "anchor", title: "Anchor", bpm: 128, camelot: "9A", locked: true },
      { id: "x", title: "X", bpm: 150, camelot: "1B" },
      { id: "b", title: "B", bpm: 129, camelot: "9B" },
      { id: "c", title: "C", bpm: 130, camelot: "10B" },
    ];

    const result = optimizePlaylistOrder(tracks, { maxPasses: 6, windowSize: 3 });

    const anchorIndexBefore = tracks.findIndex((t) => t.id === "anchor");
    const anchorIndexAfter = result.playlist.findIndex((t) => t.id === "anchor");

    expect(anchorIndexAfter).toBe(anchorIndexBefore);
    expect(result.after.totalPenalty).toBeLessThanOrEqual(result.before.totalPenalty);
  });

  it("never moves the first or last track during optimization", () => {
    const tracks: Track[] = [
      { id: "bridge-start", title: "Bridge Start", bpm: 128, camelot: "8A" },
      { id: "m1", title: "M1", bpm: 150, camelot: "1B" },
      { id: "m2", title: "M2", bpm: 125, camelot: "8B" },
      { id: "m3", title: "M3", bpm: 126, camelot: "9A" },
      { id: "bridge-end", title: "Bridge End", bpm: 95, camelot: "3A" },
    ];

    const result = optimizePlaylistOrder(tracks, { maxPasses: 6, windowSize: 4 });

    expect(result.playlist[0].id).toBe("bridge-start");
    expect(result.playlist[result.playlist.length - 1].id).toBe("bridge-end");
  });
});

import { effectiveBpmDistance, smoothnessPenalty, transitionScore, optimizeGlobalOrder, findBestInsertionIndex } from "../src/sorter.js";

const mk = (id: string, bpm: number, camelot?: string): Track => ({ id, title: id, bpm, camelot });

describe("Scoring v2", () => {
  it("erkennt Halftime/Doubletime als gültigen Übergang", () => {
    expect(effectiveBpmDistance(170, 85)).toBeLessThan(effectiveBpmDistance(170, 120));
    expect(transitionScore(mk("a", 174, "8A"), mk("b", 87, "8A"))).toBeLessThan(3);
  });
  it("behandelt fehlenden Key neutral statt als Clash", () => {
    const unknown = transitionScore(mk("a", 128, "8A"), mk("b", 128));
    const clash = transitionScore(mk("a", 128, "8A"), mk("b", 128, "2B"));
    expect(unknown).toBeLessThan(clash);
    expect(unknown).toBeGreaterThan(0);
  });
  it("bestraft Tempo-Zickzack, nicht gleichmäßige Rampen", () => {
    expect(smoothnessPenalty(mk("a", 120, "8A"), mk("b", 124, "8A"), mk("c", 128, "8A"))).toBe(0);
    expect(smoothnessPenalty(mk("a", 120, "8A"), mk("b", 128, "8A"), mk("c", 121, "8A"))).toBeGreaterThan(1);
  });
  it("ordnet bei gleichem Key nach Tempo-Rampe statt Zickzack", () => {
    const tracks = [124, 130, 126, 128, 132, 125, 129].map((b, i) => mk(`t${i}`, b, "8A"));
    const r = optimizeGlobalOrder(tracks, { lockFirst: true, lockLast: true });
    expect(r.after.totalPenalty).toBeLessThan(r.before.totalPenalty);
  });
  it("ist deterministisch", () => {
    const tracks = ["8A", "2B", "9A", "3B", "8B", "1A", "9B", "2A"].map((k, i) => mk(`t${i}`, 120 + ((i * 7) % 12), k));
    const ids = (x: Track[]) => x.map((t) => t.id).join();
    expect(ids(optimizeGlobalOrder(tracks).playlist)).toBe(ids(optimizeGlobalOrder(tracks).playlist));
  });
  it("fügt an der global besten Stelle ein", () => {
    const list = [mk("a", 124, "8A"), mk("b", 126, "9A"), mk("c", 128, "10A")];
    expect(findBestInsertionIndex(list, mk("x", 127, "9A"))).toBe(2);
  });
});
