import { addStrings } from "../../lib/i18n";
import { TOPBAR_ES, TOPBAR_FR } from "./topbar-strings.fr-es";

/** Top bar wording (organisation chip with plan, "Find a medicine"), merged at runtime under `topbar`. */
const EN = {
  "more": "More",
  "plan": "Plan", "planHint": "Your organisation's current Kiorly plan", "org": "Organisation",
  "findMedicine": "Find a medicine", "dialogTitle": "Find a medicine", "hint": "Type at least 2 letters of the brand name, the active ingredient or scan the barcode number.",
  "placeholder": "Brand, active ingredient or barcode", "searching": "Searching", "none": "No medicine matches this search.", "failed": "The search could not run. Try again.",
  "ingredient": "Active ingredient", "strength": "Strength", "form": "Form", "pack": "Pack", "price": "Price", "stock": "In stock here", "rx": "Prescription only", "otc": "Over the counter",
  "controlled": "Controlled", "cold": "Cold chain", "openCatalogue": "Open in the catalogue", "close": "Close", "shortcut": "Shortcut: Ctrl or Cmd + K",
};
const AR = {
  "more": "المزيد",
  "plan": "الخطة", "planHint": "خطة كيورلي الحالية لمؤسستك", "org": "المؤسسة",
  "findMedicine": "ابحث عن دواء", "dialogTitle": "ابحث عن دواء", "hint": "اكتب حرفين على الأقل من الاسم التجاري أو المادة الفعالة أو رقم الباركود.",
  "placeholder": "الاسم التجاري أو المادة الفعالة أو الباركود", "searching": "جارٍ البحث", "none": "لا يوجد دواء مطابق لهذا البحث.", "failed": "تعذر تنفيذ البحث. حاول مرة أخرى.",
  "ingredient": "المادة الفعالة", "strength": "التركيز", "form": "الشكل", "pack": "العبوة", "price": "السعر", "stock": "المتوفر هنا", "rx": "بوصفة طبية فقط", "otc": "بدون وصفة",
  "controlled": "خاضع للرقابة", "cold": "سلسلة تبريد", "openCatalogue": "افتح في الكتالوج", "close": "إغلاق", "shortcut": "اختصار: Ctrl أو Cmd + K",
};
addStrings("topbar", { en: EN, ar: AR, fr: TOPBAR_FR, es: TOPBAR_ES }, false);
export const topbarStrings = { EN, AR };
