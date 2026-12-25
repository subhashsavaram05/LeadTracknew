import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, X } from 'lucide-react';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { AppShell, type AppRoute } from './components/AppShell';
import { AuthScreen } from './components/AuthScreen';
import { DashboardView } from './components/DashboardView';
import { LeadDetailModal } from './components/LeadDetailModal';
import { LeadsView } from './components/LeadsView';
import { MeetingsView } from './components/MeetingsView';
import { OfflineSyncModal } from './components/OfflineSyncModal';
import { SettingsView } from './components/SettingsView';
import { TargetsView } from './components/TargetsView';
import { useToast } from './components/ToastContext';
import { UsersView } from './components/UsersView';
import { useOnlineStatus } from './hooks/usePWAInstall';
import { apiRequest, ApiError } from './lib/api';
import { firebaseSignOut } from './lib/firebase';
import { isSupabaseConfigured } from './lib/supabase';
import {
  cacheMetadataForOffline,
  clearAllUserCachesOnLogout,
  getCachedLookupMetadata,
  getOfflineQueue,
  removeOfflineLead,
  saveOfflineQueue,
} from './lib/offline-queue';
import type {
  AuthUser,
  LeadFilters,
  MetadataBundle,
  OfflineQueuedLead,
  UserId,
} from './lib/types';

function readLeadIdFromUrl(): number | null {
  const match = /^\/leads\/(\d+)$/.exec(window.location.pathname);
  return match ? Number(match[1]) : null;
}

function readRouteFromUrl(): AppRoute {
  const p = window.location.pathname;
  if (p.startsWith('/leads')) return 'leads';
  if (p.startsWith('/meetings')) return 'meetings';
  if (p.startsWith('/targets')) return 'targets';
  if (p.startsWith('/users')) return 'users';
  if (p.startsWith('/settings')) return 'settings';
  return 'dashboard';
}

const EMPTY_META: MetadataBundle = {
  stages: [],
  products: [],
  sources: [],
  dos: [],
  agents: [],
  areas: [],
  meetingRecipients: [],
};

