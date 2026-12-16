#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { fillSuggestionPlaylist, readSuggestionPlaylist, searchCatalog, searchLink, SUGGESTION_PLAYLIST } from "./applemusic.js";
import { createRotatingBackup, listBackups, restoreBackup } from "./backup.js";
import { applyFullPlaylistToDjay, exportPlaylistFromDjay, getLibraryTrack, hasNativeMediaItem, repairPlaylistRelationships, listDjayPlaylists, listLibraryTracks, searchDjayLibrary } from "./djay-db.js";
import { buildSet, weakestTransitions } from "./setbuilder.js";
import { analyzeGaps, keyLabel, violatesExclusions } from "./gaps.js";
import { isAppRunning, startApp, stopApp } from "./runtime.js";
import { redactPersonalPath } from "./security.js";
import { findBestInsertionIndex, evaluateSortQuality, optimizeGlobalOrder, transitionScore } from "./sorter.js";
import { addMemoryEntry, memoryContains, MEMORY_REL, readMemory, rejectedText } from "./vault.js";
import type { Track } from "./types.js";

const DB_PATH =
  process.env.DJPRO_DB ?? join(homedir(), "Music/djay/djay Media Library.djayMediaLibrary/MediaLibrary.db");
const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BACKUP_ROOT = process.env.DJPRO_BACKUP_DIR ?? join(PROJECT_ROOT, "data/backups");
const APP = process.env.DJPRO_APP ?? "djay Pro";
const CONFIRM = "I_UNDERSTAND_MEMBERSHIP_CHANGES";
const MAX_DB_COPIES = 3;
/** Namenspräfix der Set-Playlists (z. B. "DJSet 11 House …"), per DJPRO_SET_PREFIX änderbar. */
const SET_PREFIX = (process.env.DJPRO_SET_PREFIX ?? "DJSet").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const server = new McpServer({ name: "djpro", version: "0.2.0" });

type ToolResult = { content: Array<{ type: "text"; text: string }>; isError?: boolean };
const ok = (data: unknown): ToolResult => ({ content: [{ type: "text", text: typeof data === "string" ? data : JSON.stringify(data, null, 2) }] });
const fail = (msg: string): ToolResult => ({ content: [{ type: "text", text: msg }], isError: true });

function guard<A>(fn: (a: A) => Promise<ToolResult> | ToolResult) {
  return async (a: A): Promise<ToolResult> => {
    try {
      return await fn(a);
    } catch (e) {
      return fail(redactPersonalPath(e instanceof Error ? e.message : String(e)));
    }
  };
}

function setView(tracks: Track[]) {
  return tracks.map((t, i) => ({
    "#": i + 1,
    id: t.id,
    titel: t.title,
    artist: t.artist ?? "",
    bpm: t.bpm || "?",
    key: t.camelot ?? "?",
    dBpm: i === 0 || !t.bpm || !tracks[i - 1].bpm ? null : Math.round((t.bpm - tracks[i - 1].bpm) * 10) / 10,
    keyCheck: i === 0 ? "—" : keyLabel(tracks[i - 1].camelot, t.camelot),
  }));
}

function backupDirFor(uuid: string): string {
  if (!/^[0-9A-F-]{36}$/i.test(uuid)) throw new Error("Ungültige Playlist-UUID");
  return join(BACKUP_ROOT, `${uuid}`);
}

function copyDbBackup(): string {
  const dir = join(BACKUP_ROOT, "db");
  mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const target = join(dir, `MediaLibrary-${stamp}.db`);
  copyFileSync(DB_PATH, target);
  const copies = readdirSync(dir).filter((f) => f.startsWith("MediaLibrary-")).sort();
  while (copies.length > MAX_DB_COPIES) rmSync(join(dir, copies.shift() as string));
  return target;
}

// ─── Lesen ─────────────────────────────────────────────────────────────────

server.registerTool(
  "list_playlists",
  { description: "Alle djay-Pro-Playlists mit UUID und Trackzahl.", inputSchema: {} },
  guard(async () => ok(listDjayPlaylists(DB_PATH)))
);

server.registerTool(
  "get_set",
  {
    description: "Tracks einer Playlist in Reihenfolge mit BPM, Camelot-Key, ΔBPM und Key-Check (✅ ⚡ ⚠️ ❌ ❓). Warnt bei Tracks ohne nativen djay-Eintrag oder ohne Analyse. Nach jedem Hinzufügen durch den Nutzer in djay zuerst hiermit prüfen.",
    inputSchema: { playlistUuid: z.string() },
  },
  guard(async ({ playlistUuid }) => {
    const tracks = exportPlaylistFromDjay(DB_PATH, playlistUuid);
    const nativ = tracks.map((t) => hasNativeMediaItem(DB_PATH, t.id));
    const problem = tracks.filter((_, i) => !nativ[i]).map((t) => t.title);
    const ohneKey = tracks.filter((t) => !t.bpm || !t.camelot).map((t) => t.title);
    return ok({
      trackCount: tracks.length,
      quality: evaluateSortQuality(tracks),
      ...(problem.length ? { warnung: `${problem.length} Tracks ohne nativen djay-Eintrag (zeigen in djay keinen Text): ${problem.join(", ")}. Diese Tracks in djay selbst zur Playlist hinzufügen.` } : {}),
      ...(ohneKey.length ? { ohneAnalyse: ohneKey } : {}),
      tracks: setView(tracks),
    });
  })
);

