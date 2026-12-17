import i18n from "@/lib/i18n";

/** Wording of the Twinlit overview on the dashboard, merged at runtime under `dashtw` (like the top bar strings, so the pinned locale files stay as they are). French and Spanish follow the usual review. */
const EN = {
  "note": "Figures from this pharmacy's own records, as of the last refresh.",
  "label": "Pharmacy overview",
  "salesPerDay": "Sales per day",
  "vsPrevious": "vs the previous {{n}} days",
  "previousDays": "Previous {{n}} days",
  "today": "Today",
  "yesterday": "Yesterday",
  "attention": "Needs attention",
  "open": "open",
  "attentionLine": "Expired in stock {{a}} · Blocked lots {{b}} · Sync conflicts {{c}}",
  "waiting": "Waiting",
  "items": "items",
  "sentence": "Waiting on you",
  "andLow": " lots expire within 30 days, and ",
  "tail": " products are at or below their reorder level.",
  "widget": "Widget",
  "range": "Range",
  "chart": "chart",
  "gauge": "Not shown",
};
const AR = {
  "note": "أرقام من سجلات هذه الصيدلية نفسها حتى آخر تحديث.",
  "label": "نظرة عامة على الصيدلية",
  "salesPerDay": "المبيعات يوميًا",
  "vsPrevious": "مقارنة بالأيام الـ{{n}} السابقة",
  "previousDays": "الأيام الـ{{n}} السابقة",
  "today": "اليوم",
  "yesterday": "أمس",
  "attention": "يحتاج انتباهك",
  "open": "مفتوح",
  "attentionLine": "منتهي الصلاحية بالمخزون {{a}} · دفعات محجوبة {{b}} · تعارضات المزامنة {{c}}",
  "waiting": "بالانتظار",
  "items": "عناصر",
  "sentence": "بانتظارك",
  "andLow": " دفعة تنتهي صلاحيتها خلال 30 يومًا، و",
  "tail": " صنفًا عند حد إعادة الطلب أو دونه.",
  "widget": "عنصر",
  "range": "المدى",
  "chart": "رسم",
  "gauge": "غير معروض",
};
i18n.addResourceBundle("en", "translation", { dashtw: EN }, true, false);
i18n.addResourceBundle("ar", "translation", { dashtw: AR }, true, false);
export const twinlitStrings = { EN, AR };
