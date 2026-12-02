import { Body, Controller, Get, Inject, Param, Put } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { IsIn, IsObject, IsOptional, IsString } from "class-validator";
import { CurrentUser, Perm } from "../../auth/decorators";
import type { AuthUser } from "../../auth/auth-user";
import { DomainError } from "../../common/errors";
import { PrismaService } from "../../prisma/prisma.service";
import { HOST_FAMILIES, ProviderHostService } from "./provider-host.service";

class SettingsDto {
  @IsIn(["simulated", "sandbox", "live"]) mode!: "simulated" | "sandbox" | "live";
  @IsOptional() @IsString() adapter?: string;
  /** values that look like secrets must be references such as env:NAME, never the secret itself */
  @IsOptional() @IsObject() settings?: Record<string, string>;
}

/** Per-organisation choice of provider mode and adapter for the families served by the shared host. The family stays OFF until its PROVIDERS_<FAMILY>_ENABLED switch is on as well. */
@ApiTags("providers")
@ApiBearerAuth()
@Controller("providers/host")
export class ProviderHostController {
  constructor(@Inject(ProviderHostService) private readonly host: ProviderHostService, @Inject(PrismaService) private readonly prisma: PrismaService) {}
  @Get("settings") @Perm("providers.manage") settings(@CurrentUser() u: AuthUser) { return this.host.settings(u.orgId); }
  @Put("settings/:family") @Perm("providers.manage")
  async save(@CurrentUser() u: AuthUser, @Param("family") family: string, @Body() d: SettingsDto) {
    if (!(HOST_FAMILIES as readonly string[]).includes(family)) throw new DomainError("UNKNOWN_FAMILY", `Family must be one of ${HOST_FAMILIES.join(", ")}`, 400);
    try { await this.host.save(u.orgId, family, d, u.userId); } catch (e) { throw new DomainError("INVALID_PROVIDER_SETTINGS", (e as Error).message.slice(0, 200), 400); }
    await this.prisma.auditLog.create({ data: { orgId: u.orgId, actorId: u.userId, action: "providers.host_settings", entityType: "ProviderSettings", entityId: family, meta: { family, mode: d.mode, adapter: d.adapter ?? "" } } });
    return { family, mode: d.mode, adapter: d.adapter ?? "" };
  }
}