server.registerTool(
  "search_library",
  { description: "Sucht Tracks in der djay-Library (Titel/Artist) und liefert Track-IDs für apply_add.", inputSchema: { query: z.string(), limit: z.number().int().min(1).max(50).optional() } },
  guard(async ({ query, limit }) => ok(searchDjayLibrary(DB_PATH, query, limit ?? 20)))
);

server.registerTool(
  "analyze_gaps",
  {
    description:
      "Findet Songlücken in einer Playlist: harmonie, bpm-sprung, analyse-fehlt, pool-klein. Sortiert nach Schwere.",
    inputSchema: {
      playlistUuid: z.string(),
      maxBpmJump: z.number().optional(),
      poolTarget: z.number().int().optional(),
    },
  },
  guard(async ({ playlistUuid, maxBpmJump, poolTarget }) => {
    const tracks = exportPlaylistFromDjay(DB_PATH, playlistUuid);
    const gaps = analyzeGaps(tracks, { maxBpmJump, poolTarget });
    // Echte Songlücken = was auch nach bestmöglicher Reihenfolge bleibt; der Rest ist nur Sortierfehler.
    const best = optimizeGlobalOrder(tracks, { lockFirst: true, lockLast: true });
    const real = analyzeGaps(best.playlist, { maxBpmJump, poolTarget }).filter((g) => g.type !== "pool-klein" && g.type !== "analyse-fehlt");
    const current = gaps.filter((g) => g.type !== "pool-klein" && g.type !== "analyse-fehlt");
    return ok({
      trackCount: tracks.length,
      hinweis: real.length < current.length
        ? `${current.length - real.length} von ${current.length} Lücken verschwinden durch Umsortieren (propose_order). Erst sortieren, dann Tracks suchen.`
        : "Umsortieren behebt keine Lücke – hier fehlt wirklich ein Track.",
      echteLueckenNachUmsortieren: real.length,
      gaps: gaps.map((g) => ({
        typ: g.type,
        schwere: g.severity,
        position: g.position,
        von: g.from ? `${g.from.artist ?? ""} – ${g.from.title} (${g.from.bpm}, ${g.from.camelot ?? "?"})` : undefined,
        nach: g.to ? `${g.to.artist ?? ""} – ${g.to.title} (${g.to.bpm}, ${g.to.camelot ?? "?"})` : undefined,
        hinweis: g.note,
      })),
    });
  })
);

server.registerTool(
  "suggest_insert_position",
  {
    description: "Beste Einfügestelle für einen Kandidaten (bpm + camelot) in einer Playlist; Score-Delta und Übergangs-Check zu den Nachbarn. Schreibt nichts.",
    inputSchema: {
      playlistUuid: z.string(),
      bpm: z.number(),
      camelot: z.string(),
      title: z.string().optional(),
    },
  },
  guard(async ({ playlistUuid, bpm, camelot, title }) => {
    const tracks = exportPlaylistFromDjay(DB_PATH, playlistUuid);
    const cand: Track = { id: "candidate", title: title ?? "Kandidat", bpm, camelot };
    const idx = findBestInsertionIndex(tracks, cand);
    const left = tracks[idx - 1];
    const right = tracks[idx];
    const delta =
      transitionScore(left, cand) + transitionScore(cand, right) - transitionScore(left, right);
    return ok({
      indexNullbasiert: idx,
      positionImSet: idx + 1,
      scoreDelta: Math.round(delta * 100) / 100,
      links: left ? { titel: left.title, bpm: left.bpm, key: left.camelot, check: keyLabel(left.camelot, camelot) } : null,
      rechts: right ? { titel: right.title, bpm: right.bpm, key: right.camelot, check: keyLabel(camelot, right.camelot) } : null,
    });
  })
);


