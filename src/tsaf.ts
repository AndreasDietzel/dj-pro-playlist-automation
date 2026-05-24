export function extractStrings(blob: Buffer): string[] {
  const strings: string[] = [];
  let i = 0;

  while (i < blob.length) {
    if (blob[i] !== 0x08) {
      i += 1;
      continue;
    }

    const end = blob.indexOf(0x00, i + 1);
    if (end <= i + 1) {
      i += 1;
      continue;
    }

    const str = blob.subarray(i + 1, end).toString("utf8").trim();
    if (str.length > 0) {
      strings.push(str);
    }

    i = end + 1;
  }

  return strings;
}

export function extractBpm(blob: Buffer): number | undefined {
  const marker = Buffer.from("bpm", "utf8");
  const idx = blob.indexOf(marker);
  if (idx < 5) {
    return undefined;
  }

  const bpmBytesOffset = idx - 5;
  if (blob[idx - 1] !== 0x08 || bpmBytesOffset < 0 || bpmBytesOffset + 4 > blob.length) {
    return undefined;
  }

  const value = blob.readFloatLE(bpmBytesOffset);
  if (!Number.isFinite(value) || value < 40 || value > 260) {
    return undefined;
  }

  return Math.round(value * 10) / 10;
}

export function extractKeyIndex(blob: Buffer): number {
  const marker = Buffer.from("keySignatureIndex", "utf8");
  const idx = blob.indexOf(marker);
  if (idx < 2) {
    return 0;
  }

  if (blob[idx - 1] !== 0x08) {
    return 0;
  }

  return blob[idx - 2] ?? 0;
}
