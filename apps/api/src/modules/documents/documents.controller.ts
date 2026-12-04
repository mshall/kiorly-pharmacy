import { Controller, Get, Inject, Param, Query, Res } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import { CurrentUser, Perm, Public } from "../../auth/decorators";
import type { AuthUser } from "../../auth/auth-user";
import { DocumentsService } from "./documents.service";

const send = (res: Response, f: { pdf: Buffer; name: string }) => { res.setHeader("Content-Type", "application/pdf"); res.setHeader("Content-Disposition", `inline; filename="${f.name}"`); res.setHeader("Cache-Control", "no-store"); res.send(f.pdf); };

/** S17 server PDFs (infrastructure, no flag). */
@ApiTags("documents") @ApiBearerAuth()
@Controller("documents")
export class DocumentsController {
  constructor(@Inject(DocumentsService) private readonly svc: DocumentsService) {}
  @Get("sales/:id/invoice.pdf") @Perm("pos.sell") @ApiOperation({ summary: "Sale invoice as a real PDF (Arabic shaped), with a verification QR" })
  async invoice(@CurrentUser() u: AuthUser, @Param("id") id: string, @Res() res: Response, @Query("lang") lang?: string) { send(res, await this.svc.saleInvoice(u, id, lang === "en" ? "en" : "ar")); }
  @Get("dispensings/:id/medication-sheet.pdf") @Perm("dispense.create") @ApiOperation({ summary: "The patient's medication sheet after sign-off" })
  async sheet(@CurrentUser() u: AuthUser, @Param("id") id: string, @Res() res: Response, @Query("lang") lang?: string) { send(res, await this.svc.medicationSheet(u, id, lang === "en" ? "en" : "ar")); }
}

/** Public verification of a document's QR code (genuine or not; no content). */
@ApiTags("documents")
@Controller("verify")
export class DocumentVerifyController {
  constructor(@Inject(DocumentsService) private readonly svc: DocumentsService) {}
  @Public() @Get(":code") verify(@Param("code") code: string) { return this.svc.verify(code); }
}
