# نبراس — نسخة Cloudflare Workers + NanoRouter

هذه النسخة تحافظ على واجهة الموقع الحالية، وتنقل تشغيل Next.js إلى Cloudflare Workers، وتوجّه طلبات المحادثة من الخادم إلى NanoRouter فقط. لا يوضع مفتاح NanoRouter في ملفات المتصفح.

## الإعدادات

- مزوّد الذكاء الاصطناعي: NanoRouter OpenAI-compatible API
- عنوان API: `https://api.nrouter.ai/v1`
- النموذج الافتراضي: `nrouter/auto`
- اسم السر في Cloudflare: `NROUTER_API_KEY`

## النشر على Cloudflare

المشروع يستخدم OpenNext adapter لتشغيل Next.js على Workers.

1. ثبّت الاعتماديات: `npm install`
2. افحص الأنواع: `npm run typecheck`
3. أنشئ معاينة محلية: `npm run preview`
4. انشر: `npm run deploy`
5. بعد إنشاء Worker، أضف السر من لوحة Cloudflare ضمن **Workers & Pages → nibras-chat → Settings → Variables and Secrets**. اختر **Secret**، واكتب الاسم `NROUTER_API_KEY`، ثم ضع قيمة المفتاح الجديد داخل Cloudflare مباشرةً.
6. أعد نشر Worker بعد إضافة السر إذا طلبت لوحة Cloudflare ذلك.

لا تضع المفتاح في `NEXT_PUBLIC_*` أو في ملفات المشروع أو في محادثة ChatGPT.

## فحص الإعداد

افتح `/api/health`. النتيجة تعرض فقط حالة وجود المفتاح واسم النموذج، ولا تعرض قيمة المفتاح:

```json
{ "ok": true, "aiConfigured": false, "model": "nrouter/auto" }
```

ستصبح `aiConfigured` بقيمة `true` بعد إضافة السر الصحيح.

## متغيرات اختيارية

| المتغير | الافتراضي | الوصف |
|---|---|---|
| `NROUTER_MODEL` | `nrouter/auto` | النموذج المطلوب من NanoRouter |
| `NROUTER_MAX_OUTPUT_TOKENS` | `3072` | الحد الأقصى لطول الرد |
| `NROUTER_TEMPERATURE` | `0.6` | درجة تنويع الرد |
| `CHAT_MAX_CONTEXT_CHARS` | `10000` | حجم سجل المحادثة المرسل للنموذج |
| `RATE_LIMIT_MAX_REQUESTS` | `20` | عدد الطلبات لكل نافذة زمنية |
| `RATE_LIMIT_WINDOW_SECONDS` | `60` | مدة نافذة تحديد الطلبات بالثواني |

## ملاحظات أمنية

- جميع طلبات الذكاء الاصطناعي تمر عبر `/api/chat` على الخادم.
- المفتاح يُقرأ من متغير البيئة `NROUTER_API_KEY` فقط.
- عنوان مزوّد الذكاء الاصطناعي ثابت داخل الخادم، وليس قابلاً للتغيير من المتصفح.
- لا تسجّل الشيفرة قيمة المفتاح ولا تعيدها في استجابة API.
