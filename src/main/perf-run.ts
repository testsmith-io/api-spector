// Copyright (c) 2024-2026 Testsmith.io
// SPDX-License-Identifier: MIT

// Shared perf-run orchestration: resolve a plan's target (request, sequence, or
// flow) into a per-iteration iterate(), derive the load schedule, run it, and
// evaluate thresholds. Used by both the desktop IPC handler and the `perf` CLI.

import type { ApiRequest, Collection, Environment, Flow, Folder, PerfPlan, PerfProgress, PerfResult, PerfShardDetail, SecretsSettings } from '../shared/types';
import { runPerfTest, type PerfIterate, type PerfRunOutput, type PerfSchedule, type PerfStepSample } from './perf-runner';
import { deriveLoad, evaluateThresholds, shardLoad } from '../shared/perf-stages';
import { performHttpExchange, buildDispatcher, applyRequestDefaults, executeRunnerRequest, type ProxyConfig, type TlsConfig } from './request-exec';
import { interpolate, buildUrl, mergeVars, buildDynamicVars, buildEnvVars } from './interpolation';
import { createGrpcInvoker, type GrpcInvoker } from './grpc-invoke';
import { runFlow, type FlowEngineDeps } from '../shared/flow-engine';
import { normalizeFlow } from '../shared/flow-blocks';
import { resolveInheritedAuthAndHeaders, authIsConfigured, buildRunPlan, resolveInheritedScripts } from '../shared/request-collection';
import { collectFolderVars } from '../shared/folder-tree';
import { runScript, evaluateExpression } from './script-runner';
import { getGlobals } from './globals-store';

export interface PerfRunPayload {
  plan: PerfPlan
  // request target
  request?: ApiRequest
  vars?: Record<string, string>
  // sequence target (collection / folder run in order)
  collection?: Collection
  // flow target
  flow?: Flow
  flows?: Flow[]
  collections?: Collection[]
  environment?: Environment | null
  globals?: Record<string, string>
  proxy?: ProxyConfig
  tls?: TlsConfig
  /** Env vars already resolved in the main process, so a worker never touches
   *  the OS keychain. When set, buildEnvVars is skipped. */
  resolvedEnvVars?: Record<string, string>
  /** External secret-manager config, so a worker can resolve inline {{vault:…}}
   *  references without the main process. */
  secretsConfig?: SecretsSettings
  /** Distributed execution: run only this shard's slice of the load. The derived
   *  schedule's targets/caps are split `index`/`count`; the coordinator merges
   *  the shard results. Absent = the whole load (single node). */
  shard?: { index: number; count: number }
}

/** Folder ids from the collection root down to the folder owning `reqId` (root
 *  first), so a beforeAll hook on any of those scopes can be recognised as one
 *  that precedes `reqId`. Empty when the request is not found. */
function folderIdPathTo(root: Folder, reqId: string): string[] {
  const walk = (folder: Folder): string[] | null => {
    if ((folder.requestIds ?? []).includes(reqId)) return [folder.id];
    for (const sub of folder.folders ?? []) {
      const inner = walk(sub);
      if (inner) return [folder.id, ...inner];
    }
    return null;
  };
  return walk(root) ?? [];
}

