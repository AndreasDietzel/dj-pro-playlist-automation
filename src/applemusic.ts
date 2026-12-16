import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
export const SUGGESTION_PLAYLIST = "DJ Vorschläge";

function esc(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

export interface SuggestionTrack {
  title: string;
  artist: string;
}

/**
 * Legt die Playlist "DJ Vorschläge" an (oder leert sie) und fügt Tracks aus der Library hinzu.
 * AppleScript sieht nur die Library – nicht gefundene Tracks werden zurückgemeldet.
 */
export async function fillSuggestionPlaylist(tracks: SuggestionTrack[], clear = true): Promise<{ added: SuggestionTrack[]; missing: SuggestionTrack[] }> {
  const added: SuggestionTrack[] = [];
  const missing: SuggestionTrack[] = [];

  await execFileAsync("osascript", ["-e", `tell application "Music"
  if not (exists user playlist "${SUGGESTION_PLAYLIST}") then make new user playlist with properties {name:"${SUGGESTION_PLAYLIST}"}
  ${clear ? `delete every track of user playlist "${SUGGESTION_PLAYLIST}"` : ""}
end tell`]);

  for (const t of tracks) {
    // Erst exakter Titel, dann ohne Klammerzusätze ("(Extended Mix)", "[Mixed]", "feat. …"), Artist nur erstes Wort
    const baseTitle = t.title.replace(/[\(\[].*?[\)\]]/g, "").replace(/\s+(feat\.?|ft\.?).*$/i, "").trim() || t.title;
    const firstArtist = t.artist.split(/[,&]|\bfeat\.?|\bx\b/i)[0].trim() || t.artist;
    const attempts = [
      [t.title, t.artist],
      [baseTitle, t.artist],
      [baseTitle, firstArtist],
    ];
    let found = false;
    for (const [title, artist] of attempts) {
      const script = `tell application "Music"
  set hits to (every track of library playlist 1 whose name contains "${esc(title)}" and artist contains "${esc(artist)}")
  if (count of hits) > 0 then
    duplicate (item 1 of hits) to user playlist "${SUGGESTION_PLAYLIST}"
    return "ok"
  end if
  return "missing"
end tell`;
      const { stdout } = await execFileAsync("osascript", ["-e", script]);
      if (stdout.trim() === "ok") { found = true; break; }
    }
    (found ? added : missing).push(t);
  }
  return { added, missing };
}

export interface ReviewedTrack extends SuggestionTrack {
  loved: boolean;
  disliked: boolean;
  rating: number; // 0–100 (Apple: 20 pro Stern)
  playedCount: number;
}

/**
 * Liest die Vorschlags-Playlist samt Urteil: ❤ (favorited, in älteren Music-Versionen loved), Dislike, Sterne, Wiedergaben.
 * So entscheidet der Nutzer beim Hören direkt in Apple Music, Claude liest das Urteil danach aus.
 */
export async function readSuggestionPlaylist(): Promise<ReviewedTrack[]> {
  const script = `tell application "Music"
  if not (exists user playlist "${SUGGESTION_PLAYLIST}") then return ""
  set out to ""
  repeat with t in (every track of user playlist "${SUGGESTION_PLAYLIST}")
    set lv to "false"
    try
      set lv to (favorited of t as text)
    on error
      try
        set lv to (loved of t as text)
      end try
    end try
    set out to out & (name of t as text) & "\t" & (artist of t as text) & "\t" & lv & "\t" & (disliked of t as text) & "\t" & (rating of t as text) & "\t" & (played count of t as text) & "\n"
  end repeat
  return out
end tell`;
  const { stdout } = await execFileAsync("osascript", ["-e", script]);
  return stdout
    .split("\n")
    .filter((l) => l.trim().length > 0)
    .map((l) => {
      const [title, artist, loved, disliked, rating, played] = l.split("\t");
      return { title, artist, loved: loved === "true", disliked: disliked === "true", rating: Number(rating) || 0, playedCount: Number(played) || 0 };
    });
}

export function searchLink(t: SuggestionTrack): string {
  return `https://music.apple.com/de/search?term=${encodeURIComponent(`${t.artist} ${t.title}`)}`;
}

export interface CatalogTrack {
  title: string;
  artist: string;
  album: string;
  genre: string;
  releaseDate: string; // YYYY-MM-DD
  durationSec: number;
  link: string;
  previewUrl?: string;
}

interface ItunesResult {
  trackName?: string;
  artistName?: string;
  collectionName?: string;
  primaryGenreName?: string;
  releaseDate?: string;
  trackTimeMillis?: number;
  trackViewUrl?: string;
  previewUrl?: string;
  kind?: string;
}

/**
 * Sucht im gesamten Apple-Music-Katalog (öffentliche iTunes-Search-API, kein Konto nötig).
 * Es werden nur die Suchbegriffe gesendet. BPM/Key liefert der Katalog nicht, die kommen erst
 * nach dem Hinzufügen zur Mediathek aus der djay-Analyse.
 */
export async function searchCatalog(term: string, limit = 25, country = "de"): Promise<CatalogTrack[]> {
  const url = `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&entity=song&country=${country}&limit=${Math.min(Math.max(limit, 1), 50)}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`Apple-Music-Katalog antwortet mit ${res.status}`);
  const data = (await res.json()) as { results?: ItunesResult[] };
  return (data.results ?? [])
    .filter((r) => r.trackName && r.artistName && r.trackViewUrl)
    .map((r) => ({
      title: r.trackName as string,
      artist: r.artistName as string,
      album: r.collectionName ?? "",
      genre: r.primaryGenreName ?? "",
      releaseDate: (r.releaseDate ?? "").slice(0, 10),
      durationSec: Math.round((r.trackTimeMillis ?? 0) / 1000),
      link: r.trackViewUrl as string,
      previewUrl: r.previewUrl,
    }));
}
