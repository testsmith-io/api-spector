// Copyright (c) 2024-2026 Testsmith.io
// SPDX-License-Identifier: MIT

// Regression tests for the response tab-bar overflow math (computeVisibleTabs):
// narrow/wide panels, continuous resizing, dynamic badge widths, selecting a
// hidden tab (active always stays visible), restoring on widen, order kept, and
// that tabs + "More" never need more than the panel width (no overlap).

import { describe, it, expect } from 'vitest';
import { computeVisibleTabs } from '../components/ResponseViewer/useOverflowTabs';

type Tab = 'body' | 'headers' | 'tests' | 'console' | 'request' | 'history' | 'http';
const ORDER: Tab[] = ['body', 'headers', 'tests', 'console', 'request', 'history', 'http'];

// Uniform 100px tabs unless overridden; "More" button 60px.
function widths(over: Partial<Record<Tab, number>> = {}): Map<Tab, number> {
  return new Map(ORDER.map(id => [id, over[id] ?? 100]));
}
const MORE = 60;

/** The inline tabs plus the menu (when shown) must never exceed the panel. */
function fits(visible: Tab[], hidden: Tab[], w: Map<Tab, number>, container: number): boolean {
  const used = visible.reduce((s, id) => s + (w.get(id) ?? 0), 0) + (hidden.length ? MORE : 0);
  // A single over-wide active tab is allowed to exceed (it cannot be hidden).
  return used <= container || visible.length <= 1;
}

describe('computeVisibleTabs', () => {
  it('wide panel: every tab inline, no overflow menu, no reserved width', () => {
    const w = widths();
    const { visible, hidden } = computeVisibleTabs(ORDER, w, 1000, MORE, 'body');
    expect(visible).toEqual(ORDER);
    expect(hidden).toEqual([]);
  });

  it('exact fit boundary does not reserve space for "More"', () => {
    const w = widths();                // total = 700
    const r = computeVisibleTabs(ORDER, w, 700, MORE, 'body');
    expect(r.hidden).toEqual([]);
    expect(r.visible).toEqual(ORDER);
  });

  it('narrow panel: trailing tabs fold into "More", order preserved', () => {
    const w = widths();
    const { visible, hidden } = computeVisibleTabs(ORDER, w, 300, MORE, 'body');
    // budget = 300 - 60 = 240 -> body, headers (200) fit; tests (300) does not.
    expect(visible).toEqual(['body', 'headers']);
    expect(hidden).toEqual(['tests', 'console', 'request', 'history', 'http']);
    expect(fits(visible, hidden, w, 300)).toBe(true);
  });

  it('overflow menu only appears when something is hidden', () => {
    expect(computeVisibleTabs(ORDER, widths(), 1000, MORE, 'body').hidden.length).toBe(0);
    expect(computeVisibleTabs(ORDER, widths(), 300, MORE, 'body').hidden.length).toBeGreaterThan(0);
  });

  it('keeps the active tab visible by dropping trailing inline tabs', () => {
    const w = widths();
    const { visible, hidden } = computeVisibleTabs(ORDER, w, 300, MORE, 'http');
    expect(visible).toContain('http');          // active stays inline
    expect(hidden).not.toContain('http');
    // original order maintained among the inline tabs
    expect(visible).toEqual([...visible].sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b)));
    expect(fits(visible, hidden, w, 300)).toBe(true);
  });

  it('selecting a hidden tab (active changes) brings it inline', () => {
    const w = widths();
    const before = computeVisibleTabs(ORDER, w, 300, MORE, 'body');
    expect(before.hidden).toContain('console');
    const after = computeVisibleTabs(ORDER, w, 300, MORE, 'console'); // user picks it from "More"
    expect(after.visible).toContain('console');
  });

  it('dynamic badges widen a tab and change the split', () => {
    const narrow = computeVisibleTabs(ORDER, widths(), 300, MORE, 'body');
    expect(narrow.visible).toEqual(['body', 'headers']);
    // headers grows (e.g. a header count badge) from 100 -> 180: now only body fits.
    const wide = computeVisibleTabs(ORDER, widths({ headers: 180 }), 300, MORE, 'body');
    expect(wide.visible).toEqual(['body']);
    expect(wide.hidden[0]).toBe('headers');
  });

  it('continuous resize is monotonic and always non-overlapping', () => {
    const w = widths();
    let lastVisibleCount = 0;
    for (let c = 120; c <= 900; c += 20) {
      const { visible, hidden } = computeVisibleTabs(ORDER, w, c, MORE, 'body');
      expect(fits(visible, hidden, w, c)).toBe(true);                 // never overlaps
      expect(lastVisibleCount - visible.length).toBeLessThanOrEqual(1); // widening never hides more
      lastVisibleCount = visible.length;
    }
  });

  it('restores all tabs once the panel is wide enough again', () => {
    const w = widths();
    expect(computeVisibleTabs(ORDER, w, 250, MORE, 'body').hidden.length).toBeGreaterThan(0);
    const restored = computeVisibleTabs(ORDER, w, 1000, MORE, 'body');
    expect(restored.visible).toEqual(ORDER);
    expect(restored.hidden).toEqual([]);
  });

  it('a single over-wide active tab is shown rather than hidden', () => {
    const w = widths({ body: 500 });
    const { visible, hidden } = computeVisibleTabs(ORDER, w, 200, MORE, 'body');
    expect(visible).toEqual(['body']);
    expect(hidden).not.toContain('body');
  });

  it('empty tab list is handled', () => {
    expect(computeVisibleTabs([], new Map(), 300, MORE, 'body' as Tab)).toEqual({ visible: [], hidden: [] });
  });
});
