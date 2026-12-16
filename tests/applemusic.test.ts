import { afterEach, describe, expect, it, vi } from "vitest";
import { searchCatalog, searchLink } from "../src/applemusic.js";

afterEach(() => vi.unstubAllGlobals());

describe("searchCatalog", () => {
  it("mappt die Katalog-Antwort und verwirft Einträge ohne Link", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({
      ok: true,
      json: async () => ({
        results: [
          { trackName: "Turn", artistName: "Biome", collectionName: "Turn", primaryGenreName: "Dubstep", releaseDate: "2026-07-03T07:00:00Z", trackTimeMillis: 200000, trackViewUrl: "https://music.apple.com/de/album/x?i=1", previewUrl: "https://p" },
          { trackName: "Ohne Link", artistName: "X" },
        ],
      }),
    })));
    const r = await searchCatalog("biome");
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ title: "Turn", artist: "Biome", genre: "Dubstep", releaseDate: "2026-07-03", durationSec: 200 });
  });
  it("meldet Fehlerstatus", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 503 })));
    await expect(searchCatalog("x")).rejects.toThrow(/503/);
  });
  it("baut Suchlinks", () => {
    expect(searchLink({ title: "A B", artist: "C" })).toContain("C%20A%20B");
  });
});