export default function App() {
  const { notify, confirmAction } = useToast();
  const isOnline = useOnlineStatus();

  const [booting, setBooting] = useState(true);
  const [needsBootstrap, setNeedsBootstrap] = useState(false);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [metadata, setMetadata] = useState<MetadataBundle>(EMPTY_META);

  const [route, setRoute] = useState<AppRoute>(() => readRouteFromUrl());
  const [leadFilters, setLeadFilters] = useState<LeadFilters>({});
  const [openLeadId, setOpenLeadId] = useState<number | null>(() => readLeadIdFromUrl());
  const [refreshTick, setRefreshTick] = useState(0);

  // Offline queue state
  const [offlineQueue, setOfflineQueue] = useState<OfflineQueuedLead[]>([]);
  const [showSyncModal, setShowSyncModal] = useState(false);
  const [syncing, setSyncing] = useState(false);

  // Safe PWA update prompt (preserves unsynced offline leads — TC27)
  const {
    needRefresh: [needRefresh, setNeedRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisteredSW() {
      // registered cleanly
    },
    onRegisterError() {
      // ignore in restricted iframe environments
    },
  });

  const navigate = useCallback((nextRoute: AppRoute) => {
    setRoute(nextRoute);
    const targetPath = nextRoute === 'dashboard' ? '/' : `/${nextRoute}`;
    if (window.location.pathname !== targetPath) {
      window.history.pushState({}, '', targetPath);
    }
  }, []);

  const handleOpenLead = useCallback((id: number) => {
    setOpenLeadId(id);
    window.history.pushState({}, '', `/leads/${id}`);
  }, []);

  const handleCloseLead = useCallback(() => {
    setOpenLeadId(null);
    const base = route === 'dashboard' ? '/' : `/${route}`;
    if (window.location.pathname !== base) {
      window.history.pushState({}, '', base);
    }
  }, [route]);

  useEffect(() => {
    const onPop = () => {
      setRoute(readRouteFromUrl());
      setOpenLeadId(readLeadIdFromUrl());
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const loadMetadata = useCallback(async (uid: UserId) => {
    try {
      const meta = await apiRequest<MetadataBundle>('/api/metadata');
      setMetadata(meta);
      cacheMetadataForOffline(uid, meta);
    } catch {
      const cached = getCachedLookupMetadata(uid);
      if (cached) {
        setMetadata({ ...EMPTY_META, ...cached });
      }
    }
  }, []);

  useEffect(() => {
    let active = true;
    const boot = async () => {
      try {
        const status = await apiRequest<{ needsBootstrap: boolean }>('/api/auth/setup-status');
        if (!active) return;
        setNeedsBootstrap(status.needsBootstrap);
        if (!status.needsBootstrap) {
          try {
            const me = await apiRequest<{ user: AuthUser }>('/api/auth/me');
            if (!active) return;
            setUser(me.user);
            setOfflineQueue(getOfflineQueue(me.user.id));
            await loadMetadata(me.user.id);
          } catch (err) {
            if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
              setUser(null);
            }
          }
        }
      } catch {
        // offline boot fallback gracefully shows login
      } finally {
        if (active) setBooting(false);
      }
    };
    void boot();
    return () => {
      active = false;
    };
  }, [loadMetadata]);

  const handleAuthenticated = async (authedUser: AuthUser, notice?: string) => {
    setUser(authedUser);
    setNeedsBootstrap(false);
    setOfflineQueue(getOfflineQueue(authedUser.id));
    await loadMetadata(authedUser.id);
    // Keep deep link if user opened /leads/:id before signing in
    if (!readLeadIdFromUrl()) {
      navigate('dashboard');
    }
    if (notice) {
      notify('success', notice);
    }
  };

  const refreshQueueFromStorage = useCallback(() => {
    if (!user) return;
    setOfflineQueue(getOfflineQueue(user.id));
  }, [user]);

  const handleSyncOfflineQueue = useCallback(async () => {
    if (!user || !isOnline || syncing) return;
    const current = getOfflineQueue(user.id);
    const pendingItems = current.filter((i) => i.syncStatus === 'pending' || i.syncStatus === 'error');
    if (pendingItems.length === 0) return;

    setSyncing(true);
    try {
      const res = await apiRequest<{
        results: Array<{
          clientMutationId: string;
          status: 'synced' | 'duplicate' | 'error';
          message: string;
        }>;
      }>('/api/leads/sync', {
        method: 'POST',
        body: JSON.stringify({
          items: pendingItems.map((p) => ({
            ...p.payload,
            clientMutationId: p.clientMutationId,
          })),
        }),
      });

      const byId = new Map(res.results.map((r) => [r.clientMutationId, r]));
      let syncedCount = 0;
      let duplicateCount = 0;
      const remaining: OfflineQueuedLead[] = [];

      for (const item of current) {
        const outcome = byId.get(item.clientMutationId);
        if (!outcome) {
          remaining.push(item);
          continue;
        }
        if (outcome.status === 'synced') {
          syncedCount++;
        } else if (outcome.status === 'duplicate') {
          duplicateCount++;
          remaining.push({ ...item, syncStatus: 'duplicate', errorMessage: outcome.message });
        } else {
          remaining.push({ ...item, syncStatus: 'error', errorMessage: outcome.message });
        }
      }

      saveOfflineQueue(user.id, remaining);
      setOfflineQueue(remaining);
      if (syncedCount > 0) {
        notify('success', `Synced ${syncedCount} offline lead(s).`);
        setRefreshTick((t) => t + 1);
      }
      if (duplicateCount > 0) {
        notify('error', `${duplicateCount} duplicate lead(s) found during sync. Review queue to resolve.`);
        setShowSyncModal(true);
      }
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Offline sync failed.');
    } finally {
      setSyncing(false);
    }
  }, [user, isOnline, syncing, notify]);

  // Auto-sync queued leads whenever device reconnects (TC25)
  useEffect(() => {
    if (user && isOnline && offlineQueue.some((i) => i.syncStatus === 'pending')) {
      void handleSyncOfflineQueue();
    }
  }, [user, isOnline]);

  // TC26: Warn if unsynced leads remain and clear all cached lead data on logout
  const handleLogout = async () => {
    const queueCount = user ? getOfflineQueue(user.id).length : 0;
    if (queueCount > 0) {
      const ok = await confirmAction({
        title: `${queueCount} unsynced offline lead(s)`,
        description:
          'You still have offline leads that have not synced to the server. Logging out on a shared phone will permanently clear all local cached data. Continue?',
        confirmLabel: 'Clear & Sign Out',
        danger: true,
      });
      if (!ok) return;
    }

    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } catch {
      // proceed with client cleanup regardless
    }
    if (!isSupabaseConfigured) {
      try {
        await firebaseSignOut();
      } catch {
        // ignore if signed in via password session
      }
    }
    await clearAllUserCachesOnLogout(user?.id);
    setUser(null);
    setMetadata(EMPTY_META);
    setOfflineQueue([]);
    setOpenLeadId(null);
    setLeadFilters({});
    navigate('dashboard');
  };

  const handleDrillDown = (filters: LeadFilters) => {
    setLeadFilters(filters);
    navigate('leads');
  };

  const triggerGlobalRefresh = useCallback(() => {
    setRefreshTick((t) => t + 1);
    if (user) {
      void loadMetadata(user.id);
    }
  }, [user, loadMetadata]);

  if (booting) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-navy-900 text-white">
        <div className="flex flex-col items-center gap-3">
          <div className="h-8 w-8 rounded-full border-2 border-blue-400 border-t-transparent animate-spin" />
          <p className="font-display text-sm font-semibold tracking-wide text-blue-100">
            Loading LeadTrack…
          </p>
        </div>
      </div>
    );
  }

  if (!user) {
    return <AuthScreen needsBootstrap={needsBootstrap} onAuthenticated={handleAuthenticated} />;
  }

  return (
    <>
      {/* Safe App Update Prompt (TC27: never force reload over unsynced leads) */}
      {needRefresh && (
        <div className="fixed bottom-16 lg:bottom-4 right-4 z-[60] max-w-xs rounded-xl bg-navy-900 text-white border border-white/15 p-3.5 shadow-2xl flex items-start gap-3">
          <RefreshCw className="w-4 h-4 text-sky-300 shrink-0 mt-0.5" />
          <div className="flex-1 text-xs">
            <p className="font-semibold">Update available</p>
            <p className="text-blue-200/80 mt-0.5">
              {offlineQueue.length > 0
                ? 'Your queued offline leads stay saved safely.'
                : 'Refresh to load the latest version.'}
            </p>
            <div className="mt-2 flex items-center gap-2">
              <button
                type="button"
                onClick={() => updateServiceWorker(true)}
                className="h-7 px-3 rounded-md bg-blue-600 hover:bg-blue-500 text-xs font-semibold cursor-pointer"
              >
                Reload
              </button>
              <button
                type="button"
                onClick={() => setNeedRefresh(false)}
                className="h-7 px-2 text-blue-200 hover:text-white cursor-pointer"
              >
                Later
              </button>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setNeedRefresh(false)}
            className="text-blue-300 hover:text-white"
            aria-label="Close update notice"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      <AppShell
        user={user}
        route={route}
        onNavigate={navigate}
        onLogout={handleLogout}
        isOnline={isOnline}
        pendingOfflineCount={offlineQueue.length}
        onOpenSyncReview={() => setShowSyncModal(true)}
      >
        {route === 'dashboard' && (
          <DashboardView
            user={user}
            metadata={metadata}
            onDrillDown={handleDrillDown}
            onOpenLead={handleOpenLead}
            refreshTick={refreshTick}
          />
        )}

        {route === 'leads' && (
          <LeadsView
            user={user}
            metadata={metadata}
            filters={leadFilters}
            onFiltersChange={setLeadFilters}
            onOpenLead={handleOpenLead}
            isOnline={isOnline}
            onQueueChanged={refreshQueueFromStorage}
            refreshTick={refreshTick}
          />
        )}

        {route === 'meetings' && (
          <MeetingsView
            user={user}
            metadata={metadata}
            onOpenLead={handleOpenLead}
            onChanged={triggerGlobalRefresh}
            refreshTick={refreshTick}
          />
        )}

        {route === 'targets' && (
          <TargetsView
            user={user}
            onChanged={triggerGlobalRefresh}
            refreshTick={refreshTick}
          />
        )}

        {route === 'users' && (
          <UsersView
            user={user}
            metadata={metadata}
            onChanged={triggerGlobalRefresh}
            refreshTick={refreshTick}
          />
        )}

        {route === 'settings' && (
          <SettingsView
            user={user}
            metadata={metadata}
            onChanged={triggerGlobalRefresh}
          />
        )}
      </AppShell>

      {openLeadId !== null && (
        <LeadDetailModal
          leadId={openLeadId}
          user={user}
          metadata={metadata}
          onClose={handleCloseLead}
          onChanged={triggerGlobalRefresh}
        />
      )}

      {showSyncModal && (
        <OfflineSyncModal
          items={offlineQueue}
          syncing={syncing}
          isOnline={isOnline}
          onSyncNow={handleSyncOfflineQueue}
          onDiscard={(mutId) => {
            if (!user) return;
            setOfflineQueue(removeOfflineLead(user.id, mutId));
          }}
          onClose={() => setShowSyncModal(false)}
        />
      )}
    </>
  );
}
