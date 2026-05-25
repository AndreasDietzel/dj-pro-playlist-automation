import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import { extname, resolve } from "node:path";
import { URL } from "node:url";
import { createRotatingBackup } from "./backup.js";
import { exportPlaylistFromDjay, listDjayPlaylists, applyPlaylistOrderToDjay } from "./djay-db.js";
import { isAppRunning, startApp, stopApp } from "./runtime.js";
import { optimizePlaylistOrder } from "./sorter.js";
import { redactPersonalPath, sanitizeFilename, validatePathInput } from "./security.js";

interface SortRequest {
  dbPath: string;
  playlistUuid: string;
  trackIds?: string[];       // optional: current frontend order to use as starting point
  dryRun?: boolean;
  stopApp?: boolean;
  startApp?: boolean;
  appName?: string;
  processName?: string;
  backupDir?: string;
  maxPasses?: number;
  windowSize?: number;
  minImprovement?: number;
}

interface ApplyOrderRequest {
  dbPath: string;
  playlistUuid: string;
  trackIds: string[];
  dryRun?: boolean;
  stopApp?: boolean;
  startApp?: boolean;
  appName?: string;
  processName?: string;
  backupDir?: string;
}

function getMimeType(filePath: string): string {
  const ext = extname(filePath).toLowerCase();
  if (ext === ".html") return "text/html; charset=utf-8";
  if (ext === ".css") return "text/css; charset=utf-8";
  if (ext === ".js") return "application/javascript; charset=utf-8";
  if (ext === ".json") return "application/json; charset=utf-8";
  return "text/plain; charset=utf-8";
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

async function readJsonBody<T>(req: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.from(chunk));
  }
  if (chunks.length === 0) {
    throw new Error("Request body is empty");
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf-8")) as T;
}

function getStaticBaseDir(): string {
  return resolve(process.cwd(), "src/web");
}

function serveStatic(res: ServerResponse, fileName: string): void {
  const fullPath = resolve(getStaticBaseDir(), fileName);
  const content = readFileSync(fullPath);
  res.writeHead(200, { "content-type": getMimeType(fullPath) });
  res.end(content);
}

async function handleListPlaylists(url: URL, res: ServerResponse): Promise<void> {
  const dbPath = url.searchParams.get("dbPath");
  if (!dbPath) {
    sendJson(res, 400, { error: "Query parameter dbPath is required" });
    return;
  }

  const playlists = listDjayPlaylists(validatePathInput(dbPath, "dbPath"));
  sendJson(res, 200, { playlists });
}

async function handleListTracks(url: URL, res: ServerResponse): Promise<void> {
  const dbPath = url.searchParams.get("dbPath") ?? "";
  const playlistUuid = url.searchParams.get("playlistUuid") ?? "";
  if (!dbPath || !playlistUuid) {
    sendJson(res, 400, { error: "dbPath and playlistUuid are required" });
    return;
  }
  try {
    const resolved = validatePathInput(dbPath, "dbPath");
    const tracks = exportPlaylistFromDjay(resolved, playlistUuid);
    sendJson(res, 200, { tracks });
  } catch (error) {
    sendJson(res, 500, { error: error instanceof Error ? error.message : String(error) });
  }
}

async function handleSortPlaylist(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const payload = await readJsonBody<SortRequest>(req);
  if (!payload.dbPath || !payload.playlistUuid) {
    sendJson(res, 400, { error: "dbPath and playlistUuid are required" });
    return;
  }

  const dryRun = payload.dryRun ?? true;
  const appName = payload.appName ?? "djay Pro";
  const processName = payload.processName ?? "djay Pro";
  const stopBefore = payload.stopApp ?? false;
  const startAfter = payload.startApp ?? false;

  const dbPath = validatePathInput(payload.dbPath, "dbPath");
  const playlistUuid = payload.playlistUuid;
  const dbTracks = exportPlaylistFromDjay(dbPath, playlistUuid);

  // If the frontend sent a current order, reorder tracks to match it (respects manual drag-and-drop)
  let tracks = dbTracks;
  if (payload.trackIds && payload.trackIds.length > 0) {
    const trackMap = new Map(dbTracks.map((t) => [t.id, t]));
    const provided = new Set(payload.trackIds);
    const reordered = payload.trackIds.flatMap((id) => {
      const t = trackMap.get(id);
      return t ? [t] : [];
    });
    const missing = dbTracks.filter((t) => !provided.has(t.id));
    tracks = [...reordered, ...missing];
  }

  const maxPasses = payload.maxPasses ?? 4;
  const windowSize = payload.windowSize ?? 8;
  const minImprovement = payload.minImprovement ?? 0.05;

  const optimized = optimizePlaylistOrder(tracks, { maxPasses, windowSize, minImprovement });
  const improved = optimized.after.totalPenalty < optimized.before.totalPenalty;

  if (!dryRun && improved) {
    const wasRunning = await isAppRunning(processName);

    if (wasRunning && !stopBefore) {
      sendJson(res, 409, {
        error: `${appName} läuft noch. Bitte ${appName} zuerst beenden oder die Option „${appName} stoppen & neustarten" aktivieren, damit die Sortierung nicht überschrieben wird.`,
        djayRunning: true,
      });
      return;
    }

    if (stopBefore && wasRunning) {
      await stopApp(appName, processName);
    }

    try {
      const backupBase = payload.backupDir ?? "./data/backups";
      const backupDir = resolve(backupBase, `${sanitizeFilename(playlistUuid)}-${playlistUuid.slice(0, 8)}`);
      createRotatingBackup(backupDir, tracks, "frontend-pre-sort");
      applyPlaylistOrderToDjay(dbPath, playlistUuid, optimized.playlist.map((t) => t.id));
    } finally {
      if (startAfter && wasRunning) {
        await startApp(appName, processName);
      }
    }
  }

  sendJson(res, 200, {
    dryRun,
    playlistUuid,
    trackCount: tracks.length,
    improved,
    moves: optimized.moves.length,
    beforePenalty: optimized.before.totalPenalty,
    afterPenalty: optimized.after.totalPenalty,
    note: dryRun
      ? "Dry-Run: no database changes were written."
      : improved
      ? "Order applied to database."
      : "No write needed because no improvement was found.",
    dbPath: redactPersonalPath(dbPath),
    before: tracks,
    after: optimized.playlist,
  });
}

