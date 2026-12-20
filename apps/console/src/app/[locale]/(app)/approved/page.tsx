'use client';
import { useData, useSession } from '@/components/session';
import { Card, Empty, ErrorBox, Loading, PageHead, toast } from '@/components/ui';
import { api, errorText } from '@/lib/api';
import { azn } from '@/lib/i18n';

export default function Approved() {
  const { t, can, href } = useSession();
  const { data, loading, error, reload } = useData<any[]>('/ai/proposals?status=approved');
  async function add(id: string) {
    try {
      await api('/ai/journal/' + id + '/add', { body: {} });
      toast('Jurnala əlavə edildi');
      reload();
    } catch (e) {
      toast(errorText(e), true);
    }
  }
  return (
    <>
      <PageHead title={t('nav.approved')} />
      <a className="btn" href={href('/journal')}>
        {t('nav.journal')}
      </a>
      {error && <ErrorBox error={error} onRetry={reload} />}
      {loading && <Loading />}
      {data?.length === 0 && <Empty />}
      {data?.map((row) => (
        <Card key={row.id}>
          <div className="row">
            <b>{row.full_name}</b> {row.branch_name} · {row.lot_number} · {azn(row.proposed_price)}
            {can('discount.approve') && (
              <button className="btn" disabled={!!row.journal_at} onClick={() => add(row.id)}>
                {row.journal_at ? 'Əlavə edilib' : 'Jurnala əlavə et'}
              </button>
            )}
          </div>
        </Card>
      ))}
    </>
  );
}
