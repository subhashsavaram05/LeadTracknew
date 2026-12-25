import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  CalendarClock,
  CheckCircle2,
  ClipboardList,
  ShieldAlert,
  X,
} from 'lucide-react';
import { apiRequest, ApiError } from '../lib/api';
import {
  formatINR,
  formatISTDate,
  formatISTDateTime,
} from '../lib/ist';
import type {
  AuthUser,
  LeadDetail,
  MetadataBundle,
} from '../lib/types';
import { useToast } from './ToastContext';

interface LeadDetailModalProps {
  leadId: number;
  user: AuthUser;
  metadata: MetadataBundle;
  onClose: () => void;
  onChanged: () => void;
}

export const LeadDetailModal: React.FC<LeadDetailModalProps> = ({
  leadId,
  user,
  metadata,
  onClose,
  onChanged,
}) => {
  const { notify } = useToast();
  const [detail, setDetail] = useState<LeadDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [accessError, setAccessError] = useState('');
  const [activeTab, setActiveTab] = useState<'overview' | 'history' | 'meetings'>('overview');

  // Stage transition form
  const [targetStageId, setTargetStageId] = useState<string>('');
  const [actualPremiumInput, setActualPremiumInput] = useState('');
  const [stageNote, setStageNote] = useState('');
  const [updatingStage, setUpdatingStage] = useState(false);

  // Activity / Visit form
  const [activityType, setActivityType] = useState<'visit' | 'note' | 'follow_up'>('visit');
  const [activitySummary, setActivitySummary] = useState('');
  const [followUpDate, setFollowUpDate] = useState('');
  const [loggingAct, setLoggingAct] = useState(false);

  // Meeting request form
  const [meetingRecipientId, setMeetingRecipientId] = useState('');
  const [meetingDateTime, setMeetingDateTime] = useState('');
  const [meetingNote, setMeetingNote] = useState('');
  const [requestingMeeting, setRequestingMeeting] = useState(false);

  // Reassign form (DO / Master Admin)
  const [reassignAgentId, setReassignAgentId] = useState('');
  const [reassignReason, setReassignReason] = useState('');
  const [reassigning, setReassigning] = useState(false);

  // Edit info toggle
  const [editMode, setEditMode] = useState(false);
  const [editName, setEditName] = useState('');
  const [editMobile, setEditMobile] = useState('');
  const [editArea, setEditArea] = useState('');
  const [editOccupation, setEditOccupation] = useState('');
  const [editExpected, setEditExpected] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [editFollowUp, setEditFollowUp] = useState('');

  const load = async () => {
    setLoading(true);
    setAccessError('');
    try {
      const res = await apiRequest<LeadDetail>(`/api/leads/${leadId}`);
      setDetail(res);
      setTargetStageId(String(res.lead.stageId));
      setActualPremiumInput(
        res.lead.actualAnnualPremium !== null
          ? String(res.lead.actualAnnualPremium)
          : String(res.lead.expectedAnnualPremium || ''),
      );
      setEditName(res.lead.name);
      setEditMobile(res.lead.mobile);
      setEditArea(res.lead.area);
      setEditOccupation(res.lead.occupation);
      setEditExpected(String(res.lead.expectedAnnualPremium));
      setEditNotes(res.lead.notes);
      setEditFollowUp(res.lead.nextFollowUpDate ?? '');
      if (!meetingRecipientId && metadata.meetingRecipients.length > 0) {
        setMeetingRecipientId(String(metadata.meetingRecipients[0].id));
      }
    } catch (err) {
      setAccessError(err instanceof ApiError ? err.message : 'Unable to load lead details.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [leadId]);

  const handleStageChange = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail) return;
    const toStage = metadata.stages.find((s) => String(s.id) === targetStageId);
    if (!toStage || toStage.id === detail.lead.stageId) return;

    const payload: Record<string, unknown> = {
      toStageId: toStage.id,
      note: stageNote.trim(),
    };
    if (toStage.category === 'won') {
      const amt = Number(actualPremiumInput);
      if (!Number.isFinite(amt) || amt <= 0) {
        notify('error', 'Enter a valid Actual Annual Premium (> ₹0) to issue this policy.');
        return;
      }
      payload['actualAnnualPremium'] = amt;
    }

    setUpdatingStage(true);
    try {
      await apiRequest(`/api/leads/${leadId}/stage`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      notify('success', `Stage updated to ${toStage.name}. History recorded.`);
      setStageNote('');
      onChanged();
      await load();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to update stage.');
    } finally {
      setUpdatingStage(false);
    }
  };

  const handleLogActivity = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activitySummary.trim()) {
      notify('error', 'Enter activity notes before saving.');
      return;
    }
    setLoggingAct(true);
    try {
      await apiRequest(`/api/leads/${leadId}/activities`, {
        method: 'POST',
        body: JSON.stringify({
          activityType,
          summary: activitySummary.trim(),
          followUpDate: followUpDate || null,
        }),
      });
      notify('success', activityType === 'visit' ? 'Customer visit logged (counts toward meetings target).' : 'Activity recorded.');
      setActivitySummary('');
      setFollowUpDate('');
      onChanged();
      await load();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to log activity.');
    } finally {
      setLoggingAct(false);
    }
  };

  const handleRequestMeeting = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!meetingRecipientId || !meetingDateTime) {
      notify('error', 'Choose a recipient and preferred date/time.');
      return;
    }
    setRequestingMeeting(true);
    try {
      await apiRequest('/api/meetings', {
        method: 'POST',
        body: JSON.stringify({
          leadId,
          requestedToId: meetingRecipientId,
          scheduledAt: new Date(meetingDateTime).toISOString(),
          requestNote: meetingNote.trim(),
        }),
      });
      notify('success', 'DO meeting request sent.');
      setMeetingNote('');
      setMeetingDateTime('');
      onChanged();
      await load();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to request meeting.');
    } finally {
      setRequestingMeeting(false);
    }
  };

  const handleReassign = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reassignAgentId) return;
    setReassigning(true);
    try {
      await apiRequest(`/api/leads/${leadId}/reassign`, {
        method: 'POST',
        body: JSON.stringify({
          newAgentId: reassignAgentId,
          reason: reassignReason.trim(),
        }),
      });
      notify('success', 'Lead reassigned. Stage history preserved.');
      setReassignAgentId('');
      setReassignReason('');
      onChanged();
      await load();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to reassign lead.');
    } finally {
      setReassigning(false);
    }
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest(`/api/leads/${leadId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: editName.trim(),
          mobile: editMobile.trim(),
          area: editArea.trim(),
          occupation: editOccupation.trim(),
          expectedAnnualPremium: Number(editExpected || '0'),
          notes: editNotes.trim(),
          nextFollowUpDate: editFollowUp || null,
        }),
      });
      notify('success', 'Lead details updated.');
      setEditMode(false);
      onChanged();
      await load();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to update lead.');
    }
  };

  const selectedStageObj = metadata.stages.find((s) => String(s.id) === targetStageId);
  const activeAgentsForReassign = metadata.agents.filter(
    (a) => a.isActive && detail && a.id !== detail.lead.agentId,
  );

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-950/60 backdrop-blur-[2px]">
      <div className="fixed inset-0" onClick={onClose} />
      <div className="relative z-10 w-full max-w-2xl h-full bg-white shadow-2xl flex flex-col overflow-hidden">
        {/* Top Drawer Header */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-start justify-between gap-3 bg-white shrink-0">
          <div className="min-w-0">
            {detail ? (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="font-display text-lg font-bold text-slate-900 truncate">
                    {detail.lead.name}
                  </h2>
                  <span
                    className="text-xs font-semibold"
                    style={{ color: detail.lead.stageColor }}
                  >
                    · {detail.lead.stageName}
                  </span>
                </div>
                <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                  {detail.lead.mobile} · {detail.lead.area} · {detail.lead.productName}
                </p>
              </>
            ) : (
              <h2 className="font-display text-lg font-bold text-slate-900">Lead Details</h2>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 shrink-0 cursor-pointer"
            aria-label="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Drawer Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {loading ? (
            <div className="space-y-3">
              {[0, 1, 2].map((i) => (
                <div key={i} className="h-20 rounded-xl bg-slate-100 animate-pulse" />
              ))}
            </div>
          ) : accessError ? (
            <div className="py-12 px-4 text-center">
              <span className="inline-flex h-12 w-12 items-center justify-center rounded-full bg-rose-50 text-rose-600 mb-3">
                <ShieldAlert className="w-6 h-6" />
              </span>
              <h3 className="font-display text-base font-bold text-slate-900">Access Denied</h3>
              <p className="mt-1 text-sm text-slate-600">{accessError}</p>
            </div>
          ) : detail ? (
            <>
              {detail.lead.isStale && (
                <div className="flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-800">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>
                    This open lead has had no update for <strong>{detail.lead.daysSinceActivity} days</strong>. Log a visit, note, or stage update to clear stale status.
                  </span>
                </div>
              )}

              {/* Segmented Tabs */}
              <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                {(
                  [
                    { id: 'overview', label: 'Overview & Actions' },
                    { id: 'history', label: `History (${detail.stageHistory.length})` },
                    { id: 'meetings', label: `Meetings (${detail.meetings.length})` },
                  ] as const
                ).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setActiveTab(t.id)}
                    className={`flex-1 h-9 px-2 rounded-md text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                      activeTab === t.id
                        ? 'bg-white text-slate-900 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              {activeTab === 'overview' && (
                <div className="space-y-5">
                  {/* Lead Information Card */}
                  <section className="rounded-xl border border-slate-200 p-4 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="font-display text-sm font-bold text-slate-900">
                        Customer Information
                      </h3>
                      <button
                        type="button"
                        onClick={() => setEditMode((v) => !v)}
                        className="text-xs font-semibold text-blue-700 hover:underline cursor-pointer"
                      >
                        {editMode ? 'Cancel' : 'Edit info'}
                      </button>
                    </div>

                    {editMode ? (
                      <form onSubmit={handleSaveEdit} className="space-y-3">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <input value={editName} onChange={(e) => setEditName(e.target.value)} placeholder="Name" className="h-10 rounded-lg border border-slate-300 px-3 text-sm" required />
                          <input value={editMobile} onChange={(e) => setEditMobile(e.target.value)} placeholder="Mobile" className="h-10 rounded-lg border border-slate-300 px-3 text-sm tabular-nums" required />
                          <input value={editArea} onChange={(e) => setEditArea(e.target.value)} placeholder="Area" className="h-10 rounded-lg border border-slate-300 px-3 text-sm" required />
                          <input value={editOccupation} onChange={(e) => setEditOccupation(e.target.value)} placeholder="Occupation" className="h-10 rounded-lg border border-slate-300 px-3 text-sm" />
                          <input type="number" min="0" value={editExpected} onChange={(e) => setEditExpected(e.target.value)} placeholder="Expected premium" className="h-10 rounded-lg border border-slate-300 px-3 text-sm tabular-nums" />
                          <input type="date" value={editFollowUp} onChange={(e) => setEditFollowUp(e.target.value)} className="h-10 rounded-lg border border-slate-300 px-3 text-sm" />
                        </div>
                        <textarea rows={2} value={editNotes} onChange={(e) => setEditNotes(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                        <button type="submit" className="h-9 px-4 rounded-lg bg-blue-700 text-xs font-semibold text-white hover:bg-blue-800 cursor-pointer">
                          Save Changes
                        </button>
                      </form>
                    ) : (
                      <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 text-xs">
                        <div>
                          <dt className="text-slate-500">Occupation</dt>
                          <dd className="font-medium text-slate-900 mt-0.5">{detail.lead.occupation || '—'}</dd>
                        </div>
                        <div>
                          <dt className="text-slate-500">Lead Source</dt>
                          <dd className="font-medium text-slate-900 mt-0.5">{detail.lead.sourceName}</dd>
                        </div>
                        <div>
                          <dt className="text-slate-500">Expected Premium</dt>
                          <dd className="font-mono font-semibold text-slate-900 mt-0.5 tabular-nums">
                            {formatINR(detail.lead.expectedAnnualPremium)}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-slate-500">Actual Premium (Issued)</dt>
                          <dd className="font-mono font-semibold text-emerald-700 mt-0.5 tabular-nums">
                            {detail.lead.actualAnnualPremium !== null
                              ? formatINR(detail.lead.actualAnnualPremium)
                              : '—'}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-slate-500">Owner Agent / DO</dt>
                          <dd className="font-medium text-slate-900 mt-0.5">
                            {detail.lead.agentName} · {detail.lead.doName}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-slate-500">Next Follow-up (IST)</dt>
                          <dd className="font-medium text-slate-900 mt-0.5 tabular-nums">
                            {detail.lead.nextFollowUpDate ? formatISTDate(detail.lead.nextFollowUpDate) : '—'}
                          </dd>
                        </div>
                        {detail.lead.notes && (
                          <div className="col-span-2 pt-2 border-t border-slate-100">
                            <dt className="text-slate-500">Notes</dt>
                            <dd className="text-slate-800 mt-0.5 leading-relaxed whitespace-pre-line">
                              {detail.lead.notes}
                            </dd>
                          </div>
                        )}
                      </dl>
                    )}
                  </section>

                  {/* Update Stage Form */}
                  <section className="rounded-xl border border-slate-200 p-4 space-y-3">
                    <h3 className="font-display text-sm font-bold text-slate-900 flex items-center gap-2">
                      <CheckCircle2 className="w-4 h-4 text-blue-700" />
                      Update Lead Stage
                    </h3>
                    <form onSubmit={handleStageChange} className="space-y-3">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <select
                          value={targetStageId}
                          onChange={(e) => setTargetStageId(e.target.value)}
                          className="h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm"
                        >
                          {metadata.stages
                            .filter((s) => s.isActive || s.id === detail.lead.stageId)
                            .map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.name} ({s.category})
                              </option>
                            ))}
                        </select>
                        {selectedStageObj?.category === 'won' && (
                          <input
                            type="number"
                            min="1"
                            required
                            value={actualPremiumInput}
                            onChange={(e) => setActualPremiumInput(e.target.value)}
                            placeholder="Actual Annual Premium (₹)"
                            className="h-10 rounded-lg border border-emerald-400 bg-emerald-50/30 px-3 text-sm tabular-nums"
                          />
                        )}
                      </div>
                      {detail.lead.stageCategory === 'won' &&
                        selectedStageObj &&
                        selectedStageObj.category !== 'won' && (
                          <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                            Moving an issued policy back to <strong>{selectedStageObj.name}</strong> will decrease monthly issued policy and premium counts.
                          </p>
                        )}
                      <input
                        type="text"
                        value={stageNote}
                        onChange={(e) => setStageNote(e.target.value)}
                        placeholder="Optional note for stage history…"
                        className="w-full h-10 rounded-lg border border-slate-300 px-3 text-sm"
                      />
                      <button
                        type="submit"
                        disabled={updatingStage || targetStageId === String(detail.lead.stageId)}
                        className="h-10 px-4 rounded-lg bg-navy-900 hover:bg-navy-800 disabled:opacity-45 text-xs font-semibold text-white cursor-pointer"
                      >
                        {updatingStage ? 'Updating…' : 'Save Stage Change'}
                      </button>
                    </form>
                  </section>

                  {/* Log Visit / Note / Follow-up */}
                  <section className="rounded-xl border border-slate-200 p-4 space-y-3">
                    <h3 className="font-display text-sm font-bold text-slate-900 flex items-center gap-2">
                      <ClipboardList className="w-4 h-4 text-blue-700" />
                      Log Visit, Note, or Follow-up
                    </h3>
                    <form onSubmit={handleLogActivity} className="space-y-3">
                      <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
                        {(
                          [
                            { id: 'visit', label: 'Visit' },
                            { id: 'note', label: 'Note' },
                            { id: 'follow_up', label: 'Follow-up' },
                          ] as const
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setActivityType(opt.id)}
                            className={`h-8 px-3 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                              activityType === opt.id ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                      <textarea
                        rows={2}
                        value={activitySummary}
                        onChange={(e) => setActivitySummary(e.target.value)}
                        placeholder={
                          activityType === 'visit'
                            ? 'Outcome of customer visit (counts toward monthly meetings held target)…'
                            : 'Write update or next action…'
                        }
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm resize-none"
                      />
                      <div className="flex flex-wrap items-center justify-between gap-2.5">
                        <input
                          type="date"
                          value={followUpDate}
                          onChange={(e) => setFollowUpDate(e.target.value)}
                          aria-label="Next follow-up date"
                          className="h-9 rounded-lg border border-slate-300 px-2.5 text-xs"
                        />
                        <button
                          type="submit"
                          disabled={loggingAct}
                          className="h-9 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-xs font-semibold text-white cursor-pointer"
                        >
                          {loggingAct ? 'Saving…' : 'Record Update'}
                        </button>
                      </div>
                    </form>
                  </section>

                  {/* Reassign Lead (DO / Master Admin — TC05 preserves history!) */}
                  {(user.role === 'master_admin' || user.role === 'do') &&
                    activeAgentsForReassign.length > 0 && (
                      <section className="rounded-xl border border-slate-200 p-4 space-y-3">
                        <h3 className="font-display text-sm font-bold text-slate-900 flex items-center gap-2">
                          <ArrowRightLeft className="w-4 h-4 text-slate-600" />
                          Reassign Lead
                        </h3>
                        <form onSubmit={handleReassign} className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                          <select
                            value={reassignAgentId}
                            onChange={(e) => setReassignAgentId(e.target.value)}
                            className="h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm"
                          >
                            <option value="">Select new agent…</option>
                            {activeAgentsForReassign.map((a) => (
                              <option key={a.id} value={a.id}>
                                {a.name} ({a.doName ?? 'Direct'})
                              </option>
                            ))}
                          </select>
                          <input
                            type="text"
                            value={reassignReason}
                            onChange={(e) => setReassignReason(e.target.value)}
                            placeholder="Reason (optional)"
                            className="h-10 rounded-lg border border-slate-300 px-3 text-sm"
                          />
                          <button
                            type="submit"
                            disabled={reassigning || !reassignAgentId}
                            className="sm:col-span-2 h-10 px-4 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-45 text-xs font-semibold text-slate-800 cursor-pointer"
                          >
                            {reassigning ? 'Reassigning…' : 'Reassign (History Preserved)'}
                          </button>
                        </form>
                      </section>
                    )}
                </div>
              )}

              {activeTab === 'history' && (
                <div className="space-y-5">
                  <section>
                    <h3 className="font-display text-sm font-bold text-slate-900 mb-3">
                      Stage History
                    </h3>
                    {detail.stageHistory.length === 0 ? (
                      <p className="text-xs text-slate-500">No stage changes recorded.</p>
                    ) : (
                      <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
                        {detail.stageHistory.map((h) => (
                          <li key={h.id} className="p-3.5 text-xs">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-semibold text-slate-900">
                                {h.fromStageName ? `${h.fromStageName} → ${h.toStageName}` : `Created in ${h.toStageName}`}
                              </span>
                              <span className="text-slate-400 tabular-nums">
                                {formatISTDateTime(h.changedAt)}
                              </span>
                            </div>
                            <p className="mt-1 text-slate-600">
                              By <strong>{h.changedByName}</strong>
                              {h.note ? ` · ${h.note}` : ''}
                            </p>
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>

                  <section>
                    <h3 className="font-display text-sm font-bold text-slate-900 mb-3">
                      Activity &amp; Visits Log
                    </h3>
                    <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
                      {detail.activities.map((a) => (
                        <li key={a.id} className="p-3.5 text-xs">
                          <div className="flex items-start justify-between gap-3">
                            <span className="font-semibold text-slate-800 capitalize">
                              {a.activityType.replace('_', ' ')} · {a.userName}
                            </span>
                            <span className="text-slate-400 tabular-nums shrink-0">
                              {formatISTDateTime(a.createdAt)}
                            </span>
                          </div>
                          <p className="mt-1 text-slate-600 leading-relaxed">{a.summary}</p>
                        </li>
                      ))}
                    </ul>
                  </section>
                </div>
              )}

              {activeTab === 'meetings' && (
                <div className="space-y-5">
                  <section className="rounded-xl border border-slate-200 p-4 space-y-3">
                    <h3 className="font-display text-sm font-bold text-slate-900 flex items-center gap-2">
                      <CalendarClock className="w-4 h-4 text-blue-700" />
                      Request DO Meeting
                    </h3>
                    <form onSubmit={handleRequestMeeting} className="space-y-3">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <select
                          value={meetingRecipientId}
                          onChange={(e) => setMeetingRecipientId(e.target.value)}
                          className="h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm"
                        >
                          {metadata.meetingRecipients.map((r) => (
                            <option key={r.id} value={r.id}>
                              {r.name} ({r.role === 'master_admin' ? 'Master Admin' : 'DO'})
                            </option>
                          ))}
                        </select>
                        <input
                          type="datetime-local"
                          value={meetingDateTime}
                          onChange={(e) => setMeetingDateTime(e.target.value)}
                          className="h-10 rounded-lg border border-slate-300 px-3 text-sm"
                          required
                        />
                      </div>
                      <input
                        type="text"
                        value={meetingNote}
                        onChange={(e) => setMeetingNote(e.target.value)}
                        placeholder="Context or topics for the DO meeting…"
                        className="w-full h-10 rounded-lg border border-slate-300 px-3 text-sm"
                      />
                      <button
                        type="submit"
                        disabled={requestingMeeting}
                        className="h-10 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-xs font-semibold text-white cursor-pointer"
                      >
                        {requestingMeeting ? 'Sending…' : 'Send Meeting Request'}
                      </button>
                    </form>
                  </section>

                  <ul className="space-y-3">
                    {detail.meetings.length === 0 ? (
                      <p className="text-xs text-slate-500 text-center py-6">
                        No meetings linked to this lead yet.
                      </p>
                    ) : (
                      detail.meetings.map((m) => (
                        <li key={m.id} className="rounded-xl border border-slate-200 p-4 text-xs space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-slate-900">
                              With {m.requestedToName}
                            </span>
                            <span className="font-semibold capitalize text-blue-700">
                              {m.status}
                            </span>
                          </div>
                          <p className="text-slate-500 tabular-nums">
                            {formatISTDateTime(m.scheduledAt)} · Requested by {m.requestedByName}
                          </p>
                          {m.requestNote && <p className="text-slate-700">{m.requestNote}</p>}
                          {m.responseReason && (
                            <p className="text-amber-800 bg-amber-50 rounded-md px-2.5 py-1.5">
                              Reason: {m.responseReason}
                            </p>
                          )}
                          {m.outcome && (
                            <p className="text-emerald-800 bg-emerald-50 rounded-md px-2.5 py-1.5">
                              Outcome: {m.outcome}
                            </p>
                          )}
                        </li>
                      ))
                    )}
                  </ul>
                </div>
              )}
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
};
