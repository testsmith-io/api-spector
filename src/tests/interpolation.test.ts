// Copyright (c) 2024-2026 Testsmith.io
// SPDX-License-Identifier: MIT

import { describe, it, expect } from 'vitest';
import { interpolate, buildUrl, mergeVars, buildDynamicVars, resolveDataRow } from '../main/interpolation';
import type { KeyValuePair } from '../shared/types';

// interpolate

describe('interpolate', () => {
  it('replaces a single variable', () => {
    expect(interpolate('hello {{name}}', { name: 'world' })).toBe('hello world');
  });

  it('replaces multiple variables', () => {
    expect(interpolate('{{a}}-{{b}}', { a: 'foo', b: 'bar' })).toBe('foo-bar');
  });

  it('leaves unknown variables as-is', () => {
    expect(interpolate('{{unknown}}', {})).toBe('{{unknown}}');
  });

  it('renders an optional {{var?}} empty when missing, keeps its value when present', () => {
    expect(interpolate('{{consumer?}}', {})).toBe('');
    expect(interpolate('a{{consumer?}}b', {})).toBe('ab');
    expect(interpolate('{{consumer?}}', { consumer: '{"a":1}' })).toBe('{"a":1}');
    expect(interpolate('{{ consumer ?}}', { consumer: 'x' })).toBe('x');
    // without the marker, a missing var is still left literal
    expect(interpolate('{{consumer}}', {})).toBe('{{consumer}}');
  });

  it('handles variables with surrounding whitespace in the key', () => {
    expect(interpolate('{{ name }}', { name: 'world' })).toBe('world');
  });

  it('returns the string unchanged when there are no placeholders', () => {
    expect(interpolate('no variables here', { name: 'world' })).toBe('no variables here');
  });

  it('handles empty string', () => {
    expect(interpolate('', { name: 'world' })).toBe('');
  });

  it('replaces the same variable appearing multiple times', () => {
    expect(interpolate('{{x}} and {{x}}', { x: 'yes' })).toBe('yes and yes');
  });

  it('replaces variables inside a URL', () => {
    const result = interpolate('https://{{host}}/api/{{version}}', { host: 'example.com', version: 'v2' });
    expect(result).toBe('https://example.com/api/v2');
  });
});

// buildUrl

describe('buildUrl', () => {
  function p(key: string, value: string, enabled = true): KeyValuePair {
    return { key, value, enabled };
  }

  it('returns the interpolated URL when no params', () => {
    expect(buildUrl('https://{{host}}', [], { host: 'api.example.com' }))
      .toBe('https://api.example.com');
  });

  it('appends enabled params as query string', () => {
    const url = buildUrl('https://example.com', [p('foo', 'bar')], {});
    expect(url).toBe('https://example.com?foo=bar');
  });

  it('appends multiple params joined with &', () => {
    const url = buildUrl('https://example.com', [p('a', '1'), p('b', '2')], {});
    expect(url).toBe('https://example.com?a=1&b=2');
  });

  it('uses & when URL already contains ?', () => {
    const url = buildUrl('https://example.com?existing=1', [p('foo', 'bar')], {});
    expect(url).toBe('https://example.com?existing=1&foo=bar');
  });

  it('skips disabled params', () => {
    const url = buildUrl('https://example.com', [p('a', '1', false), p('b', '2')], {});
    expect(url).toBe('https://example.com?b=2');
  });

  it('skips params with empty keys', () => {
    const url = buildUrl('https://example.com', [p('', 'value')], {});
    expect(url).toBe('https://example.com');
  });

  it('interpolates variables in param values', () => {
    const url = buildUrl('https://example.com', [p('token', '{{authToken}}')], { authToken: 'abc123' });
    expect(url).toBe('https://example.com?token=abc123');
  });

  it('URL-encodes param values', () => {
    const url = buildUrl('https://example.com', [p('q', 'hello world')], {});
    expect(url).toBe('https://example.com?q=hello%20world');
  });

  it('substitutes path parameters into the URL via {{name}}', () => {
    const pathRow: KeyValuePair = { key: 'id', value: '42', enabled: true, paramType: 'path' };
    const url = buildUrl('https://example.com/pets/{{id}}', [pathRow], {});
    expect(url).toBe('https://example.com/pets/42');
  });

  it('mixes path and query parameters in a single request', () => {
    const rows: KeyValuePair[] = [
      { key: 'id',    value: '7',  enabled: true, paramType: 'path' },
      { key: 'limit', value: '20', enabled: true },
    ];
    const url = buildUrl('https://example.com/pets/{{id}}', rows, {});
    expect(url).toBe('https://example.com/pets/7?limit=20');
  });

  it('substitutes [name] path placeholders from a path row', () => {
    const rows: KeyValuePair[] = [
      { key: 'id',      value: '42', enabled: true, paramType: 'path' },
      { key: 'orderId', value: '9',  enabled: true, paramType: 'path' },
    ];
    const url = buildUrl('https://example.com/users/[id]/orders/[orderId]', rows, {});
    expect(url).toBe('https://example.com/users/42/orders/9');
  });

  it('resolves a [name] path placeholder from an environment variable', () => {
    const url = buildUrl('https://example.com/pets/[id]', [], { id: '7' });
    expect(url).toBe('https://example.com/pets/7');
  });

  it('substitutes {name} (OpenAPI/Swagger) path placeholders', () => {
    const rows: KeyValuePair[] = [{ key: 'id', value: '42', enabled: true, paramType: 'path' }];
    expect(buildUrl('https://example.com/users/{id}', rows, {})).toBe('https://example.com/users/42');
  });

  it('resolves {name} without disturbing {{variable}} tokens', () => {
    const url = buildUrl('https://{{host}}/users/{id}', [], { host: 'api.example.com', id: '9' });
    expect(url).toBe('https://api.example.com/users/9');
  });

  it('leaves an unresolved [name] placeholder as-is', () => {
    const url = buildUrl('https://example.com/pets/[missing]', [], {});
    expect(url).toBe('https://example.com/pets/[missing]');
  });

  it('does not treat an IPv6 host or :port as a path placeholder', () => {
    const url = buildUrl('http://[::1]:8080/pets/[id]', [{ key: 'id', value: '5', enabled: true, paramType: 'path' }], {});
    expect(url).toBe('http://[::1]:8080/pets/5');
  });

  it('path parameter overrides an environment variable of the same name', () => {
    const rows: KeyValuePair[] = [
      { key: 'id', value: '99', enabled: true, paramType: 'path' },
    ];
    const url = buildUrl('https://example.com/pets/{{id}}', rows, { id: '1' });
    expect(url).toBe('https://example.com/pets/99');
  });

  it('disabled path parameter falls through to env variable', () => {
    const rows: KeyValuePair[] = [
      { key: 'id', value: '99', enabled: false, paramType: 'path' },
    ];
    const url = buildUrl('https://example.com/pets/{{id}}', rows, { id: '1' });
    expect(url).toBe('https://example.com/pets/1');
  });

  it('row key matching a URL template token substitutes even without paramType=path', () => {
    // Regression: a row added through the UI defaults to query, but if its
    // key matches a {{name}} token in the URL template, treat it as a path
    // substitution rather than appending it as a query string parameter.
    const rows = [{ key: 'id', value: '42', enabled: true }] as KeyValuePair[];
    const url = buildUrl('https://example.com/brands/{{id}}', rows, {});
    expect(url).toBe('https://example.com/brands/42');
  });

  it('row matching URL token with value referencing an env var resolves through the chain', () => {
    const rows = [{ key: 'id', value: '{{petId}}', enabled: true }] as KeyValuePair[];
    const url = buildUrl('https://example.com/brands/{{id}}', rows, { petId: '99' });
    expect(url).toBe('https://example.com/brands/99');
  });

  it('does not duplicate a matching row into the query string', () => {
    const rows = [{ key: 'id', value: '42', enabled: true }] as KeyValuePair[];
    const url = buildUrl('https://example.com/brands/{{id}}', rows, {});
    expect(url).not.toContain('?');
  });
});

