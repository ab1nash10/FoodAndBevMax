'use client';

import { Button } from '@aahar/ui';
import { AlertTriangle, ArrowLeft, LogOut, Menu, Search, X } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  LogOutShiftDialog,
  shiftsToEnd,
  type LogOutShift,
} from '@/components/admin-shell/log-out-shift-dialog';
import { MobileTabBar } from '@/components/admin-shell/mobile-tab-bar';
import { AccountMenu, SidebarActions } from '@/components/admin-shell/sidebar-actions';
import { PageActionsSlot } from '@/components/page-actions';
import { CommandPalette, type PalettePage } from '@/components/command-palette';
import { BrandMark, EmptyState } from '@/components/design-system';
import { useAuth } from '@/components/auth-provider';
import { useLocationContext } from '@/components/location-context';
import { PreferencesDialog } from '@/components/preferences/preferences-dialog';
import { useApplyThemePreference } from '@/components/preferences/use-preferences';
import { PageSkeleton, Skeleton } from '@/components/ui';
import { openCommandPalette } from '@/lib/command-palette-events';
import { useScreenEnter } from '@/components/swiss-motion';
import { isTillScreen } from '@/lib/pos-paths';
import { canOpenPath, getActiveNavHref, getPermittedPages } from '@/lib/navigation';
import { cn } from '@/lib/utils';
import { useApplyDensity } from '@/lib/use-density';
import { usePhoneCardLabels } from '@/lib/use-phone-card-labels';
import { HeaderLocationSelector } from '@/components/admin-shell/header-location-selector';
import { SidebarContent, useNavCounts } from '@/components/admin-shell/sidebar-content';
import { ModulePills, ModuleTabs, pillLabel, useModules } from '@/components/admin-shell/top-nav';

function LoadingShell({ onRetry }: Readonly<{ onRetry?: () => void }>) {
  return (
    <div className="min-h-svh bg-background p-6">
      <div className="mx-auto max-w-5xl space-y-4">
        {onRetry ? (
          <EmptyState
            action={
              <Button onClick={onRetry} size="sm" type="button" variant="outline">
                Try again
              </Button>
            }
            description="F&B services are not answering yet. They may be starting; try again in a moment."
            icon={AlertTriangle}
            title="Could not load your locations"
          />
        ) : (
          <>
            <Skeleton className="h-12 w-48" />
            <Skeleton className="h-28 w-full" />
            <Skeleton className="h-72 w-full" />
          </>
        )}
      </div>
    </div>
  );
}

/**
 * Keeps --app-header-h (globals.css) at the header's real height, for panels that stick below
 * it: the page tabs wrap to a second line on narrow windows rather than scroll out of sight.
 */
function trackHeaderHeight(header: HTMLElement | null) {
  if (!header) return;

  const observer = new ResizeObserver(() => {
    document.documentElement.style.setProperty('--app-header-h', `${header.offsetHeight}px`);
  });

  observer.observe(header);

  return () => observer.disconnect();
}

