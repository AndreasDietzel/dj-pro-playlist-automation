import { describe, expect, it } from "vitest";
import { applyIncrementalChanges } from "../src/sorter.js";
import type { Track } from "../src/types.js";

const basePlaylist: Track[] = [
  { id: "a", title: "A", bpm: 126, camelot: "8A" },
  { id: "b", title: "B", bpm: 128, camelot: "9A", locked: true },
  { id: "c", title: "C", bpm: 130, camelot: "9B" },
];

describe("applyIncrementalChanges", () => {
  it("inserts a new track without reordering existing tracks", () => {
    const result = applyIncrementalChanges(basePlaylist, {
      added: [{ id: "x", title: "X", bpm: 129, camelot: "9A" }],
      removedIds: [],
    });

    const ids = result.playlist.map((t) => t.id);
    expect(ids).toContain("x");

    const existingOrder = ids.filter((id) => ["a", "b", "c"].includes(id));
    expect(existingOrder).toEqual(["a", "b", "c"]);
  });

  it("does not remove locked anchors", () => {
    const result = applyIncrementalChanges(basePlaylist, {
      added: [],
      removedIds: ["b"],
    });

    expect(result.playlist.map((t) => t.id)).toContain("b");
    expect(result.warnings.join("\n")).toMatch(/Anchor track not removed/);
  });
});
