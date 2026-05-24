#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { applyIncrementalChanges, optimizePlaylistOrder } from "./sorter.js";
import { createRotatingBackup, listBackups, restoreBackup } from "./backup.js";
import {
  applyFullPlaylistToDjay,
  applyPlaylistOrderToDjay,
  exportPlaylistFromDjay,
  listDjayPlaylists,
  type DjayPlaylistSummary,
} from "./djay-db.js";
import { isAppRunning, startApp, stopApp } from "./runtime.js";
import { assertNoSensitiveKeys, redactPersonalPath, sanitizeFilename, validatePathInput } from "./security.js";
import type { BatchSortReport, PlaylistChangeSet, PlaylistSortReport, Track } from "./types.js";

interface ParsedArgs {
  command?: string;
  flags: Record<string, string>;
}

function parseArgs(argv: string[]): ParsedArgs {
  const [command, ...rest] = argv;
  const flags: Record<string, string> = {};

  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    if (!token.startsWith("--")) {
      continue;
    }

    const key = token.slice(2);
    const value = rest[i + 1] && !rest[i + 1].startsWith("--") ? rest[i + 1] : "true";
    flags[key] = value;
    if (value !== "true") {
      i += 1;
    }
  }

  return { command, flags };
}

function readJsonFile<T>(filePath: string): T {
  const resolved = validatePathInput(filePath, "filePath");
  return JSON.parse(readFileSync(resolved, "utf-8")) as T;
}

function writeJsonFile(filePath: string, value: unknown): void {
  const abs = validatePathInput(filePath, "filePath");
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, JSON.stringify(value, null, 2), "utf-8");
}

function parseBooleanFlag(flags: Record<string, string>, name: string, defaultValue: boolean): boolean {
  const raw = flags[name];
  if (!raw) {
    return defaultValue;
  }
  return raw === "true";
}

function parseNumberFlag(flags: Record<string, string>, name: string, defaultValue: number): number {
  const raw = flags[name];
  if (!raw || raw === "true") {
    return defaultValue;
  }
  const num = Number(raw);
  if (!Number.isFinite(num)) {
    throw new Error(`Flag --${name} must be a number`);
  }
  return num;
}

function parseCsvFlag(flags: Record<string, string>, name: string): string[] {
  const raw = flags[name];
  if (!raw || raw === "true") {
    return [];
  }
  return raw
    .split(",")
    .map((v) => v.trim())
    .filter((v) => v.length > 0);
}

function selectPlaylists(summaries: DjayPlaylistSummary[], flags: Record<string, string>): DjayPlaylistSummary[] {
  const selectAll = parseBooleanFlag(flags, "all", false);
  const explicitSingle = flags["playlist-uuid"] && flags["playlist-uuid"] !== "true" ? [flags["playlist-uuid"]] : [];
  const explicitMany = parseCsvFlag(flags, "playlist-uuids");
  const explicit = [...new Set([...explicitSingle, ...explicitMany])];

  let selected = summaries;

  if (selectAll) {
    selected = summaries;
  } else if (explicit.length > 0) {
    const set = new Set(explicit.map((v) => v.toUpperCase()));
    selected = summaries.filter((s) => set.has(s.uuid.toUpperCase()));
  } else {
    throw new Error("Selection required: provide --all true or --playlist-uuid/--playlist-uuids");
  }

  const nameFilter = flags["playlist-filter"];
  if (nameFilter && nameFilter !== "true") {
    const regex = new RegExp(nameFilter, "i");
    selected = selected.filter((s) => regex.test(s.name));
  }

  const protectedPattern = flags["protected-playlists"];
  if (protectedPattern && protectedPattern !== "true") {
    const regex = new RegExp(protectedPattern, "i");
    selected = selected.filter((s) => !regex.test(s.name));
  }

  const minTracks = parseNumberFlag(flags, "min-tracks", 1);
  selected = selected.filter((s) => s.trackCount >= minTracks);

  const maxPlaylists = parseNumberFlag(flags, "max-playlists", selected.length || 1);
  return selected.slice(0, Math.max(0, maxPlaylists));
}

function getRequiredFlag(flags: Record<string, string>, name: string): string {
  const value = flags[name];
  if (!value || value === "true") {
    throw new Error(`Missing required flag --${name}`);
  }
  return value;
}

