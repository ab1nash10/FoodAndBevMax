'use client';

import { Check, Search } from 'lucide-react';
import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/lib/utils';
import { ClearSearchButton } from '@/components/clear-search-button';

/**
 * Search in every dropdown (the user, 2026-12-14). Mounted once for the whole app: any <select>
 * opened with the mouse, Enter, Space, Alt+Down or F4, or typed on, shows its own options under a
 * search box instead of the browser's list. Picking one sets the select and fires its change
 * event, so forms, react-hook-form and every screen work as before, unchanged.
 *
 * The list lives next to the select in the page (a menu or panel around it still counts a click
 * in it as inside) and shows in the browser's top layer, so no scrolling box or dialog clips it.
 */

interface Choice {
  disabled: boolean;
  group: string | null;
  index: number;
  label: string;
}

interface Open {
  choices: Choice[];
  host: HTMLElement;
  select: HTMLSelectElement;
}

// Where the browser has the top layer (not the test DOM, which would only hide it).
const topLayer = typeof HTMLElement !== 'undefined' && 'showPopover' in HTMLElement.prototype;

const searchable = (target: EventTarget | null): target is HTMLSelectElement =>
  target instanceof HTMLSelectElement && !target.multiple && target.size <= 1 && !target.disabled;

function choicesOf(select: HTMLSelectElement): Choice[] {
  return [...select.options]
    .filter((option) => !option.hidden)
    .map((option) => {
      const group =
        option.parentElement instanceof HTMLOptGroupElement ? option.parentElement : null;

      return {
        disabled: option.disabled || Boolean(group?.disabled),
        group: group?.label ?? null,
        index: option.index,
        label: option.label || option.text,
      };
    });
}

function firstUsable(list: Choice[]) {
  const index = list.findIndex((choice) => !choice.disabled);

  return index === -1 ? 0 : index;
}

/** Every typed word is in the label, in any order and case. Every dropdown's search uses it. */
export function matches(label: string, query: string) {
  const text = label.toLowerCase();

  return query
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word));
}

/** Below the select, or above it when there is more room there; never off the screen. */
function placeFor(select: HTMLSelectElement): CSSProperties {
  const rect = select.getBoundingClientRect();
  const below = window.innerHeight - rect.bottom;
  const above = rect.top;
  const up = below < 240 && above > below;
  const room = Math.max(160, (up ? above : below) - 12);
  const maxWidth = Math.min(420, window.innerWidth - 16);

  return {
    inset: 'auto',
    left: Math.max(8, Math.min(rect.left, window.innerWidth - Math.max(rect.width, 200) - 8)),
    maxHeight: Math.min(320, room),
    maxWidth,
    minWidth: Math.min(Math.max(rect.width, 200), maxWidth),
    ...(up ? { bottom: window.innerHeight - rect.top + 4 } : { top: rect.bottom + 4 }),
  };
}

