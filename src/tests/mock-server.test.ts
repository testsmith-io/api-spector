// Copyright (c) 2024-2026 Testsmith.io
// SPDX-License-Identifier: MIT

import { describe, it, expect, afterEach } from 'vitest';
import { createServer, type Server } from 'node:http';
import { startMock, stopMock, isRunning, updateMockRoutes, setMockProxy, resetScenarios, scenarioStateOf } from '../main/mock-server';
import type { MockServer, MockRoute } from '../shared/types';

// Helpers

// Ports are allocated sequentially to keep tests independent.
let portCounter = 19100;
function nextPort() { return portCounter++; }

async function hit(
  port: number,
  path: string,
  method = 'GET',
  body?: string,
  contentType = 'application/json',
): Promise<{ status: number; text: string }> {
  const resp = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: body ? { 'Content-Type': contentType } : undefined,
    body,
  });
  return { status: resp.status, text: await resp.text() };
}

function makeMock(port: number, routes: MockRoute[] = []): MockServer {
  return { version: '1.0', id: `mock-${port}`, name: 'Test', port, routes };
}

function makeRoute(overrides: Partial<MockRoute> & Pick<MockRoute, 'path'>): MockRoute {
  return {
    id:         overrides.path,
    method:     'GET',
    statusCode: 200,
    headers:    {},
    body:       '',
    ...overrides,
  };
}

// Track servers so we can always stop them after each test.
const cleanup: string[] = [];

afterEach(async () => {
  await Promise.all(cleanup.map(id => isRunning(id) ? stopMock(id) : Promise.resolve()));
  cleanup.length = 0;
});

// Lifecycle

describe('mock server lifecycle', () => {
  it('isRunning returns false before start', () => {
    expect(isRunning('never-started')).toBe(false);
  });

  it('isRunning returns true after start and false after stop', async () => {
    const mock = makeMock(nextPort());
    cleanup.push(mock.id);
    await startMock(mock);
    expect(isRunning(mock.id)).toBe(true);
    await stopMock(mock.id);
    expect(isRunning(mock.id)).toBe(false);
  });

  it('stopMock is a no-op for an unknown id', async () => {
    await expect(stopMock('unknown-id')).resolves.toBeUndefined();
  });

  it('starting the same server twice replaces the first instance', async () => {
    const mock = makeMock(nextPort());
    cleanup.push(mock.id);
    await startMock(mock);
    // Second start on same ID - should not throw
    await startMock(mock);
    expect(isRunning(mock.id)).toBe(true);
  });
});

// Route matching

describe('mock server: route matching', () => {
  it('returns 404 JSON for an unmatched route', async () => {
    const mock = makeMock(nextPort());
    cleanup.push(mock.id);
    await startMock(mock);
    const r = await hit(mock.port, '/nothing');
    expect(r.status).toBe(404);
    expect(JSON.parse(r.text).error).toMatch(/No matching/i);
  });

  it('matches an exact static path', async () => {
    const port = nextPort();
    const mock = makeMock(port, [makeRoute({ path: '/ping', statusCode: 200, body: 'pong' })]);
    cleanup.push(mock.id);
    await startMock(mock);
    const r = await hit(port, '/ping');
    expect(r.status).toBe(200);
    expect(r.text).toBe('pong');
  });

  it('matches a parameterized path segment', async () => {
    const port = nextPort();
    const mock = makeMock(port, [makeRoute({ path: '/users/:id', statusCode: 200, body: 'user' })]);
    cleanup.push(mock.id);
    await startMock(mock);
    expect((await hit(port, '/users/42')).status).toBe(200);
    expect((await hit(port, '/users/abc')).status).toBe(200);
  });

  it('does not match a shorter path against a parameterized route', async () => {
    const port = nextPort();
    const mock = makeMock(port, [makeRoute({ path: '/users/:id', statusCode: 200, body: '' })]);
    cleanup.push(mock.id);
    await startMock(mock);
    // /users alone should not match /users/:id
    expect((await hit(port, '/users')).status).toBe(404);
  });

  it('matches ANY method for GET, POST, and DELETE', async () => {
    const port = nextPort();
    const mock = makeMock(port, [makeRoute({ method: 'ANY', path: '/flex', statusCode: 204, body: '' })]);
    cleanup.push(mock.id);
    await startMock(mock);
    expect((await hit(port, '/flex', 'GET')).status).toBe(204);
    expect((await hit(port, '/flex', 'POST', '{}')).status).toBe(204);
    expect((await hit(port, '/flex', 'DELETE')).status).toBe(204);
  });

  it('prefers a method-specific route over ANY for the same path', async () => {
    const port = nextPort();
    const mock = makeMock(port, [
      makeRoute({ method: 'GET',  path: '/data', statusCode: 200, body: 'specific' }),
      makeRoute({ method: 'ANY', path: '/data', statusCode: 201, body: 'any' }),
    ]);
    cleanup.push(mock.id);
    await startMock(mock);
    const r = await hit(port, '/data', 'GET');
    expect(r.text).toBe('specific');
    expect(r.status).toBe(200);
  });

  it('returns configured status code', async () => {
    const port = nextPort();
    const mock = makeMock(port, [makeRoute({ path: '/created', method: 'POST', statusCode: 201, body: '{}' })]);
    cleanup.push(mock.id);
    await startMock(mock);
    expect((await hit(port, '/created', 'POST', '{}')).status).toBe(201);
  });

  it('returns 204 for /favicon.ico (browser noise suppression)', async () => {
    const mock = makeMock(nextPort());
    cleanup.push(mock.id);
    await startMock(mock);
    expect((await hit(mock.port, '/favicon.ico')).status).toBe(204);
  });
});