function runApply(flags: Record<string, string>): void {
  const playlistPath = getRequiredFlag(flags, "playlist");
  const changesPath = getRequiredFlag(flags, "changes");
  const backupDir = flags["backup-dir"] ?? "./data/backups";
  const outputPath = flags.output ?? playlistPath;

  const current = readJsonFile<Track[]>(playlistPath);
  const changes = readJsonFile<PlaylistChangeSet>(changesPath);

  createRotatingBackup(backupDir, current, "pre-apply");
  const result = applyIncrementalChanges(current, changes);

  writeJsonFile(outputPath, result.playlist);
  writeJsonFile(flags.summary ?? "./data/last-apply-summary.json", result);

  console.log(`Applied changes. inserted=${result.inserted.length} removed=${result.removed.length}`);
  if (result.warnings.length > 0) {
    console.log("Warnings:");
    for (const warning of result.warnings) {
      console.log(`- ${warning}`);
    }
  }
}

async function runRuntimeApply(flags: Record<string, string>): Promise<void> {
  const appName = flags["app-name"] ?? "djay";
  const processName = flags["process-name"] ?? "djay";
  const stopBefore = flags["stop-app"] === "true";
  const startAfter = flags["start-app"] === "true";

  const wasRunning = await isAppRunning(processName);

  if (stopBefore && wasRunning) {
    await stopApp(appName, processName);
  }

  try {
    runApply(flags);
  } finally {
    if (startAfter && wasRunning) {
      await startApp(appName, processName);
    }
  }
}

function runDbExport(flags: Record<string, string>): void {
  const dbPath = getRequiredFlag(flags, "db");
  const playlistUuid = getRequiredFlag(flags, "playlist-uuid");
  const output = getRequiredFlag(flags, "output");

  const tracks = exportPlaylistFromDjay(dbPath, playlistUuid);
  writeJsonFile(output, tracks);
  console.log(`Exported ${tracks.length} tracks to ${resolve(output)}`);
}

async function runDbApplyOrder(flags: Record<string, string>): Promise<void> {
  const dbPath = getRequiredFlag(flags, "db");
  const playlistUuid = getRequiredFlag(flags, "playlist-uuid");
  const playlistPath = getRequiredFlag(flags, "playlist");

  const appName = flags["app-name"] ?? "djay";
  const processName = flags["process-name"] ?? "djay";
  const stopBefore = flags["stop-app"] === "true";
  const startAfter = flags["start-app"] === "true";

  const playlist = readJsonFile<Track[]>(playlistPath);
  const orderedTrackIds = playlist.map((t) => t.id);

  const wasRunning = await isAppRunning(processName);
  if (stopBefore && wasRunning) {
    await stopApp(appName, processName);
  }

  try {
    const result = applyPlaylistOrderToDjay(dbPath, playlistUuid, orderedTrackIds);
    console.log(`Applied DB order for ${result.updatedEntries} playlist entries.`);
  } finally {
    if (startAfter && wasRunning) {
      await startApp(appName, processName);
    }
  }
}

async function runDbApplyFull(flags: Record<string, string>): Promise<void> {
  const dbPath = getRequiredFlag(flags, "db");
  const playlistUuid = getRequiredFlag(flags, "playlist-uuid");
  const playlistPath = getRequiredFlag(flags, "playlist");
  const confirm = flags["confirm-membership-write"];

  if (confirm !== "I_UNDERSTAND_MEMBERSHIP_CHANGES") {
    throw new Error(
      "Membership write requires explicit confirmation: --confirm-membership-write I_UNDERSTAND_MEMBERSHIP_CHANGES"
    );
  }

  const appName = flags["app-name"] ?? "djay";
  const processName = flags["process-name"] ?? "djay";
  const stopBefore = flags["stop-app"] === "true";
  const startAfter = flags["start-app"] === "true";

  const playlist = readJsonFile<Track[]>(playlistPath);
  const orderedTrackIds = playlist.map((t) => t.id);

  const wasRunning = await isAppRunning(processName);
  if (stopBefore && wasRunning) {
    await stopApp(appName, processName);
  }

  try {
    const result = applyFullPlaylistToDjay(dbPath, playlistUuid, orderedTrackIds);
    console.log(
      `Applied full DB sync for ${result.updatedEntries} entries (created=${result.createdEntries} removed=${result.removedEntries}).`
    );
  } finally {
    if (startAfter && wasRunning) {
      await startApp(appName, processName);
    }
  }
}

