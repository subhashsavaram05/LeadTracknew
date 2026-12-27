import React, { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Edit3, RefreshCw, X } from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { apiRequest } from '../lib/api';
import {
  formatINR,
  formatMonthLabel,
  getISTMonthKey,
  safePercent,
  shiftISTMonth,
  toSafeNumber,
} from '../lib/ist';
import type { AgentTargetRow, AuthUser } from '../lib/types';
import { useToast } from './ToastContext';

interface TargetsViewProps {
  user: AuthUser;
  onChanged: () => void;
  refreshTick: number;
}

type ChartMetric = 'overview' | 'leads' | 'meetings' | 'policies';

export const TargetsView: React.FC<TargetsViewProps> = ({
  user,
  onChanged,
  refreshTick,
}) => {
  const { notify } = useToast();
  const [monthIst, setMonthIst] = useState(getISTMonthKey());
  const [rows, setRows] = useState<AgentTargetRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<AgentTargetRow | null>(null);
  const [chartMetric, setChartMetric] = useState<ChartMetric>('overview');

  const [leadsTarget, setLeadsTarget] = useState('');
  const [meetingsTarget, setMeetingsTarget] = useState('');
  const [policiesTarget, setPoliciesTarget] = useState('');
  const [premiumTarget, setPremiumTarget] = useState('');
  const [saving, setSaving] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const res = await apiRequest<{ monthIst: string; targets: AgentTargetRow[] }>(
        `/api/targets?monthIst=${monthIst}`,
      );
      setRows(res.targets);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to load targets.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [monthIst, refreshTick]);

  const openEditor = (row: AgentTargetRow) => {
    setEditing(row);
    setLeadsTarget(String(row.leads.target));
    setMeetingsTarget(String(row.meetings.target));
    setPoliciesTarget(String(row.policies.target));
    setPremiumTarget(String(row.premium.target));
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    setSaving(true);
    try {
      await apiRequest('/api/targets', {
        method: 'PUT',
        body: JSON.stringify({
          agentId: editing.agentId,
          monthIst,
          leadsTarget: Math.floor(toSafeNumber(leadsTarget)),
          meetingsTarget: Math.floor(toSafeNumber(meetingsTarget)),
          policiesTarget: Math.floor(toSafeNumber(policiesTarget)),
          premiumTarget: toSafeNumber(premiumTarget),
        }),
      });
      notify('success', `Monthly target updated for ${editing.agentName}.`);
      setEditing(null);
      onChanged();
      await load();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to save target.');
    } finally {
      setSaving(false);
    }
  };

  const totals = rows.reduce(
    (acc, r) => ({
      leadsActual: acc.leadsActual + r.leads.actual,
      leadsTarget: acc.leadsTarget + r.leads.target,
      meetingsActual: acc.meetingsActual + r.meetings.actual,
      meetingsTarget: acc.meetingsTarget + r.meetings.target,
      policiesActual: acc.policiesActual + r.policies.actual,
      policiesTarget: acc.policiesTarget + r.policies.target,
      premiumActual: acc.premiumActual + r.premium.actual,
      premiumTarget: acc.premiumTarget + r.premium.target,
    }),
    {
      leadsActual: 0,
      leadsTarget: 0,
      meetingsActual: 0,
      meetingsTarget: 0,
      policiesActual: 0,
      policiesTarget: 0,
      premiumActual: 0,
      premiumTarget: 0,
    },
  );

  const summaryCards = [
    {
      label: 'Leads Added',
      actual: totals.leadsActual,
      target: totals.leadsTarget,
      displayActual: String(totals.leadsActual),
      displayTarget: totals.leadsTarget > 0 ? String(totals.leadsTarget) : '—',
      pct: safePercent(totals.leadsActual, totals.leadsTarget),
    },
    {
      label: 'Meetings Held',
      actual: totals.meetingsActual,
      target: totals.meetingsTarget,
      displayActual: String(totals.meetingsActual),
      displayTarget: totals.meetingsTarget > 0 ? String(totals.meetingsTarget) : '—',
      pct: safePercent(totals.meetingsActual, totals.meetingsTarget),
    },
    {
      label: 'Policies Issued',
      actual: totals.policiesActual,
      target: totals.policiesTarget,
      displayActual: String(totals.policiesActual),
      displayTarget: totals.policiesTarget > 0 ? String(totals.policiesTarget) : '—',
      pct: safePercent(totals.policiesActual, totals.policiesTarget),
    },
    {
      label: 'Actual Premium',
      actual: totals.premiumActual,
      target: totals.premiumTarget,
      displayActual: formatINR(totals.premiumActual, true),
      displayTarget: totals.premiumTarget > 0 ? formatINR(totals.premiumTarget, true) : '—',
      pct: safePercent(totals.premiumActual, totals.premiumTarget),
    },
  ];

  const chartData = rows.map((r) => ({
    name: r.agentName,
    leadsTarget: r.leads.target,
    leadsActual: r.leads.actual,
    meetingsTarget: r.meetings.target,
    meetingsActual: r.meetings.actual,
    policiesTarget: r.policies.target,
    policiesActual: r.policies.actual,
  }));

  const hasChartValue =
    chartMetric === 'overview'
      ? totals.leadsActual + totals.meetingsActual + totals.policiesActual > 0
      : chartMetric === 'leads'
        ? totals.leadsActual + totals.leadsTarget > 0
        : chartMetric === 'meetings'
          ? totals.meetingsActual + totals.meetingsTarget > 0
          : totals.policiesActual + totals.policiesTarget > 0;

  return (
    <div className="space-y-5">
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setMonthIst((m) => shiftISTMonth(m, -1))}
            className="h-9 w-9 inline-flex items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 cursor-pointer"
            aria-label="Previous month"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <div className="px-2 min-w-[160px] text-center">
            <p className="font-display text-sm font-bold text-slate-900">
              {formatMonthLabel(monthIst)}
            </p>
            <p className="text-[11px] text-slate-500">IST month boundaries</p>
          </div>
          <button
            type="button"
            onClick={() => setMonthIst((m) => shiftISTMonth(m, 1))}
            className="h-9 w-9 inline-flex items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 cursor-pointer"
            aria-label="Next month"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <p className="text-xs text-slate-500">
            Meetings = visits + completed DO meetings · Premium = issued actual annual premium
          </p>
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Live Monthly Summary Strip (always reflects newly added leads immediately) */}
      {rows.length > 0 && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          {summaryCards.map((c) => {
            const noTarget = c.target <= 0;
            const barPct = noTarget ? 0 : Math.min(100, Math.max(0, c.pct));
            return (
              <div key={c.label} className="bg-white border border-slate-200 rounded-xl p-4">
                <div className="flex items-baseline justify-between gap-2">
                  <p className="text-xs font-medium text-slate-500">{c.label}</p>
                  <span className="font-mono text-[11px] font-semibold text-slate-600 tabular-nums">
                    {noTarget ? 'No target' : `${c.pct}%`}
                  </span>
                </div>
                <p className="mt-1.5 font-mono text-2xl font-semibold text-navy-900 tabular-nums">
                  {c.displayActual}
                  <span className="text-xs font-normal text-slate-500 ml-1.5">
                    / {c.displayTarget}
                  </span>
                </p>
                <div className="mt-2.5 h-1.5 w-full rounded-full bg-slate-100 overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all duration-300 ${
                      c.pct >= 100 ? 'bg-emerald-600' : c.pct >= 50 ? 'bg-blue-600' : 'bg-amber-500'
                    }`}
                    style={{ width: `${barPct}%` }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}

      {rows.length > 0 && (
        <section className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <div>
              <h2 className="font-display text-base font-bold text-slate-900">
                {chartMetric === 'overview'
                  ? 'Monthly Activity Breakdown'
                  : chartMetric === 'leads'
                    ? 'Leads Added — Target vs Actual'
                    : chartMetric === 'meetings'
                      ? 'Meetings Held — Target vs Actual'
                      : 'Policies Issued — Target vs Actual'}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {chartMetric === 'policies'
                  ? 'Only leads moved to a Won / Policy Issued stage count as issued policies.'
                  : chartMetric === 'overview'
                    ? 'New leads appear immediately under Leads Added before becoming issued policies.'
                    : 'Compare actual progress against monthly IST targets.'}
              </p>
            </div>

            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              {(
                [
                  { id: 'overview', label: 'Overview' },
                  { id: 'leads', label: 'Leads' },
                  { id: 'meetings', label: 'Meetings' },
                  { id: 'policies', label: 'Policies' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setChartMetric(tab.id)}
                  className={`h-8 px-2.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                    chartMetric === tab.id
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          {!hasChartValue ? (
            <div className="h-56 flex flex-col items-center justify-center rounded-lg border border-dashed border-slate-200 bg-slate-50/60 px-4 text-center">
              <p className="text-sm font-semibold text-slate-700">
                {chartMetric === 'policies'
                  ? 'No issued policies or policy targets yet for this month.'
                  : 'No activity recorded for this metric yet.'}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {chartMetric === 'policies'
                  ? 'Switch to Overview or Leads to view newly added leads, or set monthly targets below.'
                  : 'Add a lead, log a visit, or set a monthly target to see bars here.'}
              </p>
            </div>
          ) : (
            <div className="h-64 w-full min-w-0">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={chartData} margin={{ top: 8, right: 16, left: -8, bottom: 4 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                  <XAxis dataKey="name" tick={{ fontSize: 12, fill: '#334155' }} />
                  <YAxis
                    allowDecimals={false}
                    domain={[0, (dataMax: number) => Math.max(4, Math.ceil(dataMax * 1.2))]}
                    tick={{ fontSize: 11, fill: '#64748B' }}
                  />
                  <Tooltip contentStyle={{ borderRadius: '8px', borderColor: '#CBD5E1', fontSize: '12px' }} />
                  <Legend wrapperStyle={{ fontSize: '12px', color: '#334155' }} />
                  {chartMetric === 'overview' && (
                    <>
                      <Bar dataKey="leadsActual" name="Leads Added" fill="#1D4ED8" radius={[4, 4, 0, 0]} maxBarSize={48} />
                      <Bar dataKey="meetingsActual" name="Meetings Held" fill="#0284C7" radius={[4, 4, 0, 0]} maxBarSize={48} />
                      <Bar dataKey="policiesActual" name="Policies Issued" fill="#16A34A" radius={[4, 4, 0, 0]} maxBarSize={48} />
                    </>
                  )}
                  {chartMetric === 'leads' && (
                    <>
                      <Bar dataKey="leadsTarget" name="Target Leads" fill="#94A3B8" radius={[4, 4, 0, 0]} maxBarSize={48} />
                      <Bar dataKey="leadsActual" name="Leads Added" fill="#1D4ED8" radius={[4, 4, 0, 0]} maxBarSize={48} />
                    </>
                  )}
                  {chartMetric === 'meetings' && (
                    <>
                      <Bar dataKey="meetingsTarget" name="Target Meetings" fill="#94A3B8" radius={[4, 4, 0, 0]} maxBarSize={48} />
                      <Bar dataKey="meetingsActual" name="Meetings Held" fill="#0284C7" radius={[4, 4, 0, 0]} maxBarSize={48} />
                    </>
                  )}
                  {chartMetric === 'policies' && (
                    <>
                      <Bar dataKey="policiesTarget" name="Target Policies" fill="#94A3B8" radius={[4, 4, 0, 0]} maxBarSize={48} />
                      <Bar dataKey="policiesActual" name="Issued Policies" fill="#16A34A" radius={[4, 4, 0, 0]} maxBarSize={48} />
                    </>
                  )}
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </section>
      )}

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading ? (
          <div className="p-8 space-y-3">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-14 rounded-lg bg-slate-100 animate-pulse" />
            ))}
          </div>
        ) : rows.length === 0 ? (
          <div className="py-14 text-center text-sm text-slate-500">
            No agent targets available for this month.
          </div>
        ) : (
          <div className="overflow-x-auto pb-1">
            <table className="w-full text-sm border-collapse min-w-[680px]">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-left text-xs font-semibold text-slate-500">
                  <th className="py-3 px-4">Agent</th>
                  <th className="py-3 px-3 text-right">Leads</th>
                  <th className="py-3 px-3 text-right">Meetings</th>
                  <th className="py-3 px-3 text-right">Policies</th>
                  <th className="py-3 px-3 text-right">Actual Premium</th>
                  <th className="py-3 px-3 text-right">Attainment</th>
                  {user.role !== 'agent' && <th className="py-3 px-4 text-right">Action</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((r) => (
                  <tr key={r.agentId} className="hover:bg-slate-50">
                    <td className="py-3.5 px-4">
                      <p className="font-semibold text-slate-900">{r.agentName}</p>
                      <p className="text-xs text-slate-500">
                        {r.doName} {!r.agentActive && '· Inactive'}
                      </p>
                    </td>
                    <td className="py-3.5 px-3 text-right font-mono text-xs tabular-nums">
                      <strong>{r.leads.actual}</strong> / {r.leads.target || '—'}
                      {r.leads.target > 0 && <span className="block text-[11px] text-slate-500">{r.leads.percent}%</span>}
                    </td>
                    <td className="py-3.5 px-3 text-right font-mono text-xs tabular-nums">
                      <strong>{r.meetings.actual}</strong> / {r.meetings.target || '—'}
                      {r.meetings.target > 0 && <span className="block text-[11px] text-slate-500">{r.meetings.percent}%</span>}
                    </td>
                    <td className="py-3.5 px-3 text-right font-mono text-xs tabular-nums">
                      <strong className="text-emerald-700">{r.policies.actual}</strong> / {r.policies.target || '—'}
                      {r.policies.target > 0 && <span className="block text-[11px] text-slate-500">{r.policies.percent}%</span>}
                    </td>
                    <td className="py-3.5 px-3 text-right font-mono text-xs tabular-nums">
                      <strong className="text-navy-900">{formatINR(r.premium.actual, true)}</strong>
                      <span className="block text-[11px] text-slate-500">
                        Target: {r.premium.target > 0 ? formatINR(r.premium.target, true) : '—'}
                      </span>
                      {r.premium.target > 0 && (
                        <span className="block text-[11px] text-slate-500">{r.premium.percent}%</span>
                      )}
                    </td>
                    <td className="py-3.5 px-3 text-right font-mono text-xs font-semibold tabular-nums text-blue-700">
                      {r.leads.target > 0 ||
                      r.meetings.target > 0 ||
                      r.policies.target > 0 ||
                      r.premium.target > 0
                        ? `${r.overallPercent}%`
                        : 'N/A'}
                    </td>
                    {user.role !== 'agent' && (
                      <td className="py-3.5 px-4 text-right">
                        <button
                          type="button"
                          onClick={() => openEditor(r)}
                          className="inline-flex items-center gap-1 h-8 px-3 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
                        >
                          <Edit3 className="w-3.5 h-3.5" /> Set Target
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {editing && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-[2px]">
          <div className="w-full max-w-md rounded-2xl bg-white border border-slate-200 p-6 shadow-2xl">
            <div className="flex items-center justify-between mb-3">
              <h2 className="font-display text-lg font-bold text-slate-900">
                Set Monthly Target
              </h2>
              <button type="button" onClick={() => setEditing(null)} className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100">
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-500 mb-4">
              {editing.agentName} · {formatMonthLabel(monthIst)} (IST)
            </p>
            <form onSubmit={handleSave} className="space-y-3.5">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Leads Added</label>
                  <input type="number" min="0" value={leadsTarget} onChange={(e) => setLeadsTarget(e.target.value)} className="w-full h-11 rounded-lg border border-slate-300 px-3 text-sm tabular-nums" required />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Meetings Held</label>
                  <input type="number" min="0" value={meetingsTarget} onChange={(e) => setMeetingsTarget(e.target.value)} className="w-full h-11 rounded-lg border border-slate-300 px-3 text-sm tabular-nums" required />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Policies Issued</label>
                  <input type="number" min="0" value={policiesTarget} onChange={(e) => setPoliciesTarget(e.target.value)} className="w-full h-11 rounded-lg border border-slate-300 px-3 text-sm tabular-nums" required />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Premium Target (₹)</label>
                  <input type="number" min="0" step="any" placeholder="e.g. 500000" value={premiumTarget} onChange={(e) => setPremiumTarget(e.target.value)} className="w-full h-11 rounded-lg border border-slate-300 px-3 text-sm tabular-nums" required />
                </div>
              </div>
              <div className="pt-2 flex justify-end gap-2.5">
                <button type="button" onClick={() => setEditing(null)} className="h-10 px-4 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 cursor-pointer">
                  Cancel
                </button>
                <button type="submit" disabled={saving} className="h-10 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-xs font-semibold text-white cursor-pointer">
                  {saving ? 'Saving…' : 'Save Target'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
