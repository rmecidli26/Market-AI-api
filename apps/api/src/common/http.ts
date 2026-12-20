import { BadRequestException } from '@nestjs/common';
import type { z } from 'zod';

/** Validates a request body or query with zod; responds 400 with every problem listed. */
export function parse<S extends z.ZodTypeAny>(schema: S, input: unknown): z.infer<S> {
  const r = schema.safeParse(input);
  if (!r.success) {
    throw new BadRequestException({
      message: 'Validation failed',
      issues: r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  return r.data;
}

/** AZN string ("12.50" or "12,50") or number to integer qapik. */
export function toQapik(v: string | number): number {
  const n = typeof v === 'number' ? v : Number(String(v).trim().replace(/\s/g, '').replace(',', '.'));
  if (!Number.isFinite(n) || n < 0) throw new BadRequestException(`Invalid amount: ${v}`);
  const [whole, fraction=''] = n.toString().split('.');
  if (n.toString().includes('e')) {
    if (n < 0.005) return 0;
    throw new BadRequestException('Amount too large');
  }
  const digits = fraction.padEnd(3,'0');
  const qapik = Number(whole)*100 + Number(digits.slice(0,2)) + Number(digits[2]>='5');
  if (!Number.isSafeInteger(qapik)) throw new BadRequestException('Amount too large');
  return qapik;
}

export const todayBaku = (): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Baku' }).format(new Date());

export function daysBetween(fromIso: string, toIso: string): number {
  return Math.round((Date.parse(toIso) - Date.parse(fromIso)) / 86_400_000);
}
