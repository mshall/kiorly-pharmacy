import type { FlagSnapshot } from "../src/feature-flags/flag-snapshot";
import type { TestApp } from "./helpers";

/** Flag snapshot that turns the given keys OFF globally (vertical world-class tests). */
export const flagsOff = (t: TestApp, ...keys: string[]) => t.flags.setSnapshot({ product: "kiorly-pharmacy", version: Date.now(), generatedAt: new Date().toISOString(), flags: keys.map((key) => ({ key, class: "Module", scopes: ["global", "market", "org"], dependsOn: [], launchLocked: false, gateSatisfied: false, values: { global: "OFF" } })) as never } as FlagSnapshot);

const GS = "\u001d";
/** A GS1 DataMatrix element string as a 2D scanner sends it (GTIN 06223000000014 has a valid check digit). */
export const dm = (serial: string, o: { gtin?: string; lot?: string; exp?: string } = {}) => `]d201${o.gtin ?? "06223000000014"}17${o.exp ?? "301231"}10${o.lot ?? "LOTA"}${GS}21${serial}`;

/** A launch-locked flag ON with its gate satisfied (e.g. pharmacy.vertical_events for the event tests). */
export const lockedFlagOn = (t: TestApp, key: string) => t.flags.setSnapshot({ product: "kiorly-pharmacy", version: Date.now(), generatedAt: new Date().toISOString(), flags: [{ key, class: "Launch-locked", launchLocked: true, gateSatisfied: true, scopes: {}, values: { global: "ON" } }] } as never);
