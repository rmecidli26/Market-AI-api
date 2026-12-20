/** Chooses the price with the highest expected profit for one batch. Money in qapik. */
export interface PriceCandidate {
  discountPct: number;
  price: number;
  expectedUnits: number;
  expectedUnsold: number;
  revenue: number;
  profit: number;
  wasteLoss: number;
}

export function evaluatePrices(o: {
  price: number;
  cost: number;
  stock: number;
  demandUnits: number;
  elasticity: number;
  salvage?: number;
  minPct: number;
  maxPct: number;
  step?: number;
}): { baseline: PriceCandidate; candidates: PriceCandidate[]; best: PriceCandidate } {
  const salvage = o.salvage ?? 0;
  const step = o.step ?? 5;
  if (!Number.isFinite(step) || step < 0.01 || !Number.isFinite(o.maxPct) || o.maxPct > 100)
    throw new RangeError('Invalid discount range');
  const evalAt = (pct: number): PriceCandidate => {
    const price = Math.max(0, Math.round(o.price * (100 - pct) / 100));
    const demand = o.demandUnits * Math.pow(Math.max(0.01, price / o.price), o.elasticity);
    const sold = Math.min(o.stock, demand);
    const unsold = o.stock - sold;
    return {
      discountPct: pct,
      price,
      expectedUnits: Math.round(sold * 10) / 10,
      expectedUnsold: Math.round(unsold * 10) / 10,
      revenue: Math.round(sold * price),
      profit: Math.round(sold * (price - o.cost) - unsold * (o.cost - salvage)),
      wasteLoss: Math.round(unsold * (o.cost - salvage)),
    };
  };
  const baseline = evalAt(0);
  const candidates: PriceCandidate[] = [];
  for (let pct = Math.max(step, Math.ceil(o.minPct / step) * step); pct <= o.maxPct; pct += step) {
    const candidate = evalAt(pct);
    if (o.cost > 0 && candidate.price >= o.cost && candidate.price < o.price) candidates.push(candidate);
  }
  const best = [baseline, ...candidates].reduce((a, b) => (b.profit > a.profit ? b : a));
  return { baseline, candidates, best };
}

/** History-free, low-confidence clearance suggestion, not a profit forecast.
 * Only urgent stock qualifies, with positive cost and no price below cost. */
export function provisionalPrice(o: { price: number; cost: number; stock: number; days: number; maxPct: number; targetPct: number; minPct?: number }) {
  if (o.days <= 0 || o.days > 5 || o.stock <= 0 || o.cost <= 0 || o.price <= o.cost || o.targetPct <= 0) return null;
  const maxPct = Math.min(o.maxPct, o.targetPct, o.days <= 2 ? 15 : 10);
  const result = evaluatePrices({ ...o, demandUnits: 0, elasticity: -2, minPct: o.minPct ?? 5, maxPct });
  const best = result.candidates.at(-1);
  return best ? { ...result, best } : null;
}
