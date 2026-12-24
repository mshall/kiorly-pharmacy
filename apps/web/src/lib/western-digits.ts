/**
 * One Arabic numeral default (founder decision 28 Nov 2026): Western digits 0-9 on every surface, in Arabic and in English.
 * The implementation lives in @kiorly/ui-components (`installWesternDigits`); this module only runs it once, so that `import "@/lib/western-digits"` placed first in the
 * app entry keeps installing the wrapper before any other module formats a number or a date.
 */
import { installWesternDigits } from "@kiorly/ui-components/i18n";

installWesternDigits();
