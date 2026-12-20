import { holidayOn } from '../ai/holidays';
export const addDays = (date: string, n: number) =>
  new Date(Date.parse(date + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
export function campaignPolicy(
  today: string,
  criticalCategories: number,
  criticalProducts: number,
  highProducts: number,
  event?: { name: string; date: string; theme: string | null },
) {
  const holiday = holidayOn(today);
  const month = Number(today.slice(5, 7));
  const day = Number(today.slice(8));
  const season =
    month >= 3 && month <= 5
      ? 'Yaz'
      : month <= 8 && month >= 6
        ? 'Yay'
        : month >= 9 && month <= 11
          ? 'Payız'
          : 'Qış';
  const seasonStart = [3, 6, 9, 12].includes(month) && day <= 7;
  const stockTrigger = criticalCategories >= 16 || criticalProducts >= 32;
  const occasion = event?.name || holiday?.name || (seasonStart ? season : null);
  // The next recommendation is paced by urgency and occasions, never by unit counts.
  const suggestionIntervalDays = stockTrigger
    ? 5
    : highProducts >= 16 || holiday
      ? 7
      : event
        ? 10
        : 14;
  const eligible = (stockTrigger || !!occasion) && criticalProducts + highProducts > 0;
  const theme =
    event?.theme ||
    (holiday?.name.includes('Yeni il')
      ? 'newyear'
      : holiday?.name.includes('Novruz')
        ? 'novruz'
        : holiday?.name.includes('Qadın')
          ? 'women'
          : holiday?.name.includes('bayramı')
            ? 'eid'
            : seasonStart
              ? 'nature'
              : 'classic');
  const reason = [
    stockTrigger
      ? `${criticalCategories} kritik kateqoriya, ${criticalProducts} kritik məhsul`
      : '',
    occasion ? `${occasion} üçün hazırlıq` : '',
    highProducts ? `${highProducts} yüksək riskli məhsul` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return {
    eligible,
    reason,
    theme,
    name: occasion ? `${occasion} kampaniyası` : 'Məhsullar üçün vaxtında endirim',
    startsAt: today,
    endsAt: addDays(today, 7),
    suggestionIntervalDays,
    criticalCategories,
    criticalProducts,
    highProducts,
  };
}