export function AdminShell({ children }: Readonly<{ children: ReactNode }>) {
  const { currentUser, hasPermission, isAuthenticated, isReady, logout, roles, sessionNotice } =
    useAuth();
  const { isLoadingLocations, locationsFailed, retryLocations } = useLocationContext();
  useApplyThemePreference();
  usePhoneCardLabels();
  useApplyDensity();
  const pathname = usePathname();
  const router = useRouter();
  const navCounts = useNavCounts(hasPermission);
  const { active: activeModule } = useModules(hasPermission);
  const palettePages = useMemo(
    () =>
      getPermittedPages(hasPermission).map((page): PalettePage => ({
        count: page.badge ? navCounts[page.badge] : undefined,
        group: page.group,
        href: page.href,
        label: page.label,
      })),
    [hasPermission, navCounts],
  );
  // The open page's place in the menu: which side a new screen slides in from.
  const activeHref = getActiveNavHref(pathname);
  const mainRef = useScreenEnter<HTMLElement>(
    pathname,
    palettePages.findIndex((page) => page.href === activeHref),
  );
  // Menu links whose page is still on its way (dev mode, or not prefetched yet): until it
  // arrives the old page gives way to the loading shape, so a click answers at once.
  const [pendingLinks, setPendingLinks] = useState(0);
  const onPending = useCallback((change: 1 | -1) => setPendingLinks((n) => n + change), []);
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [isPreferencesOpen, setIsPreferencesOpen] = useState(false);
  // The user's open POS shifts, found on Log out: they must end or hand each over first.
  const [openShifts, setOpenShifts] = useState<LogOutShift[]>([]);
  // Where a swipe on the phone menu began; a swipe left of 60px closes it.
  const swipeStartX = useRef<number | null>(null);

  // A session that just ended (sessionNotice) is already on its way to sign-in with the reason
  // in the address (8 idle hours, expired); a second redirect here would drop that reason.
  useEffect(() => {
    if (isReady && !isAuthenticated && !sessionNotice) {
      router.replace('/auth/login');
    }
  }, [isAuthenticated, isReady, router, sessionNotice]);

  // A page the user's permissions do not cover (typed, bookmarked or linked from elsewhere)
  // goes to /forbidden before it mounts, so it never shows its chrome or fires refused requests.
  const isPermitted = canOpenPath(pathname, hasPermission);

  useEffect(() => {
    if (isReady && isAuthenticated && !isPermitted) {
      router.replace('/forbidden');
    }
  }, [isAuthenticated, isPermitted, isReady, router]);

  useEffect(() => {
    setIsMobileMenuOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!isMobileMenuOpen) {
      return;
    }

    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsMobileMenuOpen(false);
      }
    };

    document.addEventListener('keydown', closeOnEscape);

    return () => document.removeEventListener('keydown', closeOnEscape);
  }, [isMobileMenuOpen]);

  // Pages mount once the user's location has settled, so their first requests already ask
  // for it rather than for every location.
  if (!isReady || !isAuthenticated || !isPermitted || isLoadingLocations) {
    return <LoadingShell onRetry={locationsFailed ? retryLocations : undefined} />;
  }

  // A steward's phone screen fills the phone with its own header: no top bar, menus or tabs.
  if (pathname === '/deliveries') {
    return <main id="main-content">{children}</main>;
  }

  const displayName = currentUser?.name ?? currentUser?.email ?? currentUser?.mobile ?? 'F&B User';
  const initials = displayName
    .split(/[.@\s]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join('');
  const roleLabel = roles[0] ?? 'Active user';
  const openPalette = openCommandPalette;
  const logOutNow = () => {
    setOpenShifts([]);
    void logout().then(() => router.replace('/auth/login'));
  };
  // Asked only now, on Log out, so no page load waits on it. A failed check never keeps anyone
  // signed in.
  const askLogOut = () => {
    void shiftsToEnd(hasPermission('POS_DAY_CLOSE')).then(
      (shifts) => (shifts.length ? setOpenShifts(shifts) : logOutNow()),
      logOutNow,
    );
  };
  const account = (below = false) => (
    <AccountMenu
      below={below}
      displayName={displayName}
      initials={initials}
      onLogout={askLogOut}
      onPreferences={() => setIsPreferencesOpen(true)}
      roleLabel={roleLabel}
    />
  );

  // POS screens are a till's (the user, 2026-12-23, as on the old app): no menus or tabs, only a
  // bar with a way back to the tiles, the screen's name and its own buttons. The tiles' screen
  // (and anyone who may not open it) has the menu button there instead of the arrow.
  const isPos = isTillScreen(pathname);
  const backToTiles = pathname !== '/pos' && canOpenPath('/pos', hasPermission);
  const posTitle =
    pathname === '/pos'
      ? displayName
      : `${pathname === '/pos/orders' ? 'Active orders' : (palettePages.find((page) => page.href === activeHref)?.label ?? 'POS')} | ${displayName}`;
  const posBarButton =
    'grid size-10 shrink-0 place-items-center rounded-full hover:bg-white/10 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-white';

  return (
    <div className="app-canvas relative isolate min-h-svh text-ds-text">
      <a
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-3 focus:z-70 focus:rounded-control focus:bg-ds-surface focus:px-3 focus:py-2 focus:text-sm focus:font-bold focus:text-ds-link focus:shadow-xl focus:outline-hidden focus:ring-2 focus:ring-ds-primary"
        href="#main-content"
      >
        Skip to content
      </a>
      {/* Below xl the module pills don't fit: the menu button opens every module here. */}
      {isMobileMenuOpen ? (
        <div className={cn('fixed inset-0 z-40', !isPos && 'xl:hidden')}>
          <button
            aria-label="Close navigation"
            className="absolute inset-0 bg-ds-overlay backdrop-blur-xs"
            onClick={() => setIsMobileMenuOpen(false)}
            type="button"
          />
          <aside
            className="nav-scope drawer-in relative flex h-full w-[min(17rem,86vw)] select-none flex-col bg-ds-surface text-ds-text shadow-xl"
            onTouchEnd={(event) => {
              const startX = swipeStartX.current;
              swipeStartX.current = null;
              if (startX !== null && (event.changedTouches[0]?.clientX ?? startX) - startX < -60) {
                setIsMobileMenuOpen(false);
              }
            }}
            onTouchStart={(event) => {
              swipeStartX.current = event.touches[0]?.clientX ?? null;
            }}
          >
            <div className="flex items-center justify-between gap-3 pb-3.5 pl-4 pr-3.5 pt-4">
              <BrandMark className="min-w-0" />
              <Button
                aria-label="Close navigation"
                className="h-8 w-8 shrink-0 text-ds-text-3"
                onClick={() => setIsMobileMenuOpen(false)}
                size="icon"
                type="button"
                variant="outline"
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
            <div className={cn('flex flex-col gap-2 px-3 pb-3', !isPos && 'nav:hidden')}>
              {isPos ? <HeaderLocationSelector wide /> : null}
              <SidebarActions onOpenPalette={openPalette} />
            </div>
            <SidebarContent
              counts={navCounts}
              footer={account()}
              hasPermission={hasPermission}
              onNavigate={() => setIsMobileMenuOpen(false)}
            />
          </aside>
        </div>
      ) : null}

      {/* The logo, the module pills, then location, search and account; the module's pages as
          tabs underneath. Below xl a menu button stands in for the pills. */}
      <header
        // Solid, not blurred glass: a blur behind a bar that stays put is redrawn on every scroll
        // frame, and Zen (Firefox) scrolled "sticky as hell" under it (2026-11-22).
        // select-none: menus are clicked, not copied (a drag over them selected the labels).
        className="sticky top-0 z-30 select-none border-b border-ds-border/70 bg-ds-surface"
        ref={trackHeaderHeight}
      >
        {isPos ? (
          <div className="bg-ds-primary text-white">
            <div className="mx-auto flex min-h-14 max-w-[1480px] flex-wrap items-center gap-3 px-4 py-1.5 nav:px-6">
              {backToTiles ? (
                <Link aria-label="Back to POS home" className={posBarButton} href="/pos">
                  <ArrowLeft aria-hidden="true" className="h-5 w-5" />
                </Link>
              ) : (
                <button
                  aria-label="All modules"
                  className={posBarButton}
                  onClick={() => setIsMobileMenuOpen(true)}
                  title="All modules"
                  type="button"
                >
                  <Menu aria-hidden="true" className="h-5 w-5" />
                </button>
              )}
              <p className="min-w-0 flex-1 truncate text-base font-semibold tracking-[-0.01em]">
                {posTitle}
              </p>
              {/* The screen's own buttons (AppPageHeader hands them over), in their own colours. */}
              {pathname === '/pos' ? (
                <button
                  className="inline-flex h-10 shrink-0 items-center gap-2 rounded-full border border-white/25 bg-white/10 px-4 text-sm font-semibold transition-colors duration-150 hover:bg-white/20 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-white pointer-coarse:h-11"
                  onClick={askLogOut}
                  type="button"
                >
                  <LogOut aria-hidden="true" className="h-4 w-4" />
                  Log out
                </button>
              ) : (
                <div className="ml-auto flex text-ds-text">
                  <PageActionsSlot />
                </div>
              )}
            </div>
          </div>
        ) : (
          <>
            {/* The same width as <main>, so the logo, the modules, the tabs and the page title share
            one left edge. */}
            <div className="mx-auto flex h-14 max-w-[1480px] items-center gap-3 px-4 nav:gap-5 nav:px-6">
              <Button
                aria-label="Open navigation"
                className="shrink-0 xl:hidden nav:w-auto nav:gap-2 nav:px-3.5"
                onClick={() => setIsMobileMenuOpen(true)}
                size="icon"
                type="button"
                variant="outline"
              >
                <Menu className="h-5 w-5" />
                {activeModule ? (
                  <span className="hidden text-[13.5px] font-semibold text-ds-link nav:inline">
                    {pillLabel(activeModule.group)}
                  </span>
                ) : null}
              </Button>
              <Link
                aria-label="F&B dashboard"
                className="hidden shrink-0 rounded-control-lg focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ds-primary nav:block"
                href="/dashboard"
              >
                <BrandMark className="2xl:hidden" collapsed />
                <BrandMark className="hidden 2xl:flex" />
              </Link>
              <div className="min-w-0 flex-1 nav:hidden">
                <HeaderLocationSelector inHeader wide />
              </div>
              <ModulePills
                className="hidden min-w-0 flex-1 xl:flex"
                counts={navCounts}
                hasPermission={hasPermission}
                onPending={onPending}
              />
              <div className="hidden flex-1 nav:block xl:hidden" />
              <div className="flex shrink-0 items-center gap-2">
                <div className="hidden nav:block">
                  <HeaderLocationSelector />
                </div>
                {/* Search (the command palette, Ctrl K): a round icon, so the modules always fit. */}
                <button
                  aria-keyshortcuts="Control+K"
                  aria-label="Search"
                  className="grid h-10 w-10 shrink-0 place-items-center rounded-full border border-ds-border bg-ds-surface text-ds-text-2 transition-colors duration-150 hover:border-ds-primary-border hover:text-ds-text focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ds-primary"
                  onClick={openPalette}
                  title="Search (Ctrl K)"
                  type="button"
                >
                  <Search className="h-4 w-4 shrink-0" strokeWidth={1.9} />
                </button>
                {account(true)}
              </div>
            </div>
            <ModuleTabs
              className="mx-auto hidden max-w-[1480px] px-4 py-1.5 nav:block nav:px-6"
              counts={navCounts}
              hasPermission={hasPermission}
              onPending={onPending}
            />
          </>
        )}
      </header>
      <main
        // pb-24 below nav: room for the phone tab bar, so it never hides the last row.
        className="mx-auto w-full max-w-[1480px] px-4 pb-24 pt-4 focus:outline-hidden nav:px-6 nav:pb-10 nav:pt-5"
        id="main-content"
        ref={mainRef}
        tabIndex={-1}
      >
        {/* No React ViewTransition: it waits for the whole new screen before it starts, which
            held each click ~0.9 s (measured 2026-10-22). The screen shows the moment it is
            ready and slides in from where it was opened as it shows (useScreenEnter). */}
        <div className="contents" hidden={pendingLinks > 0}>
          {children}
        </div>
        {pendingLinks > 0 ? <PageSkeleton /> : null}
      </main>
      <MobileTabBar
        onMore={() => setIsMobileMenuOpen(true)}
        pages={palettePages}
        pathname={pathname}
      />
      <CommandPalette pages={palettePages} />
      {isPreferencesOpen ? <PreferencesDialog onClose={() => setIsPreferencesOpen(false)} /> : null}
      <LogOutShiftDialog
        onClose={() => setOpenShifts([])}
        onEnded={(ended) => {
          const left = openShifts.filter((shift) => shift.id !== ended.id);
          if (left.length) setOpenShifts(left);
          else logOutNow();
        }}
        shifts={openShifts}
      />
    </div>
  );
}
