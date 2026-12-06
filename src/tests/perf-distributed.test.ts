// Copyright (c) 2024-2026 Testsmith.io
// SPDX-License-Identifier: MIT

// Distributed load testing: shard scaling, latency histograms, and merging
// shard details into one result. The key property is that the histogram path
// reproduces the single-process percentiles exactly (integer-ms resolution).

import { describe, it, expect } from 'vitest';
import { splitInt, shardLoad } from '../shared/perf-stages';
import { histFromSamples, histPercentile, mergeHist, histToLatency } from '../shared/perf-histogram';
import { mergeShardDetails, finalizeMergedResult } from '../shared/perf-merge';
import { runPerfTest, type PerfIterate, type PerfSchedule } from '../main/perf-runner';
import type { PerfShardDetail } from '../shared/types';

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

// Mirrors the engine's array percentile so we can assert the histogram agrees.
function arrayPercentile(values: number[], p: number): number {
  const s = [...values].sort((a, b) => a - b);
  if (s.length === 0) return 0;
  const idx = Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1));
  return s[idx];
}

describe('splitInt / shardLoad', () => {
  it('splits a total into whole shares that sum back exactly', () => {
    for (const [total, count] of [[10, 3], [100, 7], [5, 8], [500, 4]] as const) {
      const parts = Array.from({ length: count }, (_, i) => splitInt(total, i, count));
      expect(parts.reduce((a, b) => a + b, 0)).toBe(total);
      expect(Math.max(...parts) - Math.min(...parts)).toBeLessThanOrEqual(1); // as even as possible
    }
  });

  it('count <= 1 returns the whole total', () => {
    expect(splitInt(42, 0, 1)).toBe(42);
    expect(splitInt(42, 0, 0)).toBe(42);
  });

  it('shardLoad splits stage targets, maxVus, and maxIterations; shards sum to the plan', () => {
    const load = { executor: 'vus' as const, stages: [{ durationSec: 10, target: 10, ramp: false }], maxVus: 100, totalSec: 10, maxIterations: 500 };
    const n = 3;
    const shards = Array.from({ length: n }, (_, i) => shardLoad(load, i, n));
    expect(shards.reduce((a, s) => a + s.stages[0].target, 0)).toBe(10);
    expect(shards.reduce((a, s) => a + s.maxVus, 0)).toBe(100);
    expect(shards.reduce((a, s) => a + (s.maxIterations ?? 0), 0)).toBe(500);
    // Durations and ramps are untouched.
    expect(shards[0].stages[0].durationSec).toBe(10);
    expect(shards[0].totalSec).toBe(10);
  });
});

describe('latency histogram', () => {
  it('percentiles match the array method for the same samples', () => {
    const samples = [5, 10, 10, 20, 35, 35, 35, 40, 100, 7];
    const h = histFromSamples(samples);
    for (const p of [50, 90, 95, 99]) {
      expect(histPercentile(h, p)).toBe(arrayPercentile(samples, p));
    }
    const lat = histToLatency(h);
    expect(lat.min).toBe(5);
    expect(lat.max).toBe(100);
    expect(lat.mean).toBeCloseTo(samples.reduce((a, b) => a + b, 0) / samples.length, 6);
  });

  it('merging two histograms equals a histogram of the concatenation', () => {
    const a = [10, 20, 30, 40];
    const b = [15, 25, 35];
    const ha = histFromSamples(a);
    mergeHist(ha, histFromSamples(b));
    const combined = [...a, ...b];
    expect(ha.count).toBe(combined.length);
    expect(ha.sum).toBe(combined.reduce((x, y) => x + y, 0));
    for (const p of [50, 90, 95, 99]) {
      expect(histPercentile(ha, p)).toBe(arrayPercentile(combined, p));
    }
  });
});

