import { expect, it } from 'vitest';
import { engineText } from '../src/lib/engine-text';

it('removes legacy algorithm terminology from displayed explanations without altering source data', () => {
  const historical = 'Fuzzy rules suggest a discount';
  expect(engineText(historical)).toBe('Discount rules suggest a discount');
  expect(engineText('FUZZY-Logic v1')).toBe('discount model v1');
  expect(historical).toBe('Fuzzy rules suggest a discount');
  expect(engineText(undefined)).toBe('');
});