server.registerTool(
  "check_set_flow",
  {
    description:
      "Prüft das Gesamtset über alle DJSet-Playlists hinweg: Playlists nach Nummernpräfix im Namen sortiert (11, 12, 14, 21 …), pro Phase Start/Ende/BPM-Spanne und die Übergänge zwischen den Phasen (Ende → Anfang) mit Key-Check und BPM-Differenz. Meldet Phasenwechsel, die eine Brücke brauchen (Playlist 'Bridges'). Schreibt nichts.",
    inputSchema: {},
  },
  guard(async () => {
    const lists = listDjayPlaylists(DB_PATH)
      .filter((p) => new RegExp(`^${SET_PREFIX}\\b.*?\\b\\d{2}\\b`, "i").test(p.name) && p.trackCount > 0)
      .sort((a, b) => Number(/\b(\d{2})\b/.exec(a.name)?.[1] ?? 99) - Number(/\b(\d{2})\b/.exec(b.name)?.[1] ?? 99));
    const phases = lists.map((p) => ({ p, tracks: exportPlaylistFromDjay(DB_PATH, p.uuid) }));
    const bridges = listDjayPlaylists(DB_PATH).find((p) => /^bridges$/i.test(p.name));
    const bridgeTracks = bridges ? exportPlaylistFromDjay(DB_PATH, bridges.uuid) : [];
    const label = (t?: Track) => (t ? `${t.artist ?? ""} – ${t.title} (${t.bpm || "?"}, ${t.camelot ?? "?"})` : null);
    const bpms = (ts: Track[]) => ts.filter((t) => t.bpm > 0).map((t) => t.bpm);

    return ok({
      phasen: phases.map(({ p, tracks }) => ({
        name: p.name,
        tracks: tracks.length,
        bpmVonBis: bpms(tracks).length ? [Math.min(...bpms(tracks)), Math.max(...bpms(tracks))] : null,
        start: label(tracks[0]),
        ende: label(tracks[tracks.length - 1]),
        ohneKey: tracks.filter((t) => !t.camelot).length,
        qualitaet: evaluateSortQuality(tracks).averagePenalty,
      })),
      uebergaenge: phases.slice(1).map(({ p, tracks }, i) => {
        const prev = phases[i];
        const from = prev.tracks[prev.tracks.length - 1];
        const to = tracks[0];
        const score = transitionScore(from, to);
        return {
          von: prev.p.name,
          nach: p.name,
          ende: label(from),
          start: label(to),
          keyCheck: keyLabel(from?.camelot, to?.camelot),
          dBpm: from?.bpm && to?.bpm ? Math.round((to.bpm - from.bpm) * 10) / 10 : null,
          score: Math.round(score * 100) / 100,
          bruecke: score > 5 ? "nötig" : "ok",
        };
      }),
      bridges: bridgeTracks.map((t) => label(t)),
    });
  })
);