// Live route updates

describe('mock server: live route updates', () => {
  it('reflects updated routes without restarting the server', async () => {
    const port = nextPort();
    const mock = makeMock(port, [makeRoute({ path: '/live', statusCode: 200, body: 'v1' })]);
    cleanup.push(mock.id);
    await startMock(mock);

    expect((await hit(port, '/live')).text).toBe('v1');

    updateMockRoutes(mock.id, [makeRoute({ path: '/live', statusCode: 200, body: 'v2' })]);

    expect((await hit(port, '/live')).text).toBe('v2');
  });
});

// Body interpolation

describe('mock server: body interpolation', () => {
  it('interpolates {{request.params.id}} from URL path parameter', async () => {
    const port = nextPort();
    const mock = makeMock(port, [makeRoute({
      path: '/items/:id', body: '{"id":"{{request.params.id}}"}',
    })]);
    cleanup.push(mock.id);
    await startMock(mock);
    const parsed = JSON.parse((await hit(port, '/items/99')).text);
    expect(parsed.id).toBe('99');
  });

  it('interpolates {{request.query.q}} from query string', async () => {
    const port = nextPort();
    const mock = makeMock(port, [makeRoute({ path: '/search', body: '{"q":"{{request.query.q}}"}' })]);
    cleanup.push(mock.id);
    await startMock(mock);
    const parsed = JSON.parse((await hit(port, '/search?q=hello')).text);
    expect(parsed.q).toBe('hello');
  });

  it('interpolates {{request.method}}', async () => {
    const port = nextPort();
    const mock = makeMock(port, [makeRoute({ method: 'ANY', path: '/method', body: '{{request.method}}' })]);
    cleanup.push(mock.id);
    await startMock(mock);
    expect((await hit(port, '/method', 'POST', '{}')).text).toBe('POST');
  });

  it('leaves an unresolvable {{token}} unchanged in the body', async () => {
    const port = nextPort();
    const mock = makeMock(port, [makeRoute({ path: '/t', body: '{{unknownToken}}' })]);
    cleanup.push(mock.id);
    await startMock(mock);
    expect((await hit(port, '/t')).text).toBe('{{unknownToken}}');
  });

  it('handles multiple tokens in the same body', async () => {
    const port = nextPort();
    const mock = makeMock(port, [makeRoute({
      path: '/multi/:a/:b',
      body: '{"a":"{{request.params.a}}","b":"{{request.params.b}}"}',
    })]);
    cleanup.push(mock.id);
    await startMock(mock);
    const parsed = JSON.parse((await hit(port, '/multi/foo/bar')).text);
    expect(parsed).toEqual({ a: 'foo', b: 'bar' });
  });

  it('reuses a value from a JSON request body', async () => {
    const port = nextPort();
    const mock = makeMock(port, [makeRoute({
      method: 'POST', path: '/echo',
      body: '{"email":"{{request.body.email}}"}',
    })]);
    cleanup.push(mock.id);
    await startMock(mock);
    const parsed = JSON.parse(
      (await hit(port, '/echo', 'POST', '{"email":"a@b.com"}')).text,
    );
    expect(parsed.email).toBe('a@b.com');
  });
});

