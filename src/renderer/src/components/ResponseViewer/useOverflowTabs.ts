// Copyright (c) 2024-2026 Testsmith.io
// SPDX-License-Identifier: MIT

// Measured overflow for a horizontal tab bar: given each tab's real rendered
// width and the container's actual width (watched with a ResizeObserver), decide
// which tabs stay inline and which fold into a "More" menu. Panel-width based,
// not viewport based, so it works when the response panel is resized on its own.

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';

/**
 * Pure layout decision (no DOM), so it is straightforward to unit-test.
 *
 *  - If every tab fits in `containerWidth`, they all stay inline and there is no
 *    overflow menu (so `moreWidth` is only reserved when something must hide).
 *  - Otherwise reserve `moreWidth` for the menu button, then include tabs in
 *    their original order until the next one would not fit.
 *  - The active tab is always kept visible: trailing inline tabs are dropped to
 *    make room for it if needed.
 *  - Visible tabs keep their original order; hidden tabs keep theirs too.
 */
export function computeVisibleTabs<T>(
  order: T[],
  widths: Map<T, number>,
  containerWidth: number,
  moreWidth: number,
  activeId: T,
): { visible: T[]; hidden: T[] } {
  if (order.length === 0) return { visible: [], hidden: [] };
  const w = (id: T): number => widths.get(id) ?? 0;

  const total = order.reduce((sum, id) => sum + w(id), 0);
  if (total <= containerWidth) return { visible: [...order], hidden: [] };

  const budget = Math.max(0, containerWidth - moreWidth);
  const visible: T[] = [];
  let used = 0;
  for (const id of order) {
    const tw = w(id);
    if (used + tw <= budget) { visible.push(id); used += tw; }
    else break;
  }

  // Never hide the active tab: drop trailing inline tabs until it fits.
  if (!visible.includes(activeId)) {
    const aw = w(activeId);
    while (visible.length > 0 && used + aw > budget) {
      used -= w(visible.pop() as T);
    }
    visible.push(activeId);
    used += aw;
  }

  const visibleSet = new Set(visible);
  const hidden = order.filter(id => !visibleSet.has(id));
  // Guarantee original order among the inline tabs (the active tab may have been
  // appended out of position while making room).
  visible.sort((a, b) => order.indexOf(a) - order.indexOf(b));
  return { visible, hidden };
}

function arraysEqual<T>(a: T[], b: T[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

export interface OverflowTabsResult<T> {
  /** Attach to the element whose width bounds the tabs (gets a ResizeObserver). */
  containerRef: RefObject<HTMLDivElement | null>
  /** Attach to the hidden row that renders every tab for measurement. */
  measureRef: RefObject<HTMLDivElement | null>
  /** Attach to the hidden "More" button replica, for its reserved width. */
  moreRef: RefObject<HTMLElement | null>
  visible: T[]
  hidden: T[]
}

/**
 * Wires `computeVisibleTabs` to real measurements. Render every tab (with a
 * `data-tab-id`) inside the `measureRef` element and a "More" replica in
 * `moreRef`; this hook measures them and the `containerRef` width, recomputing
 * on resize and whenever `signature` (labels/badges that change tab widths) or
 * the active tab changes.
 */
export function useOverflowTabs<T extends string>(
  order: T[],
  activeId: T,
  signature: string,
): OverflowTabsResult<T> {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const measureRef = useRef<HTMLDivElement | null>(null);
  const moreRef = useRef<HTMLElement | null>(null);
  const [state, setState] = useState<{ visible: T[]; hidden: T[] }>({ visible: order, hidden: [] });

  const orderKey = order.join('\u0001');
  const recompute = useCallback(() => {
    void signature; // widths depend on labels/badges; remeasure when they change
    const container = containerRef.current;
    const measure = measureRef.current;
    if (!container || !measure) return;
    const containerWidth = container.getBoundingClientRect().width;
    if (containerWidth === 0) return; // not laid out yet

    const ids = orderKey.length ? (orderKey.split('\u0001') as T[]) : [];
    const widths = new Map<T, number>();
    measure.querySelectorAll<HTMLElement>('[data-tab-id]').forEach(el => {
      const id = el.getAttribute('data-tab-id') as T;
      widths.set(id, el.getBoundingClientRect().width);
    });
    const moreWidth = moreRef.current?.getBoundingClientRect().width ?? 0;

    const next = computeVisibleTabs(ids, widths, containerWidth, moreWidth, activeId);
    setState(prev =>
      arraysEqual(prev.visible, next.visible) && arraysEqual(prev.hidden, next.hidden) ? prev : next,
    );
  }, [orderKey, activeId, signature]);

  useLayoutEffect(() => { recompute(); }, [recompute]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => recompute());
    ro.observe(el);
    return () => ro.disconnect();
  }, [recompute]);

  return { containerRef, measureRef, moreRef, visible: state.visible, hidden: state.hidden };
}
