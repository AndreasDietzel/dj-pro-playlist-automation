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
