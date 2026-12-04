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
