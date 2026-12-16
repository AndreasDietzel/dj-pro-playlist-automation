import { camelotDistance } from "./camelot.js";
import { effectiveBpmDistance, optimizeGlobalOrder, smoothnessPenalty, transitionScore } from "./sorter.js";
import type { Track } from "./types.js";

export interface BuildSetOptions {
  /** Gesamtlänge inkl. Seeds. */
  length: number;
  /** Seeds in der gegebenen Reihenfolge belassen (Standard) oder vom Optimizer ordnen lassen. */
  keepSeedOrder?: boolean;
  /** Ziel-BPM am Ende, wenn nach dem letzten Seed noch aufgefüllt wird (sonst: BPM des letzten Seeds). */
  endBpm?: number;
  /** BPM-Fenster der Fülltracks; Standard: Seed-Spanne ± bpmTolerance. */
  bpmMin?: number;
  bpmMax?: number;
  bpmTolerance?: number;
  /** Max. Tracks je Artist im ganzen Set (Seeds zählen mit). */
  maxPerArtist?: number;
  /** Strafe pro BPM Abweichung von der Ziel-BPM-Kurve. */
  arcWeight?: number;
  beamWidth?: number;
  /** Tracks, die nicht verwendet werden dürfen (IDs). */
  excludeIds?: Set<string>;
}

export interface BuiltSet {
  tracks: Track[];
  seedIds: string[];
  warnings: string[];
}

interface Beam {
  seq: Track[];
  cost: number;
  used: Set<string>;
}

const firstArtist = (t: Track): string => (t.artist ?? "").split(/[,&]|\bfeat\.?|\bx\b/i)[0].trim().toLowerCase();

/**
 * Baut aus wenigen Seed-Tracks ein komplettes Set aus einem Pool (z. B. der djay-Library).
 * Die Seeds sind Anker. Zwischen zwei Seeds wird per Beam-Search ein Pfad mit minimalen
 * Übergangskosten gesucht, der sich an einer linearen BPM-Kurve von Seed zu Seed orientiert
 * (so entsteht der Spannungsbogen aus den Seeds). Nach dem letzten Seed läuft das Set Richtung endBpm.
 */
