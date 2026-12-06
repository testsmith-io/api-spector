// Copyright (c) 2024-2026 Testsmith.io
// SPDX-License-Identifier: MIT

// Shared types for the Performance (load) testing feature. A plan targets a
// request or Flow; its load profile is one of five patterns (basic / stepping /
// arrivals / custom / count), each deriving a schedule of stages (see shared/perf-stages.ts).

export type PerfPattern = 'basic' | 'stepping' | 'arrivals' | 'custom' | 'count';

/** vus = closed model (hold N concurrent users). arrival = open model (start N
 *  iterations per second, spawning users as needed up to a cap). */
export type PerfExecutor = 'vus' | 'arrival';

export interface PerfStage {
  durationSec: number
  /** VUs (vus executor) or iterations/sec (arrival executor) at the end of the stage. */
  target: number
  /** Ramp linearly from the previous stage's target; otherwise hold at `target`. */
  ramp: boolean
}

export interface PerfBasic { vus: number; rampUpSec: number; durationSec: number; rampDownSec: number }
export interface PerfStepping { startUsers: number; stepUsers: number; stepDurationSec: number; maxUsers: number; rampStepSec: number; holdFinalSec: number }
export interface PerfArrivals { rate: number; durationSec: number; maxVus: number }
export interface PerfCustom { stages: PerfStage[] }
/** Fixed-count (shared-iterations) model: run exactly `requests` iterations
 *  across `vus` users, ramping 0->vus over `rampUpSec`, then holding. The run
 *  ends at the count or when `maxDurationSec` elapses (a deadline), whichever
 *  comes first. */
export interface PerfCount { requests: number; vus: number; rampUpSec: number; maxDurationSec: number }

export type PerfTarget =
  | { kind: 'request'; requestId: string }
  /** A collection or folder run in order, variables carrying between requests
   *  (log in, then act). folderId omitted = the whole collection. */
  | { kind: 'sequence'; collectionId: string; folderId?: string }
  | { kind: 'flow'; flowId: string }

/** A pass/fail gate checked against the aggregate result. */
export type PerfThresholdMetric = 'iteration_p95' | 'iteration_p99' | 'req_p95' | 'error_rate' | 'throughput';
export type PerfThresholdOp = 'lt' | 'lte' | 'gt' | 'gte';
export interface PerfThreshold {
  metric: PerfThresholdMetric
  op: PerfThresholdOp
  /** ms for latency metrics, percent for error_rate, iter/s for throughput. */
  value: number
}
export interface PerfThresholdResult extends PerfThreshold {
  actual: number
  passed: boolean
}

/** Pause each virtual user takes between iterations. Random in [minSec, maxSec];
 *  0/0 disables it. */
export interface PerfThinkTime { minSec: number; maxSec: number }

/** A remote load-generation agent (api-spector perf-agent) the coordinator can
 *  hand a shard to. `token` is a bearer secret; `weight` reserved for uneven
 *  splits (currently every shard is equal). */
export interface PerfNode { url: string; token?: string; weight?: number }

/** Result of pinging a remote agent's /health before a run. */
export interface PerfAgentHealth { url: string; ok: boolean; busy?: boolean; error?: string }

/** Optional distributed execution. When `enabled`, the load is split into equal
 *  shards across `localWorkers` worker processes on this machine plus each remote
 *  agent in `remoteNodes`, then the shard results are merged into one. Absent or
 *  disabled = a single worker (the default, unchanged). */
export interface PerfDistribution {
  enabled: boolean
  /** Worker processes on this machine (0 or 1 = no local sharding). */
  localWorkers: number
  remoteNodes: PerfNode[]
}

/** A saved performance test plan. Stored inline in the workspace (.spector), so
 *  plans travel with the project and are git-diffable, like design contracts. */
export interface PerfPlan {
  id: string
  name: string
  target: PerfTarget
  pattern: PerfPattern
  basic: PerfBasic
  stepping: PerfStepping
  arrivals: PerfArrivals
  custom: PerfCustom
  count: PerfCount
  /** Per-request timeout in seconds; 0 = none. Applies to request targets. */
  timeoutSec: number
  /** Optional pass/fail gates checked against the result. */
  thresholds: PerfThreshold[]
  /** Pause each user takes between iterations. */
  thinkTime: PerfThinkTime
  /** Optional distributed execution across local workers and/or remote agents. */
  distribution?: PerfDistribution
}