// XML request bodies

describe('mock server: XML request bodies', () => {
  it('reuses a leaf value from an XML body (text/xml)', async () => {
    const port = nextPort();
    const mock = makeMock(port, [makeRoute({
      method: 'POST', path: '/order',
      headers: { 'Content-Type': 'application/xml' },
      body: '<ack><id>{{request.body.order.orderId}}</id></ack>',
    })]);
    cleanup.push(mock.id);
    await startMock(mock);
    const xml = '<order><orderId>42</orderId><customer>Roy</customer></order>';
    const res = await hit(port, '/order', 'POST', xml, 'text/xml');
    expect(res.text).toBe('<ack><id>42</id></ack>');
  });

  it('parses XML detected by a leading "<" even without an xml content-type', async () => {
    const port = nextPort();
    const mock = makeMock(port, [makeRoute({
      method: 'POST', path: '/x',
      body: '{{request.body.root.name}}',
    })]);
    cleanup.push(mock.id);
    await startMock(mock);
    // content-type defaults to application/json, but the body is clearly XML
    const res = await hit(port, '/x', 'POST', '<root><name>Ada</name></root>');
    expect(res.text).toBe('Ada');
  });

  it('exposes namespaced SOAP elements via bracket access', async () => {
    const port = nextPort();
    const mock = makeMock(port, [makeRoute({
      method: 'POST', path: '/soap',
      headers: { 'Content-Type': 'text/xml' },
      body: "{{request.body['soap:Envelope']['soap:Body'].GetPrice.item}}",
    })]);
    cleanup.push(mock.id);
    await startMock(mock);
    const envelope =
      '<soap:Envelope><soap:Body><GetPrice><item>widget</item></GetPrice></soap:Body></soap:Envelope>';
    const res = await hit(port, '/soap', 'POST', envelope, 'text/xml');
    expect(res.text).toBe('widget');
  });

  it('maps repeated XML tags to an array', async () => {
    const port = nextPort();
    const mock = makeMock(port, [makeRoute({
      method: 'POST', path: '/list',
      headers: { 'Content-Type': 'application/xml' },
      body: '{{request.body.cart.item[1]}}',
    })]);
    cleanup.push(mock.id);
    await startMock(mock);
    const xml = '<cart><item>a</item><item>b</item></cart>';
    const res = await hit(port, '/list', 'POST', xml, 'application/xml');
    expect(res.text).toBe('b');
  });
});

// Pre-response scripts

