'use client';

import { useCallback, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

// The list toolbars on screen, oldest first: a page's actions (Export, Import, New …) sit in the
// first one, so they take no row of their own above the list.
let slots: HTMLElement[] = [];
const listeners = new Set<() => void>();

function set(next: HTMLElement[]) {
  slots = next;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Where a toolbar takes its page's actions, at the right end of its row. */
export function PageActionsSlot() {
  const register = useCallback((node: HTMLDivElement | null) => {
    if (!node) return undefined;

    set([...slots, node]);
    return () => set(slots.filter((slot) => slot !== node));
  }, []);

  return (
    <div
      className="ml-auto flex flex-wrap items-center gap-2 empty:hidden"
      data-page-actions=""
      ref={register}
    />
  );
}

/** A page's actions: in its list's toolbar where it has one, else on the right where they are. */
export function PageActions({ children }: Readonly<{ children: ReactNode }>) {
  const slot = useSyncExternalStore(
    subscribe,
    () => slots[0],
    () => undefined,
  );

  return slot ? (
    createPortal(children, slot)
  ) : (
    <div className="flex flex-wrap items-center justify-end gap-2.5 empty:hidden">{children}</div>
  );
}
