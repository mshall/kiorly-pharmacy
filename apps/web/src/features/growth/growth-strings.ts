import { addStrings } from "../../lib/i18n";
import { GROWTH_ES, GROWTH_FR } from "./growth-strings.fr-es";
import { GROWTH_AR, GROWTH_EN } from "./growth-strings-data";

/** Growth strings live beside the feature and are merged into the app bundle at runtime, so the shared locale files stay untouched (same pattern as the Quick setup strings). */
addStrings("growth", { en: GROWTH_EN, ar: GROWTH_AR, fr: GROWTH_FR, es: GROWTH_ES });