server.registerTool(
  "build_set",
  {
    description:
      "Baut aus wenigen Seed-Tracks (IDs aus search_library) ein komplettes Set und füllt es aus der analysierten djay-Library auf. Seeds sind Anker in der gegebenen Reihenfolge; dazwischen sucht Beam-Search Tracks mit minimalen Übergangskosten entlang einer BPM-Kurve von Seed zu Seed. Filtert Abgelehntes aus dem Gedächtnis, begrenzt Tracks je Artist und kann Tracks aus bestehenden Playlists ausschließen. Schreibt nichts: Ergebnis mit apply_order in eine (leere) djay-Playlist übernehmen. Danach Fülltracks in Apple Music anhören (apple_music_fill) und aussortieren.",
    inputSchema: {
      seedTrackIds: z.array(z.string()).min(1).max(12),
      length: z.number().int().min(2).max(90).default(20).describe("Gesamtzahl Tracks inkl. Seeds (~90 s pro Track bei Mix)"),
      keepSeedOrder: z.boolean().default(true),
      bpmMin: z.number().optional(),
      bpmMax: z.number().optional(),
      bpmTolerance: z.number().default(6).describe("Abstand zur BPM-Spanne der Seeds, wenn bpmMin/bpmMax fehlen"),
      endBpm: z.number().optional().describe("Ziel-BPM am Ende, wenn nach dem letzten Seed aufgefüllt wird"),
      maxPerArtist: z.number().int().min(1).default(2),
      avoidPlaylistUuids: z.array(z.string()).default([]).describe("Tracks aus diesen Playlists nicht erneut verwenden"),
      pool: z.enum(["kuratiert", "alles"]).default("kuratiert").describe("kuratiert = nur Tracks, die du schon aufgelegt hast oder in einer djay-Playlist liegen; alles = komplette analysierte Library"),
    },
  },
  guard(async ({ seedTrackIds, length, keepSeedOrder, bpmMin, bpmMax, bpmTolerance, endBpm, maxPerArtist, avoidPlaylistUuids, pool: poolMode }) => {
    const seeds: Track[] = [];
    for (const id of seedTrackIds) {
      const t = getLibraryTrack(DB_PATH, id);
      if (!t) return fail(`Seed ${id} nicht in der djay-Library (search_library nutzen).`);
      if (!t.bpm || !t.camelot) return fail(`Seed '${t.title}' ist nicht analysiert (BPM/Key fehlen).`);
      seeds.push(t);
    }
    const bpms = seeds.map((t) => t.bpm);
    const lo = bpmMin ?? Math.min(...bpms) - bpmTolerance;
    const hi = bpmMax ?? Math.max(...bpms) + bpmTolerance;
    const { tracks: library, unanalyzed } = listLibraryTracks(DB_PATH, { minBpm: lo, maxBpm: hi });

    const rejected = rejectedText();
    const exclude = new Set<string>();
    for (const uuid of avoidPlaylistUuids) for (const t of exportPlaylistFromDjay(DB_PATH, uuid)) exclude.add(t.id);
    let abgelehnt = 0;
    let nichtKuratiert = 0;
    const pool = library.filter((t) => {
      if (poolMode === "kuratiert" && t.playedCount === 0 && !t.inPlaylist) { nichtKuratiert += 1; return false; }
      const text = `${t.artist ?? ""} ${t.title}`;
      if (violatesExclusions(text)) return false;
      if (rejected && rejected.includes(`${t.artist ?? ""} – ${t.title}`.toLowerCase())) { abgelehnt += 1; return false; }
      return true;
    });

    const built = buildSet(seeds, pool, { length, keepSeedOrder, bpmMin: lo, bpmMax: hi, endBpm, maxPerArtist, excludeIds: exclude });
    const seedSet = new Set(built.seedIds);
    return ok({
      trackCount: built.tracks.length,
      quality: evaluateSortQuality(built.tracks),
      poolGroesse: pool.length,
      poolModus: poolMode,
      bpmFenster: [Math.round(lo), Math.round(hi)],
      uebersprungen: { ohneAnalyse: unanalyzed, abgelehnt, ausAndererPlaylist: exclude.size, nichtKuratiert },
      warnungen: built.warnings,
      schwaechsteUebergaenge: weakestTransitions(built.tracks),
      orderedTrackIds: built.tracks.map((t) => t.id),
      tracks: setView(built.tracks).map((r, i) => ({ ...r, quelle: seedSet.has(built.tracks[i].id) ? "Seed" : "Library" })),
      hinweis: "Nur ein Vorschlag. Fülltracks anhören (apple_music_fill), dann mit apply_order in eine leere djay-Playlist schreiben (Dry-Run zuerst).",
    });
  })
);

// ─── Obsidian-Gedächtnis ───────────────────────────────────────────────────

server.registerTool(
  "memory_read",
  { description: `Liest das Gedächtnis (Favoriten, Abgelehnt, Backlog) aus Obsidian: ${MEMORY_REL}. VOR jedem Vorschlag lesen, nichts Abgelehntes erneut vorschlagen.`, inputSchema: {} },
  guard(async () => ok(readMemory()))
);

server.registerTool(
  "memory_add",
  {
    description: "Trägt einen Track ins Obsidian-Gedächtnis ein (favoriten | abgelehnt | backlog). Entry-Format: 'Artist – Titel | Phase | Notiz | Datum'.",
    inputSchema: { list: z.enum(["favoriten", "abgelehnt", "backlog"]), entry: z.string().min(3) },
  },
  guard(async ({ list, entry }) => {
    if ((list === "favoriten" || list === "backlog") && violatesExclusions(entry)) {
      return fail("Eintrag verletzt harte Ausschlüsse (Neurofunk/Jump Up).");
    }
    addMemoryEntry(list, entry);
    return ok(`Eingetragen in '${list}'.`);
  })
);

server.registerTool(
  "check_candidate",
  { description: "Prüft, ob ein Track schon in Favoriten/Abgelehnt/Backlog steht und ob er gegen Ausschlüsse verstößt.", inputSchema: { artistAndTitle: z.string() } },
  guard(async ({ artistAndTitle }) => ok({ imGedaechtnis: memoryContains(artistAndTitle) ?? null, verstoesstAusschluss: violatesExclusions(artistAndTitle) }))
);

// ─── Apple Music ───────────────────────────────────────────────────────────

server.registerTool(
  "apple_music_fill",
  {
    description: `Füllt die Apple-Music-Playlist '${SUGGESTION_PLAYLIST}' mit Tracks aus der Library (leert sie vorher). Tracks, die nicht in der Library sind, kommen als 'missing' mit Apple-Music-Suchlink zurück – dort zur Mediathek hinzufügen und Tool erneut aufrufen.`,
    inputSchema: { tracks: z.array(z.object({ title: z.string(), artist: z.string() })).min(1).max(20), clear: z.boolean().optional() },
  },
  guard(async ({ tracks, clear }) => {
    const r = await fillSuggestionPlaylist(tracks, clear ?? true);
    return ok({ playlist: SUGGESTION_PLAYLIST, hinzugefuegt: r.added, nichtInLibrary: r.missing.map((t) => ({ ...t, link: searchLink(t) })) });
  })
);


