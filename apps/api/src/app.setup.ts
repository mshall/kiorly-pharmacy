import { INestApplication, ValidationPipe } from "@nestjs/common";
import { RejectNulBytesPipe } from "./common/reject-nul-bytes.pipe";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import { applyHttpHardening, swaggerEnabled } from "./common/http-hardening";
import { AllExceptionsFilter } from "./common/db-error.filter";
import "./common/decimal-json";
import { apiPrefix } from "./config/runtime-env";
import { apiStats } from "./modules/observability/api-stats";
import { createRequire } from "node:module";

/** Application prefix: API_PREFIX (default api/v1). Machine API outside the prefix (same convention as Kiorly's marketplace API). */
/** JSON body bound for the two prescription-intake routes that carry a scan (the global default stays 100 kB). */
export const SCAN_JSON_LIMIT = "1mb";

export const PREFIX_EXCLUDES = ["marketplace/v1/(.*)", "vertical/v1/(.*)"];

/** Shared by main.ts and e2e tests so they boot identically. Create the app with `{ rawBody: true }` (webhook/HMAC verification needs raw bytes). */
export function configureApp(app: INestApplication): void {
  applyHttpHardening(app); // security headers, no X-Powered-By, trust-proxy hops
  app.setGlobalPrefix(apiPrefix(), { exclude: PREFIX_EXCLUDES });
  // E50: process-local request statistics (count, 5xx, latency per route class, in memory, one hour); nothing identifying is kept
  app.use((req: { method: string; originalUrl?: string; url: string }, res: { statusCode: number; on: (e: string, f: () => void) => void }, next: () => void) => {
    const t0 = process.hrtime.bigint();
    res.on("finish", () => apiStats.record(req.method, req.originalUrl ?? req.url, res.statusCode, Number(process.hrtime.bigint() - t0) / 1e6));
    next();
  });
  // supplier-file uploads (CSV or XLSX) arrive as raw bytes; the JSON parser keeps its default bound
  (app as unknown as { useBodyParser?: (t: string, o: object) => void }).useBodyParser?.("raw", { type: "application/octet-stream", limit: "20mb" });
  // Prescription intake carries the scan (a photo or PDF data URL) in the JSON body. The default 100 kB JSON bound refused any real photo with 413
  // after the whole prescription had been typed; only these two routes get 1 MB (the web app shrinks photos to fit). Every other route keeps the default.
  {
    const expressJson = (createRequire(require.resolve("@nestjs/platform-express")) ("express") as { json: (o: object) => (req: unknown, res: unknown, next: () => void) => void }).json;
    const scanJson = expressJson({ limit: SCAN_JSON_LIMIT, verify: (req: { rawBody?: Buffer }, _res: unknown, buf: Buffer) => { req.rawBody = buf; } });
    const scanRoute = new RegExp(`^/${apiPrefix().replace(/[.]/g, "\\.")}/prescriptions/(manual|paper)/?$`);
    app.use((req: { method: string; path: string }, res: unknown, next: () => void) => (req.method === "POST" && scanRoute.test(req.path) ? scanJson(req, res, next) : next()));
  }
  // Kiorly Pay callbacks (WS5) are verified over the exact raw bytes, whatever Content-Type the sender sets (the platform's merged
  // "application/json, application/json" is not recognised by the JSON parser, which then left no raw body): read them raw, the service parses.
  {
    const expressRaw = (createRequire(require.resolve("@nestjs/platform-express"))("express") as { raw: (o: object) => (req: unknown, res: unknown, next: () => void) => void }).raw;
    const rawAny = expressRaw({ type: () => true, limit: "100kb" });
    const cbRoute = new RegExp(`^/${apiPrefix().replace(/[.]/g, "\\.")}/integration/v1/kiorly-pay/events/?$`);
    app.use((req: { method: string; path: string; body?: unknown; rawBody?: Buffer }, res: unknown, next: () => void) => {
      if (req.method !== "POST" || !cbRoute.test(req.path)) return next();
      rawAny(req, res, () => { if (Buffer.isBuffer(req.body)) req.rawBody = req.body; next(); });
    });
  }
  app.useGlobalPipes(new RejectNulBytesPipe(), new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  app.useGlobalFilters(new AllExceptionsFilter());
  if (swaggerEnabled()) { // off in production unless SWAGGER_ENABLED=true
    const doc = buildOpenApi(app);
    SwaggerModule.setup("docs", app, doc, { jsonDocumentUrl: "docs-json" });
  }
}

export function buildOpenApi(app: INestApplication) {
  return SwaggerModule.createDocument(
    app,
    new DocumentBuilder().setTitle("Kiorly Pharmacy API").setDescription("Kiorly Pharmacy (KX-06): catalogue, inventory/lots/FEFO, Rx + dispensing with pharmacist sign-off, POS, suppliers, Kiorly marketplace orders.").setVersion("1.0.0").addBearerAuth().build(),
  );
}
