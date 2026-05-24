import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import type { BackupEnvelope, Track } from "./types.js";

const BACKUP_SLOTS = [1, 2, 3] as const;

function slotPath(backupDir: string, slot: number): string {
  return join(backupDir, `backup-${slot}.json`);
}

function checksum(playlist: Track[]): string {
  return createHash("sha256").update(JSON.stringify(playlist)).digest("hex");
}

export function createRotatingBackup(backupDir: string, playlist: Track[], reason: string): BackupEnvelope {
  mkdirSync(backupDir, { recursive: true });

  // Rotate oldest out: 3 <- 2 <- 1 <- new
  const slot3 = slotPath(backupDir, 3);
  if (existsSync(slot3)) {
    rmSync(slot3);
  }

  const slot2 = slotPath(backupDir, 2);
  if (existsSync(slot2)) {
    renameSync(slot2, slot3);
  }

  const slot1 = slotPath(backupDir, 1);
  if (existsSync(slot1)) {
    renameSync(slot1, slot2);
  }

  const envelope: BackupEnvelope = {
    timestamp: new Date().toISOString(),
    reason,
    checksum: checksum(playlist),
    trackCount: playlist.length,
    playlist,
  };

  writeFileSync(slot1, JSON.stringify(envelope, null, 2), "utf-8");
  return envelope;
}

export function listBackups(backupDir: string): Array<{ slot: number; envelope: BackupEnvelope }> {
  const results: Array<{ slot: number; envelope: BackupEnvelope }> = [];

  for (const slot of BACKUP_SLOTS) {
    const p = slotPath(backupDir, slot);
    if (!existsSync(p)) {
      continue;
    }
    const envelope = JSON.parse(readFileSync(p, "utf-8")) as BackupEnvelope;
    results.push({ slot, envelope });
  }

  return results;
}

export function restoreBackup(backupDir: string, slot: number): BackupEnvelope {
  if (!BACKUP_SLOTS.includes(slot as (typeof BACKUP_SLOTS)[number])) {
    throw new Error(`Invalid backup slot: ${slot}`);
  }

  const p = slotPath(backupDir, slot);
  if (!existsSync(p)) {
    throw new Error(`Backup slot not found: ${slot}`);
  }

  return JSON.parse(readFileSync(p, "utf-8")) as BackupEnvelope;
}