server.registerTool(
  "apple_music_review",
  {
    description: `Liest nach dem Hören die Playlist '${SUGGESTION_PLAYLIST}' samt Urteil aus Apple Music (❤ = will ich, Dislike = nein, Sterne, Wiedergaben) und ordnet jeden Track der djay-Library zu: Track-ID, BPM, Key, beste Einfügeposition (mit playlistUuid) und ob er analysiert ist. Schreibt nichts. Danach: der Nutzer entscheidet, dann memory_add und apply_add (Dry-Run).`,
    inputSchema: { playlistUuid: z.string().optional().describe("Ziel-Playlist, um die beste Einfügeposition zu berechnen") },
  },
  guard(async ({ playlistUuid }) => {
    const reviewed = await readSuggestionPlaylist();
    const target = playlistUuid ? exportPlaylistFromDjay(DB_PATH, playlistUuid) : undefined;
    const norm = (x: string) => x.toLowerCase().replace(/[\(\[].*?[\)\]]/g, "").replace(/\s+/g, " ").trim();
    const tracks = reviewed.map((r) => {
      const hits = searchDjayLibrary(DB_PATH, norm(r.title), 10).filter((h) => norm(h.artist ?? "").includes(norm(r.artist).split(/[,&]/)[0].trim()));
      const hit = hits[0];
      const urteil = r.loved ? "❤ ja" : r.disliked ? "👎 nein" : r.rating >= 80 ? "★ ja" : r.rating > 0 && r.rating <= 40 ? "★ nein" : r.playedCount > 0 ? "gehört, kein Urteil" : "nicht gehört";
      const base = { titel: r.title, artist: r.artist, urteil, sterne: r.rating / 20, wiedergaben: r.playedCount };
      if (!hit) return { ...base, djay: "nicht in der djay-Library (Apple Music → djay neu laden, dann analysieren)" };
      if (!hit.bpm || !hit.camelot) return { ...base, trackId: hit.id, djay: "in djay, aber nicht analysiert (BPM/Key fehlen)" };
      const inSet = target?.some((t) => t.id === hit.id);
      let position: object | undefined;
      if (target && !inSet) {
        const idx = findBestInsertionIndex(target, hit);
        position = {
          positionImSet: idx + 1,
          links: target[idx - 1] ? `${target[idx - 1].title} (${target[idx - 1].bpm}, ${target[idx - 1].camelot ?? "?"}) ${keyLabel(target[idx - 1].camelot, hit.camelot)}` : null,
          rechts: target[idx] ? `${target[idx].title} (${target[idx].bpm}, ${target[idx].camelot ?? "?"}) ${keyLabel(hit.camelot, target[idx].camelot)}` : null,
        };
      }
      return { ...base, trackId: hit.id, bpm: hit.bpm, key: hit.camelot, bereitsImSet: inSet ?? false, einfuegen: position };
    });
    return ok({ playlist: SUGGESTION_PLAYLIST, tracks, hinweis: "Nur Tracks mit Urteil 'ja' vorschlagen. Nichts einfügen, bevor der Nutzer ausgewählt hat." });
  })
);


server.registerTool(
  "apple_music_catalog_search",
  {
    description:
      "Sucht im GESAMTEN Apple-Music-Katalog (nicht nur in der Mediathek), gedacht für neue Tracks. Mehrere Suchbegriffe (Artists, Labels, Stichworte) möglich, Filter nach Release-Datum und Genre. Liefert Titel, Artist, Release, Genre, Apple-Music-Link und 30-s-Vorschau, markiert Treffer, die schon in djay liegen, und blendet Abgelehntes und Neurofunk/Jump Up aus. Kein BPM/Key im Katalog: Der Key kommt erst nach Hinzufügen zur Mediathek und djay-Analyse, vorher Key nur aus Web-Quellen (unsicher) angeben. Es werden nur Suchbegriffe gesendet.",
    inputSchema: {
      queries: z.array(z.string().min(2)).min(1).max(10),
      releasedAfter: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("nur Tracks ab diesem Datum, z. B. 2026-06-01"),
      genreContains: z.string().optional().describe("z. B. 'dubstep', 'electronic', 'dance'"),
      limitPerQuery: z.number().int().min(1).max(50).default(25),
    },
  },
  guard(async ({ queries, releasedAfter, genreContains, limitPerQuery }) => {
    const rejected = rejectedText();
    const seen = new Set<string>();
    const hits: Array<Record<string, unknown>> = [];
    for (const q of queries) {
      for (const t of await searchCatalog(q, limitPerQuery)) {
        const key = `${t.artist} – ${t.title}`.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        if (releasedAfter && t.releaseDate < releasedAfter) continue;
        if (genreContains && !t.genre.toLowerCase().includes(genreContains.toLowerCase())) continue;
        if (violatesExclusions(`${t.artist} ${t.title} ${t.genre}`)) continue;
        if (rejected.includes(key)) continue;
        if (/\b(lofi|lo-fi|karaoke|christmas|8d audio|sped up|slowed)\b/i.test(`${t.title} ${t.album}`)) continue;
        const inDjay = searchDjayLibrary(DB_PATH, `${t.title.replace(/[\(\[].*?[\)\]]/g, "")} ${t.artist.split(/[,&]/)[0]}`, 3).length > 0;
        hits.push({ ...t, inDjay, imGedaechtnis: memoryContains(`${t.artist} – ${t.title}`) ?? null });
      }
    }
    hits.sort((a, b) => String(b.releaseDate).localeCompare(String(a.releaseDate)));
    return ok({ treffer: hits.length, tracks: hits, hinweis: "Kein BPM/Key im Katalog. Gewählte Tracks in Apple Music zur Mediathek hinzufügen, dann in djay analysieren, danach build_set/apply_add." });
  })
);

