// Copyright (c) 2024-2026 Testsmith.io
// SPDX-License-Identifier: MIT

import { type IpcMain } from 'electron';
import { IPC } from '../../shared/ipc-channels';
import { handleIpc } from './handle';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import type { MockServer, MockRoute, TlsSettings } from '../../shared/types';
import { startMock, stopMock, isRunning, getRunningIds, setHitCallback, updateMockRoutes, setMockProxy, setMockTls, resetScenarios } from '../mock-server';
import { getWorkspaceDir } from './file-handler';

export function registerMockHandlers(ipc: IpcMain): void {
  handleIpc(ipc, IPC.mock.start, async (e, server: MockServer) => {
    setHitCallback(hit => e.sender.send(IPC.mock.hit, hit));
    await startMock(server);
  });

  handleIpc(ipc, IPC.mock.stop, async (_e, id: string) => {
    await stopMock(id);
  });

  handleIpc(ipc, IPC.mock.isRunning, (_e, id: string) => isRunning(id));

  handleIpc(ipc, IPC.mock.updateRoutes, (_e, id: string, routes: MockRoute[]) => {
    updateMockRoutes(id, routes);
  });

  handleIpc(ipc, IPC.mock.updateProxy, (_e, id: string, baseUrl: string | null) => {
    setMockProxy(id, baseUrl);
  });

  handleIpc(ipc, IPC.mock.updateTls, (_e, id: string, tls: TlsSettings | null) => {
    setMockTls(id, tls);
  });

  handleIpc(ipc, IPC.mock.resetScenarios, (_e, id: string) => {
    resetScenarios(id);
  });

  handleIpc(ipc, IPC.mock.runningIds, () => getRunningIds());

  handleIpc(ipc, IPC.file.saveMock, async (_e, relPath: string, server: MockServer) => {
    const wsDir = getWorkspaceDir();
    if (!wsDir) throw new Error('No workspace open');
    const fullPath = join(wsDir, relPath);
    await mkdir(dirname(fullPath), { recursive: true });
    await writeFile(fullPath, JSON.stringify(server, null, 2), 'utf8');
  });

  handleIpc(ipc, IPC.file.loadMock, async (_e, relPath: string) => {
    const wsDir = getWorkspaceDir();
    if (!wsDir) throw new Error('No workspace open');
    const raw = await readFile(join(wsDir, relPath), 'utf8');
    return JSON.parse(raw) as MockServer;
  });
}
