// Copyright (c) 2024-2026 Testsmith.io
// SPDX-License-Identifier: MIT

// The {{…}} body-editor completion groups variables by where they come from
// (a section header per scope, nearest scope first), lists the $dynamic
// built-ins as their own group, and keeps expression starters last.

import { describe, it, expect } from 'vitest';
import { EditorState } from '@codemirror/state';
import { CompletionContext, type CompletionSection } from '@codemirror/autocomplete';
import { makeVarCompletionSource } from '../renderer/src/components/RequestBuilder/atCompletions';
import { DYNAMIC_VAR_NAMES } from '../renderer/src/components/RequestBuilder/atCompletions';

const sectionName = (s: CompletionSection | string | undefined): string | undefined =>
  typeof s === 'string' ? s : s?.name;

function complete(text: string, names: string[], scopeOf: Record<string, string>) {
  const state = EditorState.create({ doc: text });
  const ctx = new CompletionContext(state, text.length, false);
  const res = makeVarCompletionSource(names, scopeOf as never)(ctx);
  return res?.options ?? [];
}

describe('{{}} variable completion grouping', () => {
  const names = ['baseUrl', 'token', 'reqId'];
  const scopeOf = { baseUrl: 'environment', token: 'collection', reqId: 'request' };

  it('tags each variable with its scope as the section header', () => {
    const opts = complete('{{', names, scopeOf);
    const sec = Object.fromEntries(opts.map(o => [o.label, sectionName(o.section)]));
    expect(sec.baseUrl).toBe('environment');
    expect(sec.token).toBe('collection');
    expect(sec.reqId).toBe('request');
  });

  it('orders user scopes before the $dynamic group', () => {
    const opts = complete('{{', names, scopeOf);
    const labels = opts.map(o => o.label);
    const firstDynamic = labels.findIndex(l => l.startsWith('$'));
    // every user var appears before the first dynamic entry
    for (const n of names) expect(labels.indexOf(n)).toBeLessThan(firstDynamic);
    // request scope (nearest) sorts ahead of collection, which is ahead of env
    expect(labels.indexOf('reqId')).toBeLessThan(labels.indexOf('token'));
    expect(labels.indexOf('token')).toBeLessThan(labels.indexOf('baseUrl'));
  });

  it('puts the $dynamic built-ins in a dynamic section', () => {
    const opts = complete('{{', names, scopeOf);
    const uuid = opts.find(o => o.label === '$uuid');
    expect(uuid).toBeTruthy();
    expect(sectionName(uuid!.section)).toBe('dynamic');
    // all built-ins are offered
    expect(opts.filter(o => o.label.startsWith('$')).length).toBe(DYNAMIC_VAR_NAMES.length);
  });

  it('offers faker/dayjs starters last, in the function section', () => {
    const opts = complete('{{', names, scopeOf);
    const faker = opts.find(o => o.label === 'faker');
    expect(sectionName(faker!.section)).toBe('function');
  });

  it('filters by the typed query', () => {
    const opts = complete('{{tok', names, scopeOf);
    expect(opts.map(o => o.label)).toContain('token');
    expect(opts.map(o => o.label)).not.toContain('baseUrl');
  });

  // Applying a completion must reuse a `}}` already after the cursor rather than
  // appending a second pair (the reported {{var}}}} bug).
  const applied = (doc: string, from: number, to: number, label: string): string => {
    const opts = complete(doc.slice(0, to), names, scopeOf);
    const apply = opts.find(o => o.label === label)!.apply as
      (v: unknown, c: unknown, f: number, t: number) => void;
    const state = EditorState.create({ doc });
    let spec: Parameters<typeof state.update>[0] | undefined;
    apply({ state, dispatch: (t: unknown) => { spec = t as never; } }, {}, from, to);
    return state.update(spec!).state.doc.toString();
  };

  it('does not double the closing braces when }} already follows', () => {
    // {{tok|}}  -> accept "token" -> {{token}}  (not {{token}}}} )
    expect(applied('{{tok}}', 2, 5, 'token')).toBe('{{token}}');
  });

  it('adds the closing braces when none follow', () => {
    // {{tok|   -> accept "token" -> {{token}}
    expect(applied('{{tok', 2, 5, 'token')).toBe('{{token}}');
  });
});
