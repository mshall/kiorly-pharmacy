import { Global, Module } from "@nestjs/common";
import { KERNEL } from "./ports";
import { PHARMACY_CATALOG, PharmacyEntitlements, PharmacyMarketPacks, PrismaCreditWallet, PrismaSettlement } from "./kernel/pharmacy-kernel";
import { RequiresEntitlementGuard } from "./requires-entitlement.guard";

/** @kiorly/commerce-kernel 0.1.0 (ADR-027): the catalogue, entitlements, wallet and settlement are the kernel's; market packs stay in the product. */
@Global()
@Module({
  providers: [
    { provide: KERNEL.plans, useValue: PHARMACY_CATALOG },
    { provide: KERNEL.entitlements, useClass: PharmacyEntitlements },
    { provide: KERNEL.wallet, useClass: PrismaCreditWallet },
    { provide: KERNEL.settlement, useClass: PrismaSettlement },
    { provide: KERNEL.marketPacks, useClass: PharmacyMarketPacks },
    RequiresEntitlementGuard,
  ],
  exports: [KERNEL.plans, KERNEL.entitlements, KERNEL.wallet, KERNEL.settlement, KERNEL.marketPacks, RequiresEntitlementGuard],
})
export class KernelAdapterModule {}
