import type { MetadataBundle, OfflineQueuedLead, UserId } from './types';

const QUEUE_KEY_PREFIX = 'leadtrack_offline_queue_v1_';
const META_CACHE_PREFIX = 'leadtrack_meta_cache_v1_';

function queueKey(userId: UserId): string {
  return `${QUEUE_KEY_PREFIX}${userId}`;
}

function metaKey(userId: UserId): string {
  return `${META_CACHE_PREFIX}${userId}`;
}

export function getOfflineQueue(userId: UserId): OfflineQueuedLead[] {
  try {
    const raw = localStorage.getItem(queueKey(userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as OfflineQueuedLead[]) : [];
  } catch {
    return [];
  }
}

export function saveOfflineQueue(userId: UserId, items: OfflineQueuedLead[]): void {
  try {
    localStorage.setItem(queueKey(userId), JSON.stringify(items));
  } catch {
    // ignore storage quota errors gracefully
  }
}

export function enqueueOfflineLead(
  userId: UserId,
  payload: OfflineQueuedLead['payload'],
  sourceName: string,
  productName: string,
): OfflineQueuedLead {
  const clientMutationId =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `lt-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

  const entry: OfflineQueuedLead = {
    clientMutationId,
    userId,
    createdAtClient: new Date().toISOString(),
    payload,
    sourceName,
    productName,
    syncStatus: 'pending',
  };

  const current = getOfflineQueue(userId);
  saveOfflineQueue(userId, [entry, ...current]);
  return entry;
}

export function removeOfflineLead(userId: UserId, clientMutationId: string): OfflineQueuedLead[] {
  const next = getOfflineQueue(userId).filter((i) => i.clientMutationId !== clientMutationId);
  saveOfflineQueue(userId, next);
  return next;
}

export function cacheMetadataForOffline(userId: UserId, meta: MetadataBundle): void {
  try {
    // Store only non-sensitive lookup lists (stages, products, sources) — NO customer lead PII
    const minimal: Pick<MetadataBundle, 'stages' | 'products' | 'sources'> = {
      stages: meta.stages,
      products: meta.products,
      sources: meta.sources,
    };
    localStorage.setItem(metaKey(userId), JSON.stringify(minimal));
  } catch {
    // ignore
  }
}

export function getCachedLookupMetadata(userId: UserId): Pick<MetadataBundle, 'stages' | 'products' | 'sources'> | null {
  try {
    const raw = localStorage.getItem(metaKey(userId));
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * Clears all LeadTrack cached data and offline queue on logout for shared-phone security (TC26).
 */
export async function clearAllUserCachesOnLogout(userId?: UserId): Promise<void> {
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k) continue;
      if (
        k.startsWith(QUEUE_KEY_PREFIX) ||
        k.startsWith(META_CACHE_PREFIX) ||
        (userId !== undefined && k.includes(`_${userId}`))
      ) {
        keysToRemove.push(k);
      }
    }
    for (const k of keysToRemove) {
      localStorage.removeItem(k);
    }
    sessionStorage.clear();
  } catch {
    // ignore
  }

  // Also clear any runtime API caches if present
  if (typeof caches !== 'undefined') {
    try {
      const names = await caches.keys();
      for (const name of names) {
        if (name.includes('api') || name.includes('lead')) {
          await caches.delete(name);
        }
      }
    } catch {
      // ignore
    }
  }
}
