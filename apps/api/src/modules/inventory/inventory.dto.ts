import { Type } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsInt, IsNumber, IsNumberString, IsOptional, IsString, Min, MinLength, ValidateNested, MaxLength } from "class-validator";
import { ApprovalDto } from "../../auth/approval.service";

export const ADJUST_REASONS = ["DAMAGE", "THEFT", "LOSS", "FOUND", "COUNT_CORRECTION", "SAMPLE", "OTHER"] as const;
export class ReceiptLineDto {
  @IsOptional() @IsString() drugId?: string;
  @IsOptional() @IsString() scan?: string;
  @IsOptional() @IsString() lotNumber?: string;
  @IsOptional() @IsString() expiryDate?: string;
  @IsInt() @Min(1) quantity!: number;
  @IsNumberString() unitCost!: string;
  @IsOptional() @IsNumber() temperatureC?: number;
  @IsOptional() @IsString() uom?: string;
  @IsOptional() @IsString() locationId?: string;
  /** Costing (G01 S06): free units the supplier adds on top of `quantity` (paid), in the same unit as `quantity`. */
  @IsOptional() @IsInt() @Min(0) bonusQty?: number;
  /** Trade discount on the paid units, percent 0 to 100. */
  @IsOptional() @IsNumberString() discountPct?: string;
  /** Total weight of the line in kg; needed when a landed charge is split by weight. */
  @IsOptional() @IsNumberString() weightKg?: string;
  /** CONSIGNED: held for the supplier, not owned until sold (needs a supplier). Default OWNED. */
  @IsOptional() @IsIn(["OWNED", "CONSIGNED"]) ownership?: "OWNED" | "CONSIGNED";
}
export class LandedChargeDto {
  @IsString() @MinLength(2) @MaxLength(60) name!: string;
  @IsNumberString() amount!: string;
  @IsIn(["VALUE", "QUANTITY", "WEIGHT"]) basis!: "VALUE" | "QUANTITY" | "WEIGHT";
}
export class ReceiptDto {
  @IsOptional() @IsString() branchId?: string;
  @IsOptional() @IsString() supplierId?: string;
  @IsOptional() @IsString() purchaseOrderId?: string;
  @IsOptional() @IsString() invoiceNo?: string;
  @IsOptional() @IsNumberString() invoiceTotal?: string;
  @IsOptional() @IsString() @MaxLength(300) splitDeliveryReason?: string;
  @IsOptional() @ValidateNested() @Type(() => ApprovalDto) approval?: ApprovalDto;
  @IsOptional() @IsString() idempotencyKey?: string;
  /** Freight, duty and handling on the delivery, added to the lot costs (not to the supplier invoice). */
  @IsOptional() @IsArray() @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => LandedChargeDto) landedCharges?: LandedChargeDto[];
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => ReceiptLineDto) lines!: ReceiptLineDto[];
}
export class ScanDto { @IsString() @MinLength(6) code!: string; }
export class ReasonDto { @IsString() @MinLength(3) reason!: string; @IsOptional() @ValidateNested() @Type(() => ApprovalDto) witness?: ApprovalDto; }
export class WitnessDto { @IsOptional() @ValidateNested() @Type(() => ApprovalDto) witness?: ApprovalDto; }
export class AdjustDto {
  @IsString() lotId!: string;
  @IsInt() quantity!: number;
  @IsString() @MinLength(3) reason!: string;
  /** Adjustment reason code for reporting: DAMAGE | THEFT | LOSS | FOUND | COUNT_CORRECTION | SAMPLE | OTHER. */
  @IsOptional() @IsIn(ADJUST_REASONS) reasonCode?: string;
  @IsOptional() @ValidateNested() @Type(() => ApprovalDto) approval?: ApprovalDto;
  @IsOptional() @ValidateNested() @Type(() => ApprovalDto) witness?: ApprovalDto;
}
export class ReturnSupplierDto {
  @IsString() lotId!: string;
  @IsInt() @Min(1) quantity!: number;
  @IsString() @MinLength(3) reason!: string;
  @IsOptional() @IsNumberString() creditAmount?: string;
  @IsOptional() @ValidateNested() @Type(() => ApprovalDto) witness?: ApprovalDto;
}
export class TempDto { @IsNumber() temperatureC!: number; }
export class PolicyDto {
  @IsString() drugId!: string;
  @IsInt() @Min(0) minQty!: number;
  @IsInt() @Min(0) maxQty!: number;
  @IsOptional() @IsInt() @Min(0) leadTimeDays?: number;
  @IsOptional() @IsString() supplierId?: string;
}
export class CountStartDto {
  @IsOptional() @IsString() branchId?: string;
  @IsIn(["CYCLE", "FULL"]) type!: "CYCLE" | "FULL";
  @IsOptional() @IsArray() @IsString({ each: true }) drugIds?: string[];
}
export class CountLineDto { @IsString() lotId!: string; @IsInt() @Min(0) qtyCounted!: number; /** Counted value the writer saw (null or absent = uncounted); compare-and-set, KUXF-05b. */ @IsOptional() @IsInt() @Min(0) baseQtyCounted?: number | null; }
export class CountRecordDto { @IsArray() @ValidateNested({ each: true }) @Type(() => CountLineDto) lines!: CountLineDto[]; }
export class TransferLineDto { @IsString() lotId!: string; @IsInt() @Min(1) quantity!: number; }
export class TransferDto {
  @IsString() fromBranchId!: string;
  @IsString() toBranchId!: string;
  @IsArray() @ArrayMinSize(1) @ValidateNested({ each: true }) @Type(() => TransferLineDto) lines!: TransferLineDto[];
}