describe('runPerfTest detail reproduces the single-node result', () => {
  it('finalize(detail) equals the engine result for the same run', async () => {
    // Deterministic, integer, varying latencies so percentiles are exercised.
    let i = 0;
    const cycle = [5, 10, 15, 20, 25];
    const iterate: PerfIterate = async () => {
      const ms = cycle[i++ % cycle.length];
      await sleep(1);
      return { ok: true, durationMs: ms, steps: [{ name: 'GET /x', ok: true, status: 200, ms, bytes: 100 }] };
    };
    const schedule: PerfSchedule = { executor: 'vus', stages: [{ durationSec: 1, target: 4, ramp: false }], maxVus: 0, totalSec: 1, mode: 'request', pattern: 'basic' };
    const { result, detail } = await runPerfTest(schedule, iterate);

    const finalized = finalizeMergedResult(detail, [], 1);
    expect(finalized.iterations).toBe(result.iterations);
    expect(finalized.iterationsFailed).toBe(result.iterationsFailed);
    expect(finalized.iterationLatency).toEqual(result.iterationLatency);
    expect(finalized.requestLatency).toEqual(result.requestLatency);
    expect(finalized.statusCounts).toEqual(result.statusCounts);
    expect(finalized.steps[0].latency).toEqual(result.steps[0].latency);
  });
});

describe('mergeShardDetails', () => {
  const hist = (xs: number[]) => histFromSamples(xs);
  const shard = (over: Partial<PerfShardDetail>): PerfShardDetail => ({
    mode: 'request', pattern: 'basic', executor: 'vus',
    iterations: 0, iterationsFailed: 0, durationMs: 0, bytes: 0, peakVus: 0, droppedArrivals: 0, stopped: false,
    statusCounts: {}, errors: {}, iterHist: hist([]), reqHist: hist([]), steps: [], series: [],
    ...over,
  });

  it('sums counters, merges histograms/steps/series, takes the longest wall-clock', () => {
    const a = shard({
      iterations: 10, iterationsFailed: 1, bytes: 1000, peakVus: 5, durationMs: 1000, droppedArrivals: 2,
      statusCounts: { '200': 9, '500': 1 }, errors: { Boom: 1 },
      iterHist: hist([10, 20, 30]), reqHist: hist([10, 20, 30]),
      steps: [{ name: 'GET /x', count: 10, failed: 1, statusCounts: { '200': 9, '500': 1 }, hist: hist([10, 20, 30]) }],
      series: [{ second: 0, count: 6, hist: hist([10, 20]) }, { second: 1, count: 4, hist: hist([30]) }],
    });
    const b = shard({
      iterations: 8, iterationsFailed: 0, bytes: 500, peakVus: 4, durationMs: 1200, droppedArrivals: 3,
      statusCounts: { '200': 8 }, errors: {},
      iterHist: hist([15, 25]), reqHist: hist([15, 25]),
      steps: [{ name: 'GET /x', count: 8, failed: 0, statusCounts: { '200': 8 }, hist: hist([15, 25]) }],
      series: [{ second: 0, count: 8, hist: hist([15, 25]) }],
    });

    const merged = mergeShardDetails([a, b]);
    expect(merged.iterations).toBe(18);
    expect(merged.iterationsFailed).toBe(1);
    expect(merged.bytes).toBe(1500);
    expect(merged.peakVus).toBe(9);              // concurrent capacity adds up across shards
    expect(merged.droppedArrivals).toBe(5);
    expect(merged.durationMs).toBe(1200);        // longest shard
    expect(merged.statusCounts).toEqual({ '200': 17, '500': 1 });
    expect(merged.errors).toEqual({ Boom: 1 });
    expect(merged.steps).toHaveLength(1);
    expect(merged.steps[0].count).toBe(18);
    expect(merged.iterHist.count).toBe(5);       // 3 + 2 samples
    expect(merged.series.find(s => s.second === 0)!.count).toBe(14);

    const result = finalizeMergedResult(merged, [{ metric: 'error_rate', op: 'lt', value: 10 }], 2);
    expect(result.shards).toBe(2);
    expect(result.iterations).toBe(18);
    // error_rate = 1/18 = 5.6% < 10 -> passes
    expect(result.passed).toBe(true);
    expect(result.thresholds[0].passed).toBe(true);
  });
});
