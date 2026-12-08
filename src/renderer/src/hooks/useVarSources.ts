// Copyright (c) 2024-2026 Testsmith.io
// SPDX-License-Identifier: MIT

import { useMemo } from 'react';
import { useStore } from '../store';
import { useActiveEnvironment } from './useActiveEnvironment';
import { collectFolderVars } from '../../../shared/folder-tree';
import { scopeRank, type VarScope } from '../lib/varScopes';
import type { Folder } from '../../../shared/types';

// sp.<scope>.set("key", …) calls in scripts — captures the target scope so a
// script-defined variable is labelled by the scope it writes to.
const SCRIPT_SET_RE = /\bsp\.(variables|collectionVariables|environment|globals|folder)\.set\(\s*["']([^"']+)["']/g;

const API_SCOPE: Record<string, VarScope> = {
  variables: 'request',
  collectionVariables: 'collection',
  environment: 'environment',
  globals: 'global',
  folder: 'folder',
};

function eachScriptVar(script: string | undefined, fn: (key: string, scope: VarScope) => void): void {
  if (!script) return;
  SCRIPT_SET_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = SCRIPT_SET_RE.exec(script)) !== null) fn(m[2], API_SCOPE[m[1]]);
}

export interface VarSources {
  /** User-scope variable names (NOT $dynamic), ordered by scope then alpha. */
  readonly names: string[]
  /** name -> the scope its value resolves from (the hover value's source). */
  readonly scopeOf: Record<string, VarScope>
}

/** Variables visible in the current request scope, each tagged with where it
 *  comes from. Scope is assigned in the runner's precedence order (global <
 *  env < collection < folder < request; later wins) so the label matches the
 *  value shown on hover. Declared-but-unresolved names (data-set columns,
 *  script `.set` keys) fill in only where a resolved value hasn't claimed them. */
export function useVarSources(): VarSources {
  const activeCollectionId = useStore(s => s.activeCollectionId);
  const collections        = useStore(s => s.collections);
  const globals            = useStore(s => s.globals);
  const session            = useStore(s => s.sessionScriptVars);
  const activeTabId        = useStore(s => s.activeTabId);
  const tabs               = useStore(s => s.tabs);
  const activeEnv          = useActiveEnvironment();

  return useMemo(() => {
    const scopeOf: Record<string, VarScope> = {};
    // `overwrite` off lets lower-confidence, declared-only names fill gaps
    // without clobbering a scope a resolved value already set.
    const put = (keys: Iterable<string>, scope: VarScope, overwrite = true) => {
      for (const k of keys) if (k && (overwrite || !(k in scopeOf))) scopeOf[k] = scope;
    };

    // Resolved values, lowest precedence first (later wins — mirrors useVarValues).
    put(Object.keys(globals), 'global');
    put(Object.keys(session.globals), 'global');

    put((activeEnv?.variables ?? []).filter(v => v.enabled && v.key).map(v => v.key), 'environment');
    put(Object.keys(session.env), 'environment');

    const tab = tabs.find(x => x.id === activeTabId);
    const tabCol = tab?.collectionId ? collections[tab.collectionId]?.data : undefined;
    const activeReq = tab?.requestId && tabCol ? tabCol.requests[tab.requestId] : undefined;

    if (activeCollectionId) {
      const col = collections[activeCollectionId]?.data;
      if (col) put(Object.keys(col.collectionVariables ?? {}), 'collection');
    }
    put(Object.keys(session.collection), 'collection');

    if (activeReq && tabCol) put(Object.keys(collectFolderVars(tabCol.rootFolder, activeReq.id)), 'folder');
    put(Object.keys(session.folder), 'folder');

    if (activeReq) {
      put(Object.keys(activeReq.variables ?? {}), 'request');
      if (tab?.exampleId) {
        const ex = activeReq.examples?.find(e => e.id === tab.exampleId);
        if (ex?.request?.variables) put(Object.keys(ex.request.variables), 'request');
      }
    }

    // Declared-but-maybe-unset names: data-set columns and script `.set` keys.
    // Fill only where nothing resolved already claimed the name.
    if (activeCollectionId) {
      const col = collections[activeCollectionId]?.data;
      if (col) {
        put((col.dataSet?.columns ?? []).filter(Boolean) as string[], 'data', false);
        eachScriptVar(col.preRequestScript,  (k, s) => put([k], s, false));
        eachScriptVar(col.postRequestScript, (k, s) => put([k], s, false));
        const walk = (f: Folder): void => {
          put((f.dataSet?.columns ?? []).filter(Boolean) as string[], 'data', false);
          eachScriptVar(f.preRequestScript,  (k, s) => put([k], s, false));
          eachScriptVar(f.postRequestScript, (k, s) => put([k], s, false));
          f.folders.forEach(walk);
        };
        walk(col.rootFolder);
        for (const req of Object.values(col.requests)) {
          eachScriptVar(req.preRequestScript,  (k, s) => put([k], s, false));
          eachScriptVar(req.postRequestScript, (k, s) => put([k], s, false));
        }
      }
    }

    const names = Object.keys(scopeOf).sort((a, b) =>
      scopeRank(scopeOf[a]) - scopeRank(scopeOf[b]) || a.localeCompare(b));

    return { names, scopeOf };
  }, [activeEnv, activeCollectionId, collections, globals, session, activeTabId, tabs]);
}
