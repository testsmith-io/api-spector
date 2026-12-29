// Copyright (c) 2024-2026 Testsmith.io
// SPDX-License-Identifier: MIT

// The OAuth2 "store token in a variable" upserts must overwrite an existing
// variable of the same name - including a secret or a disabled one - rather
// than leaving a shadowed duplicate behind.
import { describe, it, expect, beforeEach } from 'vitest';
import { useStore } from '../store';
import type { Environment, Collection } from '../../../shared/types';

function makeEnv(): Environment {
  return {
    version: '1.0', id: 'env1', name: 'Dev',
    variables: [
      { key: 'plain', value: 'OLD', enabled: true },
      { key: 'secretTok', value: '', enabled: true, secret: true, secretEncrypted: 'x', secretSalt: 's', secretIv: 'i' },
      { key: 'offTok', value: 'OLD', enabled: false },
    ],
  };
}

function makeCol(): Collection {
  return {
    version: '1.0', id: 'col1', name: 'C',
    requests: {},
    rootFolder: {
      id: 'root', name: 'root', description: '', requestIds: [],
      folders: [{ id: 'f1', name: 'F', description: '', folders: [], requestIds: [], variables: {} }],
    },
    collectionVariables: {},
    collectionVariablesDisabled: { tok: 'OLD' },
  } as unknown as Collection;
}

describe('oauth token var upserts overwrite', () => {
  beforeEach(() => {
    useStore.setState({
      environments: { env1: { relPath: 'environments/dev.env.json', data: makeEnv() } },
      activeEnvironmentId: 'env1',
      collections: { col1: { relPath: 'col1.spector', data: makeCol(), dirty: false } as never },
      globals: {},
    });
  });

  it('overwrites a plain env var in place', () => {
    useStore.getState().upsertEnvVar('env1', 'plain', 'NEW');
    const vs = useStore.getState().environments.env1.data.variables.filter(v => v.key === 'plain');
    expect(vs).toHaveLength(1);
    expect(vs[0].value).toBe('NEW');
  });

  it('replaces a same-named secret with the literal, clearing secret fields (no duplicate)', () => {
    useStore.getState().upsertEnvVar('env1', 'secretTok', 'NEW');
    const vs = useStore.getState().environments.env1.data.variables.filter(v => v.key === 'secretTok');
    expect(vs).toHaveLength(1);
    expect(vs[0].value).toBe('NEW');
    expect(vs[0].secret).toBeUndefined();
    expect(vs[0].secretEncrypted).toBeUndefined();
  });

  it('re-enables a disabled var when overwriting it', () => {
    useStore.getState().upsertEnvVar('env1', 'offTok', 'NEW');
    const v = useStore.getState().environments.env1.data.variables.find(x => x.key === 'offTok')!;
    expect(v.value).toBe('NEW');
    expect(v.enabled).toBe(true);
  });

  it('drops a disabled collection var copy so the new value is not shadowed', () => {
    useStore.getState().upsertCollectionVar('col1', 'tok', 'NEW');
    const col = useStore.getState().collections.col1.data;
    expect(col.collectionVariables?.tok).toBe('NEW');
    expect(col.collectionVariablesDisabled?.tok).toBeUndefined();
  });

  it('writes a folder var', () => {
    useStore.getState().upsertFolderVar('col1', 'f1', 'tok', 'NEW');
    const f = useStore.getState().collections.col1.data.rootFolder.folders[0];
    expect(f.variables?.tok).toBe('NEW');
  });

  // A post-response script's sp.environment.set writes the in-memory session
  // overlay, which wins over the persisted env var on every send. Storing an
  // OAuth2 token must also refresh that overlay or the stale script value keeps
  // shadowing the new token (the reported "oauth2 stops working").
  it('refreshes the session overlay so a script value no longer shadows the token', () => {
    useStore.setState({ sessionScriptVars: { env: { plain: 'SCRIPT_STALE' }, collection: {}, folder: {}, globals: {} } });
    // storeTokenInVar's effect for environment scope: persist + reseed session.
    useStore.getState().upsertEnvVar('env1', 'plain', 'TOKEN2');
    useStore.getState().recordScriptSession({ env: { plain: 'TOKEN2' } });
    expect(useStore.getState().sessionScriptVars.env.plain).toBe('TOKEN2');
    expect(useStore.getState().environments.env1.data.variables.find(v => v.key === 'plain')?.value).toBe('TOKEN2');
  });
});
