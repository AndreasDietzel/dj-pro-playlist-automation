import { camelotDistance, normalizeCamelot } from "./camelot.js";
import type { ApplyResult, PlaylistChangeSet, Track } from "./types.js";

/** Neutrale Key-Distanz für Tracks ohne Key: nicht wie ein Clash behandeln, aber auch nicht gratis. */
const UNKNOWN_KEY_DISTANCE = 2;
/** Aufschlag in BPM-Äquivalenten, wenn ein Übergang Halftime/Doubletime nutzt (z. B. 85 → 170). */
const TEMPO_SWITCH_BPM = 6;
/** Gewicht der BPM-Glättung (Änderung der BPM-Steigung über drei Tracks). */
const SMOOTHNESS_WEIGHT = 0.35;

/** Effektiver BPM-Abstand; erkennt Halftime/Doubletime (x2 / x0,5) als gültigen Übergang. */
export function effectiveBpmDistance(a: number, b: number): number {
  if (!a || !b) return 0;
  const direct = Math.abs(a - b);
  const half = Math.min(Math.abs(a - 2 * b), Math.abs(2 * a - b)) + TEMPO_SWITCH_BPM;
  return Math.min(direct, half);
}

export function transitionScore(left: Track | undefined, right: Track | undefined): number {
  if (!left || !right) {
    return 0.5;
  }

  const keyKnown = normalizeCamelot(left.camelot) && normalizeCamelot(right.camelot);
  const keyDistance = keyKnown ? camelotDistance(left.camelot, right.camelot) : UNKNOWN_KEY_DISTANCE;
  const keyPenalty = keyDistance * 2;
  // 8 BPM ≈ 1 Camelot-Schritt; Cap bei 8 verhindert dass riesige BPM-Sprünge Key-Kompatibilität komplett überstimmen
  const bpmPenalty = Math.min(effectiveBpmDistance(left.bpm, right.bpm) * 0.25, 8);
  return keyPenalty + bpmPenalty;
}

/**
 * Glättung: bestraft Zickzack im Tempo (hoch-runter-hoch). Gleichmäßige Rampen kosten nichts,
 * weil sich die Steigung dort nicht ändert. Halftime-Sprünge werden ignoriert.
 */
export function smoothnessPenalty(a: Track, b: Track, c: Track): number {
  if (!a.bpm || !b.bpm || !c.bpm) return 0;
  const d1 = b.bpm - a.bpm;
  const d2 = c.bpm - b.bpm;
  if (Math.abs(d1) > 12 || Math.abs(d2) > 12) return 0;
  return Math.abs(d2 - d1) * SMOOTHNESS_WEIGHT;
}

export interface SortQuality {
  totalPenalty: number;
  averagePenalty: number;
  transitionCount: number;
}

export interface OptimizeOptions {
  maxPasses?: number;
  windowSize?: number;
  minImprovement?: number;
}

export function findBestInsertionIndex(list: Track[], candidate: Track): number {
  let bestIndex = 0;
  let bestScore = Number.POSITIVE_INFINITY;

  for (let i = 0; i <= list.length; i += 1) {
    const score = totalPenalty([...list.slice(0, i), candidate, ...list.slice(i)]);
    if (score < bestScore) {
      bestScore = score;
      bestIndex = i;
    }
  }

  return bestIndex;
}

function isAnchor(track: Track): boolean {
  return Boolean(track.locked || track.bridgeStart || track.bridgeEnd);
}

function canMoveTrack(track: Track): boolean {
  return !isAnchor(track);
}

function removeTracks(list: Track[], removedIds: Set<string>, warnings: string[]): Track[] {
  const result: Track[] = [];

  for (const track of list) {
    if (!removedIds.has(track.id)) {
      result.push(track);
      continue;
    }

    if (isAnchor(track)) {
      warnings.push(`Anchor track not removed: ${track.id}`);
      result.push(track);
      continue;
    }
  }

  return result;
}

export function applyIncrementalChanges(
  currentPlaylist: Track[],
  changes: PlaylistChangeSet
): ApplyResult {
  const warnings: string[] = [];
  const inserted: Array<{ trackId: string; index: number }> = [];
  const removed = [...changes.removedIds];

  const existingIds = new Set(currentPlaylist.map((t) => t.id));
  const removedIds = new Set(changes.removedIds);

  let next = removeTracks(currentPlaylist, removedIds, warnings);

  for (const add of changes.added) {
    if (existingIds.has(add.id)) {
      warnings.push(`Track already exists and was ignored: ${add.id}`);
      continue;
    }

    const index = findBestInsertionIndex(next, add);
    next = [...next.slice(0, index), add, ...next.slice(index)];
    inserted.push({ trackId: add.id, index });
    existingIds.add(add.id);
  }

  return {
    playlist: next,
    inserted,
    removed,
    warnings,
  };
}

