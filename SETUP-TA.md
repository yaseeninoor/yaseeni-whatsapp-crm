# Yaseeni WhatsApp CRM — அமைக்கும் வழிமுறை (தமிழ்)

## 1. Cloudflare D1 Database உருவாக்குதல்

1. https://dash.cloudflare.com/ திறக்கவும்.
2. **Workers & Pages → D1 SQL Database → Create** செல்லவும்.
3. Database name: `yaseeni-whatsapp-crm`.
4. உருவாக்கியதும் Database ID-ஐ நகலெடுக்கவும்.
5. GitHub-ல் `worker/wrangler.toml.example` கோப்பைத் திறந்து, `REPLACE_WITH_YOUR_D1_DATABASE_ID` இடத்தில் அந்த ID-ஐ இடவும்.
6. கோப்பை `worker/wrangler.toml` என்ற பெயரில் சேமிக்கவும்.

## 2. D1 அட்டவணைகள் உருவாக்குதல்

1. GitHub-ல் `worker/schema.sql` கோப்பைத் திறந்து முழு SQL-ஐ நகலெடுக்கவும்.
2. Cloudflare Dashboard → D1 → உங்கள் database → **Console** செல்லவும்.
3. SQL-ஐ paste செய்து **Execute** அழுத்தவும்.
4. `agents`, `contacts`, `conversations`, `messages`, `tags`, `contact_tags`, `notes` அட்டவணைகள் உருவானதா உறுதி செய்யவும்.

## 3. Worker Secrets

Cloudflare Worker உருவாக்கிய பிறகு Settings → Variables and Secrets பகுதியில் பின்வருவனவற்றை **Secret** வகையாகச் சேர்க்கவும்:

- `META_VERIFY_TOKEN` — நீங்களே உருவாக்கும் நீளமான random verification string.
- `META_APP_SECRET` — Meta App Secret.
- `WHATSAPP_ACCESS_TOKEN` — Meta வழங்கும் access token.
- `WHATSAPP_PHONE_NUMBER_ID` — WhatsApp Phone Number ID.
- `CRM_API_TOKEN` — CRM API-க்கான நீளமான random token.

இவற்றை GitHub-ல் commit செய்யவோ, பொதுவான HTML/JavaScript-ல் வைக்கவோ கூடாது.

## 4. Webhook அமைத்தல்

Meta Developer Dashboard-ல் WhatsApp product → Configuration பகுதியில்:

- Callback URL: `https://YOUR-WORKER.workers.dev/webhook`
- Verify token: Cloudflare-ல் அமைத்த அதே `META_VERIFY_TOKEN`
- Webhook field: `messages`

Meta verification வெற்றியடைந்த பிறகே உண்மையான செய்திகளைச் சோதிக்கவும்.

## 5. தற்போதைய நிலை

இந்த முதல் கட்டத்தில் dashboard shell, D1 schema, webhook verification, HMAC signature check மற்றும் incoming message சேமிப்பு ஆகியவை தயார். Agent login, role permissions, inbox-ல் reply அனுப்புதல், Gemini AI, broadcast மற்றும் Coexistence onboarding ஆகியவை அடுத்த கட்டங்களில் சேர்க்கப்பட வேண்டும்.

**கவனம்:** WhatsApp Business App-ஐ அதே எண்ணில் தொடர்ந்து பயன்படுத்த முடியுமா என்பது Meta Coexistence eligibility மற்றும் account onboarding-ஐப் பொறுத்தது. தற்போதைய எண்ணை மாற்றவோ நீக்கவோ வேண்டாம்; Meta-வில் eligibility உறுதி செய்த பிறகே இணைக்கவும்.