// ─── Schreiben (DJPro) ─────────────────────────────────────────────────────

const writeSchema = {
  allowAdd: z.boolean().default(false).describe("Standard aus: Tracks fügt der Nutzer in djay selbst hinzu."),
  playlistUuid: z.string(),
  trackId: z.string().describe("Media-ID aus search_library"),
  index: z.number().int().min(0).optional().describe("Zielposition (0-basiert); ohne Angabe: beste Position"),
  dryRun: z.boolean().default(true),
  confirm: z.string().optional().describe(`Nur bei dryRun=false: exakt ${CONFIRM}`),
  closeAndReopenApp: z.boolean().default(false).describe("djay beenden und danach neu starten"),
};


const liveSchema = {
  dryRun: z.boolean().default(true),
  confirm: z.string().optional().describe(`Nur bei dryRun=false: exakt ${CONFIRM}`),
  closeAndReopenApp: z.boolean().default(false).describe("djay beenden und danach neu starten"),
};

async function commitPlaylist(
  playlistUuid: string,
  current: Track[],
  nextIds: string[],
  label: string,
  confirm: string | undefined,
  closeAndReopenApp: boolean
) {
  if (confirm !== CONFIRM) throw new Error(`Live-Write braucht confirm="${CONFIRM}".`);
  const running = await isAppRunning(APP);
  if (running && !closeAndReopenApp) throw new Error("djay läuft. Bitte beenden (Cmd+Q) oder closeAndReopenApp=true setzen.");
  if (running) await stopApp(APP, APP);
  try {
    copyDbBackup();
    createRotatingBackup(backupDirFor(playlistUuid), current, label);
    return applyFullPlaylistToDjay(DB_PATH, playlistUuid, nextIds);
  } finally {
    if (running && closeAndReopenApp) await startApp(APP, APP);
  }
}

server.registerTool(
  "propose_order",
  {
    description:
      "Berechnet mit der echten Score-Logik (Key + BPM) eine global optimierte Reihenfolge der Playlist (Or-opt + 2-opt). Schreibt nichts. Ergebnis danach ggf. mit apply_order übernehmen. Erster und letzter Track bleiben standardmäßig fix (Ein-/Ausstieg der Phase), mit lockFirst/lockLast=false freigeben. Tracks ohne Key werden nur nach BPM eingeordnet und gemeldet.",
    inputSchema: { playlistUuid: z.string(), lockFirst: z.boolean().default(true), lockLast: z.boolean().default(true) },
  },
  guard(async ({ playlistUuid, lockFirst, lockLast }) => {
    const tracks = exportPlaylistFromDjay(DB_PATH, playlistUuid);
    const r = optimizeGlobalOrder(tracks, { lockFirst, lockLast });
    return ok({
      vorher: r.before,
      nachher: r.after,
      orderedTrackIds: r.playlist.map((t) => t.id),
      tracks: setView(r.playlist),
      ohneKey: r.playlist.filter((t) => !t.camelot).map((t) => `${t.artist ?? ""} – ${t.title}`),
      verbleibendeLuecken: analyzeGaps(r.playlist).map((g) => ({ typ: g.type, position: g.position, hinweis: g.note })),
    });
  })
);