async function handleApplyOrder(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const payload = await readJsonBody<ApplyOrderRequest>(req);
  if (!payload.dbPath || !payload.playlistUuid || !Array.isArray(payload.trackIds) || payload.trackIds.length === 0) {
    sendJson(res, 400, { error: "dbPath, playlistUuid and trackIds (non-empty array) are required" });
    return;
  }

  const dryRun = payload.dryRun ?? true;
  const appName = payload.appName ?? "djay Pro";
  const processName = payload.processName ?? "djay Pro";
  const stopBefore = payload.stopApp ?? false;
  const startAfter = payload.startApp ?? false;

  const dbPath = validatePathInput(payload.dbPath, "dbPath");
  const playlistUuid = payload.playlistUuid;
  const trackIds: string[] = payload.trackIds.map((id) => String(id));

  if (!dryRun) {
    const wasRunning = await isAppRunning(processName);

    if (wasRunning && !stopBefore) {
      sendJson(res, 409, {
        error: `${appName} läuft noch. Bitte ${appName} zuerst beenden oder die Option „${appName} stoppen & neustarten" aktivieren, damit die Reihenfolge nicht überschrieben wird.`,
        djayRunning: true,
      });
      return;
    }

    if (stopBefore && wasRunning) {
      await stopApp(appName, processName);
    }

    try {
      const backupBase = payload.backupDir ?? "./data/backups";
      const backupDir = resolve(backupBase, `${sanitizeFilename(playlistUuid)}-${playlistUuid.slice(0, 8)}`);
      const existingTracks = exportPlaylistFromDjay(dbPath, playlistUuid);
      createRotatingBackup(backupDir, existingTracks, "frontend-pre-manual");
      applyPlaylistOrderToDjay(dbPath, playlistUuid, trackIds);
    } finally {
      if (startAfter && wasRunning) {
        await startApp(appName, processName);
      }
    }
  }

  sendJson(res, 200, {
    dryRun,
    playlistUuid,
    trackCount: trackIds.length,
    note: dryRun
      ? "Dry-Run: no database changes were written."
      : "Manual order applied to database.",
    dbPath: redactPersonalPath(dbPath),
  });
}

const server = createServer(async (req, res) => {
  try {
    const method = req.method ?? "GET";
    const url = new URL(req.url ?? "/", "http://localhost");

    if (method === "GET" && url.pathname === "/") {
      serveStatic(res, "index.html");
      return;
    }

    if (method === "GET" && url.pathname === "/styles.css") {
      serveStatic(res, "styles.css");
      return;
    }

    if (method === "GET" && url.pathname === "/app.js") {
      serveStatic(res, "app.js");
      return;
    }

    if (method === "GET" && url.pathname === "/api/health") {
      sendJson(res, 200, { ok: true });
      return;
    }

    if (method === "GET" && url.pathname === "/api/app-status") {
      const processName = url.searchParams.get("processName") ?? "djay Pro";
      const running = await isAppRunning(processName);
      sendJson(res, 200, { running, processName });
      return;
    }

    if (method === "GET" && url.pathname === "/api/playlists") {
      await handleListPlaylists(url, res);
      return;
    }

    if (method === "GET" && url.pathname === "/api/tracks") {
      await handleListTracks(url, res);
      return;
    }

    if (method === "POST" && url.pathname === "/api/sort") {
      await handleSortPlaylist(req, res);
      return;
    }

    if (method === "POST" && url.pathname === "/api/apply-order") {
      await handleApplyOrder(req, res);
      return;
    }

    sendJson(res, 404, { error: "Not found" });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    sendJson(res, 500, { error: message });
  }
});

const port = Number(process.env.PORT ?? 4173);
server.listen(port, "127.0.0.1", () => {
  console.log(`DJ Pro Frontend listening on http://127.0.0.1:${port}`);
});