describe('mock server: pre-response scripts', () => {
  it('script can override the response status code', async () => {
    const port = nextPort();
    const mock = makeMock(port, [makeRoute({
      path: '/teapot', statusCode: 200, body: 'ok',
      script: 'response.statusCode = 418;',
    })]);
    cleanup.push(mock.id);
    await startMock(mock);
    expect((await hit(port, '/teapot')).status).toBe(418);
  });

  it('script can override the response body', async () => {
    const port = nextPort();
    const mock = makeMock(port, [makeRoute({
      path: '/scripted', statusCode: 200, body: 'original',
      script: 'response.body = "from-script";',
    })]);
    cleanup.push(mock.id);
    await startMock(mock);
    expect((await hit(port, '/scripted')).text).toBe('from-script');
  });

  it('script can access request.params', async () => {
    const port = nextPort();
    const mock = makeMock(port, [makeRoute({
      path: '/greet/:name', statusCode: 200, body: '',
      script: 'response.body = "Hello, " + request.params.name + "!";',
    })]);
    cleanup.push(mock.id);
    await startMock(mock);
    expect((await hit(port, '/greet/world')).text).toBe('Hello, world!');
  });

  it('script can access request.query', async () => {
    const port = nextPort();
    const mock = makeMock(port, [makeRoute({
      path: '/qs', statusCode: 200, body: '',
      script: 'response.body = request.query.x;',
    })]);
    cleanup.push(mock.id);
    await startMock(mock);
    expect((await hit(port, '/qs?x=42')).text).toBe('42');
  });

  it('a script error does not crash the server — response falls back to route defaults', async () => {
    const port = nextPort();
    const mock = makeMock(port, [makeRoute({
      path: '/buggy', statusCode: 200, body: 'safe-fallback',
      script: 'throw new Error("oops");',
    })]);
    cleanup.push(mock.id);
    await startMock(mock);
    const r = await hit(port, '/buggy');
    expect(r.status).toBe(200);
    expect(r.text).toBe('safe-fallback');
  });

  it('script can implement conditional 404', async () => {
    const port = nextPort();
    const mock = makeMock(port, [makeRoute({
      path: '/items/:id', statusCode: 200, body: 'found',
      script: `
        const valid = ['1', '2', '3'];
        if (!valid.includes(request.params.id)) {
          response.statusCode = 404;
          response.body = 'not found';
        }
      `,
    })]);
    cleanup.push(mock.id);
    await startMock(mock);
    expect((await hit(port, '/items/1')).status).toBe(200);
    expect((await hit(port, '/items/99')).status).toBe(404);
  });
});

// Passthrough proxy: unmatched requests forwarded to the real server

describe('mock server passthrough proxy', () => {
  // A throwaway "real server" that echoes method/path/body so tests can prove the
  // request was forwarded. Tracked for teardown.
  const upstreams: Server[] = [];

  afterEach(async () => {
    await Promise.all(upstreams.map(s => new Promise<void>(r => s.close(() => r()))));
    upstreams.length = 0;
  });

  async function startUpstream(): Promise<string> {
    const port = nextPort();
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', c => { body += c; });
      req.on('end', () => {
        res.writeHead(201, { 'Content-Type': 'application/json', 'X-Upstream': 'yes' });
        res.end(JSON.stringify({ from: 'upstream', method: req.method, path: req.url, body }));
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', resolve);
    });
    upstreams.push(server);
    return `http://127.0.0.1:${port}`;
  }

  it('forwards an unmatched request to the upstream and relays its response', async () => {
    const upstream = await startUpstream();
    const port = nextPort();
    const mock = makeMock(port, [makeRoute({ path: '/mock-only', body: 'from-mock' })]);
    mock.proxyBaseUrl = upstream;
    cleanup.push(mock.id);
    await startMock(mock);

    // Unmatched -> proxied to the real server (upstream returns 201).
    const proxied = await hit(port, '/live/users/5?q=1');
    expect(proxied.status).toBe(201);
    const payload = JSON.parse(proxied.text);
    expect(payload.from).toBe('upstream');
    expect(payload.path).toBe('/live/users/5?q=1');

    // A defined route still serves the mock; the proxy is only a fallback.
    const matched = await hit(port, '/mock-only');
    expect(matched.status).toBe(200);
    expect(matched.text).toBe('from-mock');
  });

  it('forwards the method and body of an unmatched request', async () => {
    const upstream = await startUpstream();
    const port = nextPort();
    const mock = makeMock(port, []);
    mock.proxyBaseUrl = upstream;
    cleanup.push(mock.id);
    await startMock(mock);

    const resp = await hit(port, '/echo', 'POST', '{"hello":"world"}');
    expect(resp.status).toBe(201);
    const payload = JSON.parse(resp.text);
    expect(payload.method).toBe('POST');
    expect(payload.body).toBe('{"hello":"world"}');
  });

  it('still returns 404 for an unmatched request when no proxy is configured', async () => {
    const port = nextPort();
    const mock = makeMock(port, [makeRoute({ path: '/known' })]);
    cleanup.push(mock.id);
    await startMock(mock);
    expect((await hit(port, '/unknown')).status).toBe(404);
  });

  it('setMockProxy toggles passthrough on a running server', async () => {
    const upstream = await startUpstream();
    const port = nextPort();
    const mock = makeMock(port, []);
    cleanup.push(mock.id);
    await startMock(mock);

    expect((await hit(port, '/anything')).status).toBe(404);   // no proxy yet

    setMockProxy(mock.id, upstream);
    expect((await hit(port, '/anything')).status).toBe(201);   // now proxied

    setMockProxy(mock.id, '');                                 // cleared again
    expect((await hit(port, '/anything')).status).toBe(404);
  });

  it('returns 502 when the upstream is unreachable', async () => {
    const port = nextPort();
    const mock = makeMock(port, []);
    mock.proxyBaseUrl = `http://127.0.0.1:${nextPort()}`;       // nothing listening
    cleanup.push(mock.id);
    await startMock(mock);
    expect((await hit(port, '/anything')).status).toBe(502);
  });

  it('forwards normally when TLS settings are present (plain upstream, verify off)', async () => {
    const upstream = await startUpstream();
    const port = nextPort();
    const mock = makeMock(port, []);
    mock.proxyBaseUrl = upstream;
    mock.tls = { rejectUnauthorized: false };
    cleanup.push(mock.id);
    await startMock(mock);
    expect((await hit(port, '/anything')).status).toBe(201);   // TLS config does not break a plain forward
  });

  it('surfaces an unreadable client certificate as a 502 (proves the cert reaches the forward)', async () => {
    const upstream = await startUpstream();
    const port = nextPort();
    const mock = makeMock(port, []);
    mock.proxyBaseUrl = upstream;
    mock.tls = { clientCertPath: '/no/such/client.crt' };
    cleanup.push(mock.id);
    await startMock(mock);
    const r = await hit(port, '/anything');
    expect(r.status).toBe(502);
    expect(r.text).toMatch(/not readable/i);
  });
});

