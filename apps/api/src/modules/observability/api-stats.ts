import { requestStats } from "@kiorly/engines";

/** The process-wide instance (state only); the statistics, percentiles and SLO maths are @kiorly/engines requestStats (ADR-085, ADR-100). */
export const apiStats = new requestStats.ApiStats();
