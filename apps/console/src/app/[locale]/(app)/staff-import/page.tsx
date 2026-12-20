'use client';
import { useEffect, useState } from 'react';
import { useData, useSession } from '@/components/session';
import { Card, PageHead, toast } from '@/components/ui';
import { api, errorText, fileToBase64 } from '@/lib/api';

export default function StaffImport() {
  const { t } = useSession();
  const branches = useData<any[]>('/branches');
  const [mode, setMode] = useState('staff');
  useEffect(() => {
    if (new URLSearchParams(location.search).get('viewer') === '1') setMode('viewers');
  }, []);
  const [branch, setBranch] = useState('');
  const [file, setFile] = useState<File>();
  const [rows, setRows] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  async function submit(confirm: boolean) {
    if (!file || busy) return;
    setBusy(true);
    try {
      const result = await api('/users/import/' + mode, {
        body: { content: await fileToBase64(file), branchId: branch || undefined, confirm },
      });
      setRows(result);
      setDone(confirm);
      if (confirm) toast('Əlavə edildi: ' + result.filter((r: any) => !r.error).length);
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <PageHead title={t('nav.uploadStaff')} />
      <Card>
        <p>
          {mode === 'staff'
            ? 'Excel sütunları: Email, Vəzifə, Filial. Vəzifələr: Filial işçisi, Filial müdiri, Şirkət admini, Viewer.'
            : 'Yalnız Viewer. Email sütunu tələb olunur. Vəzifə nəzərə alınmır.'}
        </p>
        <fieldset
          disabled={busy}
          className="row"
          style={{ border: 0, flexWrap: 'wrap' }}
          onChange={() => {
            setRows([]);
            setDone(false);
          }}
        >
          <select value={mode} onChange={(e) => setMode(e.target.value)}>
            <option value="staff">İşçilər</option>
            <option value="viewers">Viewer</option>
          </select>
          <select value={branch} onChange={(e) => setBranch(e.target.value)}>
            <option value="">Filial sütunu boşdursa seçin</option>
            {branches.data?.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
          <input type="file" accept=".xlsx" onChange={(e) => setFile(e.target.files?.[0])} />
          <button className="btn" disabled={!file || done} onClick={() => submit(false)}>
            Yoxla
          </button>
          {rows.length > 0 && !done && (
            <button
              className="btn primary"
              disabled={rows.some((r) => r.error)}
              onClick={() => submit(true)}
            >
              Təsdiq et və dəvət göndər
            </button>
          )}
        </fieldset>
        {rows.map((r) => (
          <p key={r.line}>
            {r.line} ·{' '}
            {r.error || [r.fullName, r.email, r.role, r.branch].filter(Boolean).join(' · ')}
          </p>
        ))}
      </Card>
    </>
  );
}