function runListPlaylists(flags: Record<string, string>): void {
  const dbPath = getRequiredFlag(flags, "db");
  const playlists = listDjayPlaylists(dbPath);

  if (flags.output && flags.output !== "true") {
    writeJsonFile(flags.output, playlists);
  }

  if (parseBooleanFlag(flags, "json", false)) {
    console.log(JSON.stringify(playlists, null, 2));
    return;
  }

  if (playlists.length === 0) {
    console.log("No playlists found.");
    return;
  }

  for (const p of playlists) {
    console.log(`${p.name} | ${p.uuid} | tracks=${p.trackCount}`);
  }
}

function runDbExportAll(flags: Record<string, string>): void {
  const dbPath = getRequiredFlag(flags, "db");
  const outDir = getRequiredFlag(flags, "out-dir");
  const summaries = listDjayPlaylists(dbPath);
  const selected = selectPlaylists(summaries, flags);

  const manifest: Array<{ uuid: string; name: string; file: string; trackCount: number }> = [];

  for (const playlist of selected) {
    const tracks = exportPlaylistFromDjay(dbPath, playlist.uuid);
    const file = `${playlist.uuid}-${sanitizeFilename(playlist.name)}.json`;
    const target = resolve(outDir, file);
    writeJsonFile(target, tracks);
    manifest.push({ uuid: playlist.uuid, name: playlist.name, file, trackCount: tracks.length });
  }

  writeJsonFile(resolve(outDir, "manifest.json"), manifest);
  console.log(`Exported ${manifest.length} playlists to ${redactPersonalPath(resolve(outDir))}`);
}

async function runAutoSortPlaylists(flags: Record<string, string>): Promise<void> {
  assertNoSensitiveKeys(flags as Record<string, unknown>, "CLI flags");
  const startedAtDate = new Date();

  const dbPath = getRequiredFlag(flags, "db");
  const dryRun = parseBooleanFlag(flags, "dry-run", true);
  const backupBase = flags["backup-dir"] && flags["backup-dir"] !== "true" ? flags["backup-dir"] : "./data/backups";
  const summaries = listDjayPlaylists(dbPath);
  const selected = selectPlaylists(summaries, flags);

  const appName = flags["app-name"] ?? "djay";
  const processName = flags["process-name"] ?? "djay";
  const stopBefore = parseBooleanFlag(flags, "stop-app", false);
  const startAfter = parseBooleanFlag(flags, "start-app", false);

  const maxPasses = parseNumberFlag(flags, "max-passes", 4);
  const windowSize = parseNumberFlag(flags, "window-size", 8);
  const minImprovement = parseNumberFlag(flags, "min-improvement", 0.05);

  const reports: PlaylistSortReport[] = [];
  let changedPlaylists = 0;

  const shouldWrite = !dryRun;
  const wasRunning = shouldWrite ? await isAppRunning(processName) : false;
  if (shouldWrite && stopBefore && wasRunning) {
    await stopApp(appName, processName);
  }

  try {
    for (const playlist of selected) {
      const tracks = exportPlaylistFromDjay(dbPath, playlist.uuid);

      if (tracks.length <= 1) {
        reports.push({
          playlistUuid: playlist.uuid,
          playlistName: playlist.name,
          trackCount: tracks.length,
          moves: 0,
          beforePenalty: 0,
          afterPenalty: 0,
          improved: false,
          skippedReason: "Playlist too small",
        });
        continue;
      }

      const optimized = optimizePlaylistOrder(tracks, { maxPasses, windowSize, minImprovement });
      const improved = optimized.after.totalPenalty < optimized.before.totalPenalty;

      if (improved) {
        changedPlaylists += 1;
      }

      reports.push({
        playlistUuid: playlist.uuid,
        playlistName: playlist.name,
        trackCount: tracks.length,
        moves: optimized.moves.length,
        beforePenalty: optimized.before.totalPenalty,
        afterPenalty: optimized.after.totalPenalty,
        improved,
      });

      if (!shouldWrite || !improved) {
        continue;
      }

      const backupDir = resolve(backupBase, `${sanitizeFilename(playlist.name)}-${playlist.uuid.slice(0, 8)}`);
      createRotatingBackup(backupDir, tracks, "pre-batch-sort");
      applyPlaylistOrderToDjay(dbPath, playlist.uuid, optimized.playlist.map((t) => t.id));
    }
  } finally {
    if (shouldWrite && startAfter && wasRunning) {
      await startApp(appName, processName);
    }
  }

  const report: BatchSortReport = {
    startedAt: startedAtDate.toISOString(),
    finishedAt: new Date().toISOString(),
    durationMs: Date.now() - startedAtDate.getTime(),
    dryRun,
    selectedPlaylists: selected.length,
    processedPlaylists: reports.length,
    changedPlaylists,
    reports,
    iso25010: {
      reliability: "Batch processing with guarded app lifecycle and per-playlist backups.",
      security: "Path validation, secret-key rejection in flags, and redacted filesystem output.",
      maintainability: "Modular sorter/security/db layers and deterministic options.",
      functionalSuitability: "Supports single, multiple, or all playlist auto-sorting with filters.",
    },
  };

  if (flags.report && flags.report !== "true") {
    writeJsonFile(flags.report, report);
    console.log(`Report written to ${redactPersonalPath(resolve(flags.report))}`);
  }

  console.log(
    `Auto-sort complete. selected=${report.selectedPlaylists} changed=${report.changedPlaylists} dryRun=${report.dryRun}`
  );
}

