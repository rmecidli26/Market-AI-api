/** Keep the existing algorithm and legacy audit data, but use plain wording in rendered explanations. */
export function engineText(value: unknown): string {
  return String(value ?? '')
    .replace(/fuzzy[ -]logic/gi, 'discount model')
    .replace(/fuzzy[ -]rules/gi, 'Discount rules')
    .replace(/fuzzy/gi, 'discount model');
}
