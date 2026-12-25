import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Download,
  Filter,
  Plus,
  Search,
  X,
} from 'lucide-react';
import { apiRequest, ApiError, buildLeadQueryString, downloadCsvExport } from '../lib/api';
import {
  formatINR,
  formatISTDate,
  isValidIndianMobile,
} from '../lib/ist';
import { enqueueOfflineLead } from '../lib/offline-queue';
import type {
  AuthUser,
  LeadFilters,
  LeadItem,
  MetadataBundle,
} from '../lib/types';
import { useToast } from './ToastContext';

interface LeadsViewProps {
  user: AuthUser;
  metadata: MetadataBundle;
  filters: LeadFilters;
  onFiltersChange: (next: LeadFilters) => void;
  onOpenLead: (leadId: number) => void;
  isOnline: boolean;
  onQueueChanged: () => void;
  refreshTick: number;
}

export const LeadsView: React.FC<LeadsViewProps> = ({
  user,
  metadata,
  filters,
  onFiltersChange,
  onOpenLead,
  isOnline,
  onQueueChanged,
  refreshTick,
}) => {
  const { notify } = useToast();
  const [leads, setLeads] = useState<LeadItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showFilters, setShowFilters] = useState(false);
  const [showAdd, setShowAdd] = useState(false);

  // Add Lead form state
  const [name, setName] = useState('');
  const [mobile, setMobile] = useState('');
  const [area, setArea] = useState('');
  const [occupation, setOccupation] = useState('');
  const [sourceId, setSourceId] = useState<string>('');
  const [productId, setProductId] = useState<string>('');
  const [expectedPremium, setExpectedPremium] = useState('');
  const [nextFollowUpDate, setNextFollowUpDate] = useState('');
  const [notes, setNotes] = useState('');
  const [agentId, setAgentId] = useState<string>('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const firstActiveSource = metadata.sources.find((s) => s.isActive);
    const firstActiveProd = metadata.products.find((p) => p.isActive);
    if (!sourceId && firstActiveSource) setSourceId(String(firstActiveSource.id));
    if (!productId && firstActiveProd) setProductId(String(firstActiveProd.id));
  }, [metadata, sourceId, productId]);

  useEffect(() => {
    let active = true;
    const load = async () => {
      setLoading(true);
      setError('');
      try {
        const qs = buildLeadQueryString(filters);
        const res = await apiRequest<{ leads: LeadItem[]; total: number }>(`/api/leads${qs}`);
        if (active) setLeads(res.leads);
      } catch (err) {
        if (active) {
          setError(err instanceof Error ? err.message : 'Unable to load leads.');
        }
      } finally {
        if (active) setLoading(false);
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [filters, refreshTick]);

  const activeFilterCount = [
    filters.monthIst,
    filters.issuedMonthIst,
    filters.dateFrom,
    filters.dateTo,
    filters.doId,
    filters.agentId,
    filters.stageId,
    filters.category,
    filters.productId,
    filters.sourceId,
    filters.area,
    filters.staleOnly,
    filters.followUpDue,
  ].filter(Boolean).length;

  const resetFilters = () => onFiltersChange({});

  const handleExport = async () => {
    try {
      await downloadCsvExport(filters);
      notify('success', `Exported ${leads.length} lead(s) to CSV.`);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to export CSV.');
    }
  };

  const resetAddForm = () => {
    setName('');
    setMobile('');
    setArea('');
    setOccupation('');
    setExpectedPremium('');
    setNextFollowUpDate('');
    setNotes('');
    setAgentId('');
    setFieldErrors({});
  };

  const handleCreateLead = async (e: React.FormEvent) => {
    e.preventDefault();
    const errs: Record<string, string> = {};
    if (name.trim().length < 2) errs['name'] = 'Customer name is required (min 2 characters).';
    if (!isValidIndianMobile(mobile)) {
      errs['mobile'] = 'Enter a valid 10-digit mobile number starting with 6, 7, 8, or 9.';
    }
    if (area.trim().length < 2) errs['area'] = 'Area / locality is required.';
    if (!sourceId) errs['sourceId'] = 'Select a lead source.';
    if (!productId) errs['productId'] = 'Select a product interest.';
    const expNum = Number(expectedPremium || '0');
    if (!Number.isFinite(expNum) || expNum < 0) {
      errs['expectedPremium'] = 'Enter a valid expected annual premium.';
    }

    if (Object.keys(errs).length > 0) {
      setFieldErrors(errs);
      return;
    }
    setFieldErrors({});

    const payload = {
      name: name.trim(),
      mobile: mobile.trim(),
      area: area.trim(),
      occupation: occupation.trim(),
      sourceId: Number(sourceId),
      productId: Number(productId),
      expectedAnnualPremium: expNum,
      notes: notes.trim(),
      nextFollowUpDate: nextFollowUpDate || null,
      ...(user.role !== 'agent' && agentId ? { agentId } : {}),
    };

    // Offline queueing path (TC25)
    if (!isOnline) {
      const sName = metadata.sources.find((s) => s.id === payload.sourceId)?.name ?? 'Source';
      const pName = metadata.products.find((p) => p.id === payload.productId)?.name ?? 'Product';
      enqueueOfflineLead(user.id, payload, sName, pName);
      onQueueChanged();
      notify('info', 'Offline: Lead saved on device and will sync once back online.');
      resetAddForm();
      setShowAdd(false);
      return;
    }

    setSaving(true);
    try {
      const res = await apiRequest<{ leadId: number }>('/api/leads', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      notify('success', 'Lead saved in the first stage.');
      resetAddForm();
      setShowAdd(false);
      onFiltersChange({ ...filters });
      onOpenLead(res.leadId);
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.field) {
          setFieldErrors({ [err.field]: err.message });
        } else {
          setFieldErrors({ form: err.message });
        }
      } else {
        // Network failure while supposedly online -> offer offline queue
        const sName = metadata.sources.find((s) => s.id === payload.sourceId)?.name ?? 'Source';
        const pName = metadata.products.find((p) => p.id === payload.productId)?.name ?? 'Product';
        enqueueOfflineLead(user.id, payload, sName, pName);
        onQueueChanged();
        notify('info', 'Connection interrupted — lead queued safely for offline sync.');
        resetAddForm();
        setShowAdd(false);
      }
    } finally {
      setSaving(false);
    }
  };

  const firstStageName =
    metadata.stages.find((s) => s.isActive && s.category === 'open')?.name ?? 'New';

  const activeAssignableAgents = metadata.agents.filter((a) => a.isActive);

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="bg-white border border-slate-200 rounded-xl p-3.5 sm:p-4 space-y-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative flex-1 min-w-[180px]">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={filters.search ?? ''}
              onChange={(e) => onFiltersChange({ ...filters, search: e.target.value })}
              placeholder="Search name, mobile, area…"
              className="w-full h-10 rounded-lg border border-slate-200 bg-slate-50 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:bg-white focus:ring-2 focus:ring-blue-600/20"
            />
          </div>

          <button
            type="button"
            onClick={() => setShowFilters((v) => !v)}
            className={`inline-flex items-center gap-1.5 h-10 px-3 rounded-lg border text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
              showFilters || activeFilterCount > 0
                ? 'border-blue-600 bg-blue-50 text-blue-700'
                : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            <Filter className="w-3.5 h-3.5" />
            <span>Filters{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}</span>
          </button>

          <button
            type="button"
            onClick={handleExport}
            className="inline-flex items-center gap-1.5 h-10 px-3 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Export CSV</span>
          </button>

          <button
            type="button"
            onClick={() => setShowAdd(true)}
            className="inline-flex items-center gap-1.5 h-10 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 text-xs font-semibold text-white whitespace-nowrap cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Add Lead</span>
          </button>
        </div>

        {/* Expanded Filter Panel */}
        {(showFilters || activeFilterCount > 0) && (
          <div className="pt-3 border-t border-slate-100 space-y-3">
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5">
              <input
                type="date"
                value={filters.dateFrom ?? ''}
                onChange={(e) => onFiltersChange({ ...filters, dateFrom: e.target.value, monthIst: undefined })}
                aria-label="From date"
                className="h-9 rounded-lg border border-slate-200 bg-slate-50 px-2.5 text-xs text-slate-700"
              />
              <input
                type="date"
                value={filters.dateTo ?? ''}
                onChange={(e) => onFiltersChange({ ...filters, dateTo: e.target.value, monthIst: undefined })}
                aria-label="To date"
                className="h-9 rounded-lg border border-slate-200 bg-slate-50 px-2.5 text-xs text-slate-700"
              />

              {user.role === 'master_admin' && (
                <select
                  value={filters.doId ?? ''}
                  onChange={(e) =>
                    onFiltersChange({
                      ...filters,
                      doId: e.target.value || null,
                      agentId: null,
                    })
                  }
                  aria-label="Filter by DO"
                  className="h-9 rounded-lg border border-slate-200 bg-slate-50 px-2.5 text-xs text-slate-700"
                >
                  <option value="">All DOs</option>
                  {metadata.dos.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              )}

              {user.role !== 'agent' && (
                <select
                  value={filters.agentId ?? ''}
                  onChange={(e) =>
                    onFiltersChange({
                      ...filters,
                      agentId: e.target.value || null,
                    })
                  }
                  aria-label="Filter by Agent"
                  className="h-9 rounded-lg border border-slate-200 bg-slate-50 px-2.5 text-xs text-slate-700"
                >
                  <option value="">All Agents</option>
                  {metadata.agents
                    .filter((a) => !filters.doId || String(a.doId) === String(filters.doId))
                    .map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                </select>
              )}

              <select
                value={filters.stageId ?? ''}
                onChange={(e) =>
                  onFiltersChange({
                    ...filters,
                    stageId: e.target.value ? Number(e.target.value) : null,
                    category: '',
                  })
                }
                aria-label="Filter by Stage"
                className="h-9 rounded-lg border border-slate-200 bg-slate-50 px-2.5 text-xs text-slate-700"
              >
                <option value="">All Stages</option>
                {metadata.stages.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>

              <select
                value={filters.productId ?? ''}
                onChange={(e) =>
                  onFiltersChange({
                    ...filters,
                    productId: e.target.value ? Number(e.target.value) : null,
                  })
                }
                aria-label="Filter by Product"
                className="h-9 rounded-lg border border-slate-200 bg-slate-50 px-2.5 text-xs text-slate-700"
              >
                <option value="">All Products</option>
                {metadata.products.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>

              <select
                value={filters.sourceId ?? ''}
                onChange={(e) =>
                  onFiltersChange({
                    ...filters,
                    sourceId: e.target.value ? Number(e.target.value) : null,
                  })
                }
                aria-label="Filter by Source"
                className="h-9 rounded-lg border border-slate-200 bg-slate-50 px-2.5 text-xs text-slate-700"
              >
                <option value="">All Sources</option>
                {metadata.sources.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>

              <select
                value={filters.area ?? ''}
                onChange={(e) => onFiltersChange({ ...filters, area: e.target.value })}
                aria-label="Filter by Area"
                className="h-9 rounded-lg border border-slate-200 bg-slate-50 px-2.5 text-xs text-slate-700"
              >
                <option value="">All Areas</option>
                {metadata.areas.map((ar) => (
                  <option key={ar} value={ar}>
                    {ar}
                  </option>
                ))}
              </select>

              <select
                value={filters.category ?? ''}
                onChange={(e) =>
                  onFiltersChange({
                    ...filters,
                    category: e.target.value as LeadFilters['category'],
                    stageId: null,
                  })
                }
                aria-label="Filter by Status Category"
                className="h-9 rounded-lg border border-slate-200 bg-slate-50 px-2.5 text-xs text-slate-700"
              >
                <option value="">All Statuses</option>
                <option value="open">Open</option>
                <option value="won">Policy Issued</option>
                <option value="lost">Lost</option>
              </select>

              <label className="inline-flex items-center gap-2 h-9 px-2.5 rounded-lg border border-slate-200 bg-slate-50 text-xs font-medium text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(filters.staleOnly)}
                  onChange={(e) => onFiltersChange({ ...filters, staleOnly: e.target.checked })}
                  className="rounded border-slate-300 text-amber-600 focus:ring-amber-500"
                />
                <span>Stale only (&gt;14d)</span>
              </label>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
              <span>
                Showing <strong className="text-slate-900 tabular-nums">{leads.length}</strong> matching lead(s)
                {filters.monthIst ? ` · Created in ${filters.monthIst} (IST)` : ''}
                {filters.issuedMonthIst ? ` · Issued in ${filters.issuedMonthIst} (IST)` : ''}
              </span>
              {activeFilterCount > 0 && (
                <button
                  type="button"
                  onClick={resetFilters}
                  className="font-semibold text-blue-700 hover:underline cursor-pointer"
                >
                  Clear all filters
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {error && (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
          {error}
        </div>
      )}

      {/* Results: Desktop Table + 360px Mobile Cards */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading ? (
          <div className="p-8 space-y-3">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="h-12 rounded-lg bg-slate-100 animate-pulse" />
            ))}
          </div>
        ) : leads.length === 0 ? (
          <div className="px-6 py-14 text-center">
            <p className="font-display text-base font-bold text-slate-900">No leads found</p>
            <p className="mt-1 text-sm text-slate-500">
              {activeFilterCount > 0 || filters.search
                ? 'Try clearing your search or filters to see more records.'
                : 'Add your first customer lead to start tracking visits and targets.'}
            </p>
            <button
              type="button"
              onClick={() => (activeFilterCount > 0 ? resetFilters() : setShowAdd(true))}
              className="mt-4 inline-flex items-center gap-2 h-10 px-4 rounded-lg bg-blue-700 text-xs font-semibold text-white hover:bg-blue-800 cursor-pointer"
            >
              {activeFilterCount > 0 ? 'Reset Filters' : 'Add First Lead'}
            </button>
          </div>
        ) : (
          <>
            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-sm border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-left text-xs font-semibold text-slate-500">
                    <th className="py-3 px-4">Customer</th>
                    <th className="py-3 px-3">Stage</th>
                    <th className="py-3 px-3">Product · Source</th>
                    {user.role !== 'agent' && <th className="py-3 px-3">Owner</th>}
                    <th className="py-3 px-3 text-right">Premium (₹)</th>
                    <th className="py-3 px-4 text-right">Follow-up (IST)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {leads.map((lead) => (
                    <tr
                      key={lead.id}
                      onClick={() => onOpenLead(lead.id)}
                      className="hover:bg-blue-50/50 cursor-pointer transition-colors"
                    >
                      <td className="py-3.5 px-4">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-slate-900">{lead.name}</span>
                          {lead.isStale && (
                            <span
                              title={`No update for ${lead.daysSinceActivity} days`}
                              className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-700"
                            >
                              <AlertTriangle className="w-3.5 h-3.5" />
                              Stale {lead.daysSinceActivity}d
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                          {lead.mobile} · {lead.area}
                        </p>
                      </td>
                      <td className="py-3.5 px-3">
                        <span
                          className="text-xs font-semibold"
                          style={{ color: lead.stageColor || '#1D4ED8' }}
                        >
                          {lead.stageName}
                        </span>
                      </td>
                      <td className="py-3.5 px-3 text-xs text-slate-600">
                        <p className="font-medium text-slate-800">{lead.productName}</p>
                        <p className="text-slate-500">{lead.sourceName}</p>
                      </td>
                      {user.role !== 'agent' && (
                        <td className="py-3.5 px-3 text-xs">
                          <p className="font-medium text-slate-800">{lead.agentName}</p>
                          <p className="text-slate-500">{lead.doName}</p>
                        </td>
                      )}
                      <td className="py-3.5 px-3 text-right font-mono text-xs tabular-nums">
                        {lead.stageCategory === 'won' && lead.actualAnnualPremium !== null ? (
                          <div>
                            <p className="font-semibold text-emerald-700">
                              {formatINR(lead.actualAnnualPremium)}
                            </p>
                            <p className="text-[11px] text-slate-400">Actual</p>
                          </div>
                        ) : (
                          <div>
                            <p className="font-semibold text-slate-800">
                              {formatINR(lead.expectedAnnualPremium)}
                            </p>
                            <p className="text-[11px] text-slate-400">Expected</p>
                          </div>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono text-xs tabular-nums text-slate-600">
                        {lead.nextFollowUpDate ? formatISTDate(lead.nextFollowUpDate) : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Mobile Card List (Optimized for 360px width, zero horizontal scroll) */}
            <ul className="md:hidden divide-y divide-slate-100">
              {leads.map((lead) => (
                <li key={lead.id}>
                  <button
                    type="button"
                    onClick={() => onOpenLead(lead.id)}
                    className="w-full text-left px-4 py-3.5 hover:bg-slate-50 active:bg-blue-50/60 transition-colors cursor-pointer"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <p className="font-semibold text-sm text-slate-900 leading-tight">
                        {lead.name}
                      </p>
                      <span
                        className="text-xs font-semibold shrink-0"
                        style={{ color: lead.stageColor || '#1D4ED8' }}
                      >
                        {lead.stageName}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-slate-500 tabular-nums">
                      {lead.mobile} · {lead.area}
                    </p>
                    <div className="mt-2 flex items-center justify-between gap-2 text-xs">
                      <span className="text-slate-600 truncate">
                        {lead.productName}
                        {lead.isStale && (
                          <span className="ml-2 font-semibold text-amber-700">
                            · Stale {lead.daysSinceActivity}d
                          </span>
                        )}
                      </span>
                      <span className="font-mono font-semibold text-navy-900 tabular-nums shrink-0">
                        {lead.stageCategory === 'won' && lead.actualAnnualPremium !== null
                          ? formatINR(lead.actualAnnualPremium)
                          : formatINR(lead.expectedAnnualPremium)}
                      </span>
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>

      {/* Add Lead Modal / Bottom Sheet */}
      {showAdd && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/60 sm:p-4 backdrop-blur-[2px]">
          <div className="w-full sm:max-w-lg max-h-[92vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl bg-white border border-slate-200 p-5 sm:p-6 shadow-2xl">
            <div className="flex items-center justify-between gap-3 mb-4">
              <div>
                <h2 className="font-display text-lg font-bold text-slate-900">Add New Lead</h2>
                <p className="text-xs text-slate-500">
                  Saved in opening stage: <strong>{firstStageName}</strong>
                  {!isOnline ? ' · Offline queue active' : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowAdd(false)}
                className="p-2 rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                aria-label="Close modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreateLead} className="space-y-3.5" noValidate>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Customer Name *
                </label>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Full name"
                  className={`w-full h-11 rounded-lg border px-3 text-sm ${
                    fieldErrors['name'] ? 'border-rose-500 bg-rose-50/40' : 'border-slate-300'
                  }`}
                />
                {fieldErrors['name'] && (
                  <p className="mt-1 text-xs font-medium text-rose-600">{fieldErrors['name']}</p>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Mobile Number *
                  </label>
                  <input
                    type="tel"
                    value={mobile}
                    onChange={(e) => setMobile(e.target.value)}
                    placeholder="10-digit mobile"
                    className={`w-full h-11 rounded-lg border px-3 text-sm tabular-nums ${
                      fieldErrors['mobile'] ? 'border-rose-500 bg-rose-50/40' : 'border-slate-300'
                    }`}
                  />
                  {fieldErrors['mobile'] && (
                    <p className="mt-1 text-xs font-medium text-rose-600">{fieldErrors['mobile']}</p>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Area / Locality *
                  </label>
                  <input
                    type="text"
                    value={area}
                    onChange={(e) => setArea(e.target.value)}
                    placeholder="e.g. Bhimavaram"
                    className={`w-full h-11 rounded-lg border px-3 text-sm ${
                      fieldErrors['area'] ? 'border-rose-500 bg-rose-50/40' : 'border-slate-300'
                    }`}
                  />
                  {fieldErrors['area'] && (
                    <p className="mt-1 text-xs font-medium text-rose-600">{fieldErrors['area']}</p>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Occupation
                  </label>
                  <input
                    type="text"
                    value={occupation}
                    onChange={(e) => setOccupation(e.target.value)}
                    placeholder="e.g. Teacher, Engineer"
                    className="w-full h-11 rounded-lg border border-slate-300 px-3 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Expected Annual Premium (₹)
                  </label>
                  <input
                    type="number"
                    min="0"
                    value={expectedPremium}
                    onChange={(e) => setExpectedPremium(e.target.value)}
                    placeholder="50000"
                    className="w-full h-11 rounded-lg border border-slate-300 px-3 text-sm tabular-nums"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Lead Source *
                  </label>
                  <select
                    value={sourceId}
                    onChange={(e) => setSourceId(e.target.value)}
                    className="w-full h-11 rounded-lg border border-slate-300 px-3 text-sm bg-white"
                  >
                    {metadata.sources
                      .filter((s) => s.isActive)
                      .map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Product Interest *
                  </label>
                  <select
                    value={productId}
                    onChange={(e) => setProductId(e.target.value)}
                    className="w-full h-11 rounded-lg border border-slate-300 px-3 text-sm bg-white"
                  >
                    {metadata.products
                      .filter((p) => p.isActive)
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Next Follow-up Date (IST)
                  </label>
                  <input
                    type="date"
                    value={nextFollowUpDate}
                    onChange={(e) => setNextFollowUpDate(e.target.value)}
                    className="w-full h-11 rounded-lg border border-slate-300 px-3 text-sm"
                  />
                </div>
                {user.role !== 'agent' && (
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Assign Agent
                    </label>
                    <select
                      value={agentId}
                      onChange={(e) => setAgentId(e.target.value)}
                      className="w-full h-11 rounded-lg border border-slate-300 px-3 text-sm bg-white"
                    >
                      <option value="">Assign to myself</option>
                      {activeAssignableAgents.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Notes</label>
                <textarea
                  rows={2}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Initial requirement or call notes…"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm resize-none"
                />
              </div>

              {fieldErrors['form'] && (
                <p role="alert" className="rounded-lg bg-rose-50 border border-rose-200 px-3 py-2 text-xs font-medium text-rose-700">
                  {fieldErrors['form']}
                </p>
              )}

              <div className="pt-2 flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setShowAdd(false)}
                  className="h-11 px-4 rounded-lg border border-slate-300 text-sm font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="h-11 px-5 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-sm font-semibold text-white cursor-pointer"
                >
                  {saving ? 'Saving…' : isOnline ? 'Save Lead' : 'Save Offline'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