// Protocol-level faults

describe('mock server faults', () => {
  // Every fault breaks the connection, so the client's fetch rejects rather than
  // returning a response. (The exact error varies by OS/undici; we only assert it
  // fails to complete a normal request.)
  for (const fault of ['EMPTY_RESPONSE', 'MALFORMED_RESPONSE_CHUNK', 'RANDOM_DATA_THEN_CLOSE', 'CONNECTION_RESET_BY_PEER'] as const) {
    it(`fault ${fault} breaks the connection instead of responding`, async () => {
      const port = nextPort();
      const mock = makeMock(port, [makeRoute({ path: '/boom', fault })]);
      cleanup.push(mock.id);
      await startMock(mock);
      await expect(hit(port, '/boom')).rejects.toThrow();
    });
  }

  it('a route without a fault still responds normally', async () => {
    const port = nextPort();
    const mock = makeMock(port, [makeRoute({ path: '/ok', body: 'fine' })]);
    cleanup.push(mock.id);
    await startMock(mock);
    const res = await hit(port, '/ok');
    expect(res.status).toBe(200);
    expect(res.text).toBe('fine');
  });
});

// Stateful behavior (scenarios)

describe('mock server scenarios', () => {
  it('serves different responses as the scenario state advances', async () => {
    const port = nextPort();
    const mock = makeMock(port, [
      // Same method+path, distinguished by scenario state.
      makeRoute({ id: 'a', path: '/next', body: 'first', scenario: 'flow', newState: 'second' }),
      makeRoute({ id: 'b', path: '/next', body: 'second', scenario: 'flow', requiredState: 'second' }),
    ]);
    cleanup.push(mock.id);
    await startMock(mock);

    expect(scenarioStateOf(mock.id, 'flow')).toBe('Started');
    expect((await hit(port, '/next')).text).toBe('first');   // Started -> second
    expect(scenarioStateOf(mock.id, 'flow')).toBe('second');
    expect((await hit(port, '/next')).text).toBe('second');  // stays in 'second'
    expect((await hit(port, '/next')).text).toBe('second');

    resetScenarios(mock.id);
    expect(scenarioStateOf(mock.id, 'flow')).toBe('Started');
    expect((await hit(port, '/next')).text).toBe('first');   // rewound
  });

  it('404s when no stub is eligible in the current state', async () => {
    const port = nextPort();
    const mock = makeMock(port, [
      makeRoute({ id: 'only', path: '/gated', body: 'ok', scenario: 's', requiredState: 'ready' }),
    ]);
    cleanup.push(mock.id);
    await startMock(mock);
    // Scenario starts in "Started", the only stub needs "ready".
    expect((await hit(port, '/gated')).status).toBe(404);
  });

  it('routes without a scenario are unaffected by state', async () => {
    const port = nextPort();
    const mock = makeMock(port, [makeRoute({ path: '/plain', body: 'always' })]);
    cleanup.push(mock.id);
    await startMock(mock);
    expect((await hit(port, '/plain')).text).toBe('always');
    expect((await hit(port, '/plain')).text).toBe('always');
  });
});

