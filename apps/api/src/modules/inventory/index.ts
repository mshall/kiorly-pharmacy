/** Public surface of the inventory module for other modules (ADR-100 M1). */
export { parseGs1, gs1CheckDigitValid, toGtin14, type Gs1 } from "./gs1";
export {
  allocateFefo,
  fefoOrder,
  isSellable,
  lotBlockReason,
  assertSellable,
  type PickCandidate,
  type PickLine,
  type LotBlockReason,
  type LotLike,
} from "./lot-guard/lot-guard";
