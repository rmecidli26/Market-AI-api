'use client';
import { use, type ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { ViewerHome } from '@/components/viewer-home';
import { Shell } from '@/components/shell';
import { SessionProvider } from '@/components/session';
import { isLocale } from '@/lib/i18n';

export default function AppLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = use(params);
  const path = usePathname();
  return (
    <SessionProvider locale={isLocale(locale) ? locale : 'az'}>
      {(me) => {
        if (me.mustChangePassword && typeof window !== 'undefined') {
          window.location.href = `/${locale}/login`;
          return null;
        }
        return (
          <Shell>
            {me.role === 'viewer' && !path.endsWith('/settings') ? <ViewerHome key={path} path={path} /> : children}
          </Shell>
        );
      }}
    </SessionProvider>
  );
}
