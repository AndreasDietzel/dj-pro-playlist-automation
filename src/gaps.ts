import { camelotDistance, normalizeCamelot } from "./camelot.js";
import type { Track } from "./types.js";

export type GapType = "harmonie" | "bpm-sprung" | "analyse-fehlt" | "pool-klein";

export interface Gap {
  type: GapType;
  position: number; // Index des linken Tracks; -1 bei Pool
  from?: Track;
  to?: Track;
  severity: number; // 0..10
  note: string;
}

export interface GapOptions {
  /** erlaubter BPM-Sprung, Standard 6 (House) – DnB meist 3 */
  maxBpmJump?: number;
  poolTarget?: number;
}

const NOT_FOR_SET = /neurofunk|jump\s?up/i;

export function bpmJumpLimitFor(tracks: Track[]): number {
  const avg = tracks.filter((t) => t.bpm > 0).reduce((s, t) => s + t.bpm, 0) / Math.max(1, tracks.filter((t) => t.bpm > 0).length);
  return avg >= 160 ? 3 : 6;
}

export function keyLabel(a?: string, b?: string): string {
  const d = camelotDistance(a, b);
  if (!normalizeCamelot(a) || !normalizeCamelot(b)) return "❓";
  if (d <= 1) return "✅";
  if (d === 2) return "⚡";
  if (d === 3) return "⚠️";
  return "❌";
}

export function analyzeGaps(tracks: Track[], opts: GapOptions = {}): Gap[] {
  const maxBpm = opts.maxBpmJump ?? bpmJumpLimitFor(tracks);
  const gaps: Gap[] = [];

  for (let i = 0; i < tracks.length - 1; i += 1) {
    const a = tracks[i];
    const b = tracks[i + 1];

    if (!a.bpm || !normalizeCamelot(a.camelot) || !b.bpm || !normalizeCamelot(b.camelot)) {
      const missing = [a, b].filter((x) => !x.bpm || !normalizeCamelot(x.camelot)).map((x) => x.title).join(", ");
      gaps.push({ type: "analyse-fehlt", position: i, from: a, to: b, severity: 3, note: `BPM/Key fehlt bei: ${missing} – in djay analysieren (Cmd+A → Analyze)` });
      continue;
    }

    const dist = camelotDistance(a.camelot, b.camelot);
    if (dist >= 3) {
      gaps.push({ type: "harmonie", position: i, from: a, to: b, severity: Math.min(10, dist * 2), note: `Key ${a.camelot} → ${b.camelot} (Distanz ${dist})` });
    }

    // Halftime/Doubletime (z. B. 85 → 170) ist ein bewusster Wechsel und zählt nicht als Sprung
    const jump = Math.min(Math.abs(a.bpm - b.bpm), Math.abs(a.bpm - 2 * b.bpm), Math.abs(2 * a.bpm - b.bpm));
    if (jump > maxBpm) {
      gaps.push({ type: "bpm-sprung", position: i, from: a, to: b, severity: Math.min(10, Math.round(jump - maxBpm) + 2), note: `${a.bpm} → ${b.bpm} BPM (Δ${Math.round(jump)}, erlaubt ${maxBpm})` });
    }

  }

  if (opts.poolTarget !== undefined && tracks.length < opts.poolTarget) {
    gaps.push({ type: "pool-klein", position: -1, severity: Math.min(10, Math.ceil((opts.poolTarget - tracks.length) / 5)), note: `${tracks.length} Tracks, Ziel ${opts.poolTarget}` });
  }

  return gaps.sort((x, y) => y.severity - x.severity);
}

/** Harte Ausschlüsse (Genre-Hinweis im Text). */
export function violatesExclusions(text: string): boolean {
  return NOT_FOR_SET.test(text);
}
