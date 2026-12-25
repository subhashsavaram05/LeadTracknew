import React, { useState } from 'react';
import { ArrowDown, ArrowUp, Check, Database, Edit3, Plus, Trash2, X } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { isSupabaseConfigured } from '../lib/supabase';
import type { AuthUser, MetadataBundle, Stage, StageCategory } from '../lib/types';
import { useToast } from './ToastContext';

interface SettingsViewProps {
  user: AuthUser;
  metadata: MetadataBundle;
  onChanged: () => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  user,
  metadata,
  onChanged,
}) => {
  const { notify, confirmAction } = useToast();
  const [stageName, setStageName] = useState('');
  const [stageCategory, setStageCategory] = useState<StageCategory>('open');
  const [stageColor, setStageColor] = useState('#1D4ED8');

  const [productName, setProductName] = useState('');
  const [productCode, setProductCode] = useState('');
  const [sourceName, setSourceName] = useState('');
  const [demoPassword, setDemoPassword] = useState('');
  const [seeding, setSeeding] = useState(false);

  // Inline stage rename / edit state
  const [editingStageId, setEditingStageId] = useState<number | null>(null);
  const [editStageName, setEditStageName] = useState('');
  const [editStageCategory, setEditStageCategory] = useState<StageCategory>('open');
  const [editStageColor, setEditStageColor] = useState('#1D4ED8');

  if (user.role !== 'master_admin') {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-10 text-center">
        <h2 className="font-display text-lg font-bold text-slate-900">Master Admin Only</h2>
        <p className="mt-1 text-sm text-slate-600">Only the Master Admin can configure stages, products, and sources.</p>
      </div>
    );
  }

  const handleAddStage = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/api/stages', {
        method: 'POST',
        body: JSON.stringify({ name: stageName.trim(), category: stageCategory, colorHex: stageColor }),
      });
      notify('success', 'Stage added and reflected across web & PWA.');
      setStageName('');
      onChanged();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to add stage.');
    }
  };

  const handleReorder = async (index: number, delta: -1 | 1) => {
    const ordered = [...metadata.stages];
    const swapIdx = index + delta;
    if (swapIdx < 0 || swapIdx >= ordered.length) return;
    const temp = ordered[index];
    ordered[index] = ordered[swapIdx];
    ordered[swapIdx] = temp;
    try {
      await apiRequest('/api/stages/reorder', {
        method: 'POST',
        body: JSON.stringify({ orderedIds: ordered.map((s) => s.id) }),
      });
      notify('success', 'Stage order updated.');
      onChanged();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to reorder stages.');
    }
  };

  const handleToggleStage = async (stage: Stage) => {
    try {
      await apiRequest(`/api/stages/${stage.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: !stage.isActive }),
      });
      notify('success', `${stage.name} ${stage.isActive ? 'deactivated' : 'activated'}.`);
      onChanged();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to update stage.');
    }
  };

  const handleDeleteStage = async (stage: Stage) => {
    const ok = await confirmAction({
      title: `Delete "${stage.name}"?`,
      description: 'Stages currently used by leads or history cannot be deleted.',
      confirmLabel: 'Delete Stage',
      danger: true,
    });
    if (!ok) return;
    try {
      await apiRequest(`/api/stages/${stage.id}`, { method: 'DELETE' });
      notify('success', 'Stage deleted.');
      onChanged();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Cannot delete stage in use.');
    }
  };

  const startEditStage = (stage: Stage) => {
    setEditingStageId(stage.id);
    setEditStageName(stage.name);
    setEditStageCategory(stage.category);
    setEditStageColor(stage.colorHex);
  };

  const handleSaveStageEdit = async (stageId: number) => {
    if (!editStageName.trim()) {
      notify('error', 'Stage name cannot be empty.');
      return;
    }
    try {
      await apiRequest(`/api/stages/${stageId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: editStageName.trim(),
          category: editStageCategory,
          colorHex: editStageColor,
        }),
      });
      notify('success', 'Stage updated.');
      setEditingStageId(null);
      onChanged();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to update stage.');
    }
  };

  const handleAddProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/api/products', {
        method: 'POST',
        body: JSON.stringify({ name: productName.trim(), code: productCode.trim() }),
      });
      notify('success', 'Product added.');
      setProductName('');
      setProductCode('');
      onChanged();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to add product.');
    }
  };

  const handleAddSource = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/api/sources', {
        method: 'POST',
        body: JSON.stringify({ name: sourceName.trim() }),
      });
      notify('success', 'Lead source added.');
      setSourceName('');
      onChanged();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to add source.');
    }
  };

  const handleSeedDemo = async (e: React.FormEvent) => {
    e.preventDefault();
    setSeeding(true);
    try {
      const res = await apiRequest<{ message: string; accounts: string[] }>('/api/admin/seed-demo', {
        method: 'POST',
        body: JSON.stringify({ demoPassword }),
      });
      notify('success', res.message);
      setDemoPassword('');
      onChanged();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to load demo data.');
    } finally {
      setSeeding(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Configurable Stages (TC15, TC16) */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div>
          <h2 className="font-display text-base font-bold text-slate-900">Lead Stages Pipeline</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Add, reorder, deactivate, and mark each stage as open, won, or lost. Stages in use cannot be deleted.
          </p>
        </div>

        <form onSubmit={handleAddStage} className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
          <input
            value={stageName}
            onChange={(e) => setStageName(e.target.value)}
            placeholder="New stage name"
            className="sm:col-span-5 h-10 rounded-lg border border-slate-300 px-3 text-sm"
            required
          />
          <select
            value={stageCategory}
            onChange={(e) => setStageCategory(e.target.value as StageCategory)}
            className="sm:col-span-3 h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm"
          >
            <option value="open">Open</option>
            <option value="won">Won (Policy Issued)</option>
            <option value="lost">Lost</option>
          </select>
          <input
            type="color"
            value={stageColor}
            onChange={(e) => setStageColor(e.target.value)}
            className="sm:col-span-1 h-10 w-full rounded-lg border border-slate-300 p-1 cursor-pointer"
            aria-label="Stage color"
          />
          <button
            type="submit"
            className="sm:col-span-3 h-10 rounded-lg bg-blue-700 hover:bg-blue-800 text-xs font-semibold text-white inline-flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-4 h-4" /> Add Stage
          </button>
        </form>

        <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200 overflow-hidden">
          {metadata.stages.map((s, idx) => (
            <li key={s.id} className="px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-sm">
              {editingStageId === s.id ? (
                <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[240px]">
                  <span className="font-mono text-xs text-slate-400 w-5">{idx + 1}.</span>
                  <input
                    value={editStageName}
                    onChange={(e) => setEditStageName(e.target.value)}
                    aria-label="Stage name"
                    className="flex-1 min-w-[140px] h-9 rounded-lg border border-blue-400 px-2.5 text-sm"
                  />
                  <select
                    value={editStageCategory}
                    onChange={(e) => setEditStageCategory(e.target.value as StageCategory)}
                    aria-label="Stage category"
                    className="h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
                  >
                    <option value="open">Open</option>
                    <option value="won">Won (Policy Issued)</option>
                    <option value="lost">Lost</option>
                  </select>
                  <input
                    type="color"
                    value={editStageColor}
                    onChange={(e) => setEditStageColor(e.target.value)}
                    aria-label="Stage color"
                    className="h-9 w-10 rounded-lg border border-slate-300 p-0.5 cursor-pointer"
                  />
                  <button
                    type="button"
                    onClick={() => handleSaveStageEdit(s.id)}
                    className="h-9 px-3 rounded-lg bg-blue-700 hover:bg-blue-800 text-xs font-semibold text-white inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Check className="w-3.5 h-3.5" /> Save
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingStageId(null)}
                    className="h-9 w-9 rounded-lg border border-slate-200 inline-flex items-center justify-center text-slate-500 hover:bg-slate-50 cursor-pointer"
                    aria-label="Cancel editing"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              ) : (
                <>
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="font-mono text-xs text-slate-400 w-5">{idx + 1}.</span>
                    <span className="h-3 w-3 rounded-sm shrink-0" style={{ backgroundColor: s.colorHex }} />
                    <div className="min-w-0">
                      <p className={`font-semibold truncate ${s.isActive ? 'text-slate-900' : 'text-slate-400 line-through'}`}>
                        {s.name}
                      </p>
                      <p className="text-xs text-slate-500 capitalize">
                        {s.category} · {s.leadCount ?? 0} lead(s) · {s.inUse ? 'In use' : 'Unused'}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => startEditStage(s)}
                      className="h-8 w-8 rounded-lg border border-slate-200 inline-flex items-center justify-center text-slate-600 hover:bg-slate-50 cursor-pointer"
                      aria-label={`Edit ${s.name}`}
                      title="Rename or edit stage"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => handleReorder(idx, -1)}
                      className="h-8 w-8 rounded-lg border border-slate-200 inline-flex items-center justify-center text-slate-600 hover:bg-slate-50 disabled:opacity-30 cursor-pointer"
                      aria-label="Move stage up"
                    >
                      <ArrowUp className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === metadata.stages.length - 1}
                      onClick={() => handleReorder(idx, 1)}
                      className="h-8 w-8 rounded-lg border border-slate-200 inline-flex items-center justify-center text-slate-600 hover:bg-slate-50 disabled:opacity-30 cursor-pointer"
                      aria-label="Move stage down"
                    >
                      <ArrowDown className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleToggleStage(s)}
                      className="h-8 px-2.5 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                    >
                      {s.isActive ? 'Deactivate' : 'Activate'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteStage(s)}
                      className="h-8 w-8 rounded-lg border border-rose-200 inline-flex items-center justify-center text-rose-600 hover:bg-rose-50 cursor-pointer"
                      title={s.inUse ? 'Stage in use (deletion blocked)' : 'Delete unused stage'}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </>
              )}
            </li>
          ))}
        </ul>
      </section>

      {/* Products & Lead Sources */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-3.5">
          <h2 className="font-display text-base font-bold text-slate-900">Products</h2>
          <form onSubmit={handleAddProduct} className="flex gap-2">
            <input value={productName} onChange={(e) => setProductName(e.target.value)} placeholder="Plan name" className="flex-1 h-10 rounded-lg border border-slate-300 px-3 text-sm" required />
            <input value={productCode} onChange={(e) => setProductCode(e.target.value)} placeholder="Code" className="w-24 h-10 rounded-lg border border-slate-300 px-3 text-sm" />
            <button type="submit" className="h-10 px-3.5 rounded-lg bg-navy-900 text-xs font-semibold text-white cursor-pointer">Add</button>
          </form>
          <ul className="divide-y divide-slate-100 text-xs">
            {metadata.products.map((p) => (
              <li key={p.id} className="py-2.5 flex items-center justify-between gap-2">
                <span className="font-semibold text-slate-800">{p.name}</span>
                <span className="font-mono text-slate-500">{p.code || '—'}</span>
              </li>
            ))}
          </ul>
        </section>

        <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-3.5">
          <h2 className="font-display text-base font-bold text-slate-900">Lead Sources</h2>
          <form onSubmit={handleAddSource} className="flex gap-2">
            <input value={sourceName} onChange={(e) => setSourceName(e.target.value)} placeholder="Source name" className="flex-1 h-10 rounded-lg border border-slate-300 px-3 text-sm" required />
            <button type="submit" className="h-10 px-3.5 rounded-lg bg-navy-900 text-xs font-semibold text-white cursor-pointer">Add</button>
          </form>
          <ul className="divide-y divide-slate-100 text-xs">
            {metadata.sources.map((s) => (
              <li key={s.id} className="py-2.5 font-semibold text-slate-800">{s.name}</li>
            ))}
          </ul>
        </section>
      </div>

      {/* Database Connection Info / Optional Sample Data Seeder */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
        <div className="flex items-center gap-2 text-navy-900">
          <Database className="w-4 h-4 text-blue-700" />
          <h2 className="font-display text-base font-bold">
            {isSupabaseConfigured ? 'Connected to Supabase PostgreSQL' : 'Load Sample Test Dataset'}
          </h2>
        </div>
        {isSupabaseConfigured ? (
          <p className="text-xs text-slate-600 leading-relaxed">
            All leads, stage history, activities, meetings, monthly IST targets, and settings are stored directly in your live Supabase project with Row Level Security (RLS) enforced. To add sample DO/Agent accounts and targets, follow the commented SQL template in <code className="font-mono text-[11px] bg-slate-100 px-1.5 py-0.5 rounded">supabase/seed.sql</code>.
          </p>
        ) : (
          <>
            <p className="text-xs text-slate-600">
              Creates the DO-A / DO-B / A1 / A2 / B1 dummy team from the PDF test plan along with sample leads, visits, meetings, and IST targets if no leads exist yet.
            </p>
            <form onSubmit={handleSeedDemo} className="flex flex-wrap gap-2.5">
              <input
                type="password"
                minLength={8}
                required
                value={demoPassword}
                onChange={(e) => setDemoPassword(e.target.value)}
                placeholder="Password for demo DO/Agent logins (min 8 chars)"
                className="flex-1 min-w-[240px] h-10 rounded-lg border border-slate-300 px-3 text-sm"
              />
              <button
                type="submit"
                disabled={seeding}
                className="h-10 px-4 rounded-lg border border-slate-300 bg-slate-50 hover:bg-slate-100 text-xs font-semibold text-slate-800 cursor-pointer"
              >
                {seeding ? 'Loading…' : 'Load Dummy Data'}
              </button>
            </form>
          </>
        )}
      </section>
    </div>
  );
};
