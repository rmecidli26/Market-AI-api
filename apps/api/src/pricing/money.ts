// Integer qapik, rates in basis points. Round once, half up.
export function markedPrice(cost: number, pct: number) {
  const rate = Math.round(pct * 100);
  if (!Number.isSafeInteger(cost) || cost < 0 || !Number.isFinite(rate) || pct < 0 || pct > 300)
    throw new RangeError('Invalid price or markup');
  return Number((BigInt(cost) * BigInt(10000 + rate) + 5000n) / 10000n);
}
