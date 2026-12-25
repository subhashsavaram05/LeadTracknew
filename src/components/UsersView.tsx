import React, { useEffect, useState } from 'react';
import { ArrowRightLeft, ShieldOff, UserCheck, UserPlus, X } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { isSupabaseConfigured } from '../lib/supabase';
import type { AuthUser, MetadataBundle, TeamUser } from '../lib/types';
import { useToast } from './ToastContext';

interface UsersViewProps {
  user: AuthUser;
  metadata: MetadataBundle;
  onChanged: () => void;
  refreshTick: number;
}

export const UsersView: React.FC<UsersViewProps> = ({
  user,
  metadata,
  onChanged,
  refreshTick,
}) => {
  const { notify, confirmAction } = useToast();
  const [users, setUsers] = useState<TeamUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [showAdd, setShowAdd] = useState(false);

  // Add user state
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [mobile, setMobile] = useState('');
  const [password, setPassword] = useState('');
  const [authUuid, setAuthUuid] = useState('');
  const [role, setRole] = useState<'do' | 'agent'>('agent');
  const [doId, setDoId] = useState('');
  const [saving, setSaving] = useState(false);

  // Bulk reassign modal (when an agent leaves — TC05)
  const [reassignFrom, setReassignFrom] = useState<TeamUser | null>(null);
  const [reassignToId, setReassignToId] = useState('');

  // Move DO agents modal
  const [moveFromDo, setMoveFromDo] = useState<TeamUser | null>(null);
  const [moveToDoId, setMoveToDoId] = useState('');

  const load = async () => {
    setLoading(true);
    try {
      const res = await apiRequest<{ users: TeamUser[] }>('/api/users');
      setUsers(res.users);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to load team members.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [refreshTick]);

  const handleAddUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiRequest('/api/users', {
        method: 'POST',
        body: JSON.stringify({
          name: name.trim(),
          email: email.trim(),
          mobile: mobile.trim(),
          ...(isSupabaseConfigured ? { authUuid: authUuid.trim() } : { password }),
          role: user.role === 'do' ? 'agent' : role,
          doId:
            user.role === 'master_admin' && role === 'agent' && doId
              ? doId
              : null,
        }),
      });
      notify('success', `${role === 'do' ? 'Development Officer' : 'Agent'} added successfully.`);
      setShowAdd(false);
      setName('');
      setEmail('');
      setMobile('');
      setPassword('');
      setAuthUuid('');
      setDoId('');
      onChanged();
      await load();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to add user.');
    } finally {
      setSaving(false);
    }
  };

  const toggleActive = async (target: TeamUser) => {
    const nextActive = !target.isActive;
    if (!nextActive) {
      const ok = await confirmAction({
        title: `Deactivate ${target.name}?`,
        description:
          target.role === 'agent'
            ? 'All open sessions for this agent will be blocked immediately. Their leads and history are preserved for reassignment.'
            : 'A DO can only be deactivated after all active agents are moved to another DO.',
        confirmLabel: 'Deactivate',
        danger: true,
      });
      if (!ok) return;
    }

    try {
      await apiRequest(`/api/users/${target.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: nextActive }),
      });
      notify('success', nextActive ? `${target.name} reactivated.` : `${target.name} deactivated & sessions revoked.`);
      onChanged();
      await load();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to update status.');
    }
  };

  const handleBulkReassign = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reassignFrom || !reassignToId) return;
    try {
      const res = await apiRequest<{ movedCount: number }>(
        `/api/users/${reassignFrom.id}/reassign-leads`,
        {
          method: 'POST',
          body: JSON.stringify({ toAgentId: reassignToId }),
        },
      );
      notify('success', `Reassigned ${res.movedCount} lead(s) with full history preserved.`);
      setReassignFrom(null);
      setReassignToId('');
      onChanged();
      await load();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Reassignment failed.');
    }
  };

  const handleMoveAgents = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!moveFromDo || !moveToDoId) return;
    try {
      const res = await apiRequest<{ movedAgents: number }>(
        `/api/users/${moveFromDo.id}/move-agents`,
        {
          method: 'POST',
          body: JSON.stringify({ toDoId: moveToDoId }),
        },
      );
      notify('success', `Moved ${res.movedAgents} agent(s) and their leads to the selected DO.`);
      setMoveFromDo(null);
      setMoveToDoId('');
      onChanged();
      await load();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to move agents.');
    }
  };

  if (user.role === 'agent') {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-10 text-center">
        <h2 className="font-display text-lg font-bold text-slate-900">Access Restricted</h2>
        <p className="mt-1 text-sm text-slate-600">Only Development Officers and Master Admins can manage users.</p>
      </div>
    );
  }

  const activeDos = metadata.dos.filter((d) => d.isActive);
  const activeAgents = users.filter((u) => u.role === 'agent' && u.isActive);

  return (
    <div className="space-y-4">
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-base font-bold text-slate-900">
            {user.role === 'master_admin' ? 'All DOs & Agents' : 'Your Team Agents'}
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Deactivating an agent revokes active sessions immediately while keeping all leads for reassignment.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowAdd(true)}
          className="inline-flex items-center gap-1.5 h-10 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 text-xs font-semibold text-white whitespace-nowrap cursor-pointer"
        >
          <UserPlus className="w-4 h-4" />
          <span>{user.role === 'do' ? 'Add Agent' : 'Add DO / Agent'}</span>
        </button>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading ? (
          <div className="p-8 space-y-3">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-14 rounded-lg bg-slate-100 animate-pulse" />
            ))}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm border-collapse min-w-[680px]">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-left text-xs font-semibold text-slate-500">
                  <th className="py-3 px-4">Name · Email</th>
                  <th className="py-3 px-3">Role · Team</th>
                  <th className="py-3 px-3 text-right">Leads</th>
                  <th className="py-3 px-3 text-right">Status</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {users.map((u) => (
                  <tr key={u.id} className={!u.isActive ? 'bg-slate-50/60 opacity-75' : ''}>
                    <td className="py-3.5 px-4">
                      <p className="font-semibold text-slate-900">{u.name}</p>
                      <p className="text-xs text-slate-500">{u.email}{u.mobile ? ` · ${u.mobile}` : ''}</p>
                    </td>
                    <td className="py-3.5 px-3 text-xs">
                      <p className="font-medium text-slate-800">
                        {u.role === 'master_admin' ? 'Master Admin' : u.role === 'do' ? 'Development Officer' : 'Agent'}
                      </p>
                      <p className="text-slate-500">
                        {u.role === 'agent' ? u.doName ?? 'Direct' : u.role === 'do' ? `${u.activeAgentCount ?? 0} active agent(s)` : 'Organization owner'}
                      </p>
                    </td>
                    <td className="py-3.5 px-3 text-right font-mono text-xs tabular-nums">
                      <strong>{u.leadCount ?? 0}</strong> total
                      <span className="block text-[11px] text-slate-500">{u.issuedPolicyCount ?? 0} issued</span>
                    </td>
                    <td className="py-3.5 px-3 text-right text-xs font-semibold">
                      <span className={u.isActive ? 'text-emerald-700' : 'text-rose-700'}>
                        {u.isActive ? 'Active' : 'Deactivated'}
                      </span>
                    </td>
                    <td className="py-3.5 px-4 text-right">
                      <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                        {u.role === 'agent' && (u.leadCount ?? 0) > 0 && activeAgents.some((a) => a.id !== u.id) && (
                          <button
                            type="button"
                            onClick={() => {
                              setReassignFrom(u);
                              setReassignToId('');
                            }}
                            className="inline-flex items-center gap-1 h-8 px-2.5 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
                          >
                            <ArrowRightLeft className="w-3.5 h-3.5" /> Reassign Leads
                          </button>
                        )}
                        {user.role === 'master_admin' && u.role === 'do' && (u.activeAgentCount ?? 0) > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              setMoveFromDo(u);
                              setMoveToDoId('');
                            }}
                            className="inline-flex items-center gap-1 h-8 px-2.5 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
                          >
                            Move Agents
                          </button>
                        )}
                        {u.id !== user.id && u.role !== 'master_admin' && (
                          <button
                            type="button"
                            onClick={() => toggleActive(u)}
                            className={`inline-flex items-center gap-1 h-8 px-2.5 rounded-lg text-xs font-semibold cursor-pointer ${
                              u.isActive
                                ? 'border border-rose-200 text-rose-700 hover:bg-rose-50'
                                : 'border border-emerald-200 text-emerald-700 hover:bg-emerald-50'
                            }`}
                          >
                            {u.isActive ? (
                              <>
                                <ShieldOff className="w-3.5 h-3.5" /> Deactivate
                              </>
                            ) : (
                              <>
                                <UserCheck className="w-3.5 h-3.5" /> Reactivate
                              </>
                            )}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Add User Modal */}
      {showAdd && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-[2px]">
          <div className="w-full max-w-md rounded-2xl bg-white border border-slate-200 p-6 shadow-2xl">
            <div className="flex items-center justify-between mb-4">
              <h2 className="font-display text-lg font-bold text-slate-900">
                {user.role === 'do' ? 'Add Agent to Your Team' : 'Add Team Member'}
              </h2>
              <button type="button" onClick={() => setShowAdd(false)} className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleAddUser} className="space-y-3.5">
              {user.role === 'master_admin' && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Role</label>
                  <select value={role} onChange={(e) => setRole(e.target.value as 'do' | 'agent')} className="w-full h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm">
                    <option value="agent">Agent</option>
                    <option value="do">Development Officer (DO)</option>
                  </select>
                </div>
              )}
              {user.role === 'master_admin' && role === 'agent' && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Assign to DO</label>
                  <select value={doId} onChange={(e) => setDoId(e.target.value)} className="w-full h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm">
                    <option value="">Direct under Master Admin</option>
                    {activeDos.map((d) => (
                      <option key={d.id} value={d.id}>{d.name}</option>
                    ))}
                  </select>
                </div>
              )}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Full Name *</label>
                <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Arun Kumar" className="w-full h-11 rounded-lg border border-slate-300 px-3 text-sm" required />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Email *</label>
                <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="arun@leadtrack.demo" className="w-full h-11 rounded-lg border border-slate-300 px-3 text-sm" required />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Mobile</label>
                <input type="tel" value={mobile} onChange={(e) => setMobile(e.target.value)} placeholder="9848012345" className="w-full h-11 rounded-lg border border-slate-300 px-3 text-sm tabular-nums" />
              </div>
              {isSupabaseConfigured ? (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Supabase Auth User UUID *
                  </label>
                  <input
                    value={authUuid}
                    onChange={(e) => setAuthUuid(e.target.value)}
                    placeholder="e.g. 550e8400-e29b-41d4-a716-446655440000"
                    className="w-full h-11 rounded-lg border border-slate-300 px-3 text-xs font-mono"
                    required
                  />
                  <p className="mt-1 text-[11px] text-slate-500 leading-snug">
                    Create the login first in Supabase Dashboard → Authentication → Users, then paste its UUID here.
                  </p>
                </div>
              ) : (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Temporary Password (min 8 chars) *</label>
                  <input type="password" minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} className="w-full h-11 rounded-lg border border-slate-300 px-3 text-sm" required />
                </div>
              )}
              <div className="pt-2 flex justify-end gap-2.5">
                <button type="button" onClick={() => setShowAdd(false)} className="h-10 px-4 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 cursor-pointer">
                  Cancel
                </button>
                <button type="submit" disabled={saving} className="h-10 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-xs font-semibold text-white cursor-pointer">
                  {saving ? 'Saving…' : isSupabaseConfigured ? 'Link Profile' : 'Create User'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Bulk Reassign Leads Modal */}
      {reassignFrom && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-[2px]">
          <div className="w-full max-w-md rounded-2xl bg-white border border-slate-200 p-6 shadow-2xl">
            <h2 className="font-display text-lg font-bold text-slate-900">
              Reassign All Leads from {reassignFrom.name}
            </h2>
            <p className="text-xs text-slate-600 mt-1 mb-4">
              Transfers all {reassignFrom.leadCount ?? 0} lead(s) while preserving full stage history and activity logs.
            </p>
            <form onSubmit={handleBulkReassign} className="space-y-4">
              <select value={reassignToId} onChange={(e) => setReassignToId(e.target.value)} className="w-full h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm" required>
                <option value="">Select target active agent…</option>
                {activeAgents
                  .filter((a) => a.id !== reassignFrom.id && (user.role === 'master_admin' || a.doId === user.id))
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({a.doName ?? 'Direct'})
                    </option>
                  ))}
              </select>
              <div className="flex justify-end gap-2.5">
                <button type="button" onClick={() => setReassignFrom(null)} className="h-10 px-4 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 cursor-pointer">
                  Cancel
                </button>
                <button type="submit" className="h-10 px-4 rounded-lg bg-navy-900 hover:bg-navy-800 text-xs font-semibold text-white cursor-pointer">
                  Reassign Leads
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Move All Agents from DO Modal */}
      {moveFromDo && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-[2px]">
          <div className="w-full max-w-md rounded-2xl bg-white border border-slate-200 p-6 shadow-2xl">
            <h2 className="font-display text-lg font-bold text-slate-900">
              Move Agents from {moveFromDo.name}
            </h2>
            <p className="text-xs text-slate-600 mt-1 mb-4">
              Move all assigned agents and their team leads to another active DO before deactivating.
            </p>
            <form onSubmit={handleMoveAgents} className="space-y-4">
              <select value={moveToDoId} onChange={(e) => setMoveToDoId(e.target.value)} className="w-full h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm" required>
                <option value="">Select destination DO…</option>
                {activeDos
                  .filter((d) => d.id !== moveFromDo.id)
                  .map((d) => (
                    <option key={d.id} value={d.id}>{d.name}</option>
                  ))}
              </select>
              <div className="flex justify-end gap-2.5">
                <button type="button" onClick={() => setMoveFromDo(null)} className="h-10 px-4 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 cursor-pointer">
                  Cancel
                </button>
                <button type="submit" className="h-10 px-4 rounded-lg bg-navy-900 hover:bg-navy-800 text-xs font-semibold text-white cursor-pointer">
                  Move Agents
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
