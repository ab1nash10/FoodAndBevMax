'use client';

import { X } from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * The × inside a search box: empties it in one click (only while something is typed). Every
 * search box has one; the browser's own small × is hidden in globals.css.
 */
export function ClearSearchButton({
  className,
  label = 'Clear search',
  onClear,
  value,
}: Readonly<{ className?: string; label?: string; onClear: () => void; value: string }>) {
  if (!value) return null;

  return (
    <button
      aria-label={label}
      className={cn(
        'grid h-8 w-8 shrink-0 place-items-center rounded-full text-ds-muted transition-colors hover:bg-ds-subtle hover:text-ds-text focus-visible:outline-2 focus-visible:outline-ds-primary',
        className,
      )}
      onClick={(event) => {
        event.preventDefault();
        onClear();
      }}
      // Keeps the box focused (and an open list open) while the × is pressed.
      onMouseDown={(event) => event.preventDefault()}
      title={label}
      type="button"
    >
      <X aria-hidden="true" className="h-4 w-4" />
    </button>
  );
}
