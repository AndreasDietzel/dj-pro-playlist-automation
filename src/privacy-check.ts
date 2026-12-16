#!/usr/bin/env node
import { execFileSync } from "node:child_process";

const blockedPatterns = [
  /^data\//i,
  /^exports\//i,
  /^reports\//i,
  /\.db$/i,
  /\.db-shm$/i,
  /\.db-wal$/i,
  /\.env(\.|$)/i,
  /transactions|playlist.*export/i,
  /(^|\/)backups?\//i,
  /backup-\d+\.json$/i,
];

function getTrackedFiles(): string[] {
  const out = execFileSync("git", ["ls-files"], { encoding: "utf-8" });
  return out
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function main(): void {
  const files = getTrackedFiles();
  const violations = files.filter((file) => blockedPatterns.some((re) => re.test(file)));

  if (violations.length === 0) {
    console.log("Privacy check passed. No blocked files are tracked.");
    return;
  }

  console.error("Privacy check failed. Remove these files from git tracking:");
  for (const file of violations) {
    console.error(`- ${file}`);
  }
  process.exit(1);
}

main();
