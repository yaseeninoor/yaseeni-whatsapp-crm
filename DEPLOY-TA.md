# Cloudflare Deploy — தமிழ் வழிகாட்டி

## முக்கியம்

இந்த அமைப்பு தனியாக `yaseeni-whatsapp-crm` என்ற புதிய Worker-ஆக deploy செய்யப்பட வேண்டும். தற்போதைய `yaseenis-whatsapp-ai` Worker-ஐ மாற்ற வேண்டாம். அதன் Secrets, Bindings, routes அல்லது domain-ஐ தொட வேண்டாம்.

## 1. D1 Database

Cloudflare D1 Database ID ஏற்கெனவே `worker/wrangler.toml`-ல் இணைக்கப்பட்டுள்ளது:

- Database: `yaseeni-whatsapp-crm`
- Binding: `DB`

## 2. Schema உருவாக்குதல்

1. Cloudflare Dashboard → Workers & Pages → D1 SQL Database செல்லவும்.
2. `yaseeni-whatsapp-crm` database திறக்கவும்.
3. Console திறக்கவும்.
4. GitHub-ல் `worker/schema.sql` கோப்பின் முழு SQL-ஐ நகலெடுத்து Console-ல் Execute செய்யவும்.

## 3. புதிய Worker deploy

Cloudflare Dashboard → Workers & Pages → Create → Worker → Connect to Git.

GitHub repository:
`yaseeninoor/yaseeni-whatsapp-crm`

Build / deployment settings:
- Root directory: `worker`
- Build command: `npm install`
- Deploy command: `npx wrangler deploy`
- Configuration file: `wrangler.toml`

Deploy செய்த பின் புதிய Worker பெயர் `yaseeni-whatsapp-crm` ஆக இருக்க வேண்டும்.

## 4. Worker secrets

புதிய CRM Worker-ன் Settings → Variables and Secrets பகுதியில் பின்வரும் Secrets-ஐ அமைக்கவும்:

- `CRM_API_TOKEN`: வலுவான, தனித்துவமான random token.
- `META_VERIFY_TOKEN`: தனித்துவமான webhook verification string.
- `META_APP_SECRET`: Meta App Secret.
- `WHATSAPP_ACCESS_TOKEN`: Meta WhatsApp Cloud API access token.
- `WHATSAPP_PHONE_NUMBER_ID`: Meta Phone Number ID.

இவை அனைத்தையும் Secret வகையாகச் சேர்க்கவும். GitHub-ல் எழுத வேண்டாம். தற்போதைய AI Worker-ன் secrets-ஐ இங்கே copy செய்ய வேண்டுமா என்பது தற்போதைய webhook/code review முடிந்த பிறகு தீர்மானிக்கப்படும்; முதலில் தற்போதைய WhatsApp webhook எங்கு செல்கிறது என்பதை உறுதிப்படுத்த வேண்டும்.

## 5. ஆரம்ப சோதனை

Deploy முடிந்ததும்:
- `https://YOUR-NEW-WORKER.workers.dev/health` திறக்கவும்.
- JSON பதிலில் `ok: true` வர வேண்டும்.
- Dashboard URL-ஐ திறந்து CRM starter page தோன்றுகிறதா பார்க்கவும்.

## 6. WhatsApp இணைப்பு — இன்னும் செய்ய வேண்டாம்

தற்போதைய Meta webhook callback URL-ஐ இப்போது மாற்ற வேண்டாம். முதலில் புதிய Worker-ன் health check, D1 schema மற்றும் பாதுகாப்பு சோதனைகளை முடிக்கவும். பின்னர் தற்போதைய WhatsApp AI webhook-ஐ பாதிக்காத வகையில் ஒரே webhook-ல் CRM event forwarding / shared processing வடிவமைப்பைத் தீர்மானிப்போம்.

WhatsApp Business App மற்றும் Cloud API இரண்டும் ஒரே எண்ணில் இயங்குவது Meta Coexistence eligibility மற்றும் onboarding-ஐப் பொறுத்தது.
