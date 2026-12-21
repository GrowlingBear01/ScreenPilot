export const SCREENSHOT_FINGERPRINT_WIDTH = 32;
export const SCREENSHOT_FINGERPRINT_HEIGHT = 18;
const CELL_SAMPLE_COUNT = 4;

/** Build the same coarse RGB fingerprint from canvas RGBA pixels. */
export function buildScreenshotFingerprintFromRgba(
  pixels: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
): Uint8Array {
  const fingerprint = new Uint8Array(SCREENSHOT_FINGERPRINT_WIDTH * SCREENSHOT_FINGERPRINT_HEIGHT * 3);
  if (width <= 0 || height <= 0 || pixels.length < width * height * 4) return fingerprint;

  for (let cellY = 0; cellY < SCREENSHOT_FINGERPRINT_HEIGHT; cellY++) {
    for (let cellX = 0; cellX < SCREENSHOT_FINGERPRINT_WIDTH; cellX++) {
      let red = 0;
      let green = 0;
      let blue = 0;
      for (let sampleY = 0; sampleY < CELL_SAMPLE_COUNT; sampleY++) {
        for (let sampleX = 0; sampleX < CELL_SAMPLE_COUNT; sampleX++) {
          const x = Math.min(width - 1, Math.floor((cellX + (sampleX + 0.5) / CELL_SAMPLE_COUNT) * width / SCREENSHOT_FINGERPRINT_WIDTH));
          const y = Math.min(height - 1, Math.floor((cellY + (sampleY + 0.5) / CELL_SAMPLE_COUNT) * height / SCREENSHOT_FINGERPRINT_HEIGHT));
          const offset = (y * width + x) * 4;
          red += pixels[offset]!;
          green += pixels[offset + 1]!;
          blue += pixels[offset + 2]!;
        }
      }
      const target = (cellY * SCREENSHOT_FINGERPRINT_WIDTH + cellX) * 3;
      const count = CELL_SAMPLE_COUNT * CELL_SAMPLE_COUNT;
      fingerprint[target] = Math.round(red / count);
      fingerprint[target + 1] = Math.round(green / count);
      fingerprint[target + 2] = Math.round(blue / count);
    }
  }
  return fingerprint;
}

export interface ScreenshotFingerprintDiff {
  diffRatio: number;
  maxCellDelta: number;
}

export function measureScreenshotFingerprintDifference(
  previous: Uint8Array,
  next: Uint8Array,
  onChangedCell?: (cell: number) => void,
): ScreenshotFingerprintDiff {
  const cellCount = Math.floor(Math.min(previous.length, next.length) / 3);
  if (cellCount === 0) return { diffRatio: 1, maxCellDelta: 255 };
  let changedCells = Math.abs(previous.length - next.length) / 3;
  let maxCellDelta = changedCells > 0 ? 255 : 0;
  for (let cell = 0; cell < cellCount; cell++) {
    const offset = cell * 3;
    const meanDelta = (
      Math.abs(previous[offset]! - next[offset]!)
      + Math.abs(previous[offset + 1]! - next[offset + 1]!)
      + Math.abs(previous[offset + 2]! - next[offset + 2]!)
    ) / 3;
    if (meanDelta > maxCellDelta) maxCellDelta = meanDelta;
    if (meanDelta >= 14) {
      changedCells++;
      onChangedCell?.(cell);
    }
  }
  return {
    diffRatio: changedCells / Math.max(previous.length, next.length, 3) * 3,
    maxCellDelta,
  };
}

export function screenshotFingerprintDiffRatio(previous: Uint8Array, next: Uint8Array): number {
  return measureScreenshotFingerprintDifference(previous, next).diffRatio;
}