// Stub priorities

describe('mock server: priorities', () => {
  it('a lower priority number wins over array order', async () => {
    const port = nextPort();
    const mock = makeMock(port, [
      makeRoute({ id: 'first',  path: '/p', body: 'first' }),                 // unset priority
      makeRoute({ id: 'winner', path: '/p', body: 'winner', priority: 1 }),   // highest
    ]);
    cleanup.push(mock.id);
    await startMock(mock);
    expect((await hit(port, '/p')).text).toBe('winner');
  });

  it('lowest number wins among several priorities', async () => {
    const port = nextPort();
    const mock = makeMock(port, [
      makeRoute({ id: 'a', path: '/p', body: 'a', priority: 5 }),
      makeRoute({ id: 'b', path: '/p', body: 'b', priority: 2 }),
      makeRoute({ id: 'c', path: '/p', body: 'c', priority: 9 }),
    ]);
    cleanup.push(mock.id);
    await startMock(mock);
    expect((await hit(port, '/p')).text).toBe('b');
  });

  it('with no priorities set, first match still wins (backward compatible)', async () => {
    const port = nextPort();
    const mock = makeMock(port, [
      makeRoute({ id: 'first',  path: '/p', body: 'first' }),
      makeRoute({ id: 'second', path: '/p', body: 'second' }),
    ]);
    cleanup.push(mock.id);
    await startMock(mock);
    expect((await hit(port, '/p')).text).toBe('first');
  });

  it('an explicit priority beats the method-specific-over-ANY preference', async () => {
    const port = nextPort();
    const mock = makeMock(port, [
      makeRoute({ id: 'specific', method: 'GET', path: '/p', body: 'specific' }),
      makeRoute({ id: 'any',      method: 'ANY', path: '/p', body: 'any', priority: 1 }),
    ]);
    cleanup.push(mock.id);
    await startMock(mock);
    expect((await hit(port, '/p')).text).toBe('any');
  });
});

// Match conditions (query, header, body)