async function buildFlowDeps(payload: PerfRunPayload): Promise<{ deps: FlowEngineDeps; flow: Flow; envVars: Record<string, string>; globals: Record<string, string> }> {
  const envVars = payload.resolvedEnvVars ?? await buildEnvVars(payload.environment ?? null);
  const globals = { ...payload.globals, ...getGlobals() };
  const dispatcher = await buildDispatcher(payload.proxy, payload.tls);
  const flow = normalizeFlow(payload.flow!);
  const flows = (payload.flows ?? []).map(normalizeFlow);
  const colById = new Map<string, Collection>((payload.collections ?? []).map(c => [c.id, c]));

  const deps: FlowEngineDeps = {
    runRequest: async (ref, input) => {
      const col = colById.get(ref.collectionId);
      const original = col?.requests[ref.requestId];
      if (!col || !original) return null;
      const req = JSON.parse(JSON.stringify(original)) as ApiRequest;
      const inherited = resolveInheritedAuthAndHeaders(original.id, col);
      if (!authIsConfigured(req.auth) && inherited.auth && inherited.auth.type !== 'none') req.auth = inherited.auth;
      const inheritedHeaders = inherited.headers.filter(h => h.enabled && h.key);
      if (inheritedHeaders.length) req.headers = [...inheritedHeaders, ...(req.headers ?? [])];
      const { result, updatedEnvVars, updatedCollectionVars, updatedGlobals, updatedLocalVars } = await executeRunnerRequest({
        req,
        collectionVars: { ...(col.collectionVariables ?? {}), ...input.collectionVars },
        envVars: input.envVars, globals: input.globals, localVars: input.localVars,
        dispatcher, piiMaskPatterns: [], proxy: payload.proxy, tls: payload.tls,
      });
      const rr = result.receivedResponse;
      const response = rr ? { status: rr.status, statusText: rr.statusText, headers: rr.headers, body: rr.body, bodySize: rr.body?.length ?? 0, durationMs: result.durationMs ?? 0 } : null;
      return {
        envVars: updatedEnvVars, collectionVars: updatedCollectionVars, globals: updatedGlobals, localVars: updatedLocalVars,
        response, status: result.status, httpStatus: result.httpStatus, durationMs: result.durationMs,
        error: result.error, testResults: result.testResults, name: result.name, method: result.method, resolvedUrl: result.resolvedUrl,
      };
    },
    runScript: async (code, input) => {
      const out = await runScript(code, { envVars: input.envVars, collectionVars: input.collectionVars, globals: input.globals, localVars: input.localVars, response: input.response ?? undefined, piiMaskPatterns: [], data: input.data });
      return { envVars: out.updatedEnvVars, collectionVars: out.updatedCollectionVars, globals: out.updatedGlobals, localVars: out.updatedLocalVars, testResults: out.testResults, consoleOutput: out.consoleOutput, error: out.error };
    },
    evalExpression: async (code, input) => {
      const out = await evaluateExpression(code, { envVars: input.envVars, collectionVars: input.collectionVars, globals: input.globals, localVars: input.localVars, response: input.response ?? undefined, piiMaskPatterns: [], data: input.data });
      return { envVars: out.updatedEnvVars, collectionVars: out.updatedCollectionVars, globals: out.updatedGlobals, localVars: out.updatedLocalVars, value: out.value, consoleOutput: out.consoleOutput, error: out.error };
    },
    resolveFlow: (flowId) => flows.find(f => f.id === flowId) ?? null,
    sleep: (ms) => new Promise(resolve => setTimeout(resolve, ms)),
    interpolate: (str, vars) => interpolate(str, vars),
  };
  return { deps, flow, envVars, globals };
}

