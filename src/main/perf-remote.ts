// Copyright (c) 2024-2026 Testsmith.io
// SPDX-License-Identifier: MIT

// Client for a remote perf-agent. POSTs a shard payload and reads the NDJSON
// stream it returns (progress lines, then one detail or error). Shared by the
// desktop coordinator (perf-handler) and the CLI.

import { fetch } from 'undici';
import type { PerfRunPayload } from './perf-run';
import type { PerfShardDetail, PerfNode, PerfProgress, PerfAgentHealth } from '../shared/types';

/** Ping an agent's unauthenticated /health endpoint with a short timeout, for a
 *  pre-run reachability check. */
export async function checkAgent(node: PerfNode, timeoutMs = 4000): Promise<PerfAgentHealth> {
  const base = node.url.replace(/\/+$/, '');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(`${base}/health`, { signal: ctrl.signal });
    if (!resp.ok) return { url: base, ok: false, error: `HTTP ${resp.status}` };
    const data = await resp.json().catch(() => ({})) as { busy?: boolean };
    return { url: base, ok: true, busy: Boolean(data.busy) };
  } catch (e) {
    return { url: base, ok: false, error: e instanceof Error ? e.message : String(e) };
  } finally {
    clearTimeout(timer);
  }
}

export async function runRemoteShard(
  node: PerfNode,
  payload: PerfRunPayload,
  onProgress: (p: PerfProgress) => void,
  signal?: AbortSignal,
): Promise<PerfShardDetail> {
  const base = node.url.replace(/\/+$/, '');
  const resp = await fetch(`${base}/perf/run`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(node.token ? { authorization: `Bearer ${node.token}` } : {}) },
    body: JSON.stringify(payload),
    signal,
  });
  if (!resp.ok || !resp.body) throw new Error(`Agent ${base} responded ${resp.status}`);

  const reader = (resp.body as unknown as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let detail: PerfShardDetail | null = null;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line) as { type: string; p?: PerfProgress; detail?: PerfShardDetail; message?: string };
      if (msg.type === 'progress' && msg.p) onProgress(msg.p);
      else if (msg.type === 'detail' && msg.detail) detail = msg.detail;
      else if (msg.type === 'error') throw new Error(msg.message || `Agent ${base} failed`);
    }
  }
  if (!detail) throw new Error(`Agent ${base} closed without a result`);
  return detail;
}