export function SelectSearch() {
  const [open, setOpen] = useState<Open | null>(null);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const openRef = useRef<Open | null>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  // Touch keeps the phone's or tablet's own picker: it is made for fingers.
  const lastPointer = useRef('mouse');

  const shown = open ? open.choices.filter((choice) => matches(choice.label, query)) : [];
  const usable = (index: number) => shown[index] && !shown[index].disabled;

  const close = useCallback((refocus: boolean) => {
    const current = openRef.current;

    openRef.current = null;
    setOpen(null);
    if (refocus) current?.select.focus({ preventScroll: true });
  }, []);

  function pick(choice: Choice) {
    const current = openRef.current;

    if (!current || choice.disabled) return;
    close(true);

    if (current.select.selectedIndex !== choice.index) {
      current.select.selectedIndex = choice.index;
      // As the browser does: React's onChange and react-hook-form both listen for change.
      current.select.dispatchEvent(new Event('input', { bubbles: true }));
      current.select.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }

  function move(step: 1 | -1) {
    for (let next = active + step; next >= 0 && next < shown.length; next += step) {
      if (usable(next)) {
        setActive(next);
        return;
      }
    }
  }

  // Opens it from the mouse or the keyboard on any select in the page.
  useEffect(() => {
    function start(select: HTMLSelectElement, typed: string) {
      const host = document.createElement('span');

      // No box of its own: a flex row around the select (a filter's label) keeps its spacing.
      host.style.display = 'contents';
      select.after(host);
      const choices = choicesOf(select);
      const selected = choices.findIndex((choice) => choice.index === select.selectedIndex);
      const next = { choices, host, select };

      setQuery(typed);
      setActive(
        typed
          ? firstUsable(choices.filter((choice) => matches(choice.label, typed)))
          : Math.max(0, selected),
      );
      openRef.current = next;
      setOpen(next);
    }

    const onPointerDown = (event: PointerEvent) => {
      lastPointer.current = event.pointerType;
    };

    const onMouseDown = (event: MouseEvent) => {
      const current = openRef.current;
      const target = event.target instanceof Element ? event.target.closest('select') : null;

      if (current && popoverRef.current?.contains(event.target as Node)) return;

      if (current && target === current.select) {
        // Its own select again: shut, as the browser's list does.
        event.preventDefault();
        close(true);
        return;
      }

      if (current) close(false);

      if (event.button !== 0 || lastPointer.current === 'touch' || !searchable(target)) return;
      // The browser's own list does not open; this one does.
      event.preventDefault();
      start(target, '');
    };

    const onKeyDown = (event: KeyboardEvent) => {
      const select = event.target;

      if (openRef.current || !searchable(select) || event.ctrlKey || event.metaKey) return;

      // Enter too: Chrome on Windows opens its own list on it.
      const opener =
        event.key === 'Enter' ||
        event.key === ' ' ||
        event.key === 'F4' ||
        (event.altKey && (event.key === 'ArrowDown' || event.key === 'ArrowUp'));
      const letter = event.key.length === 1 && event.key !== ' ' && !event.altKey;

      if (!opener && !letter) return;
      event.preventDefault();
      start(select, letter ? event.key : '');
    };

    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('mousedown', onMouseDown, true);
    document.addEventListener('keydown', onKeyDown, true);

    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('mousedown', onMouseDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [close]);

  // Shown in the top layer, searched at once; shut when the page scrolls or resizes under it.
  useLayoutEffect(() => {
    if (!open) return undefined;

    const popover = popoverRef.current;

    if (topLayer) popover?.showPopover();
    inputRef.current?.focus({ preventScroll: true });

    const onScroll = (event: Event) => {
      if (!popover?.contains(event.target as Node)) close(false);
    };
    const onResize = () => close(false);

    document.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);

    return () => {
      document.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
      open.host.remove();
    };
  }, [close, open]);

  useEffect(() => {
    if (open) {
      document.getElementById(`${listId}-${active}`)?.scrollIntoView?.({ block: 'nearest' });
    }
  }, [active, listId, open]);

  if (!open) return null;

  const name =
    open.select.getAttribute('aria-label') ?? open.select.labels?.[0]?.textContent?.trim();
  // Options in a row with the same group sit under its heading, as the browser shows them.
  const runs = shown.reduce<
    Array<{ group: string | null; items: Array<[Choice, number]>; start: number }>
  >((all, choice, at) => {
    const last = all.at(-1);

    if (last && last.group === choice.group) last.items.push([choice, at]);
    else all.push({ group: choice.group, items: [[choice, at]], start: at });

    return all;
  }, []);
  const row = ([choice, at]: [Choice, number]) => (
    <div
      aria-disabled={choice.disabled || undefined}
      aria-selected={choice.index === open.select.selectedIndex}
      className={cn(
        'flex min-h-9 cursor-pointer items-center gap-2 rounded-control px-2.5 text-sm text-ds-text',
        at === active && !choice.disabled && 'bg-ds-subtle',
        choice.index === open.select.selectedIndex && 'font-semibold text-ds-link',
        choice.disabled && 'cursor-not-allowed text-ds-muted',
      )}
      id={`${listId}-${at}`}
      key={choice.index}
      onClick={() => pick(choice)}
      onMouseEnter={() => {
        if (!choice.disabled) setActive(at);
      }}
      role="option"
    >
      <span className="min-w-0 flex-1 truncate">{choice.label}</span>
      {choice.index === open.select.selectedIndex ? (
        <Check aria-hidden="true" className="h-4 w-4 shrink-0" />
      ) : null}
    </div>
  );

  return createPortal(
    <div
      className="fixed z-[100] m-0 flex flex-col overflow-hidden rounded-control border border-ds-border bg-ds-surface p-1 text-ds-text shadow-card"
      // It sits inside the select's label: a click here would reach the label, which clicks the
      // select, and the browser then opened its own list over the pick.
      onClick={(event) => event.preventDefault()}
      popover={topLayer ? 'manual' : undefined}
      ref={popoverRef}
      style={placeFor(open.select)}
    >
      <div className="relative mb-1 shrink-0">
        <Search
          aria-hidden="true"
          className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ds-muted"
        />
        <input
          aria-activedescendant={usable(active) ? `${listId}-${active}` : undefined}
          aria-autocomplete="list"
          aria-controls={listId}
          aria-expanded="true"
          aria-label="Search options"
          autoComplete="off"
          className="h-9 w-full rounded-control border border-ds-input bg-ds-surface pl-8 pr-10 text-sm text-ds-text outline-hidden placeholder:text-ds-muted focus:border-ds-primary"
          onBlur={(event) => {
            if (!popoverRef.current?.contains(event.relatedTarget)) close(false);
          }}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(
              firstUsable(
                open.choices.filter((choice) => matches(choice.label, event.target.value)),
              ),
            );
          }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              move(event.key === 'ArrowDown' ? 1 : -1);
            } else if (event.key === 'Enter') {
              // Never the form's submit: Enter here picks.
              event.preventDefault();
              const choice = shown[active];

              if (choice) pick(choice);
            } else if (event.key === 'Escape') {
              // Handled: the dialog around it stays open (see Modal).
              event.preventDefault();
              event.stopPropagation();
              close(true);
            } else if (event.key === 'Tab') {
              // Tab goes on from the select, as from the browser's list.
              close(true);
            }
          }}
          placeholder="Search"
          ref={inputRef}
          role="combobox"
          value={query}
        />
        <ClearSearchButton
          className="absolute top-1/2 right-0.5 -translate-y-1/2"
          onClear={() => {
            setQuery('');
            setActive(firstUsable(open.choices));
            inputRef.current?.focus();
          }}
          value={query}
        />
      </div>
      <div
        aria-label={name || undefined}
        className="min-h-0 flex-1 overflow-y-auto"
        id={listId}
        // Keeps the search box focused while the list is clicked or scrolled.
        onMouseDown={(event) => event.preventDefault()}
        role="listbox"
      >
        {shown.length === 0 ? (
          <p className="px-2.5 py-2 text-sm text-ds-muted">No matches</p>
        ) : null}
        {runs.map((run) =>
          run.group === null ? (
            <Fragment key={run.start}>{run.items.map(row)}</Fragment>
          ) : (
            <div aria-label={run.group} key={run.start} role="group">
              <div
                className="px-2.5 pb-1 pt-2 text-xs font-semibold text-ds-muted"
                role="presentation"
              >
                {run.group}
              </div>
              {run.items.map(row)}
            </div>
          ),
        )}
      </div>
    </div>,
    open.host,
  );
}