server.registerTool(
  "apply_order",
  {
    description:
      "Schreibt eine komplette Reihenfolge in eine Playlist. Normalfall: nur Umsortieren der Tracks, die der Nutzer in djay schon hinzugefügt hat (Hinzufügen ist standardmäßig gesperrt, allowAdd). orderedTrackIds = gewünschte Reihenfolge aller Tracks. Entfernen nur mit allowRemove=true. Dry-Run ist Standard; Live wie bei apply_add (confirm, djay geschlossen, Backups, Transaktion).",
    inputSchema: {
      playlistUuid: z.string(),
      orderedTrackIds: z.array(z.string()).min(1),
      allowRemove: z.boolean().default(false),
      allowAdd: z.boolean().default(false).describe("Standard aus: Tracks fügt der Nutzer in djay selbst hinzu, Claude sortiert nur."),
      ...liveSchema,
    },
  },
  guard(async ({ playlistUuid, orderedTrackIds, allowRemove, allowAdd, dryRun, confirm, closeAndReopenApp }) => {
    const current = exportPlaylistFromDjay(DB_PATH, playlistUuid);
    if (new Set(orderedTrackIds).size !== orderedTrackIds.length) return fail("orderedTrackIds enthält Duplikate.");
    const currentIds = new Set(current.map((t) => t.id));
    const added = orderedTrackIds.filter((id) => !currentIds.has(id));
    if (added.length > 0 && !allowAdd) {
      return fail(`${added.length} Tracks sind noch nicht in der Playlist. Arbeitsweise: Der Nutzer fügt Tracks in djay selbst hinzu (Suche, zur Playlist), Claude sortiert danach nur. Erst in djay hinzufügen, dann get_set und propose_order.`);
    }
    const removed = current.filter((t) => !orderedTrackIds.includes(t.id));
    if (removed.length > 0 && !allowRemove) {
      return fail(`${removed.length} Tracks würden entfernt (${removed.slice(0, 5).map((t) => t.title).join(", ")} …). Entweder in orderedTrackIds aufnehmen oder allowRemove=true setzen.`);
    }
    const newTracks = new Map<string, Track>();
    for (const id of added) {
      const t = getLibraryTrack(DB_PATH, id);
      if (!t) return fail(`Track-ID ${id} nicht in der djay-Library.`);
      if (!t.bpm || !t.camelot) return fail(`'${t.title}' ist nicht analysiert (BPM/Key fehlen).`);
      if (!hasNativeMediaItem(DB_PATH, id)) return fail(`'${t.title}' hat keinen nativen djay-Eintrag. Erst in djay einmal zu einer beliebigen Playlist hinzufügen (oder laden), dann erneut versuchen. Sonst zeigt djay die Zeile ohne Text.`);
      newTracks.set(id, t);
    }
    const byId = new Map(current.map((t) => [t.id, t] as const));
    const next = orderedTrackIds.map((id) => byId.get(id) ?? (newTracks.get(id) as Track));
    const preview = {
      trackCountVorher: current.length,
      trackCountNachher: next.length,
      hinzu: added.map((id) => newTracks.get(id)?.title),
      entfernt: removed.map((t) => t.title),
      qualitaetVorher: evaluateSortQuality(current),
      qualitaetNachher: evaluateSortQuality(next),
    };
    if (dryRun) return ok({ dryRun: true, ...preview, tracks: setView(next) });
    const result = await commitPlaylist(playlistUuid, current, next.map((t) => t.id), "vor apply_order", confirm, closeAndReopenApp);
    return ok({ dryRun: false, ...preview, result });
  })
);

server.registerTool(
  "apply_add",
  {
    description:
      "Nur Sonderfall (allowAdd=true), normal fügt der Nutzer Tracks in djay selbst hinzu. Fügt einen Track aus der djay-Library in eine Playlist ein. Standard ist Dry-Run. Live nur mit confirm, nur wenn djay geschlossen ist (oder closeAndReopenApp=true). Legt vorher DB-Kopie + Playlist-Backup (3 Slots) an, Write läuft transaktional mit Integritätscheck.",
    inputSchema: writeSchema,
  },
  guard(async ({ playlistUuid, trackId, index, dryRun, confirm, closeAndReopenApp, allowAdd }) => {
    if (!allowAdd) return fail("Arbeitsweise: Der Nutzer fügt Tracks in djay selbst hinzu (Suche, zur Playlist). Claude sortiert danach nur (propose_order, apply_order).");
    const current = exportPlaylistFromDjay(DB_PATH, playlistUuid);
    if (current.some((t) => t.id === trackId)) return fail("Track ist bereits in der Playlist.");
    const candidate = getLibraryTrack(DB_PATH, trackId);
    if (!candidate) return fail("Track-ID nicht in der djay-Library gefunden (search_library nutzen).");
    if (!candidate.bpm || !candidate.camelot) {
      return fail("Track ist nicht analysiert (BPM/Key fehlen). Erst in djay analysieren.");
    }
    if (!hasNativeMediaItem(DB_PATH, trackId)) {
      return fail("Track hat keinen nativen djay-Eintrag. Erst in djay einmal zu einer beliebigen Playlist hinzufügen (oder laden), dann erneut versuchen. Sonst zeigt djay die Zeile ohne Text.");
    }

    const at = index ?? findBestInsertionIndex(current, candidate);
    const next = [...current.slice(0, at), candidate, ...current.slice(at)];
    const preview = {
      trackCountVorher: current.length,
      trackCountNachher: next.length,
      positionImSet: at + 1,
      links: current[at - 1]?.title ?? null,
      rechts: current[at]?.title ?? null,
      qualitaetVorher: evaluateSortQuality(current),
      qualitaetNachher: evaluateSortQuality(next),
    };
    if (dryRun) return ok({ dryRun: true, ...preview });

    const result = await commitPlaylist(playlistUuid, current, next.map((t) => t.id), `vor apply_add ${trackId}`, confirm, closeAndReopenApp);
    return ok({ dryRun: false, ...preview, result });
  })
);


