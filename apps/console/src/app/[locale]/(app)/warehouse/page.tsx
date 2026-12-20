'use client';
import { useState } from 'react';
import { useData, useSession } from '@/components/session';
import { Card, Empty, ErrorBox, Loading, PageHead } from '@/components/ui';

export default function Warehouse() {
  const { t, href } = useSession();
  const [query, setQuery] = useState('');
  const { data, loading, error, reload } = useData<any[]>('/inventory/warehouse');
  const shown = data?.filter((r) =>
    [r.branch, r.sku, r.full_name]
      .join(' ')
      .toLocaleLowerCase('az')
      .includes(query.trim().toLocaleLowerCase('az')),
  );
  return (
    <>
      <PageHead title={t('nav.warehouse')}>
        <a className="btn" href={href('/inventory')}>
          {t('p.batches')}
        </a>
        <a className="btn" href={href('/expired')}>
          {t('nav.expired')}
        </a>
      </PageHead>
      <Card>
        <input
          placeholder="Filial, SKU, məhsul"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {loading && <Loading />}
        {error && <ErrorBox error={error} onRetry={reload} />}
        {shown?.length === 0 && <Empty />}
        {!!shown?.length && (
          <div style={{ overflowX: 'auto' }}>
            <table>
              <thead>
                <tr>
                  <th>Filial</th>
                  <th>SKU</th>
                  <th>Məhsul</th>
                  <th>Cəmi</th>
                  <th>Satışa yararlı</th>
                  <th>Vaxtı keçmiş</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r, i) => (
                  <tr key={i}>
                    <td>{r.branch}</td>
                    <td>{r.sku}</td>
                    <td>{r.full_name}</td>
                    <td>{r.total}</td>
                    <td>{r.available}</td>
                    <td>{r.expired}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}
