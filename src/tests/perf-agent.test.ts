// Copyright (c) 2024-2026 Testsmith.io
// SPDX-License-Identifier: MIT

// The remote distributed path end to end: a perf-agent server runs one shard
// against a throwaway upstream, and the remote client drives it and gets a
// mergeable detail back. Plus the report's distribution section and the
// shard-breakdown helper.

import { describe, it, expect, afterEach } from 'vitest';
import { createServer, type Server } from 'node:http';
import { startPerfAgent, type PerfAgentHandle } from '../main/perf-agent-server';
import { runRemoteShard, checkAgent } from '../main/perf-remote';
import { shardBreakdown } from '../shared/perf-merge';
import { histFromSamples } from '../shared/perf-histogram';
import { perfReportToHtml } from '../main/perf-report';
import type { PerfRunPayload } from '../main/perf-run';
import type { ApiRequest, PerfPlan, PerfResult, PerfShardDetail } from '../shared/types';
type PerfRunPayloadLike = PerfRunPayload;

let portCounter = 19500;
const nextPort = () => portCounter++;

function basicPlan(): PerfPlan {
  return {
    id: 'p', name: 'p', target: { kind: 'request', requestId: 'r1' }, pattern: 'basic',
    basic: { vus: 2, rampUpSec: 0, durationSec: 1, rampDownSec: 0 },
    stepping: { startUsers: 5, stepUsers: 5, stepDurationSec: 10, maxUsers: 20, rampStepSec: 0, holdFinalSec: 0 },
    arrivals: { rate: 20, durationSec: 60, maxVus: 200 },
    custom: { stages: [] },
    count: { requests: 500, vus: 10, rampUpSec: 0, maxDurationSec: 60 },
    timeoutSec: 0, thresholds: [], thinkTime: { minSec: 0, maxSec: 0 },
  };
}

const upstreams: Server[] = [];
const agents: PerfAgentHandle[] = [];

afterEach(async () => {
  await Promise.all(agents.map(a => a.close()));
  await Promise.all(upstreams.map(s => new Promise<void>(r => s.close(() => r()))));
  agents.length = 0; upstreams.length = 0;
});

async function startUpstream(): Promise<string> {
  const port = nextPort();
  const server = createServer((_req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}'); });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  upstreams.push(server);
  return `http://127.0.0.1:${port}`;
}

describe('perf agent (remote shard round-trip)', () => {
  it('refuses to start without a token', async () => {
    await expect(startPerfAgent({ port: nextPort(), token: '' })).rejects.toThrow(/token/i);
  });

  it('health check reports reachable, and a bad token is rejected', async () => {
    const port = nextPort();
    const agent = await startPerfAgent({ port, host: '127.0.0.1', token: 'secret' });
    agents.push(agent);

    const ok = await checkAgent({ url: `http://127.0.0.1:${port}` });
    expect(ok.ok).toBe(true);

    const bad = await checkAgent({ url: `http://127.0.0.1:${nextPort()}` }); // nothing listening
    expect(bad.ok).toBe(false);

    const resp = await fetch(`http://127.0.0.1:${port}/perf/run`, {
      method: 'POST', headers: { authorization: 'Bearer wrong' }, body: '{}',
    });
    expect(resp.status).toBe(401);
  });

  it('runs a shard against an upstream and streams back a detail', async () => {
    const upstream = await startUpstream();
    const port = nextPort();
    const agent = await startPerfAgent({ port, host: '127.0.0.1', token: 'secret' });
    agents.push(agent);

    const req = { id: 'r1', name: 'ping', protocol: 'http', method: 'GET', url: upstream, params: [], headers: [], body: { mode: 'none' }, auth: { type: 'none' } } as unknown as ApiRequest;
    const payload: PerfRunPayloadLike = { plan: basicPlan(), request: req, resolvedEnvVars: {}, vars: {}, shard: { index: 0, count: 1 } };

    let sawProgress = false;
    const detail = await runRemoteShard({ url: `http://127.0.0.1:${port}`, token: 'secret' }, payload as never, () => { sawProgress = true; });

    expect(detail.iterations).toBeGreaterThan(0);
    expect(detail.statusCounts['200']).toBeGreaterThan(0);
    expect(detail.reqHist.count).toBe(detail.iterations);
    expect(sawProgress).toBe(true);
  });
});

describe('shardBreakdown + report distribution section', () => {
  const mkDetail = (iterations: number, failed: number): PerfShardDetail => ({
    mode: 'request', pattern: 'basic', executor: 'vus', iterations, iterationsFailed: failed,
    durationMs: 1000, bytes: 0, peakVus: 1, droppedArrivals: 0, stopped: false,
    statusCounts: {}, errors: {}, iterHist: histFromSamples([]), reqHist: histFromSamples([]), steps: [], series: [],
  });

  it('labels each shard with its iteration count, throughput and latency', () => {
    const bd = shardBreakdown([mkDetail(10, 1), mkDetail(8, 0)], ['local #1', 'http://host:8787']);
    expect(bd.map(s => ({ label: s.label, iterations: s.iterations, iterationsFailed: s.iterationsFailed }))).toEqual([
      { label: 'local #1', iterations: 10, iterationsFailed: 1 },
      { label: 'http://host:8787', iterations: 8, iterationsFailed: 0 },
    ]);
    // durationMs is 1000 in mkDetail, so iter/s equals the iteration count.
    expect(bd[0].iterationsPerSec).toBeCloseTo(10, 5);
    expect(typeof bd[0].p95).toBe('number');
  });

  it('report shows a Distribution section for a multi-shard result', () => {
    const result = {
      mode: 'request', pattern: 'basic', executor: 'vus', iterations: 18, iterationsFailed: 1,
      durationMs: 1000, iterationsPerSec: 18, requestsPerSec: 18,
      iterationLatency: { min: 0, max: 0, mean: 0, p50: 0, p90: 0, p95: 0, p99: 0 },
      requestLatency: { min: 0, max: 0, mean: 0, p50: 0, p90: 0, p95: 0, p99: 0 },
      bytes: 0, bytesPerSec: 0, statusCounts: {}, errors: {}, steps: [], series: [],
      peakVus: 2, droppedArrivals: 0, stopped: false, thresholds: [], passed: true,
      shards: 2, shardBreakdown: [
        { label: 'local #1', iterations: 10, iterationsFailed: 1, iterationsPerSec: 10, p95: 20, meanMs: 15 },
        { label: 'http://host:8787', iterations: 8, iterationsFailed: 0, iterationsPerSec: 8, p95: 18, meanMs: 12 },
      ],
    } as PerfResult;
    const html = perfReportToHtml(result, { planName: 'p' });
    expect(html).toContain('Distribution');
    expect(html).toContain('across 2 shards');
    expect(html).toContain('http://host:8787');
  });

  it('report omits the Distribution section for a single-node result', () => {
    const result = perfReportToHtml({ shards: 1, mode: 'request', pattern: 'basic', executor: 'vus', iterations: 5, iterationsFailed: 0, durationMs: 1000, iterationsPerSec: 5, requestsPerSec: 5, iterationLatency: { min: 0, max: 0, mean: 0, p50: 0, p90: 0, p95: 0, p99: 0 }, requestLatency: { min: 0, max: 0, mean: 0, p50: 0, p90: 0, p95: 0, p99: 0 }, bytes: 0, bytesPerSec: 0, statusCounts: {}, errors: {}, steps: [], series: [], peakVus: 1, droppedArrivals: 0, stopped: false, thresholds: [], passed: true } as PerfResult, {});
    expect(result).not.toContain('<h2>Distribution</h2>');
  });
});