export interface PerfLatency {
  min: number; max: number; mean: number
  p50: number; p90: number; p95: number; p99: number
}

/** Aggregate for one step of the iteration (the single request, or each request
 *  block in a Flow, in order). */
export interface PerfStepStat {
  name: string
  count: number
  failed: number
  latency: PerfLatency
  statusCounts: Record<string, number>
}

/** Live progress streamed while a run is in flight. */
export interface PerfProgress {
  running: boolean
  elapsedMs: number
  iterations: number
  iterationsFailed: number
  /** Users currently active. */
  activeVus: number
  /** The scheduled target right now (VUs or iterations/sec). */
  targetNow: number
  /** Completed iterations per second over the whole run so far. */
  iterationsPerSec: number
  /** Rolling p95 iteration latency (ms). */
  p95: number
}

export interface PerfResult {
  mode: 'request' | 'sequence' | 'flow'
  pattern: PerfPattern
  executor: PerfExecutor
  /** Completed iterations (one target run = one iteration). */
  iterations: number
  iterationsFailed: number
  durationMs: number
  iterationsPerSec: number
  /** Individual HTTP requests per second (for a Flow, several per iteration). */
  requestsPerSec: number
  /** Whole-iteration latency. */
  iterationLatency: PerfLatency
  /** Latency across all individual requests. */
  requestLatency: PerfLatency
  bytes: number
  bytesPerSec: number
  statusCounts: Record<string, number>
  errors: Record<string, number>
  /** Per-step breakdown (one entry for a request target; one per request block for a Flow). */
  steps: PerfStepStat[]
  /** Per-second time series: completed iterations/sec and iteration p95. */
  series: { second: number; rps: number; p95: number }[]
  /** Highest number of users active at once. */
  peakVus: number
  /** Arrivals that could not start because the VU cap was reached (open model). */
  droppedArrivals: number
  stopped: boolean
  /** Evaluated thresholds (empty if none were set). */
  thresholds: PerfThresholdResult[]
  /** Overall pass: every threshold met (true when none were set). */
  passed: boolean
  /** How many shards produced this result (1 = not distributed). */
  shards?: number
  /** Per-shard contribution of a distributed run (one entry per local worker and
   *  remote agent). Absent for a single-node run. */
  shardBreakdown?: PerfShardSummary[]
}

/** One shard's share of a distributed run, for the report and results view. */
export interface PerfShardSummary {
  /** e.g. "local #1" or the agent URL. */
  label: string
  iterations: number
  iterationsFailed: number
  /** This shard's own throughput and iteration latency, so a distributed run can
   *  show what each worker handled. */
  iterationsPerSec: number
  p95: number
  meanMs: number
}

/** A latency distribution as integer-millisecond buckets, so several shards'
 *  latencies merge exactly (add bucket counts) and percentiles stay accurate to
 *  1ms. `buckets` maps a rounded-ms value (as a string key) to its count. */
export interface PerfHist {
  buckets: Record<string, number>
  min: number
  max: number
  sum: number
  count: number
}

export interface PerfStepDetail {
  name: string
  count: number
  failed: number
  statusCounts: Record<string, number>
  hist: PerfHist
}

export interface PerfSeriesDetail {
  second: number
  count: number
  hist: PerfHist
}

/** One shard's mergeable contribution. The coordinator sums the counters, merges
 *  the histograms, and finalizes a single PerfResult. Carries raw distributions
 *  (histograms) rather than summarized percentiles, which cannot be re-merged. */
export interface PerfShardDetail {
  mode: 'request' | 'sequence' | 'flow'
  pattern: PerfPattern
  executor: PerfExecutor
  iterations: number
  iterationsFailed: number
  /** Shard wall-clock; the merge takes the longest shard. */
  durationMs: number
  bytes: number
  peakVus: number
  droppedArrivals: number
  stopped: boolean
  statusCounts: Record<string, number>
  errors: Record<string, number>
  iterHist: PerfHist
  reqHist: PerfHist
  steps: PerfStepDetail[]
  series: PerfSeriesDetail[]
}
