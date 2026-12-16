import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Pfad zum Obsidian-Vault: Umgebungsvariable DJPRO_VAULT, sonst erste Zeile von data/vault-path.txt
 * (lokal, nicht im Git). Kein persönlicher Standardpfad im Code.
 */
export function vaultRoot(): string {
  if (process.env.DJPRO_VAULT) return process.env.DJPRO_VAULT;
  const file = join(dirname(fileURLToPath(import.meta.url)), "..", "data", "vault-path.txt");
  if (existsSync(file)) {
    const first = readFileSync(file, "utf-8").split("\n")[0].trim();
    if (first) return first;
  }
  throw new Error("Vault-Pfad fehlt: DJPRO_VAULT setzen oder den Pfad in data/vault-path.txt eintragen.");
}

export const MEMORY_REL = "04 Bereiche/Musik/DJPro Gedächtnis.md";
export type MemoryList = "favoriten" | "abgelehnt" | "backlog";

const HEADINGS: Record<MemoryList, string> = {
  favoriten: "Favoriten",
  abgelehnt: "Abgelehnt",
  backlog: "Backlog",
};

const TEMPLATE = `---
tags:
  - typ/referenz
  - bereich/musik
status: aktiv
erstellt: ${new Date().toISOString().slice(0, 10)}
---

# DJPro Gedächtnis

> [!info] Wird von Claude (MCP \`djpro\`) gepflegt. Format pro Zeile: \`- Artist – Titel | Phase | Notiz | Datum\`
> Konzept: [[DJPro Claude Desktop Konzept]] · Regeln: [[DJPro Logik und Vorgaben]]

## Harte Ausschlüsse
- Kein Neurofunk, kein Jump Up. Crossbreed nur mit Vorsicht.
- Gelöschte Tracks nie in den Backlog.

## Favoriten
(gehört, gut, noch nicht im Set)

## Abgelehnt
(nicht erneut vorschlagen)

## Backlog
(Kandidaten für später)

`;

function memPath(): string {
  return join(vaultRoot(), MEMORY_REL);
}

export function readMemory(): string {
  const p = memPath();
  if (!existsSync(p)) {
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, TEMPLATE, "utf-8");
  }
  return readFileSync(p, "utf-8");
}

export function addMemoryEntry(list: MemoryList, entry: string): string {
  const text = readMemory();
  const heading = HEADINGS[list];
  const lines = text.split("\n");
  const start = lines.findIndex((l) => l.trim() === `## ${heading}`);
  if (start < 0) throw new Error(`Abschnitt '${heading}' fehlt in ${MEMORY_REL}`);
  let end = lines.findIndex((l, i) => i > start && l.startsWith("## "));
  if (end < 0) end = lines.length;
  // Platzhalter in Klammern entfernen, Eintrag vor der Leerzeile einfügen
  const body = lines.slice(start + 1, end).filter((l) => !/^\(.*\)$/.test(l.trim()));
  const clean = body.filter((l) => l.trim() !== "");
  if (clean.some((l) => l.toLowerCase().includes(entry.toLowerCase()))) return text;
  clean.push(`- ${entry}`);
  const next = [...lines.slice(0, start + 1), ...clean, "", ...lines.slice(end)].join("\n");
  writeFileSync(memPath(), next, "utf-8");
  return next;
}

export function memoryContains(entryText: string): MemoryList | undefined {
  const text = readMemory().toLowerCase();
  const sections = text.split(/^## /m);
  const needle = entryText.toLowerCase();
  for (const s of sections) {
    const title = s.split("\n", 1)[0].trim();
    const match = (Object.entries(HEADINGS) as Array<[MemoryList, string]>).find(([, h]) => h.toLowerCase() === title);
    if (match && s.includes(needle)) return match[0];
  }
  return undefined;
}

/** Text des Abschnitts "Abgelehnt" (klein geschrieben) – für Pool-Filter beim Set-Bau. */
export function rejectedText(): string {
  const sections = readMemory().toLowerCase().split(/^## /m);
  return sections.find((s) => s.split("\n", 1)[0].trim() === "abgelehnt") ?? "";
}

export function readVaultNote(rel: string): string {
  const p = join(vaultRoot(), rel);
  if (!p.startsWith(vaultRoot()) || rel.includes("..")) throw new Error("Pfad außerhalb des Vaults");
  return readFileSync(p, "utf-8");
}