function runListBackups(flags: Record<string, string>): void {
  const backupDir = flags["backup-dir"] ?? "./data/backups";
  const backups = listBackups(backupDir);

  if (backups.length === 0) {
    console.log("No backups found.");
    return;
  }

  for (const { slot, envelope } of backups) {
    console.log(
      `backup-${slot}: ${envelope.timestamp} tracks=${envelope.trackCount} reason=${envelope.reason}`
    );
  }
}

function runRestore(flags: Record<string, string>): void {
  const backupDir = flags["backup-dir"] ?? "./data/backups";
  const slot = Number(getRequiredFlag(flags, "slot"));
  const outputPath = getRequiredFlag(flags, "output");

  const envelope = restoreBackup(backupDir, slot);
  writeJsonFile(outputPath, envelope.playlist);

  console.log(
    `Restored backup-${slot} (${envelope.timestamp}) with ${envelope.trackCount} tracks to ${resolve(outputPath)}`
  );
}

function printUsage(): void {
  console.log("DJ Pro Playlist Automation CLI");
  console.log("Commands:");
  console.log("  apply --playlist <file> --changes <file> [--output <file>] [--backup-dir <dir>]");
  console.log(
    "  runtime-apply --playlist <file> --changes <file> [--stop-app true] [--start-app true] [--app-name djay] [--process-name djay]"
  );
  console.log("  db-export --db <MediaLibrary.db> --playlist-uuid <uuid> --output <file>");
  console.log(
    "  db-apply-order --db <MediaLibrary.db> --playlist-uuid <uuid> --playlist <file> [--stop-app true] [--start-app true]"
  );
  console.log(
    "  db-apply-full --db <MediaLibrary.db> --playlist-uuid <uuid> --playlist <file> --confirm-membership-write I_UNDERSTAND_MEMBERSHIP_CHANGES [--stop-app true] [--start-app true]"
  );
  console.log("  list-playlists --db <MediaLibrary.db> [--json true] [--output <file>]");
  console.log(
    "  db-export-all --db <MediaLibrary.db> --out-dir <dir> [--all true|--playlist-uuid <uuid>|--playlist-uuids <a,b>] [--playlist-filter <regex>]"
  );
  console.log(
    "  auto-sort-playlists --db <MediaLibrary.db> [--all true|--playlist-uuid <uuid>|--playlist-uuids <a,b>] [--dry-run true|false] [--report <file>]"
  );
  console.log("  list-backups [--backup-dir <dir>]");
  console.log("  restore --slot <1|2|3> --output <file> [--backup-dir <dir>]");
}

async function main(): Promise<void> {
  const { command, flags } = parseArgs(process.argv.slice(2));

  if (!command || command === "help") {
    printUsage();
    return;
  }

  if (command === "apply") {
    runApply(flags);
    return;
  }

  if (command === "runtime-apply") {
    await runRuntimeApply(flags);
    return;
  }

  if (command === "db-export") {
    runDbExport(flags);
    return;
  }

  if (command === "db-apply-order") {
    await runDbApplyOrder(flags);
    return;
  }

  if (command === "db-apply-full") {
    await runDbApplyFull(flags);
    return;
  }

  if (command === "list-playlists") {
    runListPlaylists(flags);
    return;
  }

  if (command === "db-export-all") {
    runDbExportAll(flags);
    return;
  }

  if (command === "auto-sort-playlists") {
    await runAutoSortPlaylists(flags);
    return;
  }

  if (command === "list-backups") {
    runListBackups(flags);
    return;
  }

  if (command === "restore") {
    runRestore(flags);
    return;
  }

  throw new Error(`Unknown command: ${command}`);
}

try {
  await main();
} catch (error) {
  const msg = error instanceof Error ? error.message : String(error);
  console.error(msg);
  process.exit(1);
}