function totalPenalty(tracks: Track[]): number {
  if (tracks.length <= 1) {
    return 0;
  }

  let sum = 0;
  for (let i = 1; i < tracks.length; i += 1) {
    sum += transitionScore(tracks[i - 1], tracks[i]);
    if (i >= 2) sum += smoothnessPenalty(tracks[i - 2], tracks[i - 1], tracks[i]);
  }
  return sum;
}

function moveTrack(list: Track[], from: number, to: number): Track[] {
  if (from === to) {
    return list;
  }

  const copy = [...list];
  const [item] = copy.splice(from, 1);
  copy.splice(to, 0, item);
  return copy;
}

function bestLocalMove(
  list: Track[],
  index: number,
  windowSize: number,
  protectedFirst = false,
  protectedLast = false
): { next: Track[]; improvement: number } {
  const currentPenalty = totalPenalty(list);
  let bestList = list;
  let bestImprovement = 0;

  const min = Math.max(protectedFirst ? 1 : 0, index - windowSize);
  const max = Math.min(protectedLast ? list.length - 2 : list.length - 1, index + windowSize);

  for (let target = min; target <= max; target += 1) {
    if (target === index) {
      continue;
    }

    const moved = moveTrack(list, index, target);
    const movedPenalty = totalPenalty(moved);
    const improvement = currentPenalty - movedPenalty;

    if (improvement > bestImprovement) {
      bestImprovement = improvement;
      bestList = moved;
    }
  }

  return { next: bestList, improvement: bestImprovement };
}

export function evaluateSortQuality(tracks: Track[]): SortQuality {
  const transitions = Math.max(tracks.length - 1, 0);
  const sum = totalPenalty(tracks);
  return {
    totalPenalty: Math.round(sum * 1000) / 1000,
    averagePenalty: transitions === 0 ? 0 : Math.round((sum / transitions) * 1000) / 1000,
    transitionCount: transitions,
  };
}

