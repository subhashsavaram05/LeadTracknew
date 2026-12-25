import React, { useEffect, useState } from 'react';
import { CalendarClock, Check, Plus, X } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { formatISTDateTime } from '../lib/ist';
import type {
  AuthUser,
  LeadItem,
  MeetingItem,
  MeetingStatus,
  MetadataBundle,
} from '../lib/types';
import { useToast } from './ToastContext';

interface MeetingsViewProps {
  user: AuthUser;
  metadata: MetadataBundle;
  onOpenLead: (leadId: number) => void;
  onChanged: () => void;
  refreshTick: number;
}

const STATUS_STYLE: Record<MeetingStatus, string> = {
  pending: 'text-amber-700',
  accepted: 'text-blue-700',
  rescheduled: 'text-indigo-700',
  declined: 'text-rose-700',
  completed: 'text-emerald-700',
};

export const MeetingsView: React.FC<MeetingsViewProps> = ({
  user,
  metadata,
  onOpenLead,
  onChanged,
  refreshTick,
}) => {
  const { notify } = useToast();
  const [meetings, setMeetings] = useState<MeetingItem[]>([]);
  const [leads, setLeads] = useState<LeadItem[]>([]);
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [showRequest, setShowRequest] = useState(false);

  // Request modal state
  const [leadId, setLeadId] = useState('');
  const [requestedToId, setRequestedToId] = useState('');
  const [scheduledAt, setScheduledAt] = useState('');
  const [requestNote, setRequestNote] = useState('');

  // Respond modal state
  const [activeMeeting, setActiveMeeting] = useState<MeetingItem | null>(null);
  const [action, setAction] = useState<'accept' | 'reschedule' | 'decline' | 'complete'>('accept');
  const [newDateTime, setNewDateTime] = useState('');
  const [reason, setReason] = useState('');
  const [outcome, setOutcome] = useState('');

  const load = async () => {
    setLoading(true);
    try {
      const qs = statusFilter ? `?status=${statusFilter}` : '';
      const [mRes, lRes] = await Promise.all([
        apiRequest<{ meetings: MeetingItem[] }>(`/api/meetings${qs}`),
        apiRequest<{ leads: LeadItem[] }>('/api/leads'),
      ]);
      setMeetings(mRes.meetings);
      setLeads(lRes.leads);
      if (!leadId && lRes.leads.length > 0) setLeadId(String(lRes.leads[0].id));
      if (!requestedToId && metadata.meetingRecipients.length > 0) {
        setRequestedToId(String(metadata.meetingRecipients[0].id));
      }
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to load meetings.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [statusFilter, refreshTick]);

  const handleRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!leadId || !requestedToId || !scheduledAt) {
      notify('error', 'Select a lead, recipient, and date/time.');
      return;
    }
    try {
      await apiRequest('/api/meetings', {
        method: 'POST',
        body: JSON.stringify({
          leadId: Number(leadId),
          requestedToId,
          scheduledAt: new Date(scheduledAt).toISOString(),
          requestNote: requestNote.trim(),
        }),
      });
      notify('success', 'Meeting request submitted.');
      setShowRequest(false);
      setRequestNote('');
      setScheduledAt('');
      onChanged();
      await load();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to request meeting.');
    }
  };

  const handleRespond = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeMeeting) return;
    try {
      await apiRequest(`/api/meetings/${activeMeeting.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          action,
          scheduledAt: action === 'reschedule' && newDateTime ? new Date(newDateTime).toISOString() : undefined,
          reason: reason.trim(),
          outcome: outcome.trim(),
        }),
      });
      notify('success', `Meeting marked as ${action === 'complete' ? 'completed' : action + 'ed'}.`);
      setActiveMeeting(null);
      setReason('');
      setOutcome('');
      setNewDateTime('');
      onChanged();
      await load();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to update meeting.');
    }
  };

  return (
    <div className="space-y-4">
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
          {['', 'pending', 'accepted', 'rescheduled', 'completed', 'declined'].map((st) => (
            <button
              key={st || 'all'}
              type="button"
              onClick={() => setStatusFilter(st)}
              className={`h-8 px-3 rounded-md text-xs font-semibold capitalize transition-colors whitespace-nowrap cursor-pointer ${
                statusFilter === st ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {st || 'All'}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={() => setShowRequest(true)}
          className="inline-flex items-center gap-1.5 h-10 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 text-xs font-semibold text-white whitespace-nowrap cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          <span>Request Meeting</span>
        </button>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading ? (
          <div className="p-8 space-y-3">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-16 rounded-lg bg-slate-100 animate-pulse" />
            ))}
          </div>
        ) : meetings.length === 0 ? (
          <div className="px-6 py-14 text-center">
            <CalendarClock className="w-8 h-8 text-slate-300 mx-auto mb-2" />
            <p className="font-display text-base font-bold text-slate-900">No meetings found</p>
            <p className="mt-1 text-sm text-slate-500">
              {statusFilter ? 'Try switching the status tab.' : 'Request a joint customer meeting with your DO or Master Admin.'}
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-slate-100">
            {meetings.map((m) => {
              const canRespond =
                (user.role === 'master_admin' || m.requestedToId === user.id) &&
                m.status !== 'completed' &&
                m.status !== 'declined';
              return (
                <li key={m.id} className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onOpenLead(m.leadId)}
                        className="font-display text-sm font-bold text-navy-900 hover:text-blue-700 hover:underline cursor-pointer"
                      >
                        {m.leadName}
                      </button>
                      <span className={`text-xs font-semibold capitalize ${STATUS_STYLE[m.status]}`}>
                        · {m.status}
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 tabular-nums">
                      {formatISTDateTime(m.scheduledAt)} · {m.leadArea}
                    </p>
                    <p className="text-xs text-slate-600">
                      Requested by <strong>{m.requestedByName}</strong> to{' '}
                      <strong>{m.requestedToName}</strong>
                    </p>
                    {m.requestNote && (
                      <p className="text-xs text-slate-700 pt-1">{m.requestNote}</p>
                    )}
                    {m.responseReason && (
                      <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-2.5 py-1.5 mt-1.5">
                        Note / Reason: {m.responseReason}
                      </p>
                    )}
                    {m.outcome && (
                      <p className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-md px-2.5 py-1.5 mt-1.5">
                        Outcome: {m.outcome}
                      </p>
                    )}
                  </div>

                  {canRespond && (
                    <div className="flex flex-wrap gap-2 shrink-0">
                      {m.status === 'pending' && (
                        <button
                          type="button"
                          onClick={() => {
                            setActiveMeeting(m);
                            setAction('accept');
                          }}
                          className="h-9 px-3 rounded-lg bg-blue-700 hover:bg-blue-800 text-xs font-semibold text-white inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Check className="w-3.5 h-3.5" /> Accept
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setActiveMeeting(m);
                          setAction('reschedule');
                        }}
                        className="h-9 px-3 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                      >
                        Reschedule
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setActiveMeeting(m);
                          setAction('complete');
                        }}
                        className="h-9 px-3 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-xs font-semibold text-white cursor-pointer"
                      >
                        Record Outcome
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setActiveMeeting(m);
                          setAction('decline');
                        }}
                        className="h-9 px-3 rounded-lg border border-rose-200 text-xs font-semibold text-rose-700 hover:bg-rose-50 cursor-pointer"
                      >
                        Decline
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* Request Meeting Modal */}
      {showRequest && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-[2px]">
          <div className="w-full max-w-md rounded-2xl bg-white border border-slate-200 p-6 shadow-2xl">
            <div className="flex items-center justify-between mb-4">
              <h2 className="font-display text-lg font-bold text-slate-900">Request DO Meeting</h2>
              <button type="button" onClick={() => setShowRequest(false)} className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleRequest} className="space-y-3.5">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Lead</label>
                <select value={leadId} onChange={(e) => setLeadId(e.target.value)} className="w-full h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm" required>
                  {leads.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name} — {l.area}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Request With</label>
                <select value={requestedToId} onChange={(e) => setRequestedToId(e.target.value)} className="w-full h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm" required>
                  {metadata.meetingRecipients.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name} ({r.role === 'master_admin' ? 'Master Admin' : 'DO'})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Preferred Date &amp; Time</label>
                <input type="datetime-local" value={scheduledAt} onChange={(e) => setScheduledAt(e.target.value)} className="w-full h-11 rounded-lg border border-slate-300 px-3 text-sm" required />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Agenda / Notes</label>
                <textarea rows={2} value={requestNote} onChange={(e) => setRequestNote(e.target.value)} placeholder="Key questions or product to discuss…" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm resize-none" />
              </div>
              <div className="pt-2 flex justify-end gap-2.5">
                <button type="button" onClick={() => setShowRequest(false)} className="h-10 px-4 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 cursor-pointer">
                  Cancel
                </button>
                <button type="submit" className="h-10 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 text-xs font-semibold text-white cursor-pointer">
                  Send Request
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Respond / Record Outcome Modal */}
      {activeMeeting && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-[2px]">
          <div className="w-full max-w-md rounded-2xl bg-white border border-slate-200 p-6 shadow-2xl">
            <div className="flex items-center justify-between mb-3">
              <h2 className="font-display text-lg font-bold text-slate-900 capitalize">
                {action === 'complete' ? 'Record Meeting Outcome' : `${action} Meeting`}
              </h2>
              <button type="button" onClick={() => setActiveMeeting(null)} className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100">
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-500 mb-4">
              {activeMeeting.leadName} · Requested by {activeMeeting.requestedByName}
            </p>
            <form onSubmit={handleRespond} className="space-y-3.5">
              {action === 'reschedule' && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">New Date &amp; Time *</label>
                  <input type="datetime-local" value={newDateTime} onChange={(e) => setNewDateTime(e.target.value)} className="w-full h-11 rounded-lg border border-slate-300 px-3 text-sm" required />
                </div>
              )}
              {action === 'complete' ? (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Outcome Summary *</label>
                  <textarea rows={3} value={outcome} onChange={(e) => setOutcome(e.target.value)} placeholder="Customer feedback, next step, or policy commitment…" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" required />
                </div>
              ) : (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    {action === 'decline' ? 'Reason *' : 'Note / Reason'}
                  </label>
                  <textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Visible to the requesting agent…" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" required={action === 'decline'} />
                </div>
              )}
              <div className="pt-2 flex justify-end gap-2.5">
                <button type="button" onClick={() => setActiveMeeting(null)} className="h-10 px-4 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 cursor-pointer">
                  Cancel
                </button>
                <button type="submit" className="h-10 px-4 rounded-lg bg-navy-900 hover:bg-navy-800 text-xs font-semibold text-white cursor-pointer">
                  Save
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