// mergeVars

describe('mergeVars', () => {
  it('merges all scopes', () => {
    const result = mergeVars({ env: 'e' }, { col: 'c' }, { glob: 'g' });
    expect(result).toMatchObject({ env: 'e', col: 'c', glob: 'g' });
  });

  it('local vars override all other scopes', () => {
    const result = mergeVars({ key: 'env' }, { key: 'col' }, { key: 'glob' }, { key: 'local' });
    expect(result.key).toBe('local');
  });

  it('collection vars override environment and globals', () => {
    const result = mergeVars({ key: 'env' }, { key: 'col' }, { key: 'glob' });
    expect(result.key).toBe('col');
  });

  it('environment vars override globals but lose to collection', () => {
    expect(mergeVars({ key: 'env' }, {}, { key: 'glob' }).key).toBe('env');
    expect(mergeVars({ key: 'env' }, { key: 'col' }, {}).key).toBe('col');
  });

  it('resolves the full precedence chain low->high: dynamic < global < env < collection < folder < local', () => {
    const dynamic = { k: 'dynamic' };
    const globals = { k: 'global' };
    const collection = { k: 'collection' };
    const env = { k: 'env' };
    const folder = { k: 'folder' };
    const local = { k: 'local' };
    // mergeVars(env, collection, globals, local, dynamic, folder)
    expect(mergeVars({}, {}, globals, {}, dynamic).k).toBe('global');
    expect(mergeVars(env, {}, globals, {}, dynamic).k).toBe('env');
    expect(mergeVars(env, collection, globals, {}, dynamic).k).toBe('collection');
    expect(mergeVars(env, collection, globals, {}, dynamic, folder).k).toBe('folder');
    expect(mergeVars(env, collection, globals, local, dynamic, folder).k).toBe('local');
  });

  it('collection vars override globals', () => {
    const result = mergeVars({}, { key: 'col' }, { key: 'glob' });
    expect(result.key).toBe('col');
  });

  it('handles empty scopes', () => {
    const result = mergeVars({}, {}, {});
    expect(result).toEqual({});
  });
});

// resolveDataRow (variables + faker in collection/folder data tables)

describe('resolveDataRow', () => {
  it('resolves {{variable}} references in cell values', async () => {
    await buildDynamicVars(); // primes the expression context
    const scope = mergeVars({}, { baseUrl: 'https://api.example.com' }, {}, {}, {});
    const out = resolveDataRow({ url: '{{baseUrl}}/users', name: 'literal' }, scope);
    expect(out.url).toBe('https://api.example.com/users');
    expect(out.name).toBe('literal');
  });

  it('resolves built-in dynamic vars and faker expressions in cells', async () => {
    const dyn = await buildDynamicVars();
    const scope = mergeVars({}, {}, {}, {}, dyn);
    const out = resolveDataRow(
      { email: '{{$randomEmail}}', first: '{{faker.person.firstName()}}' },
      scope,
    );
    expect(out.email).toContain('@');
    expect(out.email).not.toContain('{{');
    expect(out.first.length).toBeGreaterThan(0);
    expect(out.first).not.toContain('{{');
  });

  it('leaves unknown tokens untouched', async () => {
    await buildDynamicVars();
    const out = resolveDataRow({ x: '{{nope}}' }, mergeVars({}, {}, {}, {}, {}));
    expect(out.x).toBe('{{nope}}');
  });
});
