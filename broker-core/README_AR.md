# EXCORA Independent Broker Core (v1.0.0)

نواة بروكر مستقل متكاملة قابلة للنشر على خادمك (VPS / Railway / Render / Docker) لربط واجهة **EXCORA Analytics**.

## المكونات المبنية
- **`src/server.js`**: خادم REST API + بوابة WebSocket لحظية (`/ws`) + بث أسعار حيّة من Binance لتشغيل المحرك.
- **`src/engine.js`**: محرك التنفيذ والهامش والمخاطر:
  - أوامر **Market / Limit / Stop**
  - وضع هامش **Isolated / Cross** ورافعة مالية **1x–100x**
  - حساب **السبريد (Bid/Ask)** والعمولات (**bps**) وسعر التصفية (**Liq Price**)
  - تفعيل تلقائي لأوامر **SL / TP / Liquidation**
  - دفتر أستاذ مالي مزدوج (**Double-Entry Ledger**)
- **`src/auth.js`**: تشفير كلمات المرور بخوارزمية **scrypt** + مصادقة **JWT** وصلاحيات `user` / `admin`.
- **`public/admin.html`**: لوحة إدارة ومخاطر عربية على `/admin/admin.html` لعرض تعرض المنصة (**Exposure**)، الموافقة على الإيداع/السحب، وضبط السبريد والعمولات والرافعة لكل أصل.
- **`sql/schema.sql`**: مخطط **PostgreSQL** الكامل للانتقال إلى الإنتاج.

## التشغيل السريع (محلياً أو عبر VPS)
```bash
cp .env.example .env
# عدّل JWT_SECRET و ADMIN_PASSWORD داخل .env
npm install
npm start
```
افتح لوحة الإدارة:
`http://localhost:4000/admin/admin.html`

## التشغيل عبر Docker + PostgreSQL
```bash
cp .env.example .env
docker compose up -d --build
```

## ملاحظة مهمة قبل قبول أموال حقيقية
هذا الكود يوفّر **البنية التقنية الكاملة للبروكر المستقل**، أما قبول إيداعات حقيقية من العملاء فيتطلب استكمال الجوانب القانونية والمالية خارج الكود: **الترخيص التنظيمي**، **مزوّد السيولة (FIX API / LP)**، **التحقق من الهوية (KYC/AML)**، و**بوابات الدفع والحسابات البنكية المفصولة**.
