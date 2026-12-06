// Copyright (c) 2024-2026 Testsmith.io
// SPDX-License-Identifier: MIT

// Remote load-generation agent. A coordinator (the desktop app or the CLI) POSTs
// a shard payload; the agent runs that slice of the load with the real engine
// and streams NDJSON back: `{"type":"progress",...}` lines, then one
// `{"type":"detail",...}` (or `{"type":"error",...}`).
//
// The payload can carry pre/post scripts and flows that the engine runs in its
// vm sandbox, and it points the agent at arbitrary URLs. Run agents only on a
// trusted network and always behind a bearer token; the server refuses to start
// without one and runs a single shard at a time.

import { createServer, type Server, type IncomingMessage, type ServerResponse } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { runPerfShard, type PerfRunPayload } from './perf-run';
import { stopPerfRun } from './perf-runner';
import { setSecretsConfig } from './secrets';

export interface PerfAgentOptions {
  port: number
  host?: string
  /** Bearer token required on every request. Mandatory. */
  token: string
}

export interface PerfAgentHandle {
  url: string
  close: () => Promise<void>
}

function bearerOk(req: IncomingMessage, token: string): boolean {
  const header = req.headers['authorization'];
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return false;
  const given = Buffer.from(header.slice(7));
  const want = Buffer.from(token);
  return given.length === want.length && timingSafeEqual(given, want);
}

function readJsonBody(req: IncomingMessage, limitBytes = 64 * 1024 * 1024): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > limitBytes) { reject(new Error('Payload too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}

export async function startPerfAgent(opts: PerfAgentOptions): Promise<PerfAgentHandle> {
  if (!opts.token?.trim()) throw new Error('A perf agent requires a token (--token).');
  const host = opts.host ?? '0.0.0.0';
  let busy = false;

  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    void handle(req, res).catch(err => {
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
    });
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = req.url ?? '/';

    if (req.method === 'GET' && url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, busy })); return;
    }
    if (!bearerOk(req, opts.token)) {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized' })); return;
    }
    if (req.method === 'POST' && url === '/perf/stop') {
      stopPerfRun();
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true })); return;
    }
    if (req.method !== 'POST' || url !== '/perf/run') {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' })); return;
    }
    if (busy) {
      res.writeHead(409, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Agent busy: one shard at a time' })); return;
    }

    busy = true;
    // If the coordinator drops the connection (its perf:stop aborts the request),
    // wind this shard down.
    req.on('close', () => { if (busy) stopPerfRun(); });

    try {
      const payload = await readJsonBody(req) as PerfRunPayload;
      if (!payload?.plan) throw new Error('Missing plan in payload');
      if (!payload.shard) payload.shard = { index: 0, count: 1 };
      if (payload.secretsConfig) setSecretsConfig(payload.secretsConfig);

      res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-cache' });
      const write = (obj: unknown) => { if (!res.writableEnded) res.write(JSON.stringify(obj) + '\n'); };

      const detail = await runPerfShard(payload, (p) => write({ type: 'progress', p }));
      write({ type: 'detail', detail });
      res.end();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (!res.headersSent) res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      res.write(JSON.stringify({ type: 'error', message }) + '\n');
      res.end();
    } finally {
      busy = false;
    }
  }

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port, host, resolve);
  });

  return {
    url: `http://${host}:${opts.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
