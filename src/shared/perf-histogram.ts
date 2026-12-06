// Copyright (c) 2024-2026 Testsmith.io
// SPDX-License-Identifier: MIT

// Integer-millisecond latency histograms. Distributed runs can't merge
// summarized percentiles (p95 of two shards is not the mean of their p95s), so
// each shard reports its latency as a histogram of rounded-ms buckets. Adding
// bucket counts merges exactly, and a percentile read from the merged histogram
// matches what the single-process engine computes to the same 1ms resolution.

import type { PerfHist, PerfLatency } from './types';

export function emptyHist(): PerfHist {
  return { buckets: {}, min: 0, max: 0, sum: 0, count: 0 };
}

/** Build a histogram from raw latency samples (ms). */
export function histFromSamples(values: number[]): PerfHist {
  const h = emptyHist();
  for (const v of values) addSample(h, v);
  return h;
}

export function addSample(h: PerfHist, ms: number): void {
  const v = Math.max(0, Math.round(ms));
  const key = String(v);
  h.buckets[key] = (h.buckets[key] ?? 0) + 1;
  if (h.count === 0) { h.min = v; h.max = v; }
  else { if (v < h.min) h.min = v; if (v > h.max) h.max = v; }
  h.sum += v;
  h.count += 1;
}

/** Merge `src` into `dst` in place (add bucket counts, widen min/max). */
export function mergeHist(dst: PerfHist, src: PerfHist): void {
  for (const [k, c] of Object.entries(src.buckets)) {
    dst.buckets[k] = (dst.buckets[k] ?? 0) + c;
  }
  if (src.count > 0) {
    if (dst.count === 0) { dst.min = src.min; dst.max = src.max; }
    else { if (src.min < dst.min) dst.min = src.min; if (src.max > dst.max) dst.max = src.max; }
    dst.sum += src.sum;
    dst.count += src.count;
  }
}

/** The p-th percentile (0..100) read from the histogram. Uses the same index
 *  rule as the engine's array percentile (ceil(p/100 * n) - 1, clamped), so a
 *  single-shard histogram and the direct computation agree. */
export function histPercentile(h: PerfHist, p: number): number {
  if (h.count === 0) return 0;
  const idx = Math.min(h.count - 1, Math.max(0, Math.ceil((p / 100) * h.count) - 1));
  const keys = Object.keys(h.buckets).map(Number).sort((a, b) => a - b);
  let cum = 0;
  for (const k of keys) {
    cum += h.buckets[String(k)];
    if (cum > idx) return k;
  }
  return h.max;
}

export function histToLatency(h: PerfHist): PerfLatency {
  return {
    min: h.count ? h.min : 0,
    max: h.count ? h.max : 0,
    mean: h.count ? h.sum / h.count : 0,
    p50: histPercentile(h, 50),
    p90: histPercentile(h, 90),
    p95: histPercentile(h, 95),
    p99: histPercentile(h, 99),
  };
}

/** Add two plain count maps (status codes, error messages). */
export function mergeCounts(dst: Record<string, number>, src: Record<string, number>): void {
  for (const [k, c] of Object.entries(src)) dst[k] = (dst[k] ?? 0) + c;
}
