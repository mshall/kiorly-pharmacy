import { IsString, MaxLength, MinLength } from "class-validator";

/** P07: the insurer, plan and member of an INSURANCE tender (till and dispensing). */
export class InsuranceTenderDto { @IsString() payerId!: string; @IsString() planId!: string; @IsString() @MinLength(2) @MaxLength(64) memberRef!: string }
