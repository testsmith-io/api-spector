// Copyright (c) 2024-2026 Testsmith.io
// SPDX-License-Identifier: MIT

// Where a {{variable}} comes from. Drives the source label and the grouping/
// ordering of the {{…}} autocomplete popup (VarInput + the body editor). Pure,
// no React/store imports, so the node-side completion tests can load it.

export type VarScope =
  | 'param'        // field-local (e.g. a request's own path/query params)
  | 'request'      // request-level variables
  | 'folder'       // folder variables on the request's path
  | 'collection'   // collection variables
  | 'environment'  // active environment (incl. inherited)
  | 'global'       // globals
  | 'data'         // data-set column (per-row placeholder)
  | 'dynamic'      // built-in $dynamic generator ($uuid, $timestamp, …)
  | 'function';    // expression starter (faker, dayjs)

// Display order (index = section rank). Nearest scope to the request first;
// the generated groups (dynamic / function) come last.
export const SCOPE_ORDER: VarScope[] = [
  'param', 'request', 'folder', 'collection', 'environment', 'global', 'data', 'dynamic', 'function',
];

// Short human label shown next to each suggestion ("where it comes from").
export const SCOPE_LABEL: Record<VarScope, string> = {
  param:       'param',
  request:     'request',
  folder:      'folder',
  collection:  'collection',
  environment: 'environment',
  global:      'global',
  data:        'data set',
  dynamic:     'dynamic',
  function:    'function',
};

export function scopeRank(scope: VarScope): number {
  const i = SCOPE_ORDER.indexOf(scope);
  return i === -1 ? SCOPE_ORDER.length : i;
}

// Tailwind text-color class per scope, so the source is identifiable by colour
// (not just the label). Each scope gets a distinct, AA-contrast hue on both themes.
export const SCOPE_COLOR: Record<VarScope, string> = {
  param:       'text-pink-400',
  request:     'text-emerald-400',
  folder:      'text-amber-400',
  collection:  'text-sky-400',
  environment: 'text-violet-400',
  global:      'text-cyan-400',
  data:        'text-teal-300',
  dynamic:     'text-fuchsia-400',
  function:    'text-orange-400',
};

// Same palette as hex, for the CodeMirror popup's section headers (which render
// outside Tailwind's reach, as plain DOM). Keep in sync with SCOPE_COLOR.
export const SCOPE_HEX: Record<VarScope, string> = {
  param:       '#f472b6',
  request:     '#34d399',
  folder:      '#fbbf24',
  collection:  '#38bdf8',
  environment: '#a78bfa',
  global:      '#22d3ee',
  data:        '#5eead4',
  dynamic:     '#e879f9',
  function:    '#fb923c',
};
