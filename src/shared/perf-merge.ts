// Copyright (c) 2024-2026 Testsmith.io
// SPDX-License-Identifier: MIT

// Merge the per-shard contributions of a distributed run into one PerfResult,
// and merge live per-shard progress into one PerfProgress. Shards run
// concurrently, so wall-clock is the longest shard and the rates are summed.

import type {
  PerfHist, PerfProgress, PerfResult, PerfShardDetail, PerfStepDetail,
  PerfSeriesDetail, PerfShardSummary, PerfThreshold,
} from './types';
import { emptyHist, mergeHist, mergeCounts, histToLatency, histPercentile } from './perf-histogram';
import { evaluateThresholds } from './perf-stages';

function cloneHist(h: PerfHist): PerfHist {
  const c = emptyHist();
  mergeHist(c, h);
  return c;
}

/** Combine shard details into one. Counters add, histograms merge, steps merge
 *  by name (first-seen order preserved), series merge by second, and wall-clock
 *  is the longest shard (they ran in parallel). */
export function mergeShardDetails(details: PerfShardDetail[]): PerfShardDetail {
  if (details.length === 0) throw new Error('No shard results to merge');
  const first = details[0];
  const merged: PerfShardDetail = {
    mode: first.mode,
    pattern: first.pattern,
    executor: first.executor,
    iterations: 0,
    iterationsFailed: 0,
    durationMs: 0,
    bytes: 0,
    peakVus: 0,
    droppedArrivals: 0,
    stopped: false,
    statusCounts: {},
    errors: {},
    iterHist: emptyHist(),
    reqHist: emptyHist(),
    steps: [],
    series: [],
  };

  const stepByName = new Map<string, PerfStepDetail>();
  const seriesBySecond = new Map<number, PerfSeriesDetail>();

  for (const d of details) {
    merged.iterations += d.iterations;
    merged.iterationsFailed += d.iterationsFailed;
    merged.bytes += d.bytes;
    merged.peakVus += d.peakVus;
    merged.droppedArrivals += d.droppedArrivals;
    merged.durationMs = Math.max(merged.durationMs, d.durationMs);
    merged.stopped = merged.stopped || d.stopped;
    mergeCounts(merged.statusCounts, d.statusCounts);
    mergeCounts(merged.errors, d.errors);
    mergeHist(merged.iterHist, d.iterHist);
    mergeHist(merged.reqHist, d.reqHist);

    for (const s of d.steps) {
      let e = stepByName.get(s.name);
      if (!e) {
        e = { name: s.name, count: 0, failed: 0, statusCounts: {}, hist: emptyHist() };
        stepByName.set(s.name, e);
        merged.steps.push(e);
      }
      e.count += s.count;
      e.failed += s.failed;
      mergeCounts(e.statusCounts, s.statusCounts);
      mergeHist(e.hist, s.hist);
    }

    for (const p of d.series) {
      let e = seriesBySecond.get(p.second);
      if (!e) { e = { second: p.second, count: 0, hist: emptyHist() }; seriesBySecond.set(p.second, e); }
      e.count += p.count;
      mergeHist(e.hist, cloneHist(p.hist));
    }
  }

  merged.series = [...seriesBySecond.values()].sort((a, b) => a.second - b.second);
  return merged;
}

/** Turn a (merged or single) shard detail into the final PerfResult, evaluating
 *  thresholds against the combined numbers. */
export function finalizeMergedResult(
  d: PerfShardDetail,
  thresholds: PerfThreshold[],
  shards: number,
): PerfResult {
  const durationMs = d.durationMs;
  const totalRequests = d.reqHist.count;
  const base: PerfResult = {
    mode: d.mode,
    pattern: d.pattern,
    executor: d.executor,
    iterations: d.iterations,
    iterationsFailed: d.iterationsFailed,
    durationMs,
    iterationsPerSec: durationMs > 0 ? (d.iterations / durationMs) * 1000 : 0,
    requestsPerSec: durationMs > 0 ? (totalRequests / durationMs) * 1000 : 0,
    iterationLatency: histToLatency(d.iterHist),
    requestLatency: histToLatency(d.reqHist),
    bytes: d.bytes,
    bytesPerSec: durationMs > 0 ? (d.bytes / durationMs) * 1000 : 0,
    statusCounts: d.statusCounts,
    errors: d.errors,
    steps: d.steps.map(s => ({
      name: s.name, count: s.count, failed: s.failed,
      latency: histToLatency(s.hist), statusCounts: s.statusCounts,
    })),
    series: d.series.map(p => ({ second: p.second, rps: p.count, p95: histPercentile(p.hist, 95) })),
    peakVus: d.peakVus,
    droppedArrivals: d.droppedArrivals,
    stopped: d.stopped,
    thresholds: [],
    passed: true,
    shards,
  };
  const evaluated = evaluateThresholds(base, thresholds ?? []);
  return { ...base, thresholds: evaluated, passed: evaluated.length ? evaluated.every(t => t.passed) : true };
}

/** Each shard's labelled contribution (iterations, throughput, latency), for the
 *  report and the per-worker results table. */
export function shardBreakdown(details: PerfShardDetail[], labels: string[]): PerfShardSummary[] {
  return details.map((d, i) => ({
    label: labels[i] ?? `shard ${i + 1}`,
    iterations: d.iterations,
    iterationsFailed: d.iterationsFailed,
    iterationsPerSec: d.durationMs > 0 ? (d.iterations / d.durationMs) * 1000 : 0,
    p95: histPercentile(d.iterHist, 95),
    meanMs: d.iterHist.count > 0 ? d.iterHist.sum / d.iterHist.count : 0,
  }));
}

const num = (v: number | undefined): number => (Number.isFinite(v) ? (v as number) : 0);

/** Merge the latest progress snapshot from each shard into one. Rates and counts
 *  sum; elapsed is the longest; p95 is the worst shard (a live gauge only, the
 *  finished result carries the exact merged percentile). Missing shards count
 *  as zero until they first report. */
export function mergeProgress(snaps: (PerfProgress | undefined)[]): PerfProgress {
  const present = snaps.filter((s): s is PerfProgress => !!s);
  return {
    running: present.some(s => s.running),
    elapsedMs: present.reduce((m, s) => Math.max(m, num(s.elapsedMs)), 0),
    iterations: present.reduce((a, s) => a + num(s.iterations), 0),
    iterationsFailed: present.reduce((a, s) => a + num(s.iterationsFailed), 0),
    activeVus: present.reduce((a, s) => a + num(s.activeVus), 0),
    targetNow: present.reduce((a, s) => a + num(s.targetNow), 0),
    iterationsPerSec: present.reduce((a, s) => a + num(s.iterationsPerSec), 0),
    p95: present.reduce((m, s) => Math.max(m, num(s.p95)), 0),
  };
}
