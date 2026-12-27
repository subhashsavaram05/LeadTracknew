import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Download,
  RefreshCw,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { apiRequest, downloadCsvExport } from '../lib/api';
import {
  formatINR,
  formatISTDateTime,
  formatMonthLabel,
  getISTMonthKey,
  shiftISTMonth,
} from '../lib/ist';
import type {
  AuthUser,
  DashboardSummary,
  LeadFilters,
  MetadataBundle,
} from '../lib/types';
import { useToast } from './ToastContext';

interface DashboardViewProps {
  user: AuthUser;
  metadata: MetadataBundle;
  onDrillDown: (filters: LeadFilters) => void;
  onOpenLead: (leadId: number) => void;
  refreshTick: number;
}

const PIE_COLORS = ['#0B1F3A', '#1D4ED8', '#0284C7', '#0D9488', '#64748B', '#93C5FD'];

export const DashboardView: React.FC<DashboardViewProps> = ({
  user,
  metadata,
  onDrillDown,
  onOpenLead,
  refreshTick,
}) => {
  const { notify } = useToast();
  const [monthIst, setMonthIst] = useState(getISTMonthKey());
  const [doId, setDoId] = useState<string>('');
  const [agentId, setAgentId] = useState<string>('');
  const [productId, setProductId] = useState<string>('');
  const [sourceId, setSourceId] = useState<string>('');
  const [area, setArea] = useState<string>('');

  const [data, setData] = useState<DashboardSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const baseFilters: LeadFilters = {
    doId: doId || null,
    agentId: agentId || null,
    productId: productId ? Number(productId) : null,
    sourceId: sourceId ? Number(sourceId) : null,
    area: area || undefined,
  };

  useEffect(() => {
    let active = true;
    const load = async () => {
      setLoading(true);
      setError('');
      try {
        const params = new URLSearchParams({ monthIst });
        if (doId) params.set('doId', doId);
        if (agentId) params.set('agentId', agentId);
        if (productId) params.set('productId', productId);
        if (sourceId) params.set('sourceId', sourceId);
        if (area) params.set('area', area);
        const res = await apiRequest<DashboardSummary>(`/api/dashboard?${params.toString()}`);
        if (active) setData(res);
      } catch (err) {
        if (active) {
          setError(err instanceof Error ? err.message : 'Unable to load dashboard.');
        }
      } finally {
        if (active) setLoading(false);
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [monthIst, doId, agentId, productId, sourceId, area, refreshTick]);

  const handleExport = async () => {
    try {
      await downloadCsvExport(baseFilters);
      notify('success', 'CSV exported matching active dashboard filters.');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'CSV export failed.');
    }
  };

  const visibleAgents =
    doId && user.role === 'master_admin'
      ? metadata.agents.filter((a) => String(a.doId) === doId)
      : metadata.agents;

  const targetCards = data
    ? [
        {
          label: 'Leads Added',
          actual: data.targets.leads.actual,
          target: data.targets.leads.target,
          percent: data.targets.leads.percent,
          displayActual: String(data.targets.leads.actual),
          displayTarget: String(data.targets.leads.target),
          onClick: () => onDrillDown({ ...baseFilters, monthIst }),
        },
        {
          label: 'Meetings Held',
          actual: data.targets.meetings.actual,
          target: data.targets.meetings.target,
          percent: data.targets.meetings.percent,
          displayActual: String(data.targets.meetings.actual),
          displayTarget: String(data.targets.meetings.target),
          sub: `${data.visitsThisMonth} visits + ${data.meetingsCompletedThisMonth} DO meetings`,
          onClick: () => onDrillDown({ ...baseFilters }),
        },
        {
          label: 'Policies Issued',
          actual: data.targets.policies.actual,
          target: data.targets.policies.target,
          percent: data.targets.policies.percent,
          displayActual: String(data.targets.policies.actual),
          displayTarget: String(data.targets.policies.target),
          onClick: () => onDrillDown({ ...baseFilters, issuedMonthIst: monthIst, category: 'won' }),
        },
        {
          label: 'Actual Premium',
          actual: data.targets.premium.actual,
          target: data.targets.premium.target,
          percent: data.targets.premium.percent,
          displayActual: formatINR(data.targets.premium.actual, true),
          displayTarget: formatINR(data.targets.premium.target, true),
          onClick: () => onDrillDown({ ...baseFilters, issuedMonthIst: monthIst, category: 'won' }),
        },
      ]
    : [];

  return (
    <div className="space-y-6">
      {/* Header Controls & Filters */}
      <div className="flex flex-col gap-3 bg-white border border-slate-200 rounded-xl p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setMonthIst((m) => shiftISTMonth(m, -1))}
              className="h-9 w-9 inline-flex items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 cursor-pointer"
              aria-label="Previous month"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <div className="px-2 text-center min-w-[140px]">
              <p className="font-display text-sm font-bold text-slate-900">
                {formatMonthLabel(monthIst)}
              </p>
              <p className="text-[11px] text-slate-500">IST month cycle</p>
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

          <button
            type="button"
            onClick={handleExport}
            className="inline-flex items-center gap-2 h-9 px-3.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export CSV</span>
          </button>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5 pt-2 border-t border-slate-100">
          {user.role === 'master_admin' && (
            <select
              value={doId}
              onChange={(e) => {
                setDoId(e.target.value);
                setAgentId('');
              }}
              aria-label="Filter by Development Officer"
              className="h-9 rounded-lg border border-slate-200 bg-slate-50 px-2.5 text-xs font-medium text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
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
              value={agentId}
              onChange={(e) => setAgentId(e.target.value)}
              aria-label="Filter by Agent"
              className="h-9 rounded-lg border border-slate-200 bg-slate-50 px-2.5 text-xs font-medium text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
            >
              <option value="">All Agents</option>
              {visibleAgents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          )}

          <select
            value={productId}
            onChange={(e) => setProductId(e.target.value)}
            aria-label="Filter by Product"
            className="h-9 rounded-lg border border-slate-200 bg-slate-50 px-2.5 text-xs font-medium text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
          >
            <option value="">All Products</option>
            {metadata.products.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>

          <select
            value={sourceId}
            onChange={(e) => setSourceId(e.target.value)}
            aria-label="Filter by Source"
            className="h-9 rounded-lg border border-slate-200 bg-slate-50 px-2.5 text-xs font-medium text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
          >
            <option value="">All Sources</option>
            {metadata.sources.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>

          <select
            value={area}
            onChange={(e) => setArea(e.target.value)}
            aria-label="Filter by Area"
            className="h-9 rounded-lg border border-slate-200 bg-slate-50 px-2.5 text-xs font-medium text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
          >
            <option value="">All Areas</option>
            {metadata.areas.map((ar) => (
              <option key={ar} value={ar}>
                {ar}
              </option>
            ))}
          </select>
        </div>
      </div>

      {error && (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700 flex items-center justify-between gap-3">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => setMonthIst((m) => m)}
            className="inline-flex items-center gap-1.5 text-xs font-semibold underline"
          >
            <RefreshCw className="w-3.5 h-3.5" /> Retry
          </button>
        </div>
      )}

      {loading && !data ? (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-28 rounded-xl bg-white border border-slate-200 animate-pulse" />
          ))}
        </div>
      ) : data ? (
        <>
          {/* Clickable KPI Strip (Numbers match drill-down & CSV export — TC21) */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
            <button
              type="button"
              onClick={() => onDrillDown({ ...baseFilters })}
              className="text-left rounded-xl bg-white border border-slate-200 p-4 sm:p-5 hover:border-blue-400 transition-colors cursor-pointer group"
            >
              <p className="text-xs font-medium text-slate-500">Total Leads</p>
              <p className="mt-2 font-mono text-2xl sm:text-3xl font-semibold text-navy-900 tabular-nums">
                {data.totalLeads}
              </p>
              <p className="mt-1.5 text-xs text-slate-500 flex items-center gap-1">
                <span>{data.openLeads} open · {data.lostLeads} lost</span>
                <ArrowRight className="w-3 h-3 opacity-0 group-hover:opacity-100 transition-opacity text-blue-700 ml-auto" />
              </p>
            </button>

            <button
              type="button"
              onClick={() => onDrillDown({ ...baseFilters, category: 'open' })}
              className="text-left rounded-xl bg-white border border-slate-200 p-4 sm:p-5 hover:border-blue-400 transition-colors cursor-pointer group"
            >
              <p className="text-xs font-medium text-slate-500">Expected Pipeline</p>
              <p className="mt-2 font-mono text-2xl sm:text-3xl font-semibold text-blue-700 tabular-nums">
                {formatINR(data.expectedPipeline, true)}
              </p>
              <p className="mt-1.5 text-xs text-slate-500 flex items-center gap-1">
                <span>{data.upcomingFollowUps} follow-ups due</span>
                <ArrowRight className="w-3 h-3 opacity-0 group-hover:opacity-100 transition-opacity text-blue-700 ml-auto" />
              </p>
            </button>

            <button
              type="button"
              onClick={() => onDrillDown({ ...baseFilters, category: 'won' })}
              className="text-left rounded-xl bg-white border border-slate-200 p-4 sm:p-5 hover:border-emerald-400 transition-colors cursor-pointer group"
            >
              <p className="text-xs font-medium text-slate-500">Policies Issued</p>
              <p className="mt-2 font-mono text-2xl sm:text-3xl font-semibold text-emerald-700 tabular-nums">
                {data.policiesIssued}
              </p>
              <p className="mt-1.5 text-xs text-slate-600 tabular-nums flex items-center gap-1">
                <span>{formatINR(data.actualPremiumTotal, true)} actual premium</span>
                <ArrowRight className="w-3 h-3 opacity-0 group-hover:opacity-100 transition-opacity text-emerald-700 ml-auto" />
              </p>
            </button>

            <button
              type="button"
              onClick={() => onDrillDown({ ...baseFilters, staleOnly: true })}
              className="text-left rounded-xl bg-white border border-slate-200 p-4 sm:p-5 hover:border-amber-400 transition-colors cursor-pointer group"
            >
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-medium text-slate-500">Stale Leads (&gt;14d)</p>
                {data.staleLeads > 0 && (
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                )}
              </div>
              <p
                className={`mt-2 font-mono text-2xl sm:text-3xl font-semibold tabular-nums ${
                  data.staleLeads > 0 ? 'text-amber-700' : 'text-slate-900'
                }`}
              >
                {data.staleLeads}
              </p>
              <p className="mt-1.5 text-xs text-slate-500 flex items-center gap-1">
                <span>Open leads with no recent update</span>
                <ArrowRight className="w-3 h-3 opacity-0 group-hover:opacity-100 transition-opacity text-amber-700 ml-auto" />
              </p>
            </button>
          </div>

          {/* Monthly IST Target vs Actual Strip */}
          <section className="rounded-xl bg-white border border-slate-200 p-5">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
              <div>
                <h2 className="font-display text-base font-bold text-slate-900">
                  Target vs Actual — {formatMonthLabel(monthIst)}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Meetings held equals logged customer visits plus completed DO meetings.
                </p>
              </div>
              <span className="text-xs font-medium text-slate-500 tabular-nums">
                {data.meetingsPending} pending DO meeting request(s)
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
              {targetCards.map((tc) => {
                const clamped = Math.min(100, Math.max(0, tc.percent));
                const noTarget = tc.target <= 0;
                return (
                  <button
                    key={tc.label}
                    type="button"
                    onClick={tc.onClick}
                    className="text-left group cursor-pointer"
                  >
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-700 group-hover:text-blue-700 transition-colors">
                        {tc.label}
                      </span>
                      <span className="font-mono text-xs font-semibold text-navy-900 tabular-nums">
                        {noTarget ? 'No target' : `${tc.percent}%`}
                      </span>
                    </div>
                    <p className="mt-1 font-mono text-lg font-semibold text-slate-900 tabular-nums">
                      {tc.displayActual}{' '}
                      <span className="text-xs font-normal text-slate-500">
                        / {noTarget ? '—' : tc.displayTarget}
                      </span>
                    </p>
                    <div className="mt-2 h-2 w-full rounded-full bg-slate-100 overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all duration-300 ${
                          tc.percent >= 100
                            ? 'bg-emerald-600'
                            : tc.percent >= 50
                              ? 'bg-blue-600'
                              : 'bg-amber-500'
                        }`}
                        style={{ width: `${noTarget ? 0 : clamped}%` }}
                      />
                    </div>
                    {tc.sub && <p className="mt-1.5 text-[11px] text-slate-500">{tc.sub}</p>}
                  </button>
                );
              })}
            </div>
          </section>

          {/* Charts Row 1: Conversion Funnel + 4-Month Trend */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <section className="lg:col-span-7 rounded-xl bg-white border border-slate-200 p-5 min-w-0">
              <div className="mb-4">
                <h2 className="font-display text-base font-bold text-slate-900">
                  Conversion Funnel
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Click any stage bar to open matching leads.
                </p>
              </div>
              {data.totalLeads === 0 ? (
                <div className="h-64 flex flex-col items-center justify-center text-center text-sm text-slate-500">
                  <p>No leads match the selected filters yet.</p>
                </div>
              ) : (
                <div className="h-72 w-full min-w-0">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={data.stageDistribution}
                      layout="vertical"
                      margin={{ top: 4, right: 20, left: 10, bottom: 4 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" horizontal={false} />
                      <XAxis type="number" allowDecimals={false} tick={{ fontSize: 11, fill: '#64748B' }} />
                      <YAxis
                        type="category"
                        dataKey="name"
                        width={118}
                        tick={{ fontSize: 11, fill: '#334155' }}
                      />
                      <Tooltip
                        formatter={(val) => [`${val} lead(s)`, 'Count']}
                        contentStyle={{
                          borderRadius: '8px',
                          borderColor: '#CBD5E1',
                          fontSize: '12px',
                        }}
                      />
                      <Bar
                        dataKey="count"
                        radius={[0, 6, 6, 0]}
                        barSize={20}
                        className="cursor-pointer"
                        onClick={(entry) => {
                          const stageId = (entry as { stageId?: number })?.stageId;
                          if (stageId) {
                            onDrillDown({ ...baseFilters, stageId });
                          }
                        }}
                      >
                        {data.stageDistribution.map((entry) => (
                          <Cell key={entry.stageId} fill={entry.colorHex || '#1D4ED8'} />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </section>

            <section className="lg:col-span-5 rounded-xl bg-white border border-slate-200 p-5 min-w-0">
              <div className="mb-4">
                <h2 className="font-display text-base font-bold text-slate-900">
                  4-Month Activity Trend
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Grouped by India Standard Time (IST).
                </p>
              </div>
              <div className="h-72 w-full min-w-0">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={data.monthlyTrend} margin={{ top: 8, right: 12, left: -12, bottom: 4 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                    <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#64748B' }} />
                    <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#64748B' }} />
                    <Tooltip
                      contentStyle={{
                        borderRadius: '8px',
                        borderColor: '#CBD5E1',
                        fontSize: '12px',
                      }}
                    />
                    <Legend wrapperStyle={{ fontSize: '11px' }} />
                    <Line type="monotone" dataKey="leadsAdded" name="Leads Added" stroke="#1D4ED8" strokeWidth={2.5} dot={{ r: 3.5 }} />
                    <Line type="monotone" dataKey="meetingsHeld" name="Meetings Held" stroke="#0284C7" strokeWidth={2} dot={{ r: 3 }} />
                    <Line type="monotone" dataKey="policiesIssued" name="Issued" stroke="#16A34A" strokeWidth={2.5} dot={{ r: 3.5 }} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </section>
          </div>

          {/* Charts Row 2: Source Donut + Agent Ranking / Recent Activity */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <section className="lg:col-span-4 rounded-xl bg-white border border-slate-200 p-5 min-w-0">
              <div className="mb-3">
                <h2 className="font-display text-base font-bold text-slate-900">Lead Sources</h2>
                <p className="text-xs text-slate-500 mt-0.5">Click a slice to filter leads.</p>
              </div>
              {data.sourceBreakdown.length === 0 ? (
                <div className="h-56 flex items-center justify-center text-sm text-slate-500">
                  No source data yet.
                </div>
              ) : (
                <>
                  <div className="h-52 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart>
                        <Pie
                          data={data.sourceBreakdown}
                          dataKey="count"
                          nameKey="name"
                          cx="50%"
                          cy="50%"
                          innerRadius={52}
                          outerRadius={80}
                          paddingAngle={2}
                          className="cursor-pointer"
                          onClick={(entry) => {
                            const sid = (entry as { sourceId?: number })?.sourceId;
                            if (sid) onDrillDown({ ...baseFilters, sourceId: sid });
                          }}
                        >
                          {data.sourceBreakdown.map((item, idx) => (
                            <Cell key={item.sourceId} fill={PIE_COLORS[idx % PIE_COLORS.length]} />
                          ))}
                        </Pie>
                        <Tooltip contentStyle={{ borderRadius: '8px', fontSize: '12px' }} />
                      </PieChart>
                    </ResponsiveContainer>
                  </div>
                  <div className="mt-2 space-y-1.5">
                    {data.sourceBreakdown.map((item, idx) => (
                      <button
                        key={item.sourceId}
                        type="button"
                        onClick={() => onDrillDown({ ...baseFilters, sourceId: item.sourceId })}
                        className="w-full flex items-center justify-between text-xs py-1 hover:text-blue-700 cursor-pointer"
                      >
                        <span className="flex items-center gap-2 truncate">
                          <span
                            className="h-2.5 w-2.5 rounded-sm shrink-0"
                            style={{ backgroundColor: PIE_COLORS[idx % PIE_COLORS.length] }}
                          />
                          <span className="truncate text-slate-700">{item.name}</span>
                        </span>
                        <span className="font-mono font-semibold text-slate-900 tabular-nums">
                          {item.count}
                        </span>
                      </button>
                    ))}
                  </div>
                </>
              )}
            </section>

            {/* Agent Ranking (DO / Master Admin) or Recent Activity (Agent) */}
            <section className="lg:col-span-8 rounded-xl bg-white border border-slate-200 p-5 min-w-0">
              {user.role !== 'agent' ? (
                <>
                  <div className="mb-4 flex items-center justify-between gap-2">
                    <div>
                      <h2 className="font-display text-base font-bold text-slate-900">
                        Agent Performance Ranking
                      </h2>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Click any agent row to inspect their leads for {formatMonthLabel(monthIst)}.
                      </p>
                    </div>
                  </div>
                  {data.agentRanking.length === 0 ? (
                    <div className="py-12 text-center text-sm text-slate-500">
                      No agents assigned yet.
                    </div>
                  ) : (
                    <div className="overflow-x-auto -mx-2 px-2">
                      <table className="w-full text-sm border-collapse min-w-[540px]">
                        <thead>
                          <tr className="border-b border-slate-200 text-left text-xs font-semibold text-slate-500">
                            <th className="py-2.5 pr-3">Agent</th>
                            <th className="py-2.5 px-2 text-right">Leads</th>
                            <th className="py-2.5 px-2 text-right">Meetings</th>
                            <th className="py-2.5 px-2 text-right">Issued</th>
                            <th className="py-2.5 px-2 text-right">Actual Premium</th>
                            <th className="py-2.5 pl-2 text-right">Target %</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {data.agentRanking.map((row, idx) => {
                            const hasAnyTarget =
                              row.leads.target > 0 ||
                              row.meetings.target > 0 ||
                              row.policies.target > 0 ||
                              row.premium.target > 0;
                            return (
                              <tr
                                key={row.agentId}
                                onClick={() => onDrillDown({ agentId: row.agentId })}
                                className="hover:bg-blue-50/50 cursor-pointer transition-colors"
                              >
                                <td className="py-3 pr-3">
                                  <p className="font-semibold text-slate-900">
                                    {idx + 1}. {row.agentName}
                                  </p>
                                  <p className="text-xs text-slate-500">
                                    {row.doName} {!row.agentActive && '· Inactive'}
                                  </p>
                                </td>
                                <td className="py-3 px-2 text-right font-mono text-xs tabular-nums text-slate-700">
                                  {row.leads.actual}/{row.leads.target || '—'}
                                </td>
                                <td className="py-3 px-2 text-right font-mono text-xs tabular-nums text-slate-700">
                                  {row.meetings.actual}/{row.meetings.target || '—'}
                                </td>
                                <td className="py-3 px-2 text-right font-mono text-xs tabular-nums font-semibold text-emerald-700">
                                  <span>{row.policies.actual}/{row.policies.target || '—'}</span>
                                  {row.policies.target > 0 && (
                                    <span className="block text-[11px] font-normal text-slate-500">
                                      {row.policies.percent}%
                                    </span>
                                  )}
                                </td>
                                <td className="py-3 px-2 text-right font-mono text-xs tabular-nums font-semibold text-navy-900">
                                  <span>{formatINR(row.premium.actual)}</span>
                                  <span className="block text-[11px] font-normal text-slate-500">
                                    {row.premium.target > 0
                                      ? `Target: ${formatINR(row.premium.target)} (${row.premium.percent}%)`
                                      : 'Target: —'}
                                  </span>
                                </td>
                                <td className="py-3 pl-2 text-right font-mono text-xs tabular-nums font-semibold text-blue-700">
                                  {hasAnyTarget ? `${row.overallPercent}%` : 'N/A'}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              ) : (
                <>
                  <h2 className="font-display text-base font-bold text-slate-900 mb-4">
                    Recent Activity
                  </h2>
                  {data.recentActivities.length === 0 ? (
                    <div className="py-12 text-center text-sm text-slate-500">
                      No recent activity yet. Add your first lead to get started.
                    </div>
                  ) : (
                    <ul className="divide-y divide-slate-100">
                      {data.recentActivities.map((act) => (
                        <li key={act.id} className="py-3 flex items-start justify-between gap-4">
                          <div className="min-w-0">
                            <button
                              type="button"
                              onClick={() => onOpenLead(act.leadId)}
                              className="text-sm font-semibold text-navy-900 hover:text-blue-700 hover:underline text-left cursor-pointer"
                            >
                              {act.leadName}
                            </button>
                            <p className="text-xs text-slate-600 mt-0.5 leading-snug">
                              {act.summary}
                            </p>
                          </div>
                          <span className="text-[11px] text-slate-400 whitespace-nowrap shrink-0 tabular-nums">
                            {formatISTDateTime(act.createdAt)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              )}
            </section>
          </div>
        </>
      ) : null}
    </div>
  );
};
