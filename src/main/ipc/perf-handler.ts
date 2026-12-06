// Copyright (c) 2024-2026 Testsmith.io
// SPDX-License-Identifier: MIT

// IPC for load testing. Load generation runs in a utilityProcess (perf-worker) so a
// heavy run doesn't block the main event loop; orchestration lives in perf-run.ts (shared with the CLI).
//
// Distributed runs: when the plan enables distribution, this file is the
// coordinator. It splits the load into equal shards across N local worker
// processes plus each remote perf-agent, merges their live progress, and merges
// their shard details into one PerfResult (see shared/perf-merge.ts).

import { type IpcMain, type IpcMainInvokeEvent, dialog, utilityProcess, type UtilityProcess } from 'electron';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { IPC } from '../../shared/ipc-channels';
import { handleIpc } from './handle';
import { type PerfRunPayload } from '../perf-run';
import { runRemoteShard, checkAgent } from '../perf-remote';
import { buildEnvVars } from '../interpolation';
import { perfReportToHtml, type PerfReportMeta } from '../perf-report';
import { mergeShardDetails, finalizeMergedResult, mergeProgress, shardBreakdown } from '../../shared/perf-merge';
import type { PerfResult, PerfProgress, PerfShardDetail, PerfNode } from '../../shared/types';

// Live runs to signal on perf:stop: local worker processes and remote-agent
// request aborts. Covers both the single-worker and the distributed path.
const children = new Set<UtilityProcess>();
const remoteAborts = new Set<AbortController>();

function stopAll(): void {
  for (const c of children) { try { c.postMessage({ type: 'stop' }); } catch { /* gone */ } }
  for (const a of remoteAborts) { try { a.abort(); } catch { /* gone */ } }
}

type WorkerMsg = { type: string; p?: unknown; result?: PerfResult; detail?: PerfShardDetail; message?: string };

/** Fork a worker for one payload. Resolves with whichever of result/detail the
 *  worker returns (a payload carrying `shard` returns a detail). */
function forkWorker(payload: PerfRunPayload, onProgress: (p: unknown) => void): Promise<WorkerMsg> {
  return new Promise<WorkerMsg>((resolve, reject) => {
    // Bundled alongside this file at out/main/perf-worker.js.
    const proc = utilityProcess.fork(join(__dirname, 'perf-worker.js'));
    children.add(proc);
    let settled = false;
    const done = () => { settled = true; children.delete(proc); try { proc.kill(); } catch { /* ignore */ } };

    proc.on('message', (msg: WorkerMsg) => {
      if (msg.type === 'progress') { onProgress(msg.p); return; }
      if (msg.type === 'result' || msg.type === 'detail') { done(); resolve(msg); return; }
      if (msg.type === 'error') { done(); reject(new Error(msg.message || 'Load test failed')); return; }
    });
    proc.on('exit', () => { if (!settled) { children.delete(proc); reject(new Error('Load test worker exited unexpectedly')); } });

    proc.postMessage({ type: 'run', payload });
  });
}

/** Run one shard on a remote perf-agent, registering an abort controller so
 *  perf:stop tears the connection down (which the agent treats as a stop). */
function runRemoteShardTracked(node: PerfNode, payload: PerfRunPayload, onProgress: (p: PerfProgress) => void): Promise<PerfShardDetail> {
  const ctrl = new AbortController();
  remoteAborts.add(ctrl);
  return runRemoteShard(node, payload, onProgress, ctrl.signal).finally(() => remoteAborts.delete(ctrl));
}

/** The single-worker path (no distribution): run the whole plan in one worker. */
async function runSingle(payload: PerfRunPayload, onProgress: (p: unknown) => void): Promise<PerfResult> {
  const msg = await forkWorker(payload, onProgress);
  if (!msg.result) throw new Error('Worker returned no result');
  return msg.result;
}

/** Coordinate a distributed run: shard the load across local workers and remote
 *  agents, merge live progress, and merge the shard details into one result. */
