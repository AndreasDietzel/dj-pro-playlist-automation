import { describe, expect, it } from "vitest";
import { analyzeGaps, violatesExclusions } from "../src/gaps.js";
import type { Track } from "../src/types.js";

const t = (id: string, bpm: number, camelot?: string ): Track => ({ id, title: id, bpm, camelot });

describe("analyzeGaps", () => {
  it("findet Key-Clash und BPM-Sprung", () => {
    const gaps = analyzeGaps([t("a", 128, "8A"), t("b", 128, "2B"), t("c", 140, "2B")]);
    expect(gaps.map((g) => g.type).sort()).toEqual(["bpm-sprung", "harmonie"]);
  });
  it("meldet fehlende Analyse", () => {
    expect(analyzeGaps([t("a", 128, "8A"), t("b", 0)])[0].type).toBe("analyse-fehlt");
  });
  it("erkennt kleinen Pool", () => {
    const gaps = analyzeGaps([t("a", 128, "8A"), t("b", 128, "8A")], { poolTarget: 30 });
    expect(gaps.map((g) => g.type)).toEqual(["pool-klein"]);
  });
  it("nutzt für DnB engere BPM-Grenze", () => {
    expect(analyzeGaps([t("a", 172, "8A"), t("b", 176, "8A")]).some((g) => g.type === "bpm-sprung")).toBe(true);
  });
  it("blockt Neurofunk/Jump Up", () => {
    expect(violatesExclusions("Foo – Bar | Jump Up")).toBe(true);
    expect(violatesExclusions("Etherwood – Liquid")).toBe(false);
  });
});

import { optimizeGlobalOrder } from "../src/sorter.js";
describe("optimizeGlobalOrder", () => {
  it("verbessert eine durchmischte Reihenfolge und behält alle Tracks", () => {
    const keys = ["8A", "2B", "9A", "3B", "8B", "1A", "9B", "2A"];
    const tracks = keys.map((k, i) => t(`t${i}`, 120 + ((i * 7) % 12), k));
    const r = optimizeGlobalOrder(tracks);
    expect(r.after.totalPenalty).toBeLessThan(r.before.totalPenalty);
    expect(r.playlist.map((x) => x.id).sort()).toEqual(tracks.map((x) => x.id).sort());
  });
  it("hält fixierte Enden", () => {
    const tracks = ["8A", "2B", "9A", "3B", "8B", "1A"].map((k, i) => t(`t${i}`, 124 + i, k));
    const r = optimizeGlobalOrder(tracks, { lockFirst: true, lockLast: true });
    expect(r.playlist[0].id).toBe("t0");
    expect(r.playlist[5].id).toBe("t5");
  });
});
