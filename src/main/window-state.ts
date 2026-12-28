// Copyright (c) 2024-2026 Testsmith.io
// SPDX-License-Identifier: MIT

// Persists the main window's size/position across restarts in a per-machine
// JSON file under userData (like the secret store). Position is only restored
// when it still lands on a connected display, so an unplugged monitor can't
// strand the window off-screen.

import { app, screen, type BrowserWindow } from 'electron';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface WindowState {
  width: number
  height: number
  x?: number
  y?: number
  maximized?: boolean
}

// Keep in sync with the BrowserWindow minWidth/minHeight in index.ts.
const DEFAULT_WIDTH = 1440;
const DEFAULT_HEIGHT = 900;
const MIN_WIDTH = 900;
const MIN_HEIGHT = 600;

function statePath(): string {
  return join(app.getPath('userData'), 'window-state.json');
}

function isOnSomeDisplay(x: number, y: number, w: number, h: number): boolean {
  return screen.getAllDisplays().some(d => {
    const b = d.workArea;
    return x < b.x + b.width && x + w > b.x && y < b.y + b.height && y + h > b.y;
  });
}

export function loadWindowState(): WindowState {
  let saved: Partial<WindowState>;
  try {
    saved = JSON.parse(readFileSync(statePath(), 'utf8'));
  } catch {
    return { width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT };
  }
  const width = Math.max(MIN_WIDTH, Number(saved.width) || DEFAULT_WIDTH);
  const height = Math.max(MIN_HEIGHT, Number(saved.height) || DEFAULT_HEIGHT);
  const state: WindowState = { width, height, maximized: !!saved.maximized };
  if (typeof saved.x === 'number' && typeof saved.y === 'number' && isOnSomeDisplay(saved.x, saved.y, width, height)) {
    state.x = Math.round(saved.x);
    state.y = Math.round(saved.y);
  }
  return state;
}

// Save on resize/move (debounced) and on close. getNormalBounds() reports the
// restored size even while maximized, so the maximized flag and the underlying
// size are both kept correctly.
export function trackWindowState(win: BrowserWindow): void {
  let timer: NodeJS.Timeout | null = null;

  const persist = () => {
    if (win.isDestroyed()) return;
    const b = win.getNormalBounds();
    const state: WindowState = {
      width: b.width,
      height: b.height,
      x: b.x,
      y: b.y,
      maximized: win.isMaximized(),
    };
    try {
      writeFileSync(statePath(), JSON.stringify(state, null, 2), 'utf8');
    } catch { /* best-effort; a failed write just means no restore next launch */ }
  };

  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { timer = null; persist(); }, 400);
  };

  win.on('resize', schedule);
  win.on('move', schedule);
  win.on('close', () => { if (timer) clearTimeout(timer); persist(); });
}
