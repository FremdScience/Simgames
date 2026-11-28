import { useEffect, useState } from 'preact/hooks';
import { active } from '../../game/game';
import { AUTO_SLOTS, MANUAL_SLOTS, type SlotInfo, deleteSlot, listSlots } from '../../save/slots';
import { MONTH_NAMES } from '../../sim/state';
import { launchFromBytes, launchFromSlot, pickFile } from '../host';
import { dialog, toast } from '../state';

export function SaveLoadWindow(props: { mode: 'save' | 'load' }) {
  const [slots, setSlots] = useState<SlotInfo[]>([]);
  const [busy, setBusy] = useState(false);
  const refresh = () => listSlots().then(setSlots).catch((e) => toast(`Browser storage unavailable: ${e.message ?? e}`, 'error'));
  useEffect(() => { refresh(); }, []);
  const close = () => (dialog.value = null);
  const saving = props.mode === 'save';
  const byId = new Map(slots.map((s) => [s.id, s]));

  const onSlot = async (id: string) => {
    if (busy) return;
    if (saving) {
      if (!active) return;
      const existing = byId.get(id);
      if (existing && !confirm(`Overwrite “${existing.name}”?`)) return;
      setBusy(true);
      try {
        await active.saveToSlot(id);
        toast('City saved.', 'success');
        await refresh();
      } catch (e) {
        toast(`Save failed: ${e instanceof Error ? e.message : e}`, 'error');
      } finally { setBusy(false); }
    } else {
      if (!byId.has(id)) return;
      setBusy(true);
      await launchFromSlot(id);
      setBusy(false);
    }
  };

  const remove = async (id: string, e: Event) => {
    e.stopPropagation();
    if (!confirm('Delete this save?')) return;
    await deleteSlot(id);
    refresh();
  };

  const card = (id: string, label: string) => {
    const s = byId.get(id);
    if (!s) {
      return (
        <div class={`panel slot empty`} onClick={() => onSlot(id)} style={{ cursor: saving ? 'pointer' : 'default', opacity: saving ? 1 : 0.5 }}>
          <div>{label}</div><div class="meta">{saving ? 'Empty — click to save' : 'Empty'}</div>
        </div>
      );
    }
    return (
      <div class="panel slot" onClick={() => onSlot(id)} title={saving ? 'Click to overwrite' : 'Click to load'}>
        {s.thumbnail ? <img src={s.thumbnail} alt="" /> : <div style={{ aspectRatio: 1 }} />}
        <div class="name">{s.meta.cityName}</div>
        <div class="meta">{s.meta.phase === 'terraform' ? 'Not founded' : `${MONTH_NAMES[s.meta.month] ?? ''} ${s.meta.year}`} · pop {s.meta.population.toLocaleString()}</div>
        <div class="meta">{label} · {new Date(s.savedAt).toLocaleString()}</div>
        <button class="btn small danger" onClick={(e) => remove(id, e)}>Delete</button>
      </div>
    );
  };

  return (
    <div class="modal-back" onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div class="panel window">
        <div class="title"><span>{saving ? 'Save City' : 'Load City'}</span><button class="btn small" onClick={close}>✕</button></div>
        <div class="body">
          <div class="slots">{MANUAL_SLOTS.map((id, i) => card(id, `Slot ${i + 1}`))}</div>
          <h3 style={{ marginTop: 16 }}>Autosaves</h3>
          <div class="slots">{AUTO_SLOTS.map((id, i) => (saving ? null : card(id, `Autosave ${i + 1}`)))}</div>
          {saving && <p class="muted" style={{ fontSize: 12 }}>Autosaves rotate through {AUTO_SLOTS.length} slots. Interval is set in Settings.</p>}
          <div class="row-actions">
            {saving
              ? <button class="btn primary" disabled={busy} onClick={async () => { setBusy(true); try { await active?.saveToFile(); toast('Save file downloaded.', 'success'); } finally { setBusy(false); } }}>Download .simbuilder file</button>
              : <button class="btn primary" onClick={async () => { const b = await pickFile(); if (b) launchFromBytes(b); }}>Open .simbuilder file…</button>}
            <button class="btn" onClick={close}>Close</button>
          </div>
        </div>
      </div>
    </div>
  );
}
