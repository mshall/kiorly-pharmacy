# Local capture report: Kiorly Pharmacy

Method: the Pharmacy API and Vite web app ran locally against a private throwaway Docker Postgres seeded with the repo's synthetic demo tenant (all values invented, providers mocked). Playwright (headless Chromium, 1360x900) signed in as the demo cashier and pharmacist. Tool: `tools/guides/capture.mjs` (takes the local demo password from an environment variable; it is not stored). Container and processes removed afterwards.

| Capture | Task | Role | Locale | Result |
|---|---|---|---|---|
| p-pos-en / p-pos-ar | p-pos-sale | cashier | en, ar | CAPTURED |
| p-rx-en / p-rx-ar | p-rx-intake (queue and New prescription button) | pharmacist | en, ar | CAPTURED |
| p-shift-close-en / p-shift-close-ar | p-shift-close (Close shift dialog) | cashier | en, ar | CAPTURED |

Each has a raw `.png` and an `.annotated.png` with numbered callouts; positions and labels are in `captures.json`, read from the real DOM (first visible buttons/links). They mark real controls but are not yet matched one-to-one to guide steps.

Not captured, with reasons:
- Receipt reprint: needs a completed sale and the Sales list; not scripted in this pass (BLOCKED_NOT_SCRIPTED).
- Rx intake form after New prescription: not opened in this pass.
- Card terminal, printer setup, device selection, Tap to Pay, NearPay: no UI exists (gap-register.md).
- fr and es: rollout off locally, guides are MACHINE_DRAFT and uncaptured.
- Native apps: owned by KFB-ACCOUNT-MOBILE.
- Screenshots show invented demo names only; the text scan of guide files passes (guides.node.test.ts).