server.registerTool(
  "repair_playlist",
  {
    description:
      "Repariert djay-Playlists, die in djay Zeilen ohne Text oder denselben Song mehrfach zeigen: legt fehlende Relationship-Edges (Eintrag ↔ Titel/Playlist) an. Rein additiv, ändert weder Reihenfolge noch Tracks. Meldet Tracks ohne nativen djay-Eintrag (die müssen einmal in djay zur Playlist hinzugefügt werden). Dry-Run ist Standard; live nur mit confirm, geschlossenem djay und nach DB-Kopie. Ohne playlistUuid: alle Playlists.",
    inputSchema: { playlistUuid: z.string().optional(), ...liveSchema },
  },
  guard(async ({ playlistUuid, dryRun, confirm, closeAndReopenApp }) => {
    const plan = repairPlaylistRelationships(DB_PATH, { playlistUuid, dryRun: true });
    const summary = plan.playlists.map((p) => ({ playlist: p.name, tracks: p.items, einträgeZuReparieren: p.repairedItems, edgesNeu: p.edgesCreated, ohneNativenEintrag: p.withoutMediaItem.map((t) => t.title) }));
    if (dryRun) return ok({ dryRun: true, summary });
    if (confirm !== CONFIRM) return fail(`Live-Write braucht confirm="${CONFIRM}".`);
    const running = await isAppRunning(APP);
    if (running && !closeAndReopenApp) return fail("djay läuft. Bitte beenden (Cmd+Q) oder closeAndReopenApp=true setzen.");
    if (running) await stopApp(APP, APP);
    try {
      copyDbBackup();
      const done = repairPlaylistRelationships(DB_PATH, { playlistUuid, dryRun: false });
      return ok({ dryRun: false, summary: done.playlists.map((p) => ({ playlist: p.name, repariert: p.repairedItems, edgesNeu: p.edgesCreated, ohneNativenEintrag: p.withoutMediaItem.map((t) => t.title) })) });
    } finally {
      if (running && closeAndReopenApp) await startApp(APP, APP);
    }
  })
);

server.registerTool(
  "list_backups",
  { description: "Playlist-Backups (3 Slots) einer Playlist.", inputSchema: { playlistUuid: z.string() } },
  guard(async ({ playlistUuid }) => {
    const dir = backupDirFor(playlistUuid);
    return ok(existsSync(dir) ? listBackups(dir).map((b) => ({ slot: b.slot, zeit: b.envelope.timestamp, grund: b.envelope.reason, tracks: b.envelope.trackCount })) : []);
  })
);

server.registerTool(
  "restore_backup",
  {
    description: "Stellt Reihenfolge und Mitgliedschaft einer Playlist aus einem Backup-Slot wieder her. Standard Dry-Run; live nur mit confirm und geschlossenem djay.",
    inputSchema: { playlistUuid: z.string(), slot: z.number().int().min(1).max(3), dryRun: z.boolean().default(true), confirm: z.string().optional() },
  },
  guard(async ({ playlistUuid, slot, dryRun, confirm }) => {
    const env = restoreBackup(backupDirFor(playlistUuid), slot);
    if (dryRun) return ok({ dryRun: true, slot, zeit: env.timestamp, tracks: env.trackCount });
    if (confirm !== CONFIRM) return fail(`Live-Write braucht confirm="${CONFIRM}".`);
    if (await isAppRunning(APP)) return fail("djay läuft. Bitte beenden (Cmd+Q).");
    copyDbBackup();
    const current = exportPlaylistFromDjay(DB_PATH, playlistUuid);
    createRotatingBackup(backupDirFor(playlistUuid), current, `vor restore slot ${slot}`);
    return ok(applyFullPlaylistToDjay(DB_PATH, playlistUuid, env.playlist.map((t) => t.id)));
  })
);

await server.connect(new StdioServerTransport());
