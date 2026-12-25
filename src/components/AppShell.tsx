import React, { useState } from 'react';
import {
  CalendarClock,
  CloudOff,
  LayoutDashboard,
  LogOut,
  Menu,
  RefreshCw,
  Settings,
  Target,
  Users,
  X,
  Briefcase,
} from 'lucide-react';
import { BrandMark } from './BrandMark';
import { PWAInstallButton } from './PWAInstallButton';
import type { AuthUser } from '../lib/types';

export type AppRoute = 'dashboard' | 'leads' | 'meetings' | 'targets' | 'users' | 'settings';

interface AppShellProps {
  user: AuthUser;
  route: AppRoute;
  onNavigate: (route: AppRoute) => void;
  onLogout: () => void;
  isOnline: boolean;
  pendingOfflineCount: number;
  onOpenSyncReview: () => void;
  children: React.ReactNode;
}

const ROLE_LABELS: Record<AuthUser['role'], string> = {
  master_admin: 'Master Admin',
  do: 'Development Officer',
  agent: 'Agent',
};

export const AppShell: React.FC<AppShellProps> = ({
  user,
  route,
  onNavigate,
  onLogout,
  isOnline,
  pendingOfflineCount,
  onOpenSyncReview,
  children,
}) => {
  const [drawerOpen, setDrawerOpen] = useState(false);

  const navItems: Array<{ id: AppRoute; label: string; shortLabel: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'dashboard', label: 'Dashboard', shortLabel: 'Home', icon: LayoutDashboard },
    { id: 'leads', label: 'Leads', shortLabel: 'Leads', icon: Briefcase },
    { id: 'meetings', label: 'Meetings', shortLabel: 'Meetings', icon: CalendarClock },
    { id: 'targets', label: 'Targets', shortLabel: 'Targets', icon: Target },
  ];

  if (user.role === 'master_admin' || user.role === 'do') {
    navItems.push({ id: 'users', label: 'Team & Users', shortLabel: 'Team', icon: Users });
  }
  if (user.role === 'master_admin') {
    navItems.push({ id: 'settings', label: 'Settings', shortLabel: 'Setup', icon: Settings });
  }

  const mobileTabs = navItems.slice(0, 5);
  const currentTitle = navItems.find((n) => n.id === route)?.label ?? 'Dashboard';

  const handleNav = (id: AppRoute) => {
    onNavigate(id);
    setDrawerOpen(false);
  };

  const initials = user.name
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? '')
    .join('');

  return (
    <div className="min-h-screen flex bg-[#F4F7FB] text-slate-900">
      {/* Desktop Navy Sidebar */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col lg:fixed lg:inset-y-0 bg-navy-900 text-white z-30">
        <div className="h-16 px-6 flex items-center border-b border-white/10">
          <BrandMark inverted />
        </div>

        <nav className="flex-1 px-3 py-5 space-y-1 overflow-y-auto" aria-label="Primary navigation">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = route === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleNav(item.id)}
                className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  active
                    ? 'bg-blue-600 text-white'
                    : 'text-blue-100/80 hover:bg-white/10 hover:text-white'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-white/10 space-y-3">
          <div className="flex items-center gap-3 px-1">
            <div className="h-9 w-9 rounded-full bg-blue-600/30 border border-blue-400/30 flex items-center justify-center text-xs font-bold text-white shrink-0">
              {initials || 'LT'}
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-white truncate">{user.name}</p>
              <p className="text-xs text-blue-200/75 truncate">{ROLE_LABELS[user.role]}</p>
            </div>
          </div>

          <button
            type="button"
            onClick={onLogout}
            className="w-full flex items-center justify-center gap-2 h-10 rounded-lg border border-white/15 text-xs font-semibold text-blue-100 hover:bg-white/10 hover:text-white transition-colors cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign out</span>
          </button>
        </div>
      </aside>

      {/* Mobile Slide-Over Drawer */}
      {drawerOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-950/60 backdrop-blur-[1px]"
            onClick={() => setDrawerOpen(false)}
          />
          <aside className="relative w-72 max-w-[82vw] bg-navy-900 text-white flex flex-col z-10">
            <div className="h-14 px-5 flex items-center justify-between border-b border-white/10">
              <BrandMark inverted size="sm" />
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                className="p-2 rounded-lg text-blue-200 hover:bg-white/10"
                aria-label="Close menu"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
              {navItems.map((item) => {
                const Icon = item.icon;
                const active = route === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleNav(item.id)}
                    className={`w-full flex items-center gap-3 px-3.5 min-h-[44px] rounded-lg text-sm font-medium transition-colors cursor-pointer ${
                      active
                        ? 'bg-blue-600 text-white'
                        : 'text-blue-100/85 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>

            <div className="p-4 border-t border-white/10 space-y-3">
              <div className="px-1">
                <p className="text-sm font-semibold text-white truncate">{user.name}</p>
                <p className="text-xs text-blue-200/75 truncate">
                  {ROLE_LABELS[user.role]} · {user.email}
                </p>
              </div>
              <PWAInstallButton darkSurface />
              <button
                type="button"
                onClick={onLogout}
                className="w-full flex items-center justify-center gap-2 min-h-[44px] rounded-lg border border-white/15 text-xs font-semibold text-blue-100 hover:bg-white/10 cursor-pointer"
              >
                <LogOut className="w-4 h-4" />
                <span>Sign out</span>
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Column */}
      <div className="flex-1 flex flex-col min-w-0 lg:pl-64">
        {/* Compact Top Bar (<= 56px on mobile for 15% sticky height cap) */}
        <header className="sticky top-0 z-20 h-14 lg:h-16 bg-white/95 backdrop-blur-md border-b border-slate-200 px-3 sm:px-6 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              className="lg:hidden inline-flex items-center justify-center h-10 w-10 rounded-lg text-slate-700 hover:bg-slate-100 shrink-0"
              aria-label="Open menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="min-w-0">
              <h1 className="font-display text-base sm:text-lg font-bold text-slate-900 truncate">
                {currentTitle}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {!isOnline && (
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-700 whitespace-nowrap">
                <CloudOff className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Offline</span>
              </span>
            )}

            {pendingOfflineCount > 0 && (
              <button
                type="button"
                onClick={onOpenSyncReview}
                className="inline-flex items-center gap-1.5 h-9 px-2.5 rounded-lg border border-amber-300 bg-amber-50 text-xs font-semibold text-amber-800 hover:bg-amber-100 whitespace-nowrap cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>{pendingOfflineCount} queued</span>
              </button>
            )}

            <PWAInstallButton compact />

            <button
              type="button"
              onClick={onLogout}
              className="lg:hidden inline-flex items-center justify-center h-9 w-9 rounded-lg text-slate-600 hover:bg-slate-100 shrink-0"
              aria-label="Sign out"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </header>

        {/* Scrollable Workspace Content */}
        <main className="flex-1 w-full max-w-[1440px] mx-auto px-3.5 sm:px-6 lg:px-8 py-5 sm:py-6 pb-24 lg:pb-8 min-w-0">
          {children}
        </main>
      </div>

      {/* Fixed Mobile Bottom Navigation Bar (52-60px compact height) */}
      <nav
        aria-label="Mobile navigation"
        className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-white/95 backdrop-blur-md border-t border-slate-200 pb-safe"
      >
        <div
          className="grid items-center h-14"
          style={{ gridTemplateColumns: `repeat(${mobileTabs.length}, minmax(0, 1fr))` }}
        >
          {mobileTabs.map((item) => {
            const Icon = item.icon;
            const active = route === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleNav(item.id)}
                className={`flex flex-col items-center justify-center gap-0.5 h-full min-h-[44px] transition-colors cursor-pointer ${
                  active ? 'text-blue-700' : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                <Icon className="w-[18px] h-[18px]" />
                <span className="text-[10px] font-semibold leading-none whitespace-nowrap">
                  {item.shortLabel}
                </span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
};