export function optimizePlaylistOrder(
  tracks: Track[],
  options: OptimizeOptions = {}
): {
  playlist: Track[];
  moves: Array<{ trackId: string; from: number; to: number; gain: number }>;
  before: SortQuality;
  after: SortQuality;
} {
  const maxPasses = Math.max(1, options.maxPasses ?? 4);
  const windowSize = Math.max(1, options.windowSize ?? 8);
  const minImprovement = Math.max(0.0001, options.minImprovement ?? 0.05);

  // Pin first and last track as immovable bridges
  const pinFirstId = tracks.length > 0 ? tracks[0].id : null;
  const pinLastId = tracks.length > 1 ? tracks[tracks.length - 1].id : null;
  const protectBoundaries = tracks.length > 2;

  let current = [...tracks];
  const moves: Array<{ trackId: string; from: number; to: number; gain: number }> = [];

  for (let pass = 0; pass < maxPasses; pass += 1) {
    let changedInPass = false;

    for (let i = 0; i < current.length; i += 1) {
      const track = current[i];
      if (!canMoveTrack(track)) {
        continue;
      }
      if (track.id === pinFirstId || track.id === pinLastId) {
        continue;
      }

      const { next, improvement } = bestLocalMove(current, i, windowSize, protectBoundaries, protectBoundaries);
      if (improvement < minImprovement) {
        continue;
      }

      const newIndex = next.findIndex((t) => t.id === track.id);
      if (newIndex === -1 || newIndex === i) {
        continue;
      }

      moves.push({ trackId: track.id, from: i, to: newIndex, gain: Math.round(improvement * 1000) / 1000 });
      current = next;
      changedInPass = true;
    }

    if (!changedInPass) {
      break;
    }
  }

  return {
    playlist: current,
    moves,
    before: evaluateSortQuality(tracks),
    after: evaluateSortQuality(current),
  };
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled<T>(list: T[], rng: () => number): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export interface GlobalOptimizeOptions {
  lockFirst?: boolean;
  lockLast?: boolean;
  maxSegment?: number;
  maxPasses?: number;
}

/**
 * Globale Optimierung der gesamten Reihenfolge: bester von (Original, Nearest-Neighbor),
 * danach Or-opt (Segmente bis maxSegment beliebig verschieben) und 2-opt (Segment umkehren),
 * bis keine Verbesserung mehr gefunden wird. Anker (locked/bridge*) bleiben an Ort und Stelle.
 */
export function optimizeGlobalOrder(
  tracks: Track[],
  options: GlobalOptimizeOptions = {}
): { playlist: Track[]; before: SortQuality; after: SortQuality } {
  const n = tracks.length;
  const before = evaluateSortQuality(tracks);
  if (n < 4) return { playlist: [...tracks], before, after: before };

  const maxSeg = options.maxSegment ?? 3;
  const maxPasses = options.maxPasses ?? 30;
  const fixed = tracks.map((t, i) => isAnchor(t) || (options.lockFirst && i === 0) || (options.lockLast && i === n - 1));
  const hasFixed = fixed.some(Boolean);

  // Ankerpositionen bleiben, die freien Tracks werden in den freien Slots neu verteilt.
  const freeSlots = tracks.map((_, i) => i).filter((i) => !fixed[i]);
  const freeTracks = freeSlots.map((i) => tracks[i]);
  const compose = (free: Track[]): Track[] => {
    const out = [...tracks];
    freeSlots.forEach((slot, k) => { out[slot] = free[k]; });
    return out;
  };
  const cost = (free: Track[]) => totalPenalty(compose(free));

  // Startkandidat 2: Nearest-Neighbor ab dem besten Start
  const nearest = (start: number): Track[] => {
    const pool = [...freeTracks];
    const seq: Track[] = [pool.splice(start, 1)[0]];
    while (pool.length) {
      const last = seq[seq.length - 1];
      let bi = 0;
      let bs = Infinity;
      pool.forEach((t, i) => { const s = transitionScore(last, t); if (s < bs) { bs = s; bi = i; } });
      seq.push(pool.splice(bi, 1)[0]);
    }
    return seq;
  };

  let best = [...freeTracks];
  let bestCost = cost(best);
  const starts = hasFixed ? [0] : freeTracks.map((_, i) => i);
  for (const s of starts) {
    const cand = nearest(s);
    const c = cost(cand);
    if (c < bestCost) { best = cand; bestCost = c; }
  }

  const polish = (start: Track[], startCost: number): { seq: Track[]; c: number } => {
    let cur = start;
    let curCost = startCost;
    for (let pass = 0; pass < maxPasses; pass += 1) {
      let improved = false;
      const m = cur.length;

      // Or-opt
      for (let len = 1; len <= maxSeg && !improved; len += 1) {
        for (let i = 0; i + len <= m && !improved; i += 1) {
          const seg = cur.slice(i, i + len);
          const rest = [...cur.slice(0, i), ...cur.slice(i + len)];
          for (let j = 0; j <= rest.length; j += 1) {
            if (j === i) continue;
            const cand = [...rest.slice(0, j), ...seg, ...rest.slice(j)];
            const c = cost(cand);
            if (c < curCost - 1e-6) { cur = cand; curCost = c; improved = true; break; }
          }
        }
      }

      // 2-opt
      if (!improved) {
        for (let i = 0; i < m - 1 && !improved; i += 1) {
          for (let j = i + 1; j < m; j += 1) {
            const cand = [...cur.slice(0, i), ...cur.slice(i, j + 1).reverse(), ...cur.slice(j + 1)];
            const c = cost(cand);
            if (c < curCost - 1e-6) { cur = cand; curCost = c; improved = true; break; }
          }
        }
      }

      if (!improved) break;
    }
    return { seq: cur, c: curCost };
  };

  ({ seq: best, c: bestCost } = polish(best, bestCost));

  // Simulated Annealing (fester Seed → reproduzierbar). Die Pfadkosten haben viele lokale Minima
  // (Key-Rad × BPM-Verlauf); reine Or-/2-opt-Suche bleibt dort hängen und lässt Zickzack im Tempo stehen.
  if (best.length >= 5) {
    const rng = mulberry32(0xd1e72);
    const iterations = Math.min(60000, 4000 * best.length);
    for (let restart = 0; restart < 3; restart += 1) {
      let cur = restart === 0 ? best : shuffled(best, rng);
      let curCost = cost(cur);
      for (let it = 0; it < iterations; it += 1) {
        const temp = 3 * Math.pow(0.003 / 3, it / iterations);
        const i = Math.floor(rng() * cur.length);
        const j = Math.floor(rng() * cur.length);
        if (i === j) continue;
        let cand: Track[];
        const r = rng();
        if (r < 0.4) {
          cand = [...cur];
          const [x] = cand.splice(i, 1);
          cand.splice(j, 0, x);
        } else if (r < 0.7) {
          cand = [...cur];
          [cand[i], cand[j]] = [cand[j], cand[i]];
        } else {
          const lo = Math.min(i, j);
          const hi = Math.max(i, j);
          cand = [...cur.slice(0, lo), ...cur.slice(lo, hi + 1).reverse(), ...cur.slice(hi + 1)];
        }
        const c = cost(cand);
        if (c < curCost || rng() < Math.exp((curCost - c) / temp)) {
          cur = cand;
          curCost = c;
          if (c < bestCost - 1e-6) { best = cand; bestCost = c; }
        }
      }
    }
    ({ seq: best, c: bestCost } = polish(best, bestCost));
  }

  const result = compose(best);
  const after = evaluateSortQuality(result);
  return after.totalPenalty <= before.totalPenalty ? { playlist: result, before, after } : { playlist: [...tracks], before, after: before };
}
