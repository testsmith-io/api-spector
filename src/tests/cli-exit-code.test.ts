// Copyright (c) 2024-2026 Testsmith.io
// SPDX-License-Identifier: MIT

// Exit codes of `run` and `flow run` after real HTTP traffic. On Windows,
// calling process.exit() while V8 was still recompiling undici's WebAssembly
// parser in the background tripped a libuv assertion that replaced the code.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { exec } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import type { ApiRequest, Collection, Flow } from '../shared/types';

const ROOT = resolve(__dirname, '../..');

const request = (id: string, url: string): ApiRequest => ({
  id, name: id, method: 'GET', url,
  headers: [], params: [], auth: { type: 'none' }, body: { mode: 'none' },
  postRequestScript: "sp.test('status 200', () => sp.expect(sp.response.code).to.equal(200))",
});

const collection = (id: string, urls: string[]): Collection => {
  const requests = urls.map((url, i) => request(`${id}-${i}`, url));
  return {
    version: '1.0', id, name: id,
    rootFolder: { id: 'root', name: 'root', folders: [], requestIds: requests.map(r => r.id) },
    requests: Object.fromEntries(requests.map(r => [r.id, r])),
  };
};

const repeatedRequestFlow = (name: string, collectionId: string): Flow => ({
  version: '1.0', id: name, name,
  nodes: [
    { id: 's', type: 'start', position: { x: 0, y: 0 } },
    { id: 'loop', type: 'repeat', config: { count: 3 }, position: { x: 0, y: 0 } },
    { id: 'r', type: 'request', config: { ref: { collectionId, requestId: `${collectionId}-0` } }, position: { x: 0, y: 0 } },
  ],
  edges: [
    { id: 'e1', source: 's', target: 'loop' },
    { id: 'e2', source: 'loop', sourcePort: 'body', target: 'r' },
  ],
});

/** Spawned through a shell with piped output, as CI does. */
const run = (script: string, args = ''): Promise<{ code: number | string; output: string }> =>
  new Promise(done => {
    exec(`"${process.execPath}" "${script}" ${args}`, { timeout: 20000 }, (err, stdout, stderr) => {
      done({ code: err ? err.code ?? err.signal ?? 'unknown' : 0, output: stdout + stderr });
    });
  });

describe('CLI exit codes', () => {
  let server: Server;
  let workspaceDir: string;
  let bundleDir: string;

  // Bundled like the shipped CLI; inside node_modules so externals resolve.
  const bundle = (entry: string, outfile: string) => build({
    entryPoints: [join(ROOT, entry)],
    outfile: join(bundleDir, outfile),
    bundle: true, platform: 'node', format: 'cjs', packages: 'external',
    define: { __APP_VERSION__: '""' },
    logLevel: 'silent',
  });

  beforeAll(async () => {
    server = createServer((req, res) => {
      res.writeHead(req.url === '/missing' ? 404 : 200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

    const cache = join(ROOT, 'node_modules', '.cache');
    await mkdir(cache, { recursive: true });
    bundleDir = await mkdtemp(join(cache, 'cli-exit-'));
    await bundle('src/cli/runner.ts', 'runner.js');
    await bundle('src/cli/flow.ts', 'flow.js');

    workspaceDir = await mkdtemp(join(tmpdir(), 'spector-exit-'));
    const write = (file: string, value: unknown) => writeFile(join(workspaceDir, file), JSON.stringify(value));
    await write('passing.json', collection('passing', [`${base}/ok`, `${base}/ok`, `${base}/ok`]));
    await write('failing.json', collection('failing', [`${base}/missing`, `${base}/ok`, `${base}/ok`]));
    await write('passing-flow.json', repeatedRequestFlow('Passing', 'passing'));
    await write('failing-flow.json', repeatedRequestFlow('Failing', 'failing'));
    await write('ws.spector', {
      version: '1.0',
      collections: ['passing.json', 'failing.json'],
      environments: [],
      flows: ['passing-flow.json', 'failing-flow.json'],
    });
  });

  afterAll(async () => {
    server.closeAllConnections();
    server.close();
    await rm(workspaceDir, { recursive: true, force: true });
    await rm(bundleDir, { recursive: true, force: true });
  });

  const cli = (script: string, args: string) =>
    run(join(bundleDir, script), `${args} --workspace "${join(workspaceDir, 'ws.spector')}"`);
  // A report path inside a missing directory makes the CLI fail after the requests ran.
  const unwritable = () => `--output "${join(workspaceDir, 'missing-dir', 'report.json')}"`;

  it('run exits 0 when everything passed', async () => {
    const { code, output } = await cli('runner.js', 'run --collection passing');
    expect(code, output).toBe(0);
  });

  it('run exits 1 on failures', async () => {
    const { code, output } = await cli('runner.js', 'run --collection failing');
    expect(code, output).toBe(1);
  });

  it('run exits 2 on a fatal error', async () => {
    const { code, output } = await cli('runner.js', `run --collection passing ${unwritable()}`);
    expect(code, output).toBe(2);
  });

  it('flow run exits 0 when everything passed', async () => {
    const { code, output } = await cli('flow.js', 'run Passing');
    expect(code, output).toBe(0);
  });

  it('flow run exits 1 on failures', async () => {
    const { code, output } = await cli('flow.js', 'run Failing');
    expect(code, output).toBe(1);
  });

  it('flow run exits 1 on a fatal error', async () => {
    const { code, output } = await cli('flow.js', `run Passing ${unwritable()}`);
    expect(code, output).toBe(1);
  });

  it('still terminates when a leftover handle keeps the event loop alive', async () => {
    await bundle('src/cli/cli-common.ts', 'cli-common.js');
    const script = join(bundleDir, 'lingering.js');
    await writeFile(script, "setInterval(() => {}, 1000);\nrequire('./cli-common.js').exitWhenIdle(3);\n");
    const { code, output } = await run(script);
    expect(code, output).toBe(3);
  });
});
