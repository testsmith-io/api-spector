// Copyright (c) 2024-2026 Testsmith.io
// SPDX-License-Identifier: MIT

import type { StateCreator } from 'zustand';
import { v4 as uuidv4 } from 'uuid';
import type {
  ApiRequest,
  AuthConfig,
  ChildRef,
  Collection,
  DataSet,
  Folder,
  KeyValuePair,
  RequestExample,
  ResponsePayload,
  TlsSettings,
} from '../../../../shared/types';
import { uniqueName, colRelPath } from '../../../../shared/naming-utils';
import {
  cloneAndReId,
  collectRequestIds,
  findFolder,
  findFolderContaining,
  findFolderParent,
  findFolderPath,
  orderedChildren,
  reIdFolderTree,
  removeFolderById,
  removeFromFolder,
  sortChildOrder,
} from '../../../../shared/folder-tree';
import { makeTab, protocolFor, syncPanelsToActiveTab } from './tabs-slice';
import { generateSecurityTests } from '../../../../shared/security-tests';
import type { FullState } from '../index';

// Helpers

function makeRequest(override: Partial<ApiRequest> = {}): ApiRequest {
  return {
    id: uuidv4(),
    name: 'New Request',
    method: 'GET',
    url: '',
    headers: [],
    params: [],
    auth: { type: 'none' },
    body: { mode: 'none' },
    ...override,
  };
}

/** Folder name unique among its siblings, appending " 2", " 3", … if taken.
 *  `exclude` skips one folder (the one being renamed/moved) from the clash check. */
function uniqueFolderName(parent: Folder, desired: string, exclude?: string): string {
  const taken = new Set(parent.folders.filter(f => f.id !== exclude).map(f => f.name));
  if (!taken.has(desired)) return desired;
  for (let i = 2; ; i++) {
    const candidate = `${desired} ${i}`;
    if (!taken.has(candidate)) return candidate;
  }
}

function makeCollection(name: string): Collection {
  return {
    version: '1.0',
    id: uuidv4(),
    name,
    description: '',
    rootFolder: { id: uuidv4(), name: 'root', description: '', folders: [], requestIds: [] },
    requests: {},
  };
}

// Slice

export interface CollectionsSliceState {
  collections: Record<string, { relPath: string; data: Collection; dirty: boolean }>
}

export interface CollectionsSliceActions {
  loadCollection: (relPath: string, data: Collection) => void
  markCollectionClean: (id: string) => void

  // Collection CRUD
  addCollection: (name: string) => void
  /** Insert a fully-built collection and register it in the workspace. Returns its id. */
  addCollectionObject: (data: Collection) => string
  renameCollection: (id: string, name: string) => void
  deleteCollection: (id: string) => void
  /** Toggle whether a collection is excluded from workspace/CI runs. */
  toggleCollectionDisabled: (id: string) => void
  /** Toggle whether a folder (and its subtree) is excluded from runs. */
  toggleFolderDisabled: (collectionId: string, folderId: string) => void
  /** Set (or clear, with undefined) a folder-level lifecycle hook type. */
  setFolderHookType: (collectionId: string, folderId: string, hookType: Folder['hookType']) => void

  duplicateCollection: (id: string) => void

  // Merge a folder tree into an existing collection, re-IDing every folder and
  // request to avoid collisions. Used by importers' "merge into existing".
  mergeIntoCollection: (
    collectionId: string,
    sourceFolder: Folder,
    sourceRequests: Record<string, ApiRequest>,
  ) => void

  // Folder CRUD
  addFolder: (collectionId: string, parentFolderId: string, name: string) => void
  renameFolder: (collectionId: string, folderId: string, name: string) => void
  deleteFolder: (collectionId: string, folderId: string) => void
  duplicateFolder: (collectionId: string, folderId: string) => void

  // Request CRUD
  addRequest: (collectionId: string, folderId: string) => string
  updateRequest: (id: string, patch: Partial<ApiRequest>) => void
  renameRequest: (id: string, name: string) => void
  deleteRequest: (collectionId: string, id: string) => void
  duplicateRequest: (collectionId: string, id: string) => void
  /** Generate OWASP security tests for a request into its folder; returns the count added. */
  addSecurityTests: (collectionId: string, requestId: string) => number
  moveRequest: (srcCollectionId: string, requestId: string, destCollectionId: string, destFolderId: string, destIndex?: number) => void
  /** Copy a request into another folder/collection; the copy gets a fresh id, keeps the name. */
  copyRequest: (srcCollectionId: string, requestId: string, destCollectionId: string, destFolderId: string, destIndex?: number) => void
  moveFolder: (collectionId: string, folderId: string, destParentFolderId: string, destIndex?: number) => void
  /** Move a request or sub-folder to a position among a folder's interleaved children. Same-collection only. */
  reorderChild: (collectionId: string, ref: ChildRef, destParentFolderId: string, destIndex: number) => void
  /** Sort a folder's interleaved children alphabetically; pass rootFolder id for the top level. */
  sortChildren: (collectionId: string, folderId: string) => void

