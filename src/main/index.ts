// Copyright (c) 2024-2026 Testsmith.io
// SPDX-License-Identifier: MIT

import { app, BrowserWindow, ipcMain, Menu, nativeImage, shell } from 'electron';
import { IPC } from '../shared/ipc-channels';

// Locked-down machines (corporate Windows with EDR, or Linux with user
// namespaces disabled) can hit "permission denied" on Electron 33+ from
// tightened Chromium sandbox defaults. ELECTRON_NO_SANDBOX=1 opts out.
if (process.env.ELECTRON_NO_SANDBOX === '1') {
  app.commandLine.appendSwitch('no-sandbox');
  app.commandLine.appendSwitch('disable-features', 'RendererCodeIntegrity');
}
import { join, resolve } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { registerAllHandlers } from './register-handlers';
import { initSecretStore } from './ipc/secret-handler';
import { closeAllWsConnections } from './ipc/ws-handler';
import { closeAllSocketIoConnections } from './ipc/socketio-handler';
import { closeAllGraphqlWsConnections } from './ipc/graphqlws-handler';
import { closeAllMqttConnections } from './ipc/mqtt-handler';
import { closeAllGrpcConnections } from './ipc/grpc-handler';
import { checkForUpdate }          from './update-check';
import { initAutoUpdater, installUpdate, updateMode } from './auto-updater';
import { stopAll } from './mock-server';
import { loadWindowState, trackWindowState } from './window-state';

// Deep links (spector://). An "Open in API Spector" button links to
// spector://open-from-git?url=<public repo url>, which opens that repo. Public repos only.

const PROTOCOL = 'spector';

// A deep link can arrive before the window (or app) is ready. Hold the latest
// pending repo URL until a renderer is loaded, then flush it.
let pendingRepoUrl: string | null = null;
let pendingImportToken: string | null = null;

/** First `spector://` argument in an argv list (how Windows/Linux deliver deep
 *  links, on cold start and second-instance). */
function deepLinkFromArgv(argv: string[]): string | null {
  return argv.find(a => a.startsWith(`${PROTOCOL}://`)) ?? null;
}

/** Parse `spector://open-from-git?url=<repo>` into the repo URL it carries.
 *  Returns null for any other action or a malformed link. */
function parseOpenFromGit(deepLink: string): string | null {
  let u: URL;
  try {
    u = new URL(deepLink);
  } catch {
    return null;
  }
  if (u.protocol !== `${PROTOCOL}:`) return null;
  // Action is the host or first path segment, tolerating both
  // spector://open-from-git and spector:open-from-git shapes.
  const action = u.hostname || u.pathname.replace(/^\/+/, '').split('/')[0];
  if (action !== 'open-from-git') return null;
  const repo = u.searchParams.get('url');
  return repo?.trim() ? repo.trim() : null;
}

/** Parse `spector://import?token=<token>` into the share token it carries.
 *  Returns null for any other action or a malformed link. */
function parseImportShare(deepLink: string): string | null {
  let u: URL;
  try {
    u = new URL(deepLink);
  } catch {
    return null;
  }
  if (u.protocol !== `${PROTOCOL}:`) return null;
  const action = u.hostname || u.pathname.replace(/^\/+/, '').split('/')[0];
  if (action !== 'import') return null;
  const token = u.searchParams.get('token');
  return token?.trim() ? token.trim() : null;
}

/** Route a deep link to the renderer, focusing an existing window or creating
 *  one. If no window is loaded yet, stash it for flushDeepLink(). */
function handleDeepLink(deepLink: string): void {
  const repo = parseOpenFromGit(deepLink);
  const token = repo ? null : parseImportShare(deepLink);
  if (!repo && !token) return;
  const win = BrowserWindow.getAllWindows()[0];
  if (!win) {
    pendingRepoUrl = repo;
    pendingImportToken = token;
    if (app.isReady()) createWindow();
    return;
  }
  if (win.isMinimized()) win.restore();
  win.focus();
  if (win.webContents.isLoading()) {
    pendingRepoUrl = repo;
    pendingImportToken = token;
  } else {
    if (repo) win.webContents.send(IPC.file.openFromGitDeepLink, repo);
    if (token) win.webContents.send(IPC.file.importShareDeepLink, token);
  }
}

/** After a window finishes loading, deliver any deep link that arrived early. */
function flushDeepLink(win: BrowserWindow): void {
  if (pendingRepoUrl) {
    const repo = pendingRepoUrl;
    pendingRepoUrl = null;
    win.webContents.send(IPC.file.openFromGitDeepLink, repo);
  }
  if (pendingImportToken) {
    const token = pendingImportToken;
    pendingImportToken = null;
    win.webContents.send(IPC.file.importShareDeepLink, token);
  }
}

function createSplashWindow(): BrowserWindow {
  const splash = new BrowserWindow({
    width: 420,
    height: 280,
    frame: false,
    resizable: false,
    movable: true,
    center: true,
    skipTaskbar: true,
    alwaysOnTop: true,
    backgroundColor: '#1e1b2e',
    webPreferences: { contextIsolation: true },
  });

  const splashPath = app.isPackaged
    ? join(process.resourcesPath, 'splash.html')
    : join(app.getAppPath(), 'resources/splash.html');

  splash.loadFile(splashPath);
  return splash;
}

