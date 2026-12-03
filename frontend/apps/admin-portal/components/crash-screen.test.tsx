import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import GlobalError from '@/app/global-error';
import PageError from '@/app/error';
import { CrashScreen } from './crash-screen';

describe('the crash screen', () => {
  it('says what happened, gives the error ID for support, and tries again by reloading', async () => {
    const retry = vi.fn();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    render(
      <CrashScreen error={Object.assign(new Error('boom'), { digest: 'abc123' })} retry={retry} />,
    );

    expect(screen.getByRole('heading', { name: 'Unable to load this page' })).toBeInTheDocument();
    expect(screen.getByText('Error ID: abc123')).toBeInTheDocument();
    // A full page load, under the portal's prefix: whatever broke starts afresh.
    expect(screen.getByRole('link', { name: 'Go to dashboard' })).toHaveAttribute(
      'href',
      expect.stringMatching(/^\/\w+\/dashboard$/),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(retry).toHaveBeenCalledOnce();
  });

  it('copes with a thrown value that is not an Error', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    render(<CrashScreen error="plain text" retry={() => undefined} />);

    expect(screen.getByRole('heading', { name: 'Unable to load this page' })).toBeInTheDocument();
    expect(screen.queryByText(/Error ID/)).toBeNull();
  });

  it('is what a page crash shows, and what a crash of the outer layout shows in its own document', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    render(<PageError error={new Error('page')} retry={() => undefined} />);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();

    // The outer layout is gone when this shows, so it brings its own html and body.
    const page = renderToStaticMarkup(
      <GlobalError error={new Error('layout')} retry={() => undefined} />,
    );
    expect(page).toMatch(
      /^<html lang="en">.*<title>Unable to load this page \| F&amp;B<\/title>.*<body>/,
    );
    expect(page).toContain('Unable to load this page');
  });
});
