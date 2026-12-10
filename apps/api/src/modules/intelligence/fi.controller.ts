import { Body, Controller, Get, Put, Inject, Param, Post, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { IsIn, IsInt, IsObject, IsOptional, Min, Max } from "class-validator";
import { fiCommandCenter, type fiActionCenter } from "@kiorex/engines";
import { CurrentUser, Perm } from "../../auth/decorators";
import type { AuthUser } from "../../auth/auth-user";
import { Gated } from "../../feature-flags/requires-flag.guard";
import { DomainError } from "../../common/errors";
import { resolveBranchId } from "../../common/branch-scope";
import { addDays, marketDay } from "../../common/dates";
import { orgMoney } from "../../common/org-money";
import { PrismaService } from "../../prisma/prisma.service";
import { MetricsService } from "./metrics.service";
import { ActionsService } from "./actions.service";
import { PharmacyFiAdapter } from "./fi.adapter";
import { briefingPeriod, briefingPreview, monthsBefore, projectMonths, simulateFromRecords, unitsOf } from "./fi.planning";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const COMMANDS = ["investigate", "analyze", "recommend", "approve", "assign", "start", "complete", "measure", "verify", "dismiss", "reopen", "compensate"] as const;
class ScenarioDto { @IsOptional() @IsInt() @Min(1) @Max(12) periods?: number; @IsObject() change!: Record<string, unknown>; @IsOptional() @IsObject() assumptions?: Record<string, unknown>; @IsOptional() @IsInt() variationBps?: number }
class CommandDto { @IsObject() command!: Record<string, unknown>; @IsInt() @Min(1) expectedVersion!: number }
class CommandType { @IsIn(COMMANDS) type!: (typeof COMMANDS)[number] }

/** The shared Financial Intelligence contract (command center and Business Action Center), flag pharmacy.analytics. */
@ApiTags("intelligence") @ApiBearerAuth()
@Gated("pharmacy.analytics")
@Controller("fi")
export class FiController {
  constructor(@Inject(ActionsService) private readonly actions: ActionsService, @Inject(PharmacyFiAdapter) private readonly adapter: PharmacyFiAdapter, @Inject(MetricsService) private readonly metrics: MetricsService, @Inject(PrismaService) private readonly prisma: PrismaService) {}

  @Get("command-center") @Perm("finance.read") @ApiOperation({ summary: "Shared command center: metrics, changes, findings, actions and verified value" })
  async center(@CurrentUser() u: AuthUser, @Query("from") from?: string, @Query("to") to?: string, @Query("branchId") branchId?: string, @Query("locale") locale?: string, @Query("currency") currency?: string) {
    const money = await orgMoney(this.prisma, u.orgId);
    // there is no exchange rate source, so amounts are only ever reported in the currency they were recorded in
    if (currency && currency !== money.currency) throw new DomainError("CURRENCY_UNSUPPORTED", `Amounts are recorded in ${money.currency} and are not converted`, 422);
    const end = to ?? marketDay(new Date(), money.timeZone);
    const start = from ?? addDays(new Date(`${end}T00:00:00.000Z`), -29).toISOString().slice(0, 10);
    if (!DATE.test(start) || !DATE.test(end) || !(Date.parse(start) <= Date.parse(end)) || Date.parse(end) - Date.parse(start) > 366 * 86_400_000) throw new DomainError("PERIOD_INVALID", "from and to are dates (YYYY-MM-DD) at most a year apart", 422);
    const branchRef = u.branchId || branchId ? await resolveBranchId(this.prisma, u, branchId) : undefined;
    const viewer = await this.actions.actor(u);
    const scope = { orgRef: u.orgId, ...(branchRef ? { branchRef } : {}), currency: money.currency, from: start, to: end };
    return fiCommandCenter.buildCommandCenter({ product: "pharmacy", facts: (s) => this.adapter.facts(s), detectorInput: (s) => this.adapter.detectorInput(s), actions: (s) => this.actions.forScope(s) }, viewer, scope, locale === "ar" ? "ar" : "en", await this.actions.thresholds(u.orgId));
  }

  @Get("settings") @Perm("finance.read") settings(@CurrentUser() u: AuthUser) { return this.actions.settings(u); }
  @Put("settings") @Perm("settings.write") @ApiOperation({ summary: "Detector thresholds and the accounting cut-over month; both reversible" })
  saveSettings(@CurrentUser() u: AuthUser, @Body() body: { thresholds?: unknown; cutover?: unknown }) { return this.actions.saveSettings(u, body); }
  @Get("briefing") @Perm("finance.read") @ApiOperation({ summary: "The daily or weekly briefing as it would read; nothing is sent" })
  async briefing(@CurrentUser() u: AuthUser, @Query("cadence") cadence?: string, @Query("branchId") branchId?: string, @Query("locale") locale?: string) {
    const kind = cadence === "weekly" ? "weekly" : "daily";
    const { from, to } = briefingPeriod(kind, marketDay(new Date(), (await orgMoney(this.prisma, u.orgId)).timeZone));
    return briefingPreview(await this.center(u, from, to, branchId, locale), kind);
  }

  @Post("simulate") @Perm("finance.read") @ApiOperation({ summary: "What-if estimate over the period's records; changes nothing" })
  async simulate(@CurrentUser() u: AuthUser, @Body() d: ScenarioDto, @Query("from") from?: string, @Query("to") to?: string, @Query("branchId") branchId?: string) {
    const { scope } = await this.center(u, from, to, branchId);
    const records = await this.adapter.facts(scope);
    try {
      const result = simulateFromRecords(records, scope, d);
      if (d.periods === undefined) return result;
      const history = [];
      for (const m of monthsBefore(scope.to)) history.push({ month: m.month, units: unitsOf(await this.adapter.facts({ ...scope, from: m.from, to: m.to }), scope.currency) });
      return { ...result, projection: projectMonths(history, result, d.change, d.periods as number) };
    } catch (e) {
      if (e instanceof RangeError) throw new DomainError("SCENARIO_INVALID", e.message, 422);
      throw e;
    }
  }

  @Get("actions") @Perm("finance.read")
  async list(@CurrentUser() u: AuthUser, @Query("branchId") branchId?: string) { return this.actions.list(u, await resolveBranchId(this.prisma, u, branchId)); }

  @Post("actions/refresh") @Perm("finance.read") @ApiOperation({ summary: "Detect again; each finding is recorded once" })
  async refresh(@CurrentUser() u: AuthUser, @Query("branchId") branchId?: string) { return this.actions.refresh(u, await resolveBranchId(this.prisma, u, branchId)); }

  @Get("actions/:id/computed-outcome") @Perm("finance.read") @ApiOperation({ summary: "The result worked out from claim and stock records, ready to record as the measurement" })
  outcome(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.actions.computedOutcome(u, id); }
  @Get("actions/:id/events") @Perm("finance.read")
  events(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.actions.events(u, id); }

  @Post("actions/:id/commands") @Perm("finance.read") @ApiOperation({ summary: "One state-machine command; the permission needed depends on the command" })
  command(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() d: CommandDto) {
    return this.actions.command(u, id, commandOf(d.command), d.expectedVersion);
  }
}

const text = (v: unknown, max = 500) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const list = (v: unknown) => (Array.isArray(v) ? v.slice(0, 20).map((x) => text(x)).filter(Boolean) : []);
const refs = (v: unknown) => (Array.isArray(v) ? v.slice(0, 20).map((x) => ({ sourceType: text((x as Record<string, unknown>)?.sourceType, 60), sourceId: text((x as Record<string, unknown>)?.sourceId, 60) })).filter((x) => x.sourceType && x.sourceId) : []);

/** Builds the typed command field by field: nothing the caller sends beyond these reaches the stored item. */
export function commandOf(raw: Record<string, unknown>): fiActionCenter.Command {
  const type = (raw as unknown as CommandType).type;
  switch (type) {
    case "investigate": return { type, note: text(raw.note) || undefined };
    case "analyze": return { type, facts: list(raw.facts), causes: list(raw.causes) };
    case "recommend": return { type, recommendation: text(raw.recommendation) };
    case "assign": {
      const due = text(raw.dueAt, 30);
      if (due && Number.isNaN(Date.parse(due))) throw new DomainError("VALIDATION_FAILED", "dueAt is a date", 400);
      return { type, assigneeId: text(raw.assigneeId, 60), dueAt: due ? new Date(due).toISOString() : undefined };
    }
    case "complete": return { type, evidence: refs(raw.evidence) };
    case "measure": {
      const m = (raw.measurement ?? {}) as Record<string, unknown>;
      return { type, measurement: { method: text(m.method), direction: m.direction === "DECREASE" ? "DECREASE" : "INCREASE", baselineMinor: Number(m.baselineMinor), observedMinor: Number(m.observedMinor), currency: text(m.currency, 3), sources: refs(m.sources) } };
    }
    case "dismiss": case "reopen": return { type, reason: text(raw.reason) };
    case "compensate": return { type, reason: text(raw.reason), compensation: text(raw.compensation) };
    case "approve": case "start": case "verify": return { type };
    default: throw new DomainError("VALIDATION_FAILED", "Unknown command", 400);
  }
}
