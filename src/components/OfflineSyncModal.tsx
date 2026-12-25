import React from 'react';
import { AlertCircle, CheckCircle2, RefreshCw, Trash2, X } from 'lucide-react';
import { formatINR, formatISTDateTime } from '../lib/ist';
import type { OfflineQueuedLead } from '../lib/types';

interface OfflineSyncModalProps {
  items: OfflineQueuedLead[];
  syncing: boolean;
  isOnline: boolean;
  onSyncNow: () => void;
  onDiscard: (clientMutationId: string) => void;
  onClose: () => void;
}

export const OfflineSyncModal: React.FC<OfflineSyncModalProps> = ({
  items,
  syncing,
  isOnline,
  onSyncNow,
  onDiscard,
  onClose,
}) => {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-[2px]">
      <div className="w-full max-w-lg max-h-[85vh] flex flex-col rounded-2xl bg-white border border-slate-200 shadow-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-bold text-slate-900">
              Offline Sync Queue ({items.length})
            </h2>
            <p className="text-xs text-slate-500">
              Each lead uses a unique ID so reconnecting syncs exactly once.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg text-slate-400 hover:bg-slate-100"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-3">
          {items.length === 0 ? (
            <div className="py-10 text-center text-sm text-slate-500 flex flex-col items-center gap-2">
              <CheckCircle2 className="w-8 h-8 text-emerald-600" />
              <span>All offline leads are synced.</span>
            </div>
          ) : (
            items.map((item) => (
              <div
                key={item.clientMutationId}
                className={`rounded-xl border p-3.5 text-xs space-y-1.5 ${
                  item.syncStatus === 'duplicate'
                    ? 'border-amber-300 bg-amber-50/70'
                    : item.syncStatus === 'error'
                      ? 'border-rose-300 bg-rose-50/70'
                      : 'border-slate-200 bg-white'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="font-semibold text-sm text-slate-900">{item.payload.name}</p>
                    <p className="text-slate-500 tabular-nums">
                      {item.payload.mobile} · {item.payload.area} · {formatINR(item.payload.expectedAnnualPremium)}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onDiscard(item.clientMutationId)}
                    className="p-1.5 rounded-md text-slate-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                    title="Remove from queue"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>

                <p className="text-slate-500">
                  {item.productName} · {item.sourceName} · Saved {formatISTDateTime(item.createdAtClient)}
                </p>

                {item.syncStatus === 'duplicate' && (
                  <p className="flex items-start gap-1.5 text-amber-800 font-medium pt-1">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span>Duplicate detected: {item.errorMessage}</span>
                  </p>
                )}
                {item.syncStatus === 'error' && (
                  <p className="flex items-start gap-1.5 text-rose-700 font-medium pt-1">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span>{item.errorMessage}</span>
                  </p>
                )}
              </div>
            ))
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex items-center justify-between gap-3">
          <span className="text-xs text-slate-600">
            {isOnline ? 'Online and ready to sync' : 'Offline — waiting for network'}
          </span>
          <button
            type="button"
            disabled={!isOnline || syncing || items.length === 0}
            onClick={onSyncNow}
            className="inline-flex items-center gap-1.5 h-9 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-xs font-semibold text-white cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
            <span>{syncing ? 'Syncing…' : 'Sync Now'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
