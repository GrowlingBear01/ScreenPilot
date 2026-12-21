import { createHash } from "node:crypto";
import {
  measureScreenshotFingerprintDifference,
  SCREENSHOT_FINGERPRINT_WIDTH as GRID_WIDTH,
  SCREENSHOT_FINGERPRINT_HEIGHT as GRID_HEIGHT,
} from "./screenshot-fingerprint";

const CELL_SAMPLE_COUNT = 4;
const LOCAL_ACTIVITY_SAMPLES = 5;

// Repeated changes must stay inside the same small area across all samples.
// Any movement elsewhere immediately restores normal settling.
class MotionRegion {
  left = GRID_WIDTH;
  right = -1;
  top = GRID_HEIGHT;
  bottom = -1;

  include(cell: number) {
    const x = cell % GRID_WIDTH;
    const y = Math.floor(cell / GRID_WIDTH);
    this.left = Math.min(this.left, x);
    this.right = Math.max(this.right, x);
    this.top = Math.min(this.top, y);
    this.bottom = Math.max(this.bottom, y);
  }

  get localized() {
    return this.right - this.left < 6 && this.bottom - this.top < 4;
  }

  contains(cell: number) {
    const x = cell % GRID_WIDTH;
    const y = Math.floor(cell / GRID_WIDTH);
    return x >= this.left && x <= this.right && y >= this.top && y <= this.bottom;
  }
}

export interface FrameObservation {
  changedFromBaseline: boolean;
  frameActive: boolean;
  fingerprint: Uint8Array;
  hash: string;
}

export class ChangeDetector {
  private baseline: Uint8Array | null = null;
  private previous: Uint8Array | null = null;
  private current: Uint8Array | null = null;
  private region = new MotionRegion();
  private localSamples = 0;
  private localActivityAnalyzed = false;

  constructor(private readonly threshold: number) {}

  observe(bitmap: Buffer, width: number, height: number): FrameObservation {
    return this.observeFingerprint(buildFingerprint(bitmap, width, height));
  }

  observeFingerprint(fingerprint: Uint8Array): FrameObservation {
    const tracking = this.localSamples >= LOCAL_ACTIVITY_SAMPLES;
    let movedOutside = false;
    const activityRatio = this.previous ? measureScreenshotFingerprintDifference(
      this.previous, fingerprint, cell => {
        if (!tracking) this.region.include(cell);
        else if (!this.region.contains(cell)) movedOutside = true;
      },
    ).diffRatio : 1;
    const active = activityRatio >= Math.max(0.003, this.threshold / 4);
    if (this.previous && active && !movedOutside && this.region.localized) {
      this.localSamples++;
    } else {
      this.resetMotion();
    }
    const recurring = this.localSamples >= LOCAL_ACTIVITY_SAMPLES;
    // A request can finish after scrolling to another question. Only suppress
    // repeated captures if the committed frame also matches outside the region.
    let onlyLocalChanges = this.localActivityAnalyzed;
    const baselineRatio = this.baseline ? measureScreenshotFingerprintDifference(
      this.baseline, fingerprint, this.localActivityAnalyzed ? cell => {
        if (!this.region.contains(cell)) onlyLocalChanges = false;
      } : undefined,
    ).diffRatio : 1;
    this.previous = fingerprint;
    this.current = fingerprint;
    return {
      changedFromBaseline: (this.baseline === null || baselineRatio >= this.threshold) && !onlyLocalChanges,
      frameActive: movedOutside || (active && !recurring),
      fingerprint,
      hash: createHash("sha256").update(fingerprint).digest("hex"),
    };
  }

  commit(fingerprint: Uint8Array): void {
    this.baseline = fingerprint.slice();
    this.localActivityAnalyzed = this.localSamples >= LOCAL_ACTIVITY_SAMPLES;
  }

  private resetMotion(): void {
    this.region = new MotionRegion();
    this.localSamples = 0;
    this.localActivityAnalyzed = false;
  }

  reset(): void {
    this.resetMotion();
    this.baseline = null;
    this.previous = null;
    this.current = null;
  }

  lastHash(): string | null {
    return this.current ? createHash("sha256").update(this.current).digest("hex") : null;
  }

}

function buildFingerprint(bitmap: Buffer, width: number, height: number): Uint8Array {
  const fingerprint = new Uint8Array(GRID_WIDTH * GRID_HEIGHT * 3);
  if (width <= 0 || height <= 0 || bitmap.length < width * height * 4) return fingerprint;

  for (let cellY = 0; cellY < GRID_HEIGHT; cellY++) {
    for (let cellX = 0; cellX < GRID_WIDTH; cellX++) {
      let blue = 0;
      let green = 0;
      let red = 0;
      for (let sampleY = 0; sampleY < CELL_SAMPLE_COUNT; sampleY++) {
        for (let sampleX = 0; sampleX < CELL_SAMPLE_COUNT; sampleX++) {
          const x = Math.min(width - 1, Math.floor((cellX + (sampleX + 0.5) / CELL_SAMPLE_COUNT) * width / GRID_WIDTH));
          const y = Math.min(height - 1, Math.floor((cellY + (sampleY + 0.5) / CELL_SAMPLE_COUNT) * height / GRID_HEIGHT));
          const offset = (y * width + x) * 4;
          blue += bitmap[offset];
          green += bitmap[offset + 1];
          red += bitmap[offset + 2];
        }
      }
      const target = (cellY * GRID_WIDTH + cellX) * 3;
      const count = CELL_SAMPLE_COUNT * CELL_SAMPLE_COUNT;
      fingerprint[target] = Math.round(red / count);
      fingerprint[target + 1] = Math.round(green / count);
      fingerprint[target + 2] = Math.round(blue / count);
    }
  }

  return fingerprint;
}
