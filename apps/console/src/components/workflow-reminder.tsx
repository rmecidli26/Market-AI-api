'use client';
import { useEffect, useState } from 'react';
import { useSession } from './session';
import { Modal, toast } from './ui';
import { api, errorText } from '@/lib/api';
import { formatDateTime } from '@/lib/i18n';
export function WorkflowReminder() {
  const { me, t } = useSession();
  const [items, setItems] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!me.companyId || me.role === 'viewer') return;
    let active = true;
    const load = () =>
      api<any[]>('/workflows/reminders')
        .then((r) => {
          if (active) setItems(r.filter((x) => x.due));
        })
        .catch(() => undefined);
    void load();
    const timer = setInterval(load, 15000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [me.id, me.companyId, me.role]);
  const item = items[0];
  if (!item) return null;
  const close = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await api(`/workflows/reminders/${item.id}/dismiss`, { body: {} });
      setItems((old) => old.filter((x) => x.id !== item.id));
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={t('wf.reminders')} onClose={() => void close()}>
      <p>{item.title}</p>
      <p className="muted">{formatDateTime(item.due_at)}</p>
      <button className="btn primary" disabled={busy} onClick={() => void close()}>
        {t('wf.close')}
      </button>
    </Modal>
  );
}
