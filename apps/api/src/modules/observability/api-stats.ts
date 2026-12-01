import { requestStats } from "@kiorex/engines";

/** The process-wide instance (state only); the statistics, percentiles and SLO maths are @kiorex/engines requestStats (ADR-085, ADR-100). */
export const apiStats = new requestStats.ApiStats();