  // Request examples (Postman/Bruno-style saved request/response snapshots)
  addExample: (requestId: string, snapshot: { name?: string; request?: Partial<ApiRequest>; response?: ResponsePayload | null }) => string | null
  /** Add an example seeded from the request's current payload (no response). */
  addExampleFromRequest: (requestId: string) => string | null
  updateExampleRequest: (requestId: string, exampleId: string, patch: Partial<ApiRequest>) => void
  updateExampleResponse: (requestId: string, exampleId: string, response: ResponsePayload | null) => void
  renameExample: (requestId: string, exampleId: string, name: string) => void
  deleteExample: (requestId: string, exampleId: string) => void
  duplicateExample: (requestId: string, exampleId: string) => void
  /** Move example `fromId` to the position of `toId` within a request's examples. */
  reorderExample: (requestId: string, fromId: string, toId: string) => void
  /** Sort a request's examples alphabetically by name (case-insensitive). */
  sortExamples: (requestId: string) => void
  openExample: (requestId: string, collectionId: string, exampleId: string) => void

  // Tags
  updateFolderTags: (collectionId: string, folderId: string, tags: string[]) => void
  updateRequestTags: (requestId: string, tags: string[]) => void

  // Folder settings (auth & headers)
  updateFolder: (collectionId: string, folderId: string, patch: Partial<Folder>) => void

  // Inherited auth/headers selector
  getInheritedAuthAndHeaders: (requestId: string) => { auth: AuthConfig | null; headers: KeyValuePair[] }
  /** Merge the folder-chain variables for a request (inner folders override). */
  getInheritedVariables: (requestId: string) => Record<string, string>

  // Collection dataset
  updateCollectionDataSet: (id: string, ds: DataSet) => void

  // Collection TLS
  updateCollectionTls: (id: string, tls: TlsSettings | undefined) => void
  updateCollectionAuthAndHeaders: (id: string, auth: AuthConfig, headers: KeyValuePair[]) => void
  updateCollectionScripts: (id: string, preRequestScript: string | undefined, postRequestScript: string | undefined) => void
  updateCollectionDescription: (id: string, description: string) => void
  updateCollectionVariables: (id: string, variables: Record<string, string>, disabled?: Record<string, string>) => void
  /** Upsert a single collection variable (used by the OAuth2 "store token in a
   *  variable" option). Marks the collection dirty so autosave persists it. */
  upsertCollectionVar: (collectionId: string, key: string, value: string) => void
  /** Upsert a single folder variable. Marks the owning collection dirty. */
  upsertFolderVar: (collectionId: string, folderId: string, key: string, value: string) => void
}

export type CollectionsSlice = CollectionsSliceState & CollectionsSliceActions

/** The collection id that owns `requestId`. Request ids can collide across
 *  collections (import/clone reuses them), so when the active tab is on this
 *  request we prefer ITS collection - keeping the on-screen copy and the one
 *  edits land on the same object. Otherwise fall back to the first collection
 *  that holds the id (unchanged behaviour for unique ids). */
function ownerCollectionId(get: () => FullState, requestId: string): string | undefined {
  const st = get();
  const tab = st.tabs.find(t => t.id === st.activeTabId);
  if (tab?.requestId === requestId && tab.collectionId && st.collections[tab.collectionId]?.data.requests[requestId]) {
    return tab.collectionId;
  }
  return Object.keys(st.collections).find(k => st.collections[k].data.requests[requestId]);
}

export const createCollectionsSlice: StateCreator<
  FullState,
  [['zustand/immer', never]],
  [],
  CollectionsSlice