describe('mock server: match conditions', () => {
  it('matches a required query parameter and falls through otherwise', async () => {
    const port = nextPort();
    const mock = makeMock(port, [
      makeRoute({ id: 'admin', path: '/users', body: 'admins',
        matchQuery: [{ key: 'role', op: 'equals', value: 'admin' }] }),
      makeRoute({ id: 'all',   path: '/users', body: 'everyone' }),
    ]);
    cleanup.push(mock.id);
    await startMock(mock);
    expect((await hit(port, '/users?role=admin')).text).toBe('admins');
    expect((await hit(port, '/users?role=guest')).text).toBe('everyone');
    expect((await hit(port, '/users')).text).toBe('everyone');
  });

  it('matches on a request header (case-insensitive key)', async () => {
    const port = nextPort();
    const mock = makeMock(port, [
      makeRoute({ id: 'v2', path: '/data', body: 'v2',
        matchHeaders: [{ key: 'X-Api-Version', op: 'equals', value: '2' }] }),
      makeRoute({ id: 'v1', path: '/data', body: 'v1' }),
    ]);
    cleanup.push(mock.id);
    await startMock(mock);
    const r2 = await fetch(`http://127.0.0.1:${port}/data`, { headers: { 'x-api-version': '2' } });
    expect(await r2.text()).toBe('v2');
    const r1 = await fetch(`http://127.0.0.1:${port}/data`, { headers: { 'x-api-version': '1' } });
    expect(await r1.text()).toBe('v1');
  });

  it('present and absent header operators', async () => {
    const port = nextPort();
    const mock = makeMock(port, [
      makeRoute({ id: 'authed', path: '/r', body: 'authed',
        matchHeaders: [{ key: 'authorization', op: 'present' }] }),
      makeRoute({ id: 'anon',   path: '/r', body: 'anon',
        matchHeaders: [{ key: 'authorization', op: 'absent' }] }),
    ]);
    cleanup.push(mock.id);
    await startMock(mock);
    const authed = await fetch(`http://127.0.0.1:${port}/r`, { headers: { authorization: 'Bearer x' } });
    expect(await authed.text()).toBe('authed');
    const anon = await fetch(`http://127.0.0.1:${port}/r`);
    expect(await anon.text()).toBe('anon');
  });

  it('matches a substring of the raw body', async () => {
    const port = nextPort();
    const mock = makeMock(port, [
      makeRoute({ id: 'hit', method: 'POST', path: '/b', body: 'matched',
        matchBody: [{ op: 'contains', value: 'needle' }] }),
      makeRoute({ id: 'miss', method: 'POST', path: '/b', body: 'fallback' }),
    ]);
    cleanup.push(mock.id);
    await startMock(mock);
    expect((await hit(port, '/b', 'POST', 'a needle here')).text).toBe('matched');
    expect((await hit(port, '/b', 'POST', 'nothing')).text).toBe('fallback');
  });

  it('matches a JSON body by jsonpath value', async () => {
    const port = nextPort();
    const mock = makeMock(port, [
      makeRoute({ id: 'premium', method: 'POST', path: '/orders', body: 'premium',
        matchBody: [{ op: 'jsonpath', path: 'plan', value: 'premium' }] }),
      makeRoute({ id: 'basic',   method: 'POST', path: '/orders', body: 'basic' }),
    ]);
    cleanup.push(mock.id);
    await startMock(mock);
    expect((await hit(port, '/orders', 'POST', '{"plan":"premium"}')).text).toBe('premium');
    expect((await hit(port, '/orders', 'POST', '{"plan":"free"}')).text).toBe('basic');
  });

  it('jsonpath without a value asserts presence', async () => {
    const port = nextPort();
    const mock = makeMock(port, [
      makeRoute({ id: 'has', method: 'POST', path: '/c', body: 'has-token',
        matchBody: [{ op: 'jsonpath', path: 'auth.token' }] }),
      makeRoute({ id: 'no',  method: 'POST', path: '/c', body: 'no-token' }),
    ]);
    cleanup.push(mock.id);
    await startMock(mock);
    expect((await hit(port, '/c', 'POST', '{"auth":{"token":"abc"}}')).text).toBe('has-token');
    expect((await hit(port, '/c', 'POST', '{"auth":{}}')).text).toBe('no-token');
  });

  it('a route with an unsatisfied condition 404s when nothing else matches', async () => {
    const port = nextPort();
    const mock = makeMock(port, [
      makeRoute({ id: 'only', path: '/g', body: 'ok',
        matchQuery: [{ key: 'token', op: 'present' }] }),
    ]);
    cleanup.push(mock.id);
    await startMock(mock);
    expect((await hit(port, '/g?token=1')).status).toBe(200);
    expect((await hit(port, '/g')).status).toBe(404);
  });

  it('priority lets a conditional stub win regardless of array order', async () => {
    const port = nextPort();
    const mock = makeMock(port, [
      makeRoute({ id: 'catchall', path: '/x', body: 'catchall' }),            // first, unset priority
      makeRoute({ id: 'cond', path: '/x', body: 'cond', priority: 1,
        matchQuery: [{ key: 'flag', op: 'equals', value: 'on' }] }),
    ]);
    cleanup.push(mock.id);
    await startMock(mock);
    expect((await hit(port, '/x?flag=on')).text).toBe('cond');       // condition met -> priority wins
    expect((await hit(port, '/x?flag=off')).text).toBe('catchall');  // condition fails -> fallback
  });
});