export function buildSet(seeds: Track[], pool: Track[], opts: BuildSetOptions): BuiltSet {
  const warnings: string[] = [];
  if (seeds.length === 0) throw new Error("Mindestens ein Seed-Track nötig.");
  const length = Math.max(seeds.length, Math.floor(opts.length));
  const beamWidth = opts.beamWidth ?? 6;
  const arcWeight = opts.arcWeight ?? 0.15;
  const maxPerArtist = opts.maxPerArtist ?? 2;

  let ordered = [...seeds];
  if (opts.keepSeedOrder === false && seeds.length > 3) {
    ordered = optimizeGlobalOrder(seeds, { lockFirst: true, lockLast: true }).playlist;
  }

  const seedBpms = ordered.map((t) => t.bpm).filter((b) => b > 0);
  const tol = opts.bpmTolerance ?? 6;
  const minBpm = opts.bpmMin ?? Math.min(...seedBpms) - tol;
  const maxBpm = opts.bpmMax ?? Math.max(...seedBpms) + tol;

  const seedIds = new Set(ordered.map((t) => t.id));
  const candidates = pool.filter(
    (t) => !seedIds.has(t.id) && !opts.excludeIds?.has(t.id) && t.bpm >= minBpm && t.bpm <= maxBpm && t.camelot
  );
  if (candidates.length < length - ordered.length) {
    warnings.push(`Nur ${candidates.length} passende Tracks im BPM-Fenster ${Math.round(minBpm)}–${Math.round(maxBpm)}, gewünscht ${length - ordered.length}. Fenster erweitern (bpmTolerance) oder mehr analysieren.`);
  }

  const artistCount = new Map<string, number>();
  const bump = (t: Track) => {
    const a = firstArtist(t);
    if (a) artistCount.set(a, (artistCount.get(a) ?? 0) + 1);
  };
  ordered.forEach(bump);

  // Fülltracks je Lücke verteilen: zwischen Seeds gleichmäßig, bei einem Seed alles nach dem Seed
  const fill = Math.min(length - ordered.length, candidates.length);
  const gaps = ordered.length > 1 ? ordered.length - 1 : 1;
  const base = Math.floor(fill / gaps);
  const extra = fill - base * gaps;
  const counts = Array.from({ length: gaps }, (_, i) => base + (i < extra ? 1 : 0));

  const usedGlobal = new Set<string>(seedIds);
  const result: Track[] = [ordered[0]];

  for (let g = 0; g < gaps; g += 1) {
    const start = ordered[g];
    const end = ordered.length > 1 ? ordered[g + 1] : undefined;
    const n = counts[g];
    const targetEnd = end?.bpm ?? opts.endBpm ?? start.bpm;

    let beams: Beam[] = [{ seq: [], cost: 0, used: new Set() }];
    for (let step = 1; step <= n; step += 1) {
      const target = start.bpm + ((targetEnd - start.bpm) * step) / (n + 1);
      const next: Beam[] = [];
      for (const beam of beams) {
        const prev2 = beam.seq.length >= 2 ? beam.seq[beam.seq.length - 2] : beam.seq.length === 1 ? start : undefined;
        const prev = beam.seq.length ? beam.seq[beam.seq.length - 1] : start;
        const scored: Array<{ t: Track; c: number }> = [];
        for (const t of candidates) {
          if (usedGlobal.has(t.id) || beam.used.has(t.id)) continue;
          const a = firstArtist(t);
          const inGap = beam.seq.filter((x) => firstArtist(x) === a).length;
          if (a && (artistCount.get(a) ?? 0) + inGap >= maxPerArtist) continue;
          let c = transitionScore(prev, t) + arcWeight * Math.abs(t.bpm - target);
          if (prev2) c += smoothnessPenalty(prev2, prev, t);
          // Key-Wanderung: bleibt zu wenig Strecke, um den Ziel-Seed harmonisch zu erreichen, früh losgehen
          if (end) {
            const remaining = n - step + 1; // Übergänge bis inkl. Seed
            c += Math.max(0, camelotDistance(t.camelot, end.camelot) - remaining) * 3;
          }
          // Artist nicht direkt hintereinander / kurz nacheinander
          if (a && beam.seq.slice(-3).some((x) => firstArtist(x) === a)) c += 3;
          scored.push({ t, c });
        }
        scored.sort((x, y) => x.c - y.c);
        for (const { t, c } of scored.slice(0, beamWidth * 2)) {
          next.push({ seq: [...beam.seq, t], cost: beam.cost + c, used: new Set([...beam.used, t.id]) });
        }
      }
      next.sort((x, y) => x.cost - y.cost);
      beams = next.slice(0, beamWidth);
      if (beams.length === 0) break;
    }

    // Abschluss: Übergang zum nächsten Seed mitbewerten
    let best = beams[0];
    if (end && beams.length > 0) {
      let bestTotal = Infinity;
      for (const b of beams) {
        const last = b.seq[b.seq.length - 1] ?? start;
        const before = b.seq[b.seq.length - 2] ?? (b.seq.length ? start : undefined);
        let total = b.cost + transitionScore(last, end);
        if (before) total += smoothnessPenalty(before, last, end);
        if (total < bestTotal) { bestTotal = total; best = b; }
      }
    }
    for (const t of best?.seq ?? []) {
      result.push(t);
      usedGlobal.add(t.id);
      bump(t);
    }
    if (end) result.push(end);
  }

  for (let i = 1; i < ordered.length; i += 1) {
    const d = camelotDistance(ordered[i - 1].camelot, ordered[i].camelot);
    const reach = counts[i - 1] + 1;
    if (d > reach) {
      warnings.push(`Seeds '${ordered[i - 1].title}' → '${ordered[i].title}': Key-Distanz ${d}, aber nur ${counts[i - 1]} Tracks dazwischen. Mehr Länge, andere Reihenfolge (keepSeedOrder=false) oder anderen Seed wählen.`);
    }
  }
  if (result.length < length) warnings.push(`Set hat ${result.length} statt ${length} Tracks (Pool erschöpft oder Artist-Limit).`);
  return { tracks: result, seedIds: ordered.map((t) => t.id), warnings };
}

/** Schlechteste Übergänge eines Sets für die Anzeige. */
export function weakestTransitions(tracks: Track[], count = 3): Array<{ position: number; score: number; keyDistance: number; bpmDistance: number }> {
  const out: Array<{ position: number; score: number; keyDistance: number; bpmDistance: number }> = [];
  for (let i = 1; i < tracks.length; i += 1) {
    out.push({
      position: i,
      score: Math.round(transitionScore(tracks[i - 1], tracks[i]) * 100) / 100,
      keyDistance: camelotDistance(tracks[i - 1].camelot, tracks[i].camelot),
      bpmDistance: Math.round(effectiveBpmDistance(tracks[i - 1].bpm, tracks[i].bpm) * 10) / 10,
    });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, count);
}