> = (set, get) => ({
  collections: {},

  loadCollection: (relPath, data) => set(s => {
    // Backfill required fields a hand-edited collection may omit.
    for (const req of Object.values(data.requests)) {
      if (!req.headers) req.headers = [];
      if (!req.params) req.params = [];
      if (!req.body) req.body = { mode: 'none' };
      if (!req.auth) req.auth = { type: 'none' };
      // Migration: pre-`soap`-protocol requests were identified by body.mode alone.
      if (!req.protocol && req.body.mode === 'soap') req.protocol = 'soap';
      // Migration: the endpoint is now parent-owned and shared by all examples.
      // Drop any url an older file stored on an example override; the example
      // inherits the request's url at merge time. Loading stays non-destructive
      // on disk (it is only rewritten on the next save).
      for (const ex of req.examples ?? []) {
        if (ex.request && 'url' in ex.request) delete ex.request.url;
      }
    }
    // Ensure every folder has required arrays
    function sanitizeFolder(f: Folder) {
      if (!f.folders) f.folders = [];
      if (!f.requestIds) f.requestIds = [];
      f.folders.forEach(sanitizeFolder);
    }
    sanitizeFolder(data.rootFolder);
    // Warn when this collection reuses a request id already held by another loaded
    // collection. Ids are meant to be unique; import/clone can duplicate them, which
    // makes a request look un-editable (edits and the on-screen copy can diverge).
    // Edits are disambiguated by the active tab's collection (see ownerCollectionId),
    // but a collision is worth surfacing - re-importing regenerates ids.
    const dupeIds = Object.keys(data.requests).filter(rid =>
      Object.entries(s.collections).some(([cid, c]) => cid !== data.id && c.data.requests[rid]));
    if (dupeIds.length) {
      console.warn(`[collections] "${data.name}" shares request id(s) with another loaded collection: ${dupeIds.join(', ')}.`);
    }
    s.collections[data.id] = { relPath, data, dirty: false };
  }),

  markCollectionClean: (id) => set(s => {
    if (s.collections[id]) s.collections[id].dirty = false;
  }),

  // Collection CRUD
  addCollection: (name) => set(s => {
    const existingNames = Object.values(s.collections).map(c => c.data.name);
    const safeName = uniqueName(name, existingNames);
    const col = makeCollection(safeName);
    const relPath = colRelPath(safeName, col.id);
    s.collections[col.id] = { relPath, data: col, dirty: true };
    s.activeCollectionId = col.id;
    if (s.workspace) s.workspace.collections.push(relPath);
  }),

  addCollectionObject: (data) => {
    let id = data.id;
    set(s => {
      const existingNames = Object.values(s.collections).map(c => c.data.name);
      data.name = uniqueName(data.name, existingNames);
      const relPath = colRelPath(data.name, data.id);
      s.collections[data.id] = { relPath, data, dirty: true };
      s.activeCollectionId = data.id;
      if (s.workspace) s.workspace.collections.push(relPath);
      id = data.id;
    });
    return id;
  },

  renameCollection: (id, name) => set(s => {
    if (!s.collections[id]) return;
    const oldRelPath = s.collections[id].relPath;
    const newRelPath = colRelPath(name, id);
    s.collections[id].data.name = name;
    s.collections[id].relPath = newRelPath;
    s.collections[id].dirty = true;
    if (s.workspace && oldRelPath !== newRelPath) {
      s.workspace.collections = s.workspace.collections.map(p => p === oldRelPath ? newRelPath : p);
    }
  }),

  toggleCollectionDisabled: (id) => set(s => {
    const entry = s.collections[id];
    if (!entry) return;
    entry.data.disabled = !entry.data.disabled;
    entry.dirty = true;
  }),

  toggleFolderDisabled: (collectionId, folderId) => set(s => {
    const col = s.collections[collectionId]?.data;
    if (!col) return;
    const folder = findFolder(col.rootFolder, folderId);
    if (!folder) return;
    folder.disabled = !folder.disabled;
    s.collections[collectionId].dirty = true;
  }),

  setFolderHookType: (collectionId, folderId, hookType) => set(s => {
    const col = s.collections[collectionId]?.data;
    if (!col) return;
    const folder = findFolder(col.rootFolder, folderId);
    if (!folder) return;
    folder.hookType = hookType;
    s.collections[collectionId].dirty = true;
  }),

  duplicateCollection: (id) => set(s => {
    const entry = s.collections[id];
    if (!entry) return;
    const orig = entry.data;
    const existingNames = Object.values(s.collections).map(c => c.data.name);
    const newName = uniqueName(orig.name + ' (copy)', existingNames);
    const newId   = uuidv4();

    // Deep-clone, then re-ID all requests and folders
    const copy: Collection = JSON.parse(JSON.stringify(orig));
    copy.id   = newId;
    copy.name = newName;

    const reqIdMap: Record<string, string> = {};
    Object.keys(copy.requests).forEach(oldReqId => {
      const newReqId = uuidv4();
      reqIdMap[oldReqId] = newReqId;
      copy.requests[newReqId] = { ...copy.requests[oldReqId], id: newReqId };
      delete copy.requests[oldReqId];
    });
    reIdFolderTree(copy.rootFolder, rid => reqIdMap[rid] ?? rid);

    const relPath = colRelPath(newName, newId);
    s.collections[newId] = { relPath, data: copy, dirty: true };
    s.activeCollectionId  = newId;
    if (s.workspace) s.workspace.collections.push(relPath);
  }),

  mergeIntoCollection: (collectionId, sourceFolder, sourceRequests) => set(s => {
    const entry = s.collections[collectionId];
    if (!entry) return;
    const col = entry.data;

    // Deep-clone, then re-ID every folder and request to avoid collisions.
    const cloned = cloneAndReId(sourceFolder, oldId => {
      const newId = uuidv4();
      const srcReq = sourceRequests[oldId];
      if (srcReq) col.requests[newId] = { ...srcReq, id: newId };
      return newId;
    });

    // Append each top-level subfolder into the target's root, preserving the
    // grouping. Direct requests on the source root are wrapped in a folder.
    if (cloned.folders.length > 0) {
      for (const sub of cloned.folders) {
        col.rootFolder.folders.push(sub);
      }
      // Any root-level requests (rare)
      if (cloned.requestIds.length > 0) {
        const wrapper: Folder = {
          id: uuidv4(),
          name: cloned.name || 'Imported',
          description: '',
          folders: [],
          requestIds: cloned.requestIds,
        };
        col.rootFolder.folders.push(wrapper);
      }
    } else {
      // No subfolders: one flat folder
      col.rootFolder.folders.push(cloned);
    }

    entry.dirty = true;
    s.activeCollectionId = collectionId;
  }),

  deleteCollection: (id) => {
    const relPath = get().collections[id]?.relPath;
    // Fire-and-forget disk unlink (idempotent); the store mutation runs regardless.
    if (relPath) {
      window.electron.deleteWorkspaceFile(relPath).catch((err: unknown) => {
        console.warn('deleteCollection: could not remove file', relPath, err);
      });
    }
    set(s => {
      delete s.collections[id];
      if (s.workspace && relPath) {
        s.workspace.collections = s.workspace.collections.filter(p => p !== relPath);
      }
      // Close any tabs belonging to this collection (requests, folder, data)
      s.tabs = s.tabs.filter(t => t.collectionId !== id);
      if (s.activeCollectionId === id) {
        s.activeCollectionId = Object.keys(s.collections)[0] ?? null;
        const hasActiveTab = s.tabs.some(t => t.id === s.activeTabId);
        if (!hasActiveTab) s.activeTabId = s.tabs[0]?.id ?? null;
      }
      syncPanelsToActiveTab(s);
    });
  },

  updateCollectionDataSet: (id, ds) => set(s => {
    if (!s.collections[id]) return;
    s.collections[id].data.dataSet = ds;
    s.collections[id].dirty = true;
  }),

  updateCollectionTls: (id, tls) => set(s => {
    if (!s.collections[id]) return;
    s.collections[id].data.tls = tls;
    s.collections[id].dirty = true;
  }),

  updateCollectionDescription: (id, description) => set(s => {
    if (!s.collections[id]) return;
    s.collections[id].data.description = description;
    s.collections[id].dirty = true;
  }),

  updateCollectionVariables: (id, variables, disabled) => set(s => {
    if (!s.collections[id]) return;
    s.collections[id].data.collectionVariables = variables;
    s.collections[id].data.collectionVariablesDisabled = disabled;
    s.collections[id].dirty = true;
  }),

  upsertCollectionVar: (collectionId, key, value) => set(s => {
    const entry = s.collections[collectionId];
    if (!entry) return;
    entry.data.collectionVariables = { ...(entry.data.collectionVariables ?? {}), [key]: value };
    // Drop any disabled copy of the same key so the new value isn't shadowed.
    if (entry.data.collectionVariablesDisabled && key in entry.data.collectionVariablesDisabled) {
      const { [key]: _removed, ...rest } = entry.data.collectionVariablesDisabled;
      entry.data.collectionVariablesDisabled = rest;
    }
    entry.dirty = true;
  }),

  upsertFolderVar: (collectionId, folderId, key, value) => set(s => {
    const entry = s.collections[collectionId];
    if (!entry) return;
    const folder = findFolder(entry.data.rootFolder, folderId);
    if (!folder) return;
    folder.variables = { ...(folder.variables ?? {}), [key]: value };
    if (folder.variablesDisabled && key in folder.variablesDisabled) {
      const { [key]: _removed, ...rest } = folder.variablesDisabled;
      folder.variablesDisabled = rest;
    }
    entry.dirty = true;
  }),

  updateCollectionAuthAndHeaders: (id, auth, headers) => set(s => {
    if (!s.collections[id]) return;
    s.collections[id].data.auth    = auth;
    s.collections[id].data.headers = headers;
    s.collections[id].dirty = true;
  }),

  updateCollectionScripts: (id, preRequestScript, postRequestScript) => set(s => {
    if (!s.collections[id]) return;
    s.collections[id].data.preRequestScript  = preRequestScript;
    s.collections[id].data.postRequestScript = postRequestScript;
    s.collections[id].dirty = true;
  }),

  // Folder CRUD
  addFolder: (collectionId, parentFolderId, name) => set(s => {
    const col = s.collections[collectionId]?.data;
    if (!col) return;
    const parent = findFolder(col.rootFolder, parentFolderId);
    if (!parent) return;
    parent.folders.push({ id: uuidv4(), name: uniqueFolderName(parent, name), description: '', folders: [], requestIds: [] });
    s.collections[collectionId].dirty = true;
  }),

  renameFolder: (collectionId, folderId, name) => set(s => {
    const col = s.collections[collectionId]?.data;
    if (!col) return;
    const folder = findFolder(col.rootFolder, folderId);
    if (!folder) return;
    // Reject a rename that would collide with a sibling folder.
    const parent = findFolderParent(col.rootFolder, folderId) ?? col.rootFolder;
    if (parent.folders.some(f => f.id !== folderId && f.name === name)) return;
    folder.name = name;
    s.collections[collectionId].dirty = true;
  }),

  duplicateFolder: (collectionId, folderId) => set(s => {
    const col = s.collections[collectionId]?.data;
    if (!col) return;
    const orig = findFolder(col.rootFolder, folderId);
    if (!orig) return;

    // Deep-clone, re-ID all folders, and clone each request under a fresh id.
    const copy = cloneAndReId(orig, oldId => {
      const newId = uuidv4();
      col.requests[newId] = { ...JSON.parse(JSON.stringify(col.requests[oldId])), id: newId };
      return newId;
    });
    // Insert after the original in its parent, with a name unique among siblings.
    const parent = findFolderParent(col.rootFolder, folderId) ?? col.rootFolder;
    copy.name = uniqueFolderName(parent, orig.name + ' (copy)');
    const idx = parent.folders.findIndex(f => f.id === folderId);
    parent.folders.splice(idx + 1, 0, copy);
    s.collections[collectionId].dirty = true;
  }),

  deleteFolder: (collectionId, folderId) => set(s => {
    const col = s.collections[collectionId]?.data;
    if (!col) return;
    const folder = findFolder(col.rootFolder, folderId);
    const removedRequests = new Set<string>();
    const removedFolders = new Set<string>();
    if (folder) {
      collectRequestIds(folder).forEach(rid => { removedRequests.add(rid); delete col.requests[rid]; });
      const collect = (f: Folder) => { removedFolders.add(f.id); f.folders.forEach(collect); };
      collect(folder);
    }
    removeFolderById(col.rootFolder, folderId);
    s.collections[collectionId].dirty = true;
    // Close any open tabs for the deleted folder(s) or the requests inside them.
    s.tabs = s.tabs.filter(t => !(
      (t.requestId && removedRequests.has(t.requestId)) ||
      (t.kind === 'folder' && t.folderId && removedFolders.has(t.folderId))
    ));
    if (!s.tabs.some(t => t.id === s.activeTabId)) {
      s.activeTabId = s.tabs[s.tabs.length - 1]?.id ?? null;
    }
    syncPanelsToActiveTab(s);
  }),

  // Request CRUD
  addRequest: (collectionId, folderId) => {
    const req = makeRequest();
    set(s => {
      const col = s.collections[collectionId]?.data;
      if (!col) return;
      col.requests[req.id] = req;
      const folder = findFolder(col.rootFolder, folderId) ?? col.rootFolder;
      folder.requestIds.push(req.id);
      s.activeCollectionId = collectionId;
      s.collections[collectionId].dirty = true;
      const tab = makeTab(req.id, collectionId, { defaultTab: s.defaultRequestTab });
      s.tabs.push(tab);
      s.activeTabId = tab.id;
      syncPanelsToActiveTab(s);
    });
    return req.id;
  },

  updateRequest: (id, patch) => set(s => {
    const colId = ownerCollectionId(get, id);
    const entry = colId ? s.collections[colId] : undefined;
    if (!entry?.data.requests[id]) return;
    Object.assign(entry.data.requests[id], patch);
    entry.dirty = true;
  }),

  // Request examples
  addExample: (requestId, snapshot) => {
    const id = uuidv4();
    set(s => {
      const colId = ownerCollectionId(get, requestId);
      const entry = colId ? s.collections[colId] : undefined;
      if (!entry?.data.requests[requestId]) return;
      const req = entry.data.requests[requestId];
      const list = req.examples ?? (req.examples = []);
      const example: RequestExample = {
        id,
        name: snapshot.name || uniqueName('Example', list.map(e => e.name)),
        request: snapshot.request,
        response: snapshot.response ?? null,
        createdAt: new Date().toISOString(),
        source: 'saved',
      };
      list.push(example);
      entry.dirty = true;
    });
    return id;
  },

  addExampleFromRequest: (requestId) => {
    // Snapshot from committed (non-draft) state so structuredClone can't hit an Immer proxy.
    const colId = ownerCollectionId(get, requestId);
    const entry = colId ? get().collections[colId] : undefined;
    if (!entry?.data.requests[requestId]) return null;
    const req = entry.data.requests[requestId];
    const id = uuidv4();
    const example: RequestExample = {
      id,
      name: uniqueName('Example', (req.examples ?? []).map(e => e.name)),
      // The endpoint is parent-owned and shared by all examples, so it is not
      // snapshotted here - the example inherits the request's url at merge time.
      request: {
        method: req.method,
        headers: structuredClone(req.headers), params: structuredClone(req.params),
        auth: structuredClone(req.auth), body: structuredClone(req.body),
      },
      response: null,
      createdAt: new Date().toISOString(),
      source: 'saved',
    };
    set(s => {
      const e = colId ? s.collections[colId] : undefined;
      if (!e?.data.requests[requestId]) return;
      const r = e.data.requests[requestId];
      (r.examples ?? (r.examples = [])).push(example);
      e.dirty = true;
    });
    return id;
  },

  updateExampleRequest: (requestId, exampleId, patch) => set(s => {
    const colId = ownerCollectionId(get, requestId);
    const entry = colId ? s.collections[colId] : undefined;
    const ex = entry?.data.requests[requestId].examples?.find(e => e.id === exampleId);
    if (!entry || !ex) return;
    // The endpoint is parent-owned: an example never stores its own url. url edits
    // are routed to the base request by the caller; strip any that slips through.
    const { url: _url, ...rest } = patch;
    ex.request = { ...ex.request, ...rest };
    entry.dirty = true;
  }),

  updateExampleResponse: (requestId, exampleId, response) => set(s => {
    const colId = ownerCollectionId(get, requestId);
    const entry = colId ? s.collections[colId] : undefined;
    const ex = entry?.data.requests[requestId].examples?.find(e => e.id === exampleId);
    if (!entry || !ex) return;
    ex.response = response;
    entry.dirty = true;
  }),

  renameExample: (requestId, exampleId, name) => set(s => {
    const colId = ownerCollectionId(get, requestId);
    const entry = colId ? s.collections[colId] : undefined;
    const ex = entry?.data.requests[requestId].examples?.find(e => e.id === exampleId);
    if (!entry || !ex) return;
    ex.name = name;
    entry.dirty = true;
  }),

  deleteExample: (requestId, exampleId) => set(s => {
    const colId = ownerCollectionId(get, requestId);
    const entry = colId ? s.collections[colId] : undefined;
    const req = entry?.data.requests[requestId];
    if (!entry || !req?.examples) return;
    req.examples = req.examples.filter(e => e.id !== exampleId);
    entry.dirty = true;
    // Close any tab open on this example.
    const idx = s.tabs.findIndex(t => t.requestId === requestId && t.exampleId === exampleId);
    if (idx !== -1) {
      const wasActive = s.tabs[idx].id === s.activeTabId;
      s.tabs.splice(idx, 1);
      if (wasActive) s.activeTabId = (s.tabs[idx] ?? s.tabs[idx - 1] ?? null)?.id ?? null;
    }
  }),

  duplicateExample: (requestId, exampleId) => {
    // Snapshot from committed state (get): structuredClone throws on an Immer draft proxy.
    const colId = ownerCollectionId(get, requestId);
    const srcEntry = colId ? get().collections[colId] : undefined;
    const list = srcEntry?.data.requests[requestId].examples;
    const src = list?.find(e => e.id === exampleId);
    if (!src || !list) return;
    const copy: RequestExample = {
      ...structuredClone(src),
      id: uuidv4(),
      name: uniqueName(src.name, list.map(e => e.name)),
      createdAt: new Date().toISOString(),
    };
    set(s => {
      const entry = colId ? s.collections[colId] : undefined;
      if (!entry?.data.requests[requestId]) return;
      const req = entry.data.requests[requestId];
      (req.examples ?? (req.examples = [])).push(copy);
      entry.dirty = true;
    });
  },

  reorderExample: (requestId, fromId, toId) => set(s => {
    const colId = ownerCollectionId(get, requestId);
    const entry = colId ? s.collections[colId] : undefined;
    const list = entry?.data.requests[requestId].examples;
    if (!entry || !list) return;
    const from = list.findIndex(e => e.id === fromId);
    const to   = list.findIndex(e => e.id === toId);
    if (from < 0 || to < 0 || from === to) return;
    const [moved] = list.splice(from, 1);
    list.splice(to, 0, moved);
    entry.dirty = true;
  }),

  sortExamples: (requestId) => set(s => {
    const colId = ownerCollectionId(get, requestId);
    const entry = colId ? s.collections[colId] : undefined;
    const list = entry?.data.requests[requestId].examples;
    if (!entry || !list) return;
    list.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
    entry.dirty = true;
  }),

  openExample: (requestId, collectionId, exampleId) => set(s => {
    // The active tab drives the panels via syncPanelsToActiveTab.
    const existing = s.tabs.find(t => t.requestId === requestId && t.exampleId === exampleId);
    if (existing) { s.activeTabId = existing.id; s.activeCollectionId = collectionId; syncPanelsToActiveTab(s); return; }
    const ex = s.collections[collectionId]?.data.requests[requestId]?.examples?.find(e => e.id === exampleId);
    const tab = makeTab(requestId, collectionId, { protocol: protocolFor(s, requestId), exampleId });
    tab.lastResponse = ex?.response ?? null;
    s.tabs.push(tab);
    s.activeTabId = tab.id;
    s.activeCollectionId = collectionId;
    syncPanelsToActiveTab(s);
  }),

  renameRequest: (id, name) => set(s => {
    const colId = ownerCollectionId(get, id);
    const entry = colId ? s.collections[colId] : undefined;
    if (!entry?.data.requests[id]) return;
    entry.data.requests[id].name = name;
    entry.dirty = true;
  }),

  deleteRequest: (collectionId, id) => set(s => {
    const col = s.collections[collectionId]?.data;
    if (!col) return;
    delete col.requests[id];
    removeFromFolder(col.rootFolder, id);
    // Close any tab that had this request open
    const tabIdx = s.tabs.findIndex(t => t.requestId === id);
    if (tabIdx !== -1) {
      const wasActive = s.tabs[tabIdx].id === s.activeTabId;
      s.tabs.splice(tabIdx, 1);
      if (wasActive) {
        const next = s.tabs[tabIdx] ?? s.tabs[tabIdx - 1] ?? null;
        s.activeTabId = next?.id ?? null;
        syncPanelsToActiveTab(s);
      }
    }
    s.collections[collectionId].dirty = true;
  }),

  duplicateRequest: (collectionId, id) => set(s => {
    const col = s.collections[collectionId]?.data;
    if (!col?.requests[id]) return;
    const orig = col.requests[id];
    const copy: ApiRequest = { ...JSON.parse(JSON.stringify(orig)), id: uuidv4(), name: orig.name + ' (copy)' };
    col.requests[copy.id] = copy;
    const folder = findFolderContaining(col.rootFolder, id);
    if (folder) {
      const idx = folder.requestIds.indexOf(id);
      folder.requestIds.splice(idx + 1, 0, copy.id);
    }
    s.collections[collectionId].dirty = true;
    // Open copy in a new tab, preserving protocol so SOAP duplicates land on the SOAP panel.
    const tab = makeTab(copy.id, collectionId, { protocol: copy.protocol, defaultTab: s.defaultRequestTab });
    s.tabs.push(tab);
    s.activeTabId = tab.id;
    syncPanelsToActiveTab(s);
  }),

  addSecurityTests: (collectionId, requestId) => {
    const col  = get().collections[collectionId]?.data;
    const base = col?.requests[requestId];
    if (!col || !base) return 0;
    const tests = generateSecurityTests(base);
    if (tests.length === 0) return 0;
    set(s => {
      const c = s.collections[collectionId]?.data;
      if (!c) return;
      const folder = findFolderContaining(c.rootFolder, requestId) ?? c.rootFolder;
      for (const test of tests) {
        c.requests[test.id] = test;
        folder.requestIds.push(test.id);
      }
      s.collections[collectionId].dirty = true;
    });
    return tests.length;
  },

  moveRequest: (srcCollectionId, requestId, destCollectionId, destFolderId, destIndex?) => set(s => {
    const srcCol  = s.collections[srcCollectionId]?.data;
    const destCol = s.collections[destCollectionId]?.data;
    if (!srcCol || !destCol) return;
    const req = srcCol.requests[requestId];
    if (!req) return;

    // Source folder + index before removal, to adjust destIndex on same-folder moves.
    const srcFolder = findFolderContaining(srcCol.rootFolder, requestId);
    const srcIdx    = srcFolder ? srcFolder.requestIds.indexOf(requestId) : -1;

    removeFromFolder(srcCol.rootFolder, requestId);
    s.collections[srcCollectionId].dirty = true;

    if (srcCollectionId !== destCollectionId) {
      delete srcCol.requests[requestId];
      destCol.requests[requestId] = req;
      const tab = s.tabs.find(t => t.requestId === requestId);
      if (tab) tab.collectionId = destCollectionId;
    }

    const destFolder = findFolder(destCol.rootFolder, destFolderId);
    if (destFolder) {
      if (destIndex !== undefined) {
        // Same-folder move: removal shifted everything down by 1.
        let adjusted = destIndex;
        if (srcCollectionId === destCollectionId && srcFolder?.id === destFolder.id && srcIdx < destIndex) {
          adjusted--;
        }
        adjusted = Math.max(0, Math.min(adjusted, destFolder.requestIds.length));
        destFolder.requestIds.splice(adjusted, 0, requestId);
      } else {
        destFolder.requestIds.push(requestId);
      }
    }
    s.collections[destCollectionId].dirty = true;
  }),

  copyRequest: (srcCollectionId, requestId, destCollectionId, destFolderId, destIndex?) => set(s => {
    const srcCol  = s.collections[srcCollectionId]?.data;
    const destCol = s.collections[destCollectionId]?.data;
    if (!srcCol || !destCol) return;
    const orig = srcCol.requests[requestId];
    if (!orig) return;

    // Deep clone with a fresh id; keep the name (copy lands in a different folder/collection).
    const copy: ApiRequest = { ...JSON.parse(JSON.stringify(orig)), id: uuidv4() };
    destCol.requests[copy.id] = copy;

    const destFolder = findFolder(destCol.rootFolder, destFolderId);
    if (destFolder) {
      if (destIndex !== undefined) {
        const at = Math.max(0, Math.min(destIndex, destFolder.requestIds.length));
        destFolder.requestIds.splice(at, 0, copy.id);
      } else {
        destFolder.requestIds.push(copy.id);
      }
    }
    s.collections[destCollectionId].dirty = true;
  }),

  moveFolder: (collectionId, folderId, destParentFolderId, destIndex?) => set(s => {
    const col = s.collections[collectionId]?.data;
    if (!col) return;
    const folder = findFolder(col.rootFolder, folderId);
    if (!folder) return;
    // Prevent dropping a folder into itself or one of its own descendants
    if (folderId === destParentFolderId) return;
    if (findFolder(folder, destParentFolderId)) return;

    const srcParent = findFolderParent(col.rootFolder, folderId) ?? col.rootFolder;
    const srcIdx    = srcParent.folders.findIndex(f => f.id === folderId);

    // Remove from source
    srcParent.folders.splice(srcIdx, 1);

    // Insert into destination, keeping the name unique under a different parent.
    const destParent = findFolder(col.rootFolder, destParentFolderId);
    if (!destParent) return;
    if (destParent.id !== srcParent.id) folder.name = uniqueFolderName(destParent, folder.name, folder.id);
    if (destIndex !== undefined) {
      let adjusted = destIndex;
      if (srcParent.id === destParent.id && srcIdx < destIndex) adjusted--;
      adjusted = Math.max(0, Math.min(adjusted, destParent.folders.length));
      destParent.folders.splice(adjusted, 0, folder);
    } else {
      destParent.folders.push(folder);
    }
    s.collections[collectionId].dirty = true;
  }),

  reorderChild: (collectionId, ref, destParentFolderId, destIndex) => set(s => {
    const col = s.collections[collectionId]?.data;
    if (!col) return;
    const destParent = findFolder(col.rootFolder, destParentFolderId);
    if (!destParent) return;

    if (ref.type === 'request') {
      if (!col.requests[ref.id]) return;
      removeFromFolder(col.rootFolder, ref.id);
      if (!destParent.requestIds.includes(ref.id)) destParent.requestIds.push(ref.id);
    } else {
      const moving = findFolder(col.rootFolder, ref.id);
      if (!moving) return;
      // Can't drop a folder into itself or one of its own descendants.
      if (ref.id === destParentFolderId || findFolder(moving, destParentFolderId)) return;
      const srcParent = findFolderParent(col.rootFolder, ref.id) ?? col.rootFolder;
      const srcIdx    = srcParent.folders.findIndex(f => f.id === ref.id);
      if (srcIdx >= 0) srcParent.folders.splice(srcIdx, 1);
      // Keep the name unique when landing under a different parent.
      if (destParent.id !== srcParent.id) moving.name = uniqueFolderName(destParent, moving.name, moving.id);
      if (!destParent.folders.some(f => f.id === ref.id)) destParent.folders.push(moving);
    }

    // Rebuild the destination's child order with the moved item at destIndex.
    const others = orderedChildren(destParent).filter(c => !(c.type === ref.type && c.id === ref.id));
    const idx = Math.max(0, Math.min(destIndex, others.length));
    others.splice(idx, 0, { type: ref.type, id: ref.id });
    destParent.childOrder = others;

    s.collections[collectionId].dirty = true;
  }),

  sortChildren: (collectionId, folderId) => set(s => {
    const col = s.collections[collectionId]?.data;
    if (!col) return;
    const folder = findFolder(col.rootFolder, folderId);
    if (!folder) return;
    folder.childOrder = sortChildOrder(folder, id => col.requests[id]?.name ?? '');
    s.collections[collectionId].dirty = true;
  }),

  // Tags
  updateFolderTags: (collectionId, folderId, tags) => set(s => {
    const col = s.collections[collectionId]?.data;
    if (!col) return;
    const folder = findFolder(col.rootFolder, folderId);
    if (folder) { folder.tags = tags; s.collections[collectionId].dirty = true; }
  }),

  updateRequestTags: (requestId, tags) => set(s => {
    const colId = ownerCollectionId(get, requestId);
    const entry = colId ? s.collections[colId] : undefined;
    if (!entry?.data.requests[requestId]) return;
    const req = entry.data.requests[requestId];
    req.meta = { ...req.meta, tags };
    entry.dirty = true;
  }),

  // Folder settings
  updateFolder: (collectionId, folderId, patch) => set(s => {
    const col = s.collections[collectionId]?.data;
    if (!col) return;
    const folder = findFolder(col.rootFolder, folderId);
    if (folder) {
      Object.assign(folder, patch);
      s.collections[collectionId].dirty = true;
    }
  }),

  // Inherited auth/headers
  getInheritedAuthAndHeaders: (requestId) => {
    const state = get();
    const colEntry = Object.values(state.collections).find(c => c.data.requests[requestId]);
    if (!colEntry) return { auth: null, headers: [] };

    // Start with collection-level settings
    let inheritedAuth: AuthConfig | null =
      colEntry.data.auth && colEntry.data.auth.type !== 'none' ? colEntry.data.auth : null;
    let inheritedHeaders: KeyValuePair[] =
      colEntry.data.headers?.filter(h => h.enabled && h.key) ?? [];

    // Walk folder path (root -> immediate folder); each level overrides the previous
    const path = findFolderPath(colEntry.data.rootFolder, requestId);
    for (const folder of path) {
      if (folder.auth && folder.auth.type !== 'none') inheritedAuth = folder.auth;
      if (folder.headers?.length) inheritedHeaders = [...inheritedHeaders, ...folder.headers];
    }
    return { auth: inheritedAuth, headers: inheritedHeaders };
  },

  getInheritedVariables: (requestId) => {
    const state = get();
    const colEntry = Object.values(state.collections).find(c => c.data.requests[requestId]);
    if (!colEntry) return {};
    const merged: Record<string, string> = {};
    // Root -> immediate folder; each inner folder overrides the outer ones.
    for (const folder of findFolderPath(colEntry.data.rootFolder, requestId)) {
      if (folder.variables) Object.assign(merged, folder.variables);
    }
    return merged;
  },
});
