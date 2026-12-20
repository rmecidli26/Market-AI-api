import { expect, it } from 'vitest';
import { toQapik } from '../src/common/http';
import { markedPrice } from '../src/pricing/money';
import { evaluatePrices } from '../src/ai/optimizer';
import { staffRow } from '../src/org/staff';

it('uses qapik precision, including a half qapik', () => {
  expect(toQapik('1,005')).toBe(101);
  expect(markedPrice(175, 24)).toBe(217);
  expect(markedPrice(175, 0)).toBe(175);
  expect(markedPrice(101, 50)).toBe(152);
  expect(markedPrice(10000, 1.25)).toBe(10125);
});
it('does not round full price to a multiple of five or generate loss-making discounts', () => {
  for (let price = 170; price <= 280; price++) {
    const result = evaluatePrices({
      price,
      cost: 175,
      stock: 10,
      demandUnits: 1,
      elasticity: -2,
      minPct: 5,
      maxPct: 80,
    });
    expect(result.baseline.price).toBe(price);
    expect(result.candidates.every((x) => x.price >= 175 && x.price < price)).toBe(true);
  }
});
it('resolves Azerbaijani roles and rejects unknown branches', () => {
  const branches = [{ id: '1', name: 'Bakı', code: 'BAK' }];
  const r = { email: 'ayla.ali@example.org', vəzifə: 'Filial müdiri', filial: 'BAK' };
  expect(staffRow(r, branches, false)).toMatchObject({
    role: 'branch_manager',
    branchId: '1',
    fullName: 'Ayla Ali',
  });
  expect(() => staffRow({ ...r, filial: 'other' }, branches, false)).toThrow();
});
