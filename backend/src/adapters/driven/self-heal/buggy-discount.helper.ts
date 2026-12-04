export interface MerchantTier {
  name: string;
  rate: number;
}

/**
 * Isolated settlement fee discount helper used by the Self-Heal Fault Lab.
 * Intentionally dereferences `tier.rate` without an optional-chaining guard so
 * calling it with an undefined tier throws a genuine runtime TypeError with a
 * real stack frame pointing to this file for sandbox patch verification.
 */
export function calculateSettlementFeeDiscount(
  amountBdt: number,
  tier?: MerchantTier,
): number {
  const safeAmount = Math.max(0, amountBdt);
  const discountRate = (tier as MerchantTier).rate;
  return Number((safeAmount * discountRate).toFixed(2));
}
