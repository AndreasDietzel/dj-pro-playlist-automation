import { camelotDistance } from "./camelot.js";
import type { ApplyResult, PlaylistChangeSet, Track } from "./types.js";

function transitionScore(left: Track | undefined, right: Track | undefined): number {
  if (!left || !right) {
    return 0.5;
  }

  const keyPenalty = camelotDistance(left.camelot, right.camelot) * 2;
  // 8 BPM ≈ 1 Camelot-Schritt; Cap bei 8 verhindert dass riesige BPM-Sprünge Key-Kompatibilität komplett überstimmen
  const bpmPenalty = Math.min(Math.abs(left.bpm - right.bpm) * 0.25, 8);
  const energyPenalty = left.energy !== undefined && right.energy !== undefined
    ? Math.abs(left.energy - right.energy) * 0.75
    : 0;

  return keyPenalty + bpmPenalty + energyPenalty;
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

function gapScore(list: Track[], index: number, candidate: Track): number {
  const left = index > 0 ? list[index - 1] : undefined;
  const right = index < list.length ? list[index] : undefined;

  const before = transitionScore(left, right);
  const after = transitionScore(left, candidate) + transitionScore(candidate, right);

  return after - before;
}

function findBestInsertionIndex(list: Track[], candidate: Track): number {
  let bestIndex = 0;
  let bestScore = Number.POSITIVE_INFINITY;

  for (let i = 0; i <= list.length; i += 1) {
    const score = gapScore(list, i, candidate);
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
