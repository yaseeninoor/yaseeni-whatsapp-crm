# Yaseeni WhatsApp CRM

A mobile-first WhatsApp CRM starter built for Cloudflare Workers + D1.

## Current stage

This repository starts with a secure foundation:
- Cloudflare Worker webhook for Meta WhatsApp Cloud API
- Meta webhook GET verification
- Signature verification for incoming POST webhooks (HMAC-SHA256)
- D1 schema for contacts, conversations, messages, agents, tags and assignments
- Lightweight CRM dashboard shell
- No credentials committed to Git

## Architecture

- Frontend: static HTML/CSS/JS (Cloudflare Pages or Worker assets)
- API/webhook: Cloudflare Workers
- Database: Cloudflare D1
- WhatsApp: official Meta WhatsApp Cloud API
- AI: Gemini integration will be added after webhook and message flow are verified

> WhatsApp Business App coexistence is a Meta onboarding capability, not something code can guarantee. Confirm eligibility in Meta Business Suite before connecting your existing number.

## Setup

1. Create a D1 database and apply `worker/schema.sql`.
2. Copy `worker/wrangler.toml.example` to `worker/wrangler.toml`, then fill in your D1 database ID.
3. Set Worker secrets:
   - `META_VERIFY_TOKEN`
   - `META_APP_SECRET`
   - `WHATSAPP_ACCESS_TOKEN`
   - `WHATSAPP_PHONE_NUMBER_ID`
   - `CRM_API_TOKEN`
4. Deploy the Worker with Wrangler.
5. In Meta Developer Dashboard, configure the webhook URL as `https://YOUR-WORKER.workers.dev/webhook`, verify token, and subscribe to `messages`.

Never paste access tokens or app secrets into GitHub files or chat.

## Local development

Install Wrangler, then:

```bash
cd worker
npm install
npx wrangler d1 execute yaseeni-whatsapp-crm --local --file=./schema.sql
npx wrangler dev
```

## Roadmap

- [x] Initial CRM dashboard shell
- [x] Meta webhook verification and signature validation
- [x] D1 data model
- [ ] Authenticated team login and roles
- [ ] Live inbox and message sending
- [ ] Meta template broadcasts with consent safeguards
- [ ] Gemini AI assistant with human handoff
- [ ] Tamil / English / Arabic interface
- [ ] Coexistence onboarding validation

## License

This project is independently configured for Yaseeni WhatsApp CRM. Review third-party licenses before copying upstream WACRM source.


## FMStore sample commerce workflow

The FMS sample storefront is available at `/fms-store.html` and uses the existing Worker `yaseenis-whatsapp-ai` and existing D1 binding `DB`. It does not create a second Worker or replace the existing CRM database.

### Sample features
- Separate Masala & Spices and Garments catalogues (demo products/prices only).
- Customer checkout form and automatic unique order reference (`FMS-YYYYMMDD-XXXXXX`).
- Razorpay order creation and Checkout integration in INR.
- Server-side checkout signature validation plus a Razorpay payment-status API check.
- Razorpay webhook endpoint: `POST /api/fms/razorpay/webhook`.
- PDF invoice endpoint: `GET /api/fms/orders/{orderId}/invoice`.
- On verified payment, sends a WhatsApp payment confirmation and attempts to deliver the generated PDF invoice as a WhatsApp document.
- Admin order list API: `GET /api/fms/orders`.

### Required Cloudflare Worker secrets
Set these under the existing Worker settings (never commit them):
- `RAZORPAY_KEY_ID`
- `RAZORPAY_KEY_SECRET`
- `RAZORPAY_WEBHOOK_SECRET`
- Existing WhatsApp credentials: `META_ACCESS_TOKEN`, `META_PHONE_NUMBER_ID`, `META_GRAPH_VERSION` (or the existing `WHATSAPP_ACCESS_TOKEN` and `WHATSAPP_PHONE_NUMBER_ID` aliases).

In Razorpay Dashboard, configure the webhook URL as `https://wa.yaseenis.com/api/fms/razorpay/webhook` (or the actual existing Worker public URL) and subscribe to `payment.captured` and `order.paid`. Use the same webhook secret in the Worker secret `RAZORPAY_WEBHOOK_SECRET`.

### GitHub Actions deployment
The workflow `.github/workflows/deploy-fms-commerce.yml` deploys the existing `worker/wrangler.toml` configuration on pushes to `main`. Add GitHub Actions repository secrets:
- `CLOUDFLARE_API_TOKEN` (Workers Scripts: Edit permission for the correct account)
- `CLOUDFLARE_ACCOUNT_ID`

### Important before live orders
The seeded catalogue is illustrative only. Confirm actual prices, pack sizes, garment sizes/colours, stock, shipping charges, tax/GST registration details, return policy and invoice fields before accepting live orders. The current sample invoice is a basic PDF receipt and does not calculate GST or shipping. Add the final legally required invoice details before production use. Payment and WhatsApp delivery require valid secrets and successful external account configuration. Never share secret values in chat or commit them to GitHub.