function loadAppIcon(): Electron.NativeImage | undefined {
  const pngCandidates = [
    join(app.getAppPath(), 'build/icon.png'),
    join(app.getAppPath(), 'resources/icon.png'),
    join(__dirname, '../../build/icon.png'),
  ];
  for (const p of pngCandidates) {
    if (existsSync(p)) return nativeImage.createFromPath(p);
  }

  const svgCandidates = [
    join(app.getAppPath(), 'resources/icon.svg'),
    join(__dirname, '../../resources/icon.svg'),
  ];
  for (const p of svgCandidates) {
    if (existsSync(p)) {
      const dataUrl = 'data:image/svg+xml;base64,' + readFileSync(p).toString('base64');
      return nativeImage.createFromDataURL(dataUrl);
    }
  }

  return undefined;
}


// Minimum splash time so it reads as intentional, with no fixed delay on top of
// load time.
const MIN_SPLASH_MS = 350;

function createWindow(): void {
  const startedAt = Date.now();
  const splash = createSplashWindow();
  const appIcon = loadAppIcon();

  // Set macOS dock icon when available
  if (appIcon && process.platform === 'darwin' && app.dock) {
    app.dock.setIcon(appIcon);
  }

  const saved = loadWindowState();
  const win = new BrowserWindow({
    width: saved.width,
    height: saved.height,
    ...(saved.x !== undefined && saved.y !== undefined ? { x: saved.x, y: saved.y } : {}),
    minWidth: 900,
    minHeight: 600,
    titleBarStyle: 'hiddenInset',
    backgroundColor: '#1e1b2e',
    icon: appIcon,
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  if (saved.maximized) win.maximize();
  trackWindowState(win);

  if (process.env['ELECTRON_RENDERER_URL']) {
    win.loadURL(process.env['ELECTRON_RENDERER_URL']);
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'));
  }

  win.webContents.once('did-finish-load', () => {
    // Show as soon as the window is loaded; only hold back for whatever remains
    // of the minimum splash time (0 once load already took that long).
    const remaining = Math.max(0, MIN_SPLASH_MS - (Date.now() - startedAt));
    setTimeout(() => {
      splash.close();
      win.show();
      // Deliver a deep link that arrived before the renderer was ready.
      flushDeepLink(win);
    }, remaining);
  });

  // On Windows the native title bar is shown - include the version in the title
  if (process.platform === 'win32') {
    const version = app.getVersion();
    win.setTitle(`API Spector${version ? ` v${version}` : ''}`);
    win.webContents.on('page-title-updated', e => e.preventDefault());
  }

  // Toggle DevTools with F12 or Cmd/Ctrl+Shift+I
  win.webContents.on('before-input-event', (_e, input) => {
    if (input.type !== 'keyDown') return;
    const devToolsShortcut =
      input.key === 'F12' ||
      (input.key === 'I' && input.shift && (input.meta || input.control));
    if (devToolsShortcut) win.webContents.toggleDevTools();
  });
}

// macOS keeps a native menu bar (standard edit/view shortcuts live there), so we
// build our own and remap Cmd+W to "Close Tab" (forwarded to the renderer);
// Shift+Cmd+W still closes the window. Windows/Linux have no menu, so the
// renderer handles Ctrl+W directly.
function buildAppMenu(): Menu {
  const sendCloseTab = () => BrowserWindow.getFocusedWindow()?.webContents.send(IPC.app.closeActiveTab);
  const template: Electron.MenuItemConstructorOptions[] = [
    { role: 'appMenu' },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    {
      label: 'Window',
      submenu: [
        { label: 'Close Tab', accelerator: 'CmdOrCtrl+W', click: sendCloseTab },
        { role: 'minimize' },
        { role: 'zoom' },
        { type: 'separator' },
        { label: 'Close Window', accelerator: 'Shift+CmdOrCtrl+W', role: 'close' },
      ],
    },
  ];
  return Menu.buildFromTemplate(template);
}

// Register spector:// as this app's protocol handler. On Windows during dev the
// launcher is electron.exe, so the app path must be passed explicitly.
if (process.defaultApp && process.argv.length >= 2) {
  app.setAsDefaultProtocolClient(PROTOCOL, process.execPath, [resolve(process.argv[1])]);
} else {
  app.setAsDefaultProtocolClient(PROTOCOL);
}

// Single-instance: a deep link fired while the app is running must reach the
// already-open instance, not spawn a second one.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    const url = deepLinkFromArgv(argv);
    if (url) handleDeepLink(url);
    else {
      const win = BrowserWindow.getAllWindows()[0];
      if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
    }
  });
}

// macOS delivers deep links via open-url, which can fire before `whenReady`.
app.on('open-url', (event, url) => {
  event.preventDefault();
  handleDeepLink(url);
});

app.whenReady().then(async () => {
  if (process.platform === 'darwin') Menu.setApplicationMenu(buildAppMenu());
  else Menu.setApplicationMenu(null);
  await initSecretStore(app.getPath('userData'));
  registerAllHandlers(ipcMain, {
    getRecordWebContents: () => BrowserWindow.getAllWindows()[0]?.webContents ?? null,
    openExternal:  (url) => shell.openExternal(url),
    checkUpdate:   () => checkForUpdate(),
    updateMode:    () => updateMode(),
    installUpdate: () => installUpdate(),
  });

  createWindow();

  // Packaged builds: kick off the in-app update check/download. No-op on npm.
  initAutoUpdater();

  // Cold start via a deep link on Windows/Linux: the URL is in our own argv.
  // (macOS routes it through open-url instead, handled above.)
  if (process.platform !== 'darwin') {
    const url = deepLinkFromArgv(process.argv);
    if (url) handleDeepLink(url);
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', async () => {
  closeAllWsConnections();
  closeAllSocketIoConnections();
  closeAllGraphqlWsConnections();
  closeAllMqttConnections();
  closeAllGrpcConnections();
  await stopAll();
});