async function runDistributed(
  payload: PerfRunPayload,
  localWorkers: number,
  nodes: PerfNode[],
  onProgress: (p: PerfProgress) => void,
): Promise<PerfResult> {
  type Shard = { kind: 'local' } | { kind: 'remote'; node: PerfNode };
  const shards: Shard[] = [
    ...Array.from({ length: localWorkers }, () => ({ kind: 'local' }) as Shard),
    ...nodes.map(node => ({ kind: 'remote', node }) as Shard),
  ];
  const count = shards.length;
  let localN = 0;
  const labels = shards.map(s => s.kind === 'local' ? `local #${++localN}` : s.node.url);
  const latest: (PerfProgress | undefined)[] = new Array(count).fill(undefined);
  const emitMerged = () => onProgress(mergeProgress(latest));

  const details = await Promise.all(shards.map((shard, index) => {
    const shardPayload: PerfRunPayload = { ...payload, shard: { index, count } };
    const onShard = (p: unknown) => { latest[index] = p as PerfProgress; emitMerged(); };
    return shard.kind === 'local'
      ? forkWorker(shardPayload, onShard).then(m => {
          if (!m.detail) throw new Error('Local shard returned no detail');
          return m.detail;
        })
      : runRemoteShardTracked(shard.node, shardPayload, onShard);
  }));

  const merged = mergeShardDetails(details);
  const result = finalizeMergedResult(merged, payload.plan.thresholds ?? [], count);
  return { ...result, shardBreakdown: shardBreakdown(details, labels) };
}

export function registerPerfHandlers(ipc: IpcMain): void {
  handleIpc(ipc, IPC.perf.run, async (event: IpcMainInvokeEvent, payload: PerfRunPayload): Promise<PerfResult> => {
    // Resolve env vars here (workers and remote agents can't reach the OS
    // keychain) so every shard gets fully-resolved, decrypted values.
    if (!payload.resolvedEnvVars) {
      payload.resolvedEnvVars = await buildEnvVars(payload.environment ?? null);
    }
    const emit = (p: unknown) => { if (!event.sender.isDestroyed()) event.sender.send(IPC.perf.progress, p); };

    const dist = payload.plan.distribution;
    const localWorkers = dist?.enabled ? Math.max(0, Math.floor(dist.localWorkers ?? 0)) : 0;
    const nodes = dist?.enabled ? (dist.remoteNodes ?? []).filter(n => n.url?.trim()) : [];
    const totalShards = localWorkers + nodes.length;

    // Distribute only when there is more than one shard; otherwise fall through
    // to the plain single-worker path (byte-identical to the non-distributed run).
    if (totalShards > 1) {
      return runDistributed(payload, localWorkers, nodes, emit as (p: PerfProgress) => void);
    }
    // A single remote node (offload to one agent) still runs remotely.
    if (totalShards === 1 && nodes.length === 1) {
      const detail = await runRemoteShardTracked(nodes[0], { ...payload, shard: { index: 0, count: 1 } }, emit as (p: PerfProgress) => void);
      const result = finalizeMergedResult(detail, payload.plan.thresholds ?? [], 1);
      return { ...result, shardBreakdown: shardBreakdown([detail], [nodes[0].url]) };
    }
    return runSingle(payload, emit);
  });

  handleIpc(ipc, IPC.perf.checkAgents, async (_e, nodes: PerfNode[]) => Promise.all((nodes ?? []).map(n => checkAgent(n))));

  handleIpc(ipc, IPC.perf.stop, async () => { stopAll(); });

  handleIpc(ipc, IPC.perf.exportHtml, async (_e, result: PerfResult, meta: PerfReportMeta = {}): Promise<boolean> => {
    const { canceled, filePath } = await dialog.showSaveDialog({
      title: 'Save performance report',
      defaultPath: `perf-report-${(meta.planName ?? 'run').replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.html`,
      filters: [{ name: 'HTML', extensions: ['html'] }],
    });
    if (canceled || !filePath) return false;
    await writeFile(filePath, perfReportToHtml(result, { generatedAt: new Date().toISOString(), ...meta }), 'utf8');
    return true;
  });
}
