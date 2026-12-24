import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AppPageHeader } from './design-system';
import { ListToolbar } from './list-toolbar';

const header = (
  <AppPageHeader action={<button type="button">New location</button>} title="Places" />
);

describe('a page’s actions (the user, 2026-12-23: no row of their own above a list)', () => {
  it('sit in the list’s toolbar row, and go back above when the list is gone', () => {
    const page = (list: boolean) => (
      <>
        {header}
        {list ? (
          <ListToolbar>
            <input aria-label="Search" />
          </ListToolbar>
        ) : null}
      </>
    );
    const { rerender } = render(page(true));
    const inToolbar = () => screen.getByRole('button').closest('[data-page-actions]') !== null;

    expect(inToolbar()).toBe(true);
    expect(screen.getByRole('heading', { name: 'Places' })).toBeInTheDocument();

    rerender(page(false));
    expect(inToolbar()).toBe(false);
  });

  it('go to the first toolbar only', () => {
    render(
      <>
        {header}
        <ListToolbar>first</ListToolbar>
        <ListToolbar>second</ListToolbar>
      </>,
    );

    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(screen.getByRole('button').closest('div.border-b')).toHaveTextContent('first');
  });
});
