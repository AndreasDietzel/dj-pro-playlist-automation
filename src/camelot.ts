const CAM_REGEX = /^(1[0-2]|[1-9])[AB]$/i;

export function normalizeCamelot(value?: string): string | undefined {
  if (!value) {
    return undefined;
  }
  const v = value.trim().toUpperCase();
  if (!CAM_REGEX.test(v)) {
    return undefined;
  }
  return v;
}

export function camelotDistance(a?: string, b?: string): number {
  const ca = normalizeCamelot(a);
  const cb = normalizeCamelot(b);
  if (!ca || !cb) {
    return 4;
  }

  const aNum = Number(ca.slice(0, -1));
  const bNum = Number(cb.slice(0, -1));
  const aKey = ca.slice(-1);
  const bKey = cb.slice(-1);

  const circular = Math.min(Math.abs(aNum - bNum), 12 - Math.abs(aNum - bNum));
  const letterPenalty = aKey === bKey ? 0 : 1;

  if (aNum === bNum && aKey === bKey) {
    return 0;
  }
  if (circular === 1 && aKey === bKey) {
    return 1;
  }
  if (aNum === bNum && aKey !== bKey) {
    return 1;
  }
  if (circular === 1 && aKey !== bKey) {
    return 2;
  }

  return circular + letterPenalty + 1;
}