async function executePlan(payload: PerfRunPayload, onProgress?: (p: PerfProgress) => void): Promise<PerfRunOutput> {
  const plan = payload.plan;
  const load = payload.shard && payload.shard.count > 1
    ? shardLoad(deriveLoad(plan), payload.shard.index, payload.shard.count)
    : deriveLoad(plan);
  const schedule: PerfSchedule = {
    ...load,
    mode: plan.target.kind,
    pattern: plan.pattern,
    timeoutMs: plan.timeoutSec > 0 ? plan.timeoutSec * 1000 : undefined,
    thinkMinMs: Math.max(0, (plan.thinkTime?.minSec ?? 0)) * 1000,
    thinkMaxMs: Math.max(0, (plan.thinkTime?.maxSec ?? 0)) * 1000,
  };

  let iterate: PerfIterate;
  let grpcInvoker: GrpcInvoker | undefined;
  if (plan.target.kind === 'request') {
    if (!payload.request) throw new Error('No request selected for this plan');
    const req = payload.request;
    applyRequestDefaults(req);
    const collection = payload.collection;

    // Folder/collection-level auth + header inheritance, same as the sequence
    // and flow paths, so a single-request load test authenticates like a real
    // send instead of firing the bare request auth.
    if (collection) {
      const inherited = resolveInheritedAuthAndHeaders(req.id, collection);
      if (!authIsConfigured(req.auth) && inherited.auth && inherited.auth.type !== 'none') req.auth = inherited.auth;
      const inheritedHeaders = inherited.headers.filter(h => h.enabled && h.key);
      if (inheritedHeaders.length) req.headers = [...inheritedHeaders, ...(req.headers ?? [])];
    }

    // Resolve variables across every scope (env secrets decrypted) so auth that
    // references {{vars}} gets real values, not a renderer display map. A legacy
    // caller that only sent `vars` is folded in as the low-priority base.
    const envVars = payload.resolvedEnvVars ?? await buildEnvVars(payload.environment ?? null);
    const folderVars = collection ? collectFolderVars(collection.rootFolder, req.id) : {};
    const dispatcher = await buildDispatcher(payload.proxy, payload.tls);

    // Threaded scopes, seeded from the static values. The warmup pass below runs
    // this request's setup (before/beforeAll hooks + pre-request scripts) exactly
    // once and threads their variable writes into these, so auth a hook or script
    // establishes (e.g. a login that sets {{token}}) is present for every
    // iteration without re-running on each one.
    let scopeEnv = { ...(payload.vars ?? {}), ...envVars };
    let scopeCol = { ...(collection?.collectionVariables ?? {}) };
    let scopeGlob = { ...payload.globals, ...getGlobals() };
    let scopeLoc: Record<string, string> = {};

    if (collection) {
      // Setup items that precede this request: scope-level beforeAll hooks on its
      // folder path, and its own before hooks (folder hooks are expanded to these
      // by buildRunPlan). Other requests' hooks and the request itself are excluded.
      const pathIds = new Set(folderIdPathTo(collection.rootFolder, req.id));
      const setupItems = buildRunPlan(collection, null, []).filter(i =>
        i.isHook && (
          (i.hookType === 'beforeAll' && i.scopeId != null && pathIds.has(i.scopeId)) ||
          (i.hookType === 'before' && i.mainRequestId === req.id)
        ));
      for (const item of setupItems) {
        const hookReq = JSON.parse(JSON.stringify(item.request)) as ApiRequest;
        const inh = resolveInheritedAuthAndHeaders(item.request.id, collection);
        if (!authIsConfigured(hookReq.auth) && inh.auth && inh.auth.type !== 'none') hookReq.auth = inh.auth;
        const inhHeaders = inh.headers.filter(h => h.enabled && h.key);
        if (inhHeaders.length) hookReq.headers = [...inhHeaders, ...(hookReq.headers ?? [])];
        const out = await executeRunnerRequest({
          req: hookReq, collectionVars: scopeCol, envVars: scopeEnv, globals: scopeGlob,
          localVars: { ...scopeLoc }, folderVars: item.folderVars,
          dispatcher, piiMaskPatterns: [], proxy: payload.proxy, tls: payload.tls,
        });
        scopeEnv = out.updatedEnvVars; scopeCol = out.updatedCollectionVars; scopeGlob = out.updatedGlobals; scopeLoc = out.updatedLocalVars;
      }

      // This request's collection/folder pre-request scripts then its own, run
      // once (no send), so a pre-request script that sets up auth also applies.
      if (req.variables && Object.keys(req.variables).length > 0) scopeLoc = { ...req.variables, ...scopeLoc };
      const preScripts = [...resolveInheritedScripts(req.id, collection).pre, req.preRequestScript]
        .filter((s): s is string => Boolean(s?.trim()));
      for (const script of preScripts) {
        const sv = mergeVars(scopeEnv, scopeCol, scopeGlob, scopeLoc, await buildDynamicVars(), folderVars);
        const r = await runScript(interpolate(script, sv), {
          envVars: { ...scopeEnv }, collectionVars: { ...scopeCol }, globals: { ...scopeGlob },
          folderVars: { ...folderVars }, localVars: { ...scopeLoc }, piiMaskPatterns: [],
        });
        scopeEnv = r.updatedEnvVars; scopeCol = r.updatedCollectionVars; scopeGlob = r.updatedGlobals; scopeLoc = r.updatedLocalVars;
      }
    }

    const localVars = req.variables && Object.keys(req.variables).length > 0 ? { ...req.variables, ...scopeLoc } : scopeLoc;
    const dynamicVars = await buildDynamicVars();
    const vars = mergeVars(scopeEnv, scopeCol, scopeGlob, localVars, dynamicVars, folderVars);

    // gRPC: each iteration is one unary call over a shared channel.
    if (req.protocol === 'grpc') {
      const g = req.body?.grpc;
      if (!g || !g.serviceName || !g.methodName) throw new Error('This gRPC request has no service/method configured');
      const ip = (s?: string) => interpolate(s ?? '', vars);
      const metadata: Record<string, string> = {};
      for (const m of g.metadata ?? []) if (m.enabled !== false && m.key) metadata[ip(m.key)] = ip(m.value);
      grpcInvoker = createGrpcInvoker({
        target: ip(req.url), protoSource: g.protoSource, protoPath: g.protoPath, importPaths: g.importPaths,
        serviceName: g.serviceName, methodName: g.methodName, message: ip(g.message ?? '{}'), metadata, plaintext: g.plaintext,
      });
      const label = `${g.serviceName}/${g.methodName}`;
      iterate = async () => {
        const t0 = Date.now();
        const r = await grpcInvoker!.invoke();
        const ms = Date.now() - t0;
        return { ok: r.ok, durationMs: ms, steps: [{ name: label, ok: r.ok, status: r.code, statusLabel: r.codeName, ms, bytes: r.bytes, error: r.error }] };
      };
    } else {
    const resolvedUrl = buildUrl(req.url, req.params, vars);
    iterate = async (signal) => {
      const t0 = Date.now();
      try {
        const ex = await performHttpExchange({ req, vars, resolvedUrl, dispatcher, proxy: payload.proxy, tls: payload.tls, signal });
        return { ok: ex.status < 400, durationMs: ex.durationMs, steps: [{ name: req.name || 'request', ok: ex.status < 400, status: ex.status, ms: ex.durationMs, bytes: Buffer.byteLength(ex.responseBody ?? '', 'utf8') }] };
      } catch (e) {
        const msg = e instanceof Error ? (e.name === 'AbortError' ? 'Timeout' : e.message) : String(e);
        return { ok: false, durationMs: Date.now() - t0, steps: [{ name: req.name || 'request', ok: false, status: 0, ms: Date.now() - t0, bytes: 0, error: msg || 'Request failed' }] };
      }
    };
    }
  } else if (plan.target.kind === 'sequence') {
    if (!payload.collection) throw new Error('No collection selected for this plan');
    const collection = payload.collection;
    const envVars = payload.resolvedEnvVars ?? await buildEnvVars(payload.environment ?? null);
    const globals = { ...payload.globals, ...getGlobals() };
    const dispatcher = await buildDispatcher(payload.proxy, payload.tls);
    const items = buildRunPlan(collection, plan.target.folderId ?? null, []);
    if (items.length === 0) throw new Error('This collection or folder has no requests to run');
    iterate = async () => {
      let env = { ...envVars }; let col = { ...(collection.collectionVariables ?? {}) }; let glob = { ...globals }; let loc: Record<string, string> = {};
      const steps: PerfStepSample[] = [];
      const t0 = Date.now();
      for (const item of items) {
        const original = item.request;
        const req = JSON.parse(JSON.stringify(original)) as ApiRequest;
        const inherited = resolveInheritedAuthAndHeaders(original.id, collection);
        if (!authIsConfigured(req.auth) && inherited.auth && inherited.auth.type !== 'none') req.auth = inherited.auth;
        const inheritedHeaders = inherited.headers.filter(h => h.enabled && h.key);
        if (inheritedHeaders.length) req.headers = [...inheritedHeaders, ...(req.headers ?? [])];
        const out = await executeRunnerRequest({
          req, collectionVars: col, envVars: env, globals: glob,
          localVars: { ...loc, ...(item.dataRow ?? {}) }, folderVars: item.folderVars,
          dispatcher, piiMaskPatterns: [], proxy: payload.proxy, tls: payload.tls,
        });
        env = out.updatedEnvVars; col = out.updatedCollectionVars; glob = out.updatedGlobals; loc = out.updatedLocalVars;
        const ok = out.result.status === 'passed' || out.result.status === 'skipped';
        if (!item.isHook) steps.push({ name: original.name, ok, status: out.result.httpStatus ?? 0, ms: out.result.durationMs ?? 0, bytes: out.result.receivedResponse?.body?.length ?? 0, error: ok ? undefined : out.result.error });
      }
      const ok = steps.every(s => s.ok);
      return { ok, durationMs: Date.now() - t0, steps: steps.length ? steps : [{ name: '(sequence)', ok, status: 0, ms: Date.now() - t0, bytes: 0 }] };
    };
  } else {
    if (!payload.flow) throw new Error('No flow selected for this plan');
    const { deps, flow, envVars, globals } = await buildFlowDeps(payload);
    iterate = async () => {
      const summary = await runFlow(flow, deps, { envVars, globals });
      const steps: PerfStepSample[] = summary.blocks
        .filter(b => b.type === 'request')
        .map(b => ({
          name: b.label || b.resolvedUrl || b.blockId,
          ok: b.status === 'passed' || b.status === 'done',
          status: b.httpStatus ?? 0,
          ms: b.durationMs ?? 0,
          bytes: b.http?.bodySize ?? 0,
          error: b.status === 'error' || b.status === 'failed' ? (b.error || 'Step failed') : undefined,
        }));
      const ok = summary.failed === 0 && summary.errors === 0;
      return { ok, durationMs: summary.durationMs, steps: steps.length ? steps : [{ name: '(flow)', ok, status: 0, ms: summary.durationMs, bytes: 0, error: ok ? undefined : 'Flow failed' }] };
    };
  }

  try {
    return await runPerfTest(schedule, iterate, onProgress);
  } finally {
    grpcInvoker?.close();
  }
}

/** Run a whole plan on one node and return the finished PerfResult (thresholds
 *  evaluated). Used by the single-worker IPC path and the CLI. */
export async function runPerfPlan(payload: PerfRunPayload, onProgress?: (p: PerfProgress) => void): Promise<PerfResult> {
  const { result } = await executePlan(payload, onProgress);
  const thresholds = evaluateThresholds(result, payload.plan.thresholds ?? []);
  return { ...result, thresholds, passed: thresholds.length ? thresholds.every(t => t.passed) : true };
}

/** Run one shard of a plan and return its mergeable detail (no thresholds; the
 *  coordinator evaluates them on the merged result). Used by local workers and
 *  the remote perf-agent. */
export async function runPerfShard(payload: PerfRunPayload, onProgress?: (p: PerfProgress) => void): Promise<PerfShardDetail> {
  const { detail } = await executePlan(payload, onProgress);
  return detail;
}
