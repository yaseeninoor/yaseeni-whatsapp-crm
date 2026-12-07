import { handleFmsCommerce, createFmsWhatsAppCheckout, sendFmsInvoiceToWhatsAppByReference } from "./fms-commerce.js";
const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers } });
const enc = new TextEncoder();
const b64u = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll("=","").replaceAll("+","-").replaceAll("/","_");
const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g,"+").replace(/_/g,"/")+"=".repeat((4-s.length%4)%4)), c=>c.charCodeAt(0));
const hex = (buffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, "0")).join("");
const id = (prefix) => prefix + "_" + crypto.randomUUID();

async function verifySignature(request, rawBody, appSecret) {
  const signature = request.headers.get("x-hub-signature-256") || "";
  if (!signature.startsWith("sha256=")) return { ok: false, reason: "signature_header_missing_or_invalid" };
  const secret = typeof appSecret === "string" ? appSecret.trim() : "";
  if (!secret) return { ok: false, reason: "meta_app_secret_missing" };
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const digest = await crypto.subtle.sign("HMAC", key, enc.encode(rawBody));
  const expected = "sha256=" + hex(digest);
  if (signature.length !== expected.length) return { ok: false, reason: "signature_length_mismatch" };
  let mismatch = 0;
  for (let i = 0; i < signature.length; i++) mismatch |= signature.charCodeAt(i) ^ expected.charCodeAt(i);
  return mismatch === 0 ? { ok: true, reason: "verified" } : { ok: false, reason: "signature_mismatch" };
}
async function ensureAuth(env) {
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS admins (
    id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,
    password_salt TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'admin',
    is_active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL
  )`).run();
}
async function ensureCrmFeatures(env) {
  await env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS conversation_meta (conversation_id TEXT PRIMARY KEY, assigned_to TEXT, tags_json TEXT NOT NULL DEFAULT '[]', updated_at TEXT NOT NULL DEFAULT (datetime('now')) )"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS conversation_notes (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, admin_username TEXT NOT NULL, note TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')) )"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS quick_replies (id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')) )"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS followup_reminders (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, admin_username TEXT NOT NULL, note TEXT NOT NULL, due_at TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL DEFAULT (datetime('now')), completed_at TEXT)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS crm_notifications (id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL, sender_name TEXT, sender_phone TEXT, conversation_id TEXT, business TEXT NOT NULL DEFAULT 'WhatsApp', created_at TEXT NOT NULL DEFAULT (datetime('now')), read_at TEXT)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS fms_whatsapp_sessions (conversation_id TEXT PRIMARY KEY, state_json TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT (datetime('now')))"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS push_subscriptions (id TEXT PRIMARY KEY, admin_username TEXT NOT NULL, endpoint TEXT NOT NULL UNIQUE, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))"),
  ]);
}

async function passwordHash(password, salt) {
  const material = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name:"PBKDF2", salt, iterations:100000, hash:"SHA-256" }, material, 256);
  return b64u(bits);
}
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
function sessionCookie(token) {
  return `crm_session=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=2592000`;
}
async function signSession(payload, secret) {
  const body = b64u(enc.encode(JSON.stringify(payload)));
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), {name:"HMAC",hash:"SHA-256"}, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(body));
  return body + "." + b64u(sig);
}
async function issueSession(username, role, secret) {
  return signSession({sub:username,role,exp:Date.now()+SESSION_TTL_MS},secret);
}
async function readSession(request, env) {
  if (!env.CRM_SESSION_SECRET) return null;
  const cookie = request.headers.get("cookie") || "";
  const token = cookie.split(";").map(x=>x.trim()).find(x=>x.startsWith("crm_session="))?.slice(12);
  if (!token) return null;
  const [body, signature] = token.split(".");
  if (!body || !signature) return null;
  const key = await crypto.subtle.importKey("raw", enc.encode(env.CRM_SESSION_SECRET), {name:"HMAC",hash:"SHA-256"}, false, ["verify"]);
  let ok=false; try { ok=await crypto.subtle.verify("HMAC",key,unb64u(signature),enc.encode(body)); } catch {}
  if (!ok) return null;
  try { const p=JSON.parse(new TextDecoder().decode(unb64u(body))); return p.exp>Date.now()?p:null; } catch { return null; }
}
const AWNIYYA_WEBSITE_KNOWLEDGE = "AWNIYYA TRAVELS — INFORMATION TRANSCRIBED FROM https://awniyyatravels.com (checked 5 December 2026). Treat published rates as indicative website listings, not a confirmed live quote. Always confirm exact fare, vehicle availability, route, tolls, parking, permits, hill charges, waiting charges and driver charges with the Awniyya team before confirming a booking.\n\nCONTACT\nPhone / WhatsApp: +91 93614 72342.\nEmail: awniyyatravels@gmail.com.\nBased in Trichy (Tiruchirappalli), serving Tamil Nadu and beyond; website highlights Tamil Nadu and Kerala.\n\nSERVICES\nOne-way drop taxi; round trips; airport pickup/drop; local pickup/drop; temple packages; tourist sightseeing; family and corporate travel; honeymoon trips; outstation cabs; tailored travel packages.\n\nOUTSTATION / DISTANCE TARIFF LISTINGS (website labels; confirm exact rate unit and final quote)\nErtiga: one-way listing ₹16; round-trip listing ₹17; driver allowance ₹500; stated passenger capacity 6.\nSedan Cars: one-way listing ₹12; round-trip listing ₹13; driver allowance ₹400; stated passenger capacity 4.\nInnova Crysta: one-way listing ₹22; round-trip listing ₹22; driver allowance ₹600; stated passenger capacity 7.\nUrbania: one-way listing ₹40; round-trip listing ₹35; driver allowance ₹600; stated passenger capacity 10.\nWebsite does not clearly label the unit beside these headline tariff figures in the extracted listing; do not claim a per-kilometre unit unless team confirms.\n\nLOCAL RENTAL PACKAGES\nSedan (Swift Dzire / Etios): ₹3,200 per day; 10 hours; 100 km included; 4 seats; extra distance ₹12/km.\nInnova Crysta (Toyota Innova): ₹5,000 per day; 10 hours; 100 km included; 7 seats; extra distance ₹16/km.\nTempo Traveller (Force Traveller 12-seat): ₹5,500 per day; 10 hours; 100 km included; 12 seats; extra distance ₹25/km.\nUrbania (Force Urbania 17-seat): ₹10,000 per day; 10 hours; 100 km included; 17 seats; extra distance ₹25/km.\nThese are website-listed packages; confirm availability and applicable extras.\n\nFEATURED TOUR PACKAGES — pickup point shown as Trichy\nTrichy, Tamil Nadu: 1 day, from ₹2,700.\nThanjavur, Tamil Nadu: 1 day, from ₹3,650.\nKanyakumari, Tamil Nadu: 2 days / 1 night, from ₹11,000.\nCourtallam, Tamil Nadu: 2 days / 1 night, from ₹9,400.\nThiruvannamalai, Tamil Nadu: 1 day, from ₹5,600.\nMunnar, Kerala: 3 days / 2 nights, from ₹14,300.\nAlappuzha, Kerala: 3 days / 2 nights, from ₹14,300.\nMadurai, Tamil Nadu: 1 day, from ₹4,300.\nThekkady, Kerala: 2 days / 1 night, from ₹11,000.\nThiruchendur, Tamil Nadu: 2 days / 1 night, from ₹9,200.\nNavagraha Temples, Tamil Nadu: 2 days / 1 night, from ₹9,000.\nKodaikanal, Tamil Nadu: 2 days / 1 night, from ₹9,800.\nOoty (Udhagamandalam), Tamil Nadu: 2 days / 1 night, from ₹10,200.\nRameswaram, Tamil Nadu: 2 days / 1 night, from ₹8,700.\nNagore Dargah Shariff, Tamil Nadu: 1 day, from ₹4,300.\nPichavaram, Tamil Nadu: 1 day, from ₹4,950.\nTour prices are “from” prices and must be reconfirmed. Website notes toll charges, parking, other-state permits, hill charges, waiting charges and driver charges may be extra.\n\nBOOKING FORM FIELDS SHOWN ON WEBSITE\nTrip type (One Way / Round Trip); pickup/from; destination/drop; date; customer name; email; mobile number; car type; number of days. The CRM should additionally ask passenger count. A booking enquiry is NOT a confirmed reservation until Awniyya staff confirms availability and final fare.\n\nCUSTOMER SUPPORT RULES\nCollect booking details one at a time: trip type, pickup location, destination, travel date, vehicle preference, passenger count, number of days (if multi-day), customer name, and email (optional). Use the WhatsApp sender phone as contact number unless customer supplies a different one. Save each completed enquiry for staff follow-up. Never tell a customer a cab is booked or confirmed before staff confirmation. Respond in Tamil, English, or the customer's language. If a detail is unknown, say the team will confirm."
async function ensureAiTables(env) {
  await env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS ai_agent_settings (id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL DEFAULT 0, system_prompt TEXT NOT NULL DEFAULT '', updated_by TEXT, updated_at TEXT NOT NULL DEFAULT (datetime('now')))"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS ai_knowledge (id TEXT PRIMARY KEY, title TEXT NOT NULL, content TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS fms_ai_agent_settings (id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL DEFAULT 0, system_prompt TEXT NOT NULL DEFAULT '', updated_by TEXT, updated_at TEXT NOT NULL DEFAULT (datetime('now')))"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS fms_ai_knowledge (id TEXT PRIMARY KEY, title TEXT NOT NULL, content TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS fms_whatsapp_enquiries (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, customer_phone TEXT NOT NULL, category TEXT NOT NULL, message TEXT, status TEXT NOT NULL DEFAULT 'new', created_at TEXT NOT NULL DEFAULT (datetime('now')))"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS fms_whatsapp_sessions (conversation_id TEXT PRIMARY KEY, state_json TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT (datetime('now')))"),
    env.DB.prepare("INSERT OR IGNORE INTO fms_ai_agent_settings(id,enabled,system_prompt) VALUES(1,COALESCE((SELECT enabled FROM ai_agent_settings WHERE id=1),0),'You are FM STORE by Anu Noor WhatsApp assistant. Help customers with Masala & Spices and Garments only. Use only FMStore training information and the FMStore catalogue. Never mention Awniyya Travels. Never invent prices, stock, delivery dates or payment status. Reply in Tamil or the customer language.')")
  ]);
}

function bytesToB64(bytes){return b64u(bytes)}
function concatBytes(...arrays){const n=arrays.reduce((s,a)=>s+a.length,0),out=new Uint8Array(n);let p=0;for(const a of arrays){out.set(a,p);p+=a.length}return out}
async function hkdf(secret,salt,info,length){const key=await crypto.subtle.importKey("raw",secret,"HKDF",false,["deriveBits"]);return new Uint8Array(await crypto.subtle.deriveBits({name:"HKDF",hash:"SHA-256",salt,info},key,length*8))}
async function sendWebPush(env,sub,payload){
 const pub=String(env.VAPID_PUBLIC_KEY||"").trim(),priv=String(env.VAPID_PRIVATE_KEY||"").trim(),subject=String(env.VAPID_SUBJECT||"mailto:admin@yaseenis.com");
 if(!pub||!priv)throw new Error("VAPID keys not configured");
 const endpoint=new URL(sub.endpoint),audience=endpoint.origin,now=Math.floor(Date.now()/1000);
 const header=b64u(enc.encode(JSON.stringify({typ:"JWT",alg:"ES256"}))),claims=b64u(enc.encode(JSON.stringify({aud:audience,exp:now+3600,sub:subject}))),unsigned=header+"."+claims;
 const signingKey=await crypto.subtle.importKey("pkcs8",unb64u(priv),{name:"ECDSA",namedCurve:"P-256"},false,["sign"]);
 const signature=new Uint8Array(await crypto.subtle.sign({name:"ECDSA",hash:"SHA-256"},signingKey,enc.encode(unsigned)));
 const token=unsigned+"."+b64u(signature);
 const clientPub=unb64u(sub.p256dh),auth=unb64u(sub.auth);
 const clientKey=await crypto.subtle.importKey("raw",clientPub,{name:"ECDH",namedCurve:"P-256"},false,[]);
 const serverKeys=await crypto.subtle.generateKey({name:"ECDH",namedCurve:"P-256"},true,["deriveBits"]);
 const serverPub=new Uint8Array(await crypto.subtle.exportKey("raw",serverKeys.publicKey));
 const shared=new Uint8Array(await crypto.subtle.deriveBits({name:"ECDH",public:clientKey},serverKeys.privateKey,256));
 const authPrk=await hkdf(shared,auth,concatBytes(enc.encode("WebPush: info\\0"),clientPub,serverPub),32);
 const salt=crypto.getRandomValues(new Uint8Array(16));
 const cek=await hkdf(authPrk,salt,enc.encode("Content-Encoding: aes128gcm\\0"),16);
 const nonce=await hkdf(authPrk,salt,enc.encode("Content-Encoding: nonce\\0"),12);
 const plain=concatBytes(enc.encode(JSON.stringify(payload)),new Uint8Array([2]));
 const aes=await crypto.subtle.importKey("raw",cek,{name:"AES-GCM"},false,["encrypt"]);
 const cipher=new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv:nonce},aes,plain));
 const rs=new Uint8Array([0,0,16,0]);
 const body=concatBytes(salt,rs,new Uint8Array([serverPub.length]),serverPub,cipher);
 const response=await fetch(sub.endpoint,{method:"POST",headers:{"TTL":"60","Content-Encoding":"aes128gcm","Content-Type":"application/octet-stream","Authorization":"vapid t="+token+", k="+pub},body});
 if(!response.ok&&response.status!==201&&response.status!==202)throw new Error("Push endpoint returned "+response.status);
}
async function notifyInbound(env,conversationId,value){
 await ensureCrmFeatures(env);
 const message=String(value.text?.body||value.button?.text||value.interactive?.list_reply?.title||value.interactive?.button_reply?.title||"New WhatsApp message").slice(0,500);
 const sender=await env.DB.prepare("SELECT p.name,p.phone,p.wa_id FROM conversations c JOIN contacts p ON p.id=c.contact_id WHERE c.id=?").bind(conversationId).first();
 const name=String(sender?.name||sender?.phone||sender?.wa_id||"WhatsApp customer");
 const phone=String(sender?.phone||sender?.wa_id||"");
 const business="Shared WhatsApp inbox";
 const nid=id("ntf");
 await env.DB.prepare("INSERT INTO crm_notifications(id,title,body,sender_name,sender_phone,conversation_id,business) VALUES(?,?,?,?,?,?,?)")
  .bind(nid,"New WhatsApp message",message,name,phone,conversationId,business).run();
 const subscriptions=await env.DB.prepare("SELECT id,endpoint,p256dh,auth FROM push_subscriptions").all();
 for(const sub of subscriptions.results||[]){
  try{await sendWebPush(env,sub,{title:"New WhatsApp message",body:name+" · "+message,tag:nid,url:"/?conversation="+encodeURIComponent(conversationId),conversationId,sender:name,phone})}
  catch(error){console.error("Web push failed",String(error?.message||error));if(String(error?.message||"").includes("404")||String(error?.message||"").includes("410"))await env.DB.prepare("DELETE FROM push_subscriptions WHERE id=?").bind(sub.id).run()}
 }
 if(env.RESEND_API_KEY&&env.NOTIFY_EMAIL){
  try{
   const html="<h2>New WhatsApp message</h2><p><b>Customer:</b> "+escapeHtml(name)+"</p><p><b>Number:</b> "+escapeHtml(phone)+"</p><p><b>Business:</b> "+escapeHtml(business)+"</p><p><b>Message:</b><br>"+escapeHtml(message).replaceAll("\\n","<br>")+"</p><p><a href='https://wa.yaseenis.com/?conversation="+encodeURIComponent(conversationId)+"'>Open CRM conversation</a></p>";
   const r=await fetch("https://api.resend.com/emails",{method:"POST",headers:{"Authorization":"Bearer "+env.RESEND_API_KEY,"Content-Type":"application/json"},body:JSON.stringify({from:env.NOTIFY_FROM||"Yaseeni CRM <notifications@yaseenis.com>",to:[env.NOTIFY_EMAIL],subject:"WhatsApp: "+name+" sent a message",html})});
   if(!r.ok)console.error("CRM notification email failed",await r.text());
  }catch(error){console.error("CRM notification email error",String(error?.message||error))}
 }
}
function escapeHtml(v){return String(v||"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]))}
async function sendWhatsAppLanguageMenu(env,to,conversationId){
 await sendFmsList(env,to,conversationId,"வணக்கம்! Welcome to FM STORE by Anu Noor.\nPlease choose your language / உங்கள் மொழியைத் தேர்வு செய்யுங்கள்.",[
  {id:"fms_lang_ta",title:"தமிழ் (Tamil)",description:"தமிழில் தொடரவும்"},
  {id:"fms_lang_en",title:"English",description:"Continue in English"}
],"Choose language");
}
async function sendWhatsAppMenu(env, to, conversationId, language="ta") {
  if(!env.META_ACCESS_TOKEN||!env.META_PHONE_NUMBER_ID||!env.META_GRAPH_VERSION)throw new Error("WhatsApp API credentials are not configured");
  const english=language==="en";
  const graphUrl="https://graph.facebook.com/"+encodeURIComponent(env.META_GRAPH_VERSION)+"/"+encodeURIComponent(env.META_PHONE_NUMBER_ID)+"/messages";
  const interactive={
    type:"list",
    header:{type:"text",text:"FM STORE by Anu Noor"},
    body:{text:english?"Welcome to FM STORE by Anu Noor! 😊 View product photos, pack sizes and prices here: https://wa.yaseenis.com/fms-store.html\n\nChoose a category below to continue.":"வணக்கம்! FM STORE by Anu Noor-க்கு வரவேற்கிறோம்! 😊 பொருட்களின் படங்கள், அளவுகள் மற்றும் விலைகளை இங்கே பார்க்கவும்: https://wa.yaseenis.com/fms-store.html\n\nதொடர கீழே ஒரு பிரிவைத் தேர்வு செய்யுங்கள்."},
    footer:{text:"Masala • Spices • Garments"},
    action:{button:english?"Open Menu":"மெனுவைத் திறக்கவும்",sections:[
      {title:english?"Shop Categories":"கடைப் பிரிவுகள்",rows:[
        {id:"fms_menu_masala",title:english?"Masala & Spices":"மசாலா & வாசனைப் பொருட்கள்",description:english?"Browse spices and masala":"மசாலா மற்றும் வாசனைப் பொருட்கள்"},
        {id:"fms_menu_garments",title:english?"Garments":"ஆடைகள்",description:english?"Browse clothing":"ஆடை வகைகளைப் பார்க்க"}
      ]},
      {title:english?"Orders & Support":"ஆர்டர்கள் & உதவி",rows:[
        {id:"fms_menu_orders",title:english?"My Orders":"எனது ஆர்டர்கள்",description:english?"Order and payment status":"ஆர்டர் மற்றும் கட்டண நிலை"},
        {id:"fms_menu_support",title:english?"Customer Support":"வாடிக்கையாளர் உதவி",description:english?"Contact FMStore team":"FMStore குழுவைத் தொடர்புகொள்ள"}
      ]}
    ]}
  };
  const response=await fetch(graphUrl,{method:"POST",headers:{"authorization":"Bearer "+env.META_ACCESS_TOKEN,"content-type":"application/json"},body:JSON.stringify({messaging_product:"whatsapp",recipient_type:"individual",to,type:"interactive",interactive})});
  const result=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(result.error?.message||"WhatsApp interactive menu was rejected");
  if(conversationId){
    const textBody="FMStore: Main menu sent (interactive list)";
    await env.DB.prepare("INSERT INTO messages(id,conversation_id,wa_message_id,direction,message_type,body,status,raw_json) VALUES(?,?,?,'outbound','interactive',?,'sent',?)")
      .bind(id("msg"),conversationId,result.messages?.[0]?.id||null,textBody,JSON.stringify(result)).run();
    await env.DB.prepare("UPDATE conversations SET last_message_at=datetime('now'),updated_at=datetime('now'),status='open' WHERE id=?").bind(conversationId).run();
  }
  console.log("FMStore interactive menu sent",JSON.stringify({conversationId,to}));
  return result;
}
async function sendWhatsAppText(env, to, body, conversationId, sender="AIR") {
  if(!env.META_ACCESS_TOKEN||!env.META_PHONE_NUMBER_ID||!env.META_GRAPH_VERSION)throw new Error("WhatsApp API credentials are not configured");
  const safeSender=String(sender||"AIR").trim().slice(0,40)||"AIR";
  const label=safeSender==="AIR"?"🤖 AIR":"👤 "+safeSender;
  const outboundBody=label+":\n"+String(body||"");
  const graphUrl="https://graph.facebook.com/"+encodeURIComponent(env.META_GRAPH_VERSION)+"/"+encodeURIComponent(env.META_PHONE_NUMBER_ID)+"/messages";
  const response=await fetch(graphUrl,{method:"POST",headers:{"authorization":"Bearer "+env.META_ACCESS_TOKEN,"content-type":"application/json"},body:JSON.stringify({messaging_product:"whatsapp",recipient_type:"individual",to,type:"text",text:{preview_url:false,body:outboundBody}})});
  const result=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(result.error?.message||"WhatsApp API rejected the message");
  if(conversationId){
    await env.DB.prepare("INSERT INTO messages(id,conversation_id,wa_message_id,direction,message_type,body,status,raw_json) VALUES(?,?,?,'outbound','text',?,'sent',?)")
      .bind(id("msg"),conversationId,result.messages?.[0]?.id||null,outboundBody,JSON.stringify({...result,crm_sender:safeSender})).run();
    await env.DB.prepare("UPDATE conversations SET last_message_at=datetime('now'),updated_at=datetime('now'),status='open' WHERE id=?").bind(conversationId).run();
  }
  return result;
}
async function sendWhatsAppMedia(env,to,conversationId,file,sender="Team"){
  if(!env.META_ACCESS_TOKEN||!env.META_PHONE_NUMBER_ID||!env.META_GRAPH_VERSION)throw new Error("WhatsApp API credentials are not configured");
  const mime=file.type||"application/octet-stream";
  let type;
  if(["image/jpeg","image/png"].includes(mime))type="image";
  else if(mime==="application/pdf")type="document";
  else if(mime.startsWith("audio/"))type="audio";
  else throw new Error("Only JPG, PNG, PDF and audio files are supported");
  const graph="https://graph.facebook.com/"+encodeURIComponent(env.META_GRAPH_VERSION)+"/"+encodeURIComponent(env.META_PHONE_NUMBER_ID);
  const form=new FormData();form.append("messaging_product","whatsapp");form.append("file",file,file.name||"attachment");
  const uploaded=await fetch(graph+"/media",{method:"POST",headers:{authorization:"Bearer "+env.META_ACCESS_TOKEN},body:form});
  const mediaResult=await uploaded.json().catch(()=>({}));
  if(!uploaded.ok||!mediaResult.id)throw new Error(mediaResult.error?.message||"WhatsApp media upload failed");
  const payload={messaging_product:"whatsapp",recipient_type:"individual",to,type};
  if(type==="image")payload.image={id:mediaResult.id,caption:"📎 "+(file.name||"Image")};
  if(type==="document")payload.document={id:mediaResult.id,filename:file.name||"document.pdf",caption:"📎 "+(file.name||"Document")};
  if(type==="audio")payload.audio={id:mediaResult.id};
  const response=await fetch(graph+"/messages",{method:"POST",headers:{authorization:"Bearer "+env.META_ACCESS_TOKEN,"content-type":"application/json"},body:JSON.stringify(payload)});
  const result=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(result.error?.message||"WhatsApp rejected the media message");
  const safeName=String(file.name||"attachment").slice(0,180);
  const raw={...result,crm_sender:String(sender||"Team").slice(0,40),crm_filename:safeName,media_id:mediaResult.id,mime_type:mime};
  const body=type==="audio"?"Audio message":safeName;
  await env.DB.prepare("INSERT INTO messages(id,conversation_id,wa_message_id,direction,message_type,body,status,raw_json) VALUES(?,?,?,'outbound',?,?, 'sent',?)")
    .bind(id("msg"),conversationId,result.messages?.[0]?.id||null,type,body,JSON.stringify(raw)).run();
  await env.DB.prepare("UPDATE conversations SET last_message_at=datetime('now'),updated_at=datetime('now'),status='open' WHERE id=?").bind(conversationId).run();
  return result;
}
async function handleAwniyyaBooking(env, value, conversationId, body) {
  await ensureAiTables(env);
  const lower=body.toLowerCase();
  const bookingIntent=/(book|booking|reserve|reservation|cab|taxi|drop.?taxi|airport pickup|airport drop|tour package|trip package|வண்டி|கார்|டாக்சி|கேப்|புக்கிங்|பயணம்|சுற்றுலா)/i.test(lower);
  let row=await env.DB.prepare("SELECT state_json FROM awniyya_booking_sessions WHERE conversation_id=?").bind(conversationId).first();
  let state=null;
  try{state=row?.state_json?JSON.parse(row.state_json):null}catch{}
  if(!state&&!bookingIntent)return {handled:false};
  if(!state){
    state={step:"trip_type",data:{}};
    await env.DB.prepare("INSERT OR REPLACE INTO awniyya_booking_sessions(conversation_id,state_json,updated_at) VALUES(?,?,datetime('now'))").bind(conversationId,JSON.stringify(state)).run();
    await sendWhatsAppText(env,value.from,"நிச்சயமாக! Awniyya Travels-ல் Booking Enquiry பதிவு செய்ய உதவுகிறேன். இது One Way அல்லது Round Trip-ஆ?",conversationId,"AIR");
    return {handled:true};
  }
  const data=state.data||{};
  const answer=body.trim();
  const ask={
    trip_type:"இது One Way அல்லது Round Trip-ஆ?",
    pickup:"Pickup எங்கு வேண்டும்? நகரம் / முழு இடத்தைக் கூறுங்கள்.",
    destination:"எங்கு செல்ல வேண்டும்? Destination இடத்தைக் கூறுங்கள்.",
    travel_date:"பயணத் தேதி என்ன? (உதா: 15-12-2026)",
    vehicle_type:"எந்த வாகனம் வேண்டும்? Sedan, Ertiga, Innova Crysta, Tempo Traveller அல்லது Urbania?",
    passengers:"எத்தனை பயணிகள்?",
    days:"எத்தனை நாட்கள் வாகனம் தேவை?",
    customer_name:"Booking யாருடைய பெயரில் பதிவு செய்ய வேண்டும்?"
  };
  if(state.step==="trip_type"){
    if(/one\s?way|single|drop|ஒரு வழி/i.test(answer))data.trip_type="One Way";
    else if(/round|return|இருவழி|திரும்ப/i.test(answer))data.trip_type="Round Trip";
    else {await sendWhatsAppText(env,value.from,"தயவுசெய்து One Way அல்லது Round Trip என்று தெரிவியுங்கள்.",conversationId,"AIR");return {handled:true};}
    state.step="pickup";
  }else if(state.step==="pickup"){data.pickup=answer;state.step="destination";}
  else if(state.step==="destination"){data.destination=answer;state.step="travel_date";}
  else if(state.step==="travel_date"){data.travel_date=answer;state.step="vehicle_type";}
  else if(state.step==="vehicle_type"){
    if(!/(sedan|swift|dzire|ertiga|innova|crysta|tempo|traveller|urbania)/i.test(answer)){
      await sendWhatsAppText(env,value.from,"வாகனத்தைத் தேர்வு செய்யுங்கள்: Sedan / Ertiga / Innova Crysta / Tempo Traveller / Urbania.",conversationId,"AIR");return {handled:true};
    }
    data.vehicle_type=answer;state.step="passengers";
  }else if(state.step==="passengers"){
    const n=Number((answer.match(/\d{1,2}/)||[])[0]);
    if(!Number.isInteger(n)||n<1||n>60){await sendWhatsAppText(env,value.from,"எத்தனை பயணிகள் என்று எண்ணிக்கையாக மட்டும் தெரிவியுங்கள்.",conversationId,"AIR");return {handled:true};}
    data.passengers=n;state.step="days";
  }else if(state.step==="days"){
    const n=Number((answer.match(/\d{1,2}/)||[])[0]);
    if(!Number.isInteger(n)||n<1||n>30){await sendWhatsAppText(env,value.from,"எத்தனை நாட்கள் என்று எண்ணிக்கையாகத் தெரிவியுங்கள். ஒருநாள் என்றால் 1 என்று அனுப்புங்கள்.",conversationId,"AIR");return {handled:true};}
    data.days=n;state.step="customer_name";
  }else if(state.step==="customer_name"){
    data.customer_name=answer;
    const customerPhone=String(value.from||"");
    const enquiryId=id("awn");
    await env.DB.prepare("INSERT INTO awniyya_travel_enquiries(id,business_id,customer_name,phone,service_type,pickup_location,drop_location,travel_date,passengers,vehicle_type,notes,status,created_by) VALUES(?,'awniyya',?,?,?,?,?,?,?,?,?,'new','whatsapp')")
      .bind(enquiryId,data.customer_name,customerPhone,data.trip_type,data.pickup,data.destination,data.travel_date,data.passengers,data.vehicle_type,JSON.stringify({conversationId,days:data.days})).run();
    await env.DB.prepare("DELETE FROM awniyya_booking_sessions WHERE conversation_id=?").bind(conversationId).run();
    const summary="உங்கள் Awniyya Travels Booking Enquiry பதிவு செய்யப்பட்டது.\\n\\nTrip: "+data.trip_type+"\\nPickup: "+data.pickup+"\nDestination: "+data.destination+"\nDate: "+data.travel_date+"\nVehicle: "+data.vehicle_type+"\nPassengers: "+data.passengers+"\nDays: "+data.days+"\nName: "+data.customer_name+"\\nContact: +"+customerPhone+"\n\nஇது booking confirmation அல்ல. வாகன availability மற்றும் இறுதி கட்டணத்தை Awniyya Travels குழு உறுதிப்படுத்தும். உதவி: +91 93614 72342";
    await sendWhatsAppText(env,value.from,summary,conversationId,"AIR");
    console.log("Awniyya booking enquiry saved",JSON.stringify({enquiryId,conversationId}));
    return {handled:true};
  }
  state.data=data;
  await env.DB.prepare("INSERT OR REPLACE INTO awniyya_booking_sessions(conversation_id,state_json,updated_at) VALUES(?,?,datetime('now'))").bind(conversationId,JSON.stringify(state)).run();
  await sendWhatsAppText(env,value.from,ask[state.step],conversationId,"AIR");
  return {handled:true};
}
async function sendFmsList(env,to,conversationId,body,rows,button="Choose"){
 const graph="https://graph.facebook.com/"+encodeURIComponent(env.META_GRAPH_VERSION)+"/"+encodeURIComponent(env.META_PHONE_NUMBER_ID)+"/messages";
 const interactive={type:"list",header:{type:"text",text:"FM STORE by Anu Noor"},body:{text:body.slice(0,1024)},footer:{text:"FMStore · Secure Razorpay payment"},action:{button:button.slice(0,20),sections:[{title:"FMStore",rows:rows.slice(0,10).map(r=>({id:String(r.id).slice(0,200),title:String(r.title).slice(0,24),description:String(r.description||"").slice(0,72)}))}]}};
 const res=await fetch(graph,{method:"POST",headers:{authorization:"Bearer "+env.META_ACCESS_TOKEN,"content-type":"application/json"},body:JSON.stringify({messaging_product:"whatsapp",recipient_type:"individual",to,type:"interactive",interactive})});
 const data=await res.json().catch(()=>({}));if(!res.ok)throw new Error(data.error?.message||"FMStore list send failed");
 if(conversationId){await env.DB.prepare("INSERT INTO messages(id,conversation_id,wa_message_id,direction,message_type,body,status,raw_json) VALUES(?,?,?,'outbound','interactive',?,'sent',?)").bind(id("msg"),conversationId,data.messages?.[0]?.id||null,"FMStore product selection list",JSON.stringify(data)).run();await env.DB.prepare("UPDATE conversations SET last_message_at=datetime('now'),updated_at=datetime('now'),status='open' WHERE id=?").bind(conversationId).run()}
}
async function saveFmsSession(env,conversationId,state){const current=await env.DB.prepare("SELECT state_json FROM fms_whatsapp_sessions WHERE conversation_id=?").bind(conversationId).first();let previous={};try{previous=current?.state_json?JSON.parse(current.state_json):{}}catch{}const merged={...previous,...state,language:state.language||previous.language||"ta"};await env.DB.prepare("INSERT OR REPLACE INTO fms_whatsapp_sessions(conversation_id,state_json,updated_at) VALUES(?,?,datetime('now'))").bind(conversationId,JSON.stringify(merged)).run()}
async function sendFmsProducts(env,value,conversationId,state){
 const {results}=await env.DB.prepare("SELECT id,name,sku,description,price_paise,price_ready,base_weight_grams,stock_qty FROM fms_products WHERE division=? AND is_active=1 ORDER BY name LIMIT 7 OFFSET ?").bind(state.division,state.page*7).all();
 const rows=(results||[]).map(p=>({id:"fms_product_"+p.id,title:p.name,description:(p.price_ready?"₹"+(p.price_paise/100).toFixed(2)+" / "+p.base_weight_grams+" g":"Price pending")+" · "+(p.stock_qty>0?"Stock "+p.stock_qty:"Ask availability")}));
 const more=await env.DB.prepare("SELECT COUNT(*) AS n FROM fms_products WHERE division=? AND is_active=1").bind(state.division).first();
 if((state.page+1)*7<Number(more?.n||0))rows.push({id:"fms_next_page",title:"Next products →",description:"See more products"});
 rows.push({id:"fms_view_cart",title:"View my cart",description:"Review selected products"});
 rows.push({id:"fms_checkout",title:"Checkout",description:"Enter details and pay securely"});
 if(!rows.length)return sendWhatsAppText(env,value.from,"இந்தப் பிரிவில் தற்போது பொருட்கள் இல்லை. FMStore குழுவைத் தொடர்புகொள்ளுங்கள்.",conversationId,"FMStore");
 await saveFmsSession(env,conversationId,state);
 await sendFmsList(env,value.from,conversationId,(state.division==="masala"?"🌶️ Masala & Spices":"👗 Garments")+" catalogue · ஒரு பொருளைத் தேர்வு செய்யுங்கள்",rows,"View products");
}
async function sendFmsCart(env,value,conversationId,state){
 const lines=[];
 for(const item of state.cart||[]){const p=await env.DB.prepare("SELECT name,price_paise,base_weight_grams,price_ready FROM fms_products WHERE id=?").bind(item.productId).first();if(p)lines.push({id:item.productId,name:p.name,qty:item.quantity,weight:item.weightGrams||500,price:Math.round(p.price_paise*(item.weightGrams||p.base_weight_grams||500)/(p.base_weight_grams||500))})}
 const total=lines.reduce((s,x)=>s+x.price*x.qty,0);
 const summary=lines.length?lines.map(x=>x.name+" · "+x.weight+" g × "+x.qty+" = ₹"+(x.price*x.qty/100).toFixed(2)).join("\n")+"\n\nTotal: ₹"+(total/100).toFixed(2):"Your cart is empty.";
 await saveFmsSession(env,conversationId,state);
 await sendFmsList(env,value.from,conversationId,summary,[{id:"fms_add_more",title:"Add more products",description:"Continue shopping"},{id:"fms_checkout",title:"Checkout",description:"Continue to customer details and payment"},{id:"fms_clear_cart",title:"Clear cart",description:"Remove all selected products"}],"Cart options");
}
async function extractWhatsAppImageText(env,message){
 const mediaId=String(message.image?.id||"").trim();
 if(!mediaId)throw new Error("படத்தில் WhatsApp media ID இல்லை");
 const token=String(env.META_ACCESS_TOKEN||env.WHATSAPP_ACCESS_TOKEN||"").trim();
 const version=String(env.META_GRAPH_VERSION||"v27.0");
 if(!token)throw new Error("WhatsApp media access token அமைக்கப்படவில்லை");
 const meta=await fetch("https://graph.facebook.com/"+version+"/"+encodeURIComponent(mediaId),{headers:{Authorization:"Bearer "+token}});
 const media=await meta.json().catch(()=>({}));
 if(!meta.ok||!media.url)throw new Error(media.error?.message||"WhatsApp image URL பெற முடியவில்லை");
 const file=await fetch(media.url,{headers:{Authorization:"Bearer "+token}});
 if(!file.ok)throw new Error("WhatsApp image download தோல்வியடைந்தது");
 const type=String(file.headers.get("content-type")||media.mime_type||"image/jpeg").split(";")[0];
 if(!type.startsWith("image/"))throw new Error("படக் கோப்பு format ஆதரிக்கப்படவில்லை");
 const bytes=new Uint8Array(await file.arrayBuffer());
 if(bytes.length>5*1024*1024)throw new Error("படம் 5 MB-ஐ விட அதிகமாக உள்ளது");
 const result=await env.AI.run("@cf/meta/llama-3.2-11b-vision-instruct",{
  image:[...bytes],
  prompt:"Read this customer image for a Tamil Nadu spices and garments shop. Extract only purchase request items in one line each as Product Name | Weight grams | Quantity. Read Tamil or English, including handwriting. Convert kg to grams. Do not guess missing values; mark unclear values UNCLEAR. Ignore unrelated text. If no order, output NO_ORDER."
 });
 const text=String(result?.description||result?.response||result?.text||"").trim();
 if(!text||/NO_ORDER/i.test(text))throw new Error("படத்தில் தெளிவான பொருள் பட்டியல் கிடைக்கவில்லை");
 return text;
}
async function runAutoReply(env, value, conversationId) {
  const selection=String(value.interactive?.list_reply?.id||value.interactive?.button_reply?.id||"").trim();
  const body=String(value.text?.body||value.interactive?.list_reply?.title||value.interactive?.button_reply?.title||"").trim();
  if(!body&&!selection){console.log("FMStore skipped: empty or unsupported message.");return;}
  await ensureAiTables(env);
  const settings=await env.DB.prepare("SELECT enabled,system_prompt FROM fms_ai_agent_settings WHERE id=1").first();

  const sessionRow=await env.DB.prepare("SELECT state_json FROM fms_whatsapp_sessions WHERE conversation_id=?").bind(conversationId).first();
  let shopState={step:"",division:"masala",page:0,cart:[]};
  try{if(sessionRow?.state_json)shopState={...shopState,...JSON.parse(sessionRow.state_json)}}catch{}

  // Language selection is the first step for every new chat / START command.
  const command=body.toLocaleLowerCase().trim();
  if(selection==="fms_lang_ta"||selection==="fms_lang_en"){
    const language=selection==="fms_lang_en"?"en":"ta";
    shopState={step:"",division:"masala",page:0,cart:[],language};
    await saveFmsSession(env,conversationId,shopState);
    await sendWhatsAppMenu(env,value.from,conversationId,language);
    return;
  }
  if(/^(hi|hello|hey|start|menu|main menu|catalog|catalogue|கடை|மெனு|வணக்கம்|ஹலோ)$/i.test(command)){
    await env.DB.prepare("DELETE FROM fms_whatsapp_sessions WHERE conversation_id=?").bind(conversationId).run();
    await sendWhatsAppLanguageMenu(env,value.from,conversationId);
    return;
  }
  if(!shopState.language){
    await sendWhatsAppLanguageMenu(env,value.from,conversationId);
    return;
  }
  if(/^(masala|spices|மசாலா)$/i.test(command)){
    shopState={step:"catalog",division:"masala",page:0,cart:[]};
    await sendFmsProducts(env,value,conversationId,shopState);return;
  }
  if(/^(garments|clothes|dress|ஆடை|துணி)$/i.test(command)){
    shopState={step:"catalog",division:"garments",page:0,cart:[]};
    await sendFmsProducts(env,value,conversationId,shopState);return;
  }
  // Multi-item WhatsApp order parser. Accept one product per line, e.g.
  // Fish Masala 50g : 2 nos | Mutton Masala 50g : 1 nos | Chicken Gravy Masala : 50g : 1
  if(!selection && body.includes("\n") && !["customer_name","customer_address","invoice_customer_name","lookup_order"].includes(shopState.step)){
    const rows=await env.DB.prepare("SELECT id,name,division,price_paise,base_weight_grams,price_ready,stock_qty FROM fms_products WHERE is_active=1 ORDER BY name").all();
    const products=rows.results||[];
    const parsed=[],problems=[];
    const inputLines=body.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
    for(let index=0;index<inputLines.length;index++){
      let line=inputLines[index].replace(/^\s*\d+[.)\-]\s*/,"").trim();
      const lower=line.toLocaleLowerCase();
      const product=products.find(p=>{
        const name=String(p.name||"").toLocaleLowerCase();
        return name && (lower===name || lower.includes(name));
      });
      if(!product){problems.push("வரி "+(index+1)+": பொருள் பெயர் புரியவில்லை — "+line);continue;}
      const rest=line.toLocaleLowerCase().replace(String(product.name).toLocaleLowerCase()," ");
      const weightMatch=rest.match(/(\d+(?:\.\d+)?)\s*(kg|kgs|கிலோ|g|gm|gms|gram|grams|கிராம்)?/i);
      const qtyMatch=rest.match(/(?:[:x×*]\s*)?(\d{1,3})\s*(?:nos?|pcs?|பாக்கெட்|பேக்|எண்ணிக்கை)?\s*$/i);
      let grams=weightMatch?Math.round(Number(weightMatch[1])*(/^(kg|kgs|கிலோ)$/i.test(weightMatch[2]||"g")?1000:1)):0;
      if(!grams) {const tamilHalf=/அரை\s*கிலோ/.test(rest);grams=tamilHalf?500:0;}
      const qty=qtyMatch?Number(qtyMatch[1]):0;
      if(!grams||grams<50||grams>5000){problems.push(product.name+": 50g–5000g எடையை குறிப்பிடுங்கள்.");continue;}
      if(!Number.isInteger(qty)||qty<1||qty>100){problems.push(product.name+": Quantity-ஐ குறிப்பிடுங்கள் (எ.கா. 2 nos).");continue;}
      if(!Number(product.price_ready)){problems.push(product.name+": விலை இன்னும் நிர்ணயிக்கப்படவில்லை.");continue;}
      if(product.division!=="masala"){problems.push(product.name+": இந்த multi-line format தற்போது Masala & Spices பொருட்களுக்கு மட்டுமே.");continue;}
      parsed.push({productId:product.id,weightGrams:grams,quantity:qty});
    }
    if(problems.length){
      await sendWhatsAppText(env,value.from,"உங்கள் பட்டியலை முழுமையாக Cart-ல் சேர்க்கவில்லை. தயவுசெய்து இதைச் சரிசெய்யுங்கள்:\n"+problems.join("\n")+"\n\nசரியான வடிவம்:\nFish Masala 50g : 2 nos\nMutton Masala 50g : 1 nos\nChicken Gravy Masala : 50g : 1",conversationId,"FM ANU NOOR");return;
    }
    if(parsed.length){
      const cart=[...(shopState.cart||[])];
      for(const item of parsed){
        const existing=cart.find(x=>x.productId===item.productId&&Number(x.weightGrams)===item.weightGrams);
        if(existing)existing.quantity=Number(existing.quantity)+item.quantity;else cart.push(item);
      }
      shopState={...shopState,step:"cart",division:"masala",cart};
      await sendFmsCart(env,value,conversationId,shopState);return;
    }
  }
  // Natural-language product selection: e.g. "Fish Masala 200g".
  if(!selection && body && shopState.step!=="customer_name" && shopState.step!=="customer_address" && shopState.step!=="invoice_customer_name"){
    const requestedWeight=body.toLowerCase().match(/(\d+(?:\.\d+)?)\s*(kg|g|gm|gram|grams|கிராம்|கிலோ)/);
    const weightGrams=requestedWeight ? Math.round(Number(requestedWeight[1])*(/kg|கிலோ/.test(requestedWeight[2])?1000:1)) : 0;
    const productRows=await env.DB.prepare("SELECT id,name,price_paise,base_weight_grams,price_ready,stock_qty FROM fms_products WHERE division=? AND is_active=1 ORDER BY name").bind(shopState.division||"masala").all();
    const normalized=body.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu," ").trim();
    const matched=(productRows.results||[]).find(p=>{
      const n=String(p.name||"").toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu," ").trim();
      return n && (normalized===n || normalized.startsWith(n+" ") || normalized.includes(n));
    });
    if(matched){
      if(!Number(matched.price_ready)){
        await sendWhatsAppText(env,value.from,matched.name+"-க்கான விலை இன்னும் நிர்ணயிக்கப்படவில்லை. விலையை நிர்வாகி update செய்ததும் வாங்கலாம். வேறு விலை உள்ள பொருளைத் தேர்வு செய்ய MENU அனுப்புங்கள்.",conversationId,"FM ANU NOOR");return;
      }
      shopState.selectedProductId=matched.id;
      if(weightGrams){
        if(weightGrams<50||weightGrams>5000){await sendWhatsAppText(env,value.from,"50 g முதல் 5000 g வரை எடையை அனுப்புங்கள். உதாரணம்: Fish Masala 200g.",conversationId,"FM ANU NOOR");return;}
        shopState.selectedWeightGrams=weightGrams;shopState.step="quantity";await saveFmsSession(env,conversationId,shopState);
        await sendWhatsAppText(env,value.from,"✅ "+matched.name+" தேர்வு செய்யப்பட்டது.\nஎடை: "+weightGrams+" g\nவிலை: ₹"+(Math.round(matched.price_paise*weightGrams/(matched.base_weight_grams||500))/100).toFixed(2)+" / பாக்கெட்\nஎத்தனை பாக்கெட் வேண்டும்? எண்ணிக்கையை அனுப்புங்கள்.",conversationId,"FM ANU NOOR");return;
      }
      shopState.step="weight";await saveFmsSession(env,conversationId,shopState);
      await sendFmsList(env,value.from,conversationId,matched.name+" · ₹"+(matched.price_paise/100).toFixed(2)+" / "+matched.base_weight_grams+" g\nஎடையைத் தேர்வு செய்யுங்கள்.",[
        {id:"fms_weight_100",title:"100 g",description:"100 கிராம்"},
        {id:"fms_weight_200",title:"200 g",description:"200 கிராம்"},
        {id:"fms_weight_250",title:"250 g",description:"250 கிராம்"},
        {id:"fms_weight_500",title:"500 g",description:"அரை கிலோ"},
        {id:"fms_weight_1000",title:"1 kg",description:"ஒரு கிலோ"},
        {id:"fms_weight_custom",title:"Custom Grams",description:"விருப்பமான எடை"}
      ],"Select weight");return;
    }
  }
  if(selection==="fms_menu_masala"||selection==="fms_menu_garments"){
    shopState={step:"catalog",division:selection==="fms_menu_masala"?"masala":"garments",page:0,cart:[]};
    await sendFmsProducts(env,value,conversationId,shopState);return;
  }
  if(selection==="fms_menu_orders"){
    await saveFmsSession(env,conversationId,{step:"lookup_order",division:shopState.division||"masala",cart:[]});
    await sendWhatsAppText(env,value.from,"உங்கள் FMStore Order Reference Number-ஐ அனுப்புங்கள். Order மற்றும் payment நிலையைச் சரிபார்க்கிறோம்.",conversationId,"FM ANU NOOR");return;
  }
  if(selection==="fms_menu_support"){
    await env.DB.prepare("INSERT INTO fms_whatsapp_enquiries(id,conversation_id,customer_phone,category,message) VALUES(?,?,?,?,?)").bind(id("fqe"),conversationId,String(value.from||""),"support","Customer requested FMStore support").run();
    await sendWhatsAppText(env,value.from,"FM ANU NOOR Customer Support-க்கு வரவேற்கிறோம்! உங்கள் கேள்வியை அனுப்புங்கள். எங்கள் குழு உதவும்.",conversationId,"FM ANU NOOR");return;
  }

  // Reliable invoice lookup: parse the reference before interpreting a message as a customer name.
  const refMatch=body.toUpperCase().match(/FMS-\d{8}-[A-Z0-9]{6}/);
  const invoiceIntent=/(invoice|pdf|receipt|bill|ரசீது|இன்வாய்ஸ்|பில்|பணம் செலுத்திய|order status|payment status|என் ஆர்டர்)/i.test(body);
  if(refMatch){
    shopState.invoiceReference=refMatch[0];
    shopState.step="invoice_customer_name";
    await saveFmsSession(env,conversationId,shopState);
    await sendWhatsAppText(env,value.from,"உங்கள் Order Reference Number பெறப்பட்டது: "+refMatch[0]+"\n\nஇப்போது அந்த Order-ல் பதிவு செய்த வாடிக்கையாளர் முழுப் பெயரை அனுப்புங்கள். பெயர் மற்றும் WhatsApp எண்ணைச் சரிபார்த்த பிறகு PDF Invoice அனுப்பப்படும்.",conversationId,"FM ANU NOOR");
    return;
  }
  if(shopState.step==="invoice_customer_name"&&!selection&&body){
    const result=await sendFmsInvoiceToWhatsAppByReference(env,value.from,shopState.invoiceReference,body);
    if(result.ok){
      await env.DB.prepare("DELETE FROM fms_whatsapp_sessions WHERE conversation_id=?").bind(conversationId).run();
      await sendWhatsAppText(env,value.from,"✅ விவரங்கள் சரிபார்க்கப்பட்டன. உங்கள் PDF Invoice அனுப்பப்பட்டுள்ளது.\n\nReference: "+result.reference+"\nPayment: "+String(result.paymentStatus).toUpperCase()+"\nOrder status: "+result.status+"\nமொத்தத் தொகை: "+result.total+"\n\nFM ANU NOOR-ஐத் தேர்ந்தெடுத்ததற்கு நன்றி! உதவிக்கு: https://wa.me/919360752255",conversationId,"FM ANU NOOR");
    }else if(result.reason==="name_mismatch"){
      await sendWhatsAppText(env,value.from,"நீங்கள் அனுப்பிய பெயர் Order-ல் உள்ள பெயருடன் பொருந்தவில்லை. Order செய்தபோது பயன்படுத்திய முழுப் பெயரை மீண்டும் அனுப்புங்கள். பாதுகாப்பிற்காக Invoice இப்போது அனுப்பப்படவில்லை.",conversationId,"FM ANU NOOR");
    }else{
      await env.DB.prepare("DELETE FROM fms_whatsapp_sessions WHERE conversation_id=?").bind(conversationId).run();
      await sendWhatsAppText(env,value.from,"இந்த Order Reference மற்றும் உங்கள் WhatsApp எண் பொருந்தவில்லை அல்லது Order கிடைக்கவில்லை. Reference-ஐ சரிபார்த்து மீண்டும் அனுப்புங்கள். உதவி: https://wa.me/919360752255",conversationId,"FM ANU NOOR");
    }
    return;
  }
  if(invoiceIntent&&!selection){
    shopState.step="invoice_reference";
    await saveFmsSession(env,conversationId,shopState);
    await sendWhatsAppText(env,value.from,"வணக்கம்! உங்கள் PDF Invoice / Order விவரங்களைப் பெற Order Reference Number-ஐ அனுப்புங்கள்.\n\nஉதாரணம்: FMS-20261206-FFD95D",conversationId,"FM ANU NOOR");
    return;
  }
  if(selection==="fms_menu_masala"||selection==="fms_menu_garments"){
    shopState={step:"catalog",division:selection==="fms_menu_masala"?"masala":"garments",page:0,cart:[]};
    await sendFmsProducts(env,value,conversationId,shopState);return;
  }
  if(selection==="fms_next_page"){shopState.page=(shopState.page||0)+1;await sendFmsProducts(env,value,conversationId,shopState);return;}
  if(selection==="fms_add_more"){shopState.step="catalog";shopState.page=0;await sendFmsProducts(env,value,conversationId,shopState);return;}
  if(selection==="fms_view_cart"){await sendFmsCart(env,value,conversationId,shopState);return;}
  if(selection==="fms_clear_cart"){shopState.cart=[];await sendFmsCart(env,value,conversationId,shopState);return;}
  if(selection==="fms_checkout"||shopState.step==="customer_name"){
    if(!selection&&body){
      shopState.customerName=body.slice(0,100);shopState.step="customer_address";await saveFmsSession(env,conversationId,shopState);
      await sendWhatsAppText(env,value.from,"உங்கள் முழு Delivery Address மற்றும் PIN code அனுப்புங்கள்.",conversationId,"FMStore");return;
    }
    if(!(shopState.cart||[]).length){await sendWhatsAppText(env,value.from,"உங்கள் Cart காலியாக உள்ளது. முதலில் பொருட்களைத் தேர்வு செய்யுங்கள்.",conversationId,"FMStore");await sendFmsProducts(env,value,conversationId,{step:"catalog",division:shopState.division||"masala",page:0,cart:[]});return;}
    shopState.step="customer_name";await saveFmsSession(env,conversationId,shopState);
    await sendWhatsAppText(env,value.from,"உங்கள் பெயரை அனுப்புங்கள். அதன் பிறகு Delivery Address கேட்கப்படும்; பின்னர் Razorpay பாதுகாப்பான Payment Link அனுப்பப்படும்.",conversationId,"FMStore");return;
  }
  if(shopState.step==="customer_address"&&!selection&&body){
    shopState.customerAddress=body.slice(0,500);shopState.step="creating_order";await saveFmsSession(env,conversationId,shopState);
    try{
      const checkout=await createFmsWhatsAppCheckout(env,{customerName:shopState.customerName,customerPhone:value.from,address:shopState.customerAddress,division:shopState.division,items:shopState.cart});
      await env.DB.prepare("DELETE FROM fms_whatsapp_sessions WHERE conversation_id=?").bind(conversationId).run();
      await sendWhatsAppText(env,value.from,"✅ FMStore Order உருவாக்கப்பட்டது!\nReference: "+checkout.reference+"\nமொத்தம்: ₹"+(checkout.amount/100).toFixed(2)+"\n\nபாதுகாப்பாக பணம் செலுத்த கீழே உள்ள Razorpay Link-ஐத் திறக்கவும்:\n"+checkout.paymentUrl+"\n\nPayment உறுதியானதும் WhatsApp-ல் confirmation மற்றும் PDF invoice அனுப்பப்படும்.",conversationId,"FMStore");
    }catch(e){console.error("FMStore WhatsApp checkout failed",String(e?.message||e));shopState.step="customer_address";await saveFmsSession(env,conversationId,shopState);await sendWhatsAppText(env,value.from,"Order உருவாக்க முடியவில்லை: "+String(e?.message||"தற்காலிக பிழை")+". தயவுசெய்து மீண்டும் முயற்சிக்கவும்.",conversationId,"FMStore");}
    return;
  }
  if(selection.startsWith("fms_product_")){
    const productId=selection.slice("fms_product_".length);
    const product=await env.DB.prepare("SELECT id,name,price_paise,base_weight_grams,price_ready,stock_qty FROM fms_products WHERE id=? AND division=? AND is_active=1").bind(productId,shopState.division).first();
    if(!product){await sendWhatsAppText(env,value.from,"இந்தப் பொருள் கிடைக்கவில்லை. மீண்டும் பட்டியலைத் திறக்கவும்: MENU",conversationId,"FM ANU NOOR");return;}
    if(!Number(product.price_ready)){await sendWhatsAppText(env,value.from,product.name+" விலை இன்னும் update செய்யப்படவில்லை. விலை உறுதி செய்யப்பட்டதும் ஆர்டர் செய்யலாம்.",conversationId,"FM ANU NOOR");return;}
    shopState.step="weight";shopState.selectedProductId=product.id;await saveFmsSession(env,conversationId,shopState);
    await sendFmsList(env,value.from,conversationId,"🌶️ "+product.name+"\nஅடிப்படை விலை: ₹"+(product.price_paise/100).toFixed(2)+" / "+product.base_weight_grams+" g\nதேவையான எடையைத் தேர்வு செய்யுங்கள். Custom Grams மூலம் விருப்பமான எடையையும் உள்ளிடலாம்.",[
      {id:"fms_weight_100",title:"100 g",description:"100 கிராம்"},
      {id:"fms_weight_200",title:"200 g",description:"200 கிராம்"},
      {id:"fms_weight_250",title:"250 g",description:"250 கிராம்"},
      {id:"fms_weight_500",title:"500 g",description:"அரை கிலோ"},
      {id:"fms_weight_1000",title:"1 kg",description:"1000 கிராம்"},
      {id:"fms_weight_custom",title:"Custom Grams",description:"உங்கள் விருப்பமான கிராம் அளவு"}
    ],"Select weight");return;
  }
  if(selection.startsWith("fms_weight_")&&shopState.step==="weight"){
    if(selection==="fms_weight_custom"){
      shopState.step="weight_custom";await saveFmsSession(env,conversationId,shopState);
      await sendWhatsAppText(env,value.from,"உங்களுக்கு தேவையான எடையை கிராமில் உள்ளிடுங்கள். உதாரணம்: 350 அல்லது 1250. 50 g முதல் 5000 g வரை.",conversationId,"FM ANU NOOR");return;
    }
    const preset=Number(selection.slice("fms_weight_".length));
    if(![100,200,250,500,1000].includes(preset)){await sendWhatsAppText(env,value.from,"எடையை மீண்டும் தேர்வு செய்யுங்கள்.",conversationId,"FM ANU NOOR");return;}
    shopState.selectedWeightGrams=preset;shopState.step="quantity";await saveFmsSession(env,conversationId,shopState);
    await sendWhatsAppText(env,value.from,"தேர்ந்தெடுத்த எடை: "+preset+" g. எத்தனை பாக்கெட் வேண்டும்? எண்ணிக்கையை அனுப்புங்கள்.",conversationId,"FM ANU NOOR");return;
  }
  if((shopState.step==="weight"||shopState.step==="weight_custom")&&!selection&&body){
    const text=body.toLocaleLowerCase().trim().replace(/,/g,".");
    let grams=0;
    const unitMatch=text.match(/(\\d+(?:\\.\\d+)?)\\s*(kg|kgs|கிலோ|g|gm|gms|gram|grams|கிராம்)?/i);
    if(unitMatch){
      const amount=Number(unitMatch[1]);
      const unit=String(unitMatch[2]||"g").toLowerCase();
      grams=/^(kg|kgs|கிலோ)$/.test(unit)?amount*1000:amount;
    }else if(/அரை\\s*கிலோ/.test(text)){grams=500;}
    else if(/கால்\\s*கிலோ/.test(text)){grams=250;}
    else if(/ஒரு\\s*கிலோ/.test(text)){grams=1000;}
    if(!Number.isFinite(grams)||grams<50||grams>5000){
      await sendWhatsAppText(env,value.from,"தயவுசெய்து எடையை அனுப்புங்கள். உதாரணம்: 50g, 200 g, 350 கிராம், 0.5 kg அல்லது அரை கிலோ. அனுமதிக்கப்பட்ட அளவு: 50 g முதல் 5000 g வரை.",conversationId,"FM ANU NOOR");return;
    }
    shopState.selectedWeightGrams=Math.round(grams);shopState.step="quantity";await saveFmsSession(env,conversationId,shopState);
    const selected=await env.DB.prepare("SELECT name,price_paise,base_weight_grams FROM fms_products WHERE id=? AND is_active=1").bind(shopState.selectedProductId).first();
    const packPrice=selected?Math.round(Number(selected.price_paise||0)*shopState.selectedWeightGrams/Math.max(1,Number(selected.base_weight_grams||500))):0;
    await sendWhatsAppText(env,value.from,"✅ "+(selected?.name||"பொருள்")+" · "+shopState.selectedWeightGrams+" g தேர்வு செய்யப்பட்டது.\\nஒரு பாக்கெட் விலை: ₹"+(packPrice/100).toFixed(2)+"\\nஎத்தனை பாக்கெட் வேண்டும்? 1, 2, 3 போன்ற எண்ணிக்கையை அனுப்புங்கள்.",conversationId,"FM ANU NOOR");return;
  }
  if(shopState.step==="quantity"&&!selection&&body){
    const qty=Number(body.match(/^\s*(\d{1,3})\s*$/)?.[1]||0);
    if(!Number.isInteger(qty)||qty<1||qty>100){await sendWhatsAppText(env,value.from,"சரியான Quantity (1 முதல் 100 வரை) அனுப்புங்கள்.",conversationId,"FMStore");return;}
    const existing=(shopState.cart||[]).find(x=>x.productId===shopState.selectedProductId&&x.weightGrams===shopState.selectedWeightGrams);
    if(existing)existing.quantity+=qty;else shopState.cart=[...(shopState.cart||[]),{productId:shopState.selectedProductId,weightGrams:shopState.selectedWeightGrams||500,quantity:qty}];
    shopState.step="cart";delete shopState.selectedProductId;delete shopState.selectedWeightGrams;await sendFmsCart(env,value,conversationId,shopState);return;
  }
  if(selection==="fms_menu_orders"){
    await saveFmsSession(env,conversationId,{step:"lookup_order",division:shopState.division||"masala",cart:[]});
    await sendWhatsAppText(env,value.from,"உங்கள் FMStore Order Reference Number-ஐ அனுப்புங்கள். Order மற்றும் payment நிலையைச் சரிபார்க்கிறோம்.",conversationId,"FMStore");
    return;
  }
  if(shopState.step==="lookup_order"&&!selection&&body){
    const ref=body.trim().toUpperCase();
    const order=await env.DB.prepare("SELECT reference,customer_name,customer_phone,total_paise,status,payment_status,created_at FROM fms_orders WHERE reference=?").bind(ref).first();
    if(!order||String(order.customer_phone).replace(/\\D/g,"")!==String(value.from||"").replace(/\\D/g,"")){
      await sendWhatsAppText(env,value.from,"இந்த Reference Number-க்கு உங்கள் WhatsApp எண்ணில் Order கிடைக்கவில்லை. Reference-ஐ சரிபார்த்து மீண்டும் அனுப்புங்கள் அல்லது FMStore குழுவைத் தொடர்புகொள்ளுங்கள்.",conversationId,"FMStore");return;
    }
    await env.DB.prepare("DELETE FROM fms_whatsapp_sessions WHERE conversation_id=?").bind(conversationId).run();
    await sendWhatsAppText(env,value.from,"📦 FMStore Order Status\\nReference: "+order.reference+"\\nOrder: "+order.status+"\\nPayment: "+order.payment_status+"\\nTotal: ₹"+(order.total_paise/100).toFixed(2)+"\\nDate: "+order.created_at+(order.payment_status==="paid"?"\\nஉங்கள் கட்டணம் பெறப்பட்டுள்ளது.":"\\nPayment இன்னும் உறுதி செய்யப்படவில்லை."),conversationId,"FMStore");return;
  }
  if(selection==="fms_menu_support"){
    await env.DB.prepare("INSERT INTO fms_whatsapp_enquiries(id,conversation_id,customer_phone,category,message) VALUES(?,?,?,?,?)").bind(id("fqe"),conversationId,String(value.from||""),"support","Customer requested FMStore support").run();
    await sendWhatsAppText(env,value.from,"FMStore Customer Support-க்கு வரவேற்கிறோம்! 😊 Masala, Spices அல்லது Garments தொடர்பான உங்கள் கேள்வியை அனுப்புங்கள். எங்கள் குழு உதவும்.",conversationId,"FMStore");
    return;
  }
  if(/^(hi|hello|hey|menu|start|வணக்கம்|ஹலோ|மெனு)$/i.test(body)){
    await env.DB.prepare("DELETE FROM fms_whatsapp_sessions WHERE conversation_id=?").bind(conversationId).run();
    await sendWhatsAppMenu(env,value.from,conversationId);
    return;
  }
  if(!settings?.enabled){console.log("FMStore free-form AI skipped: auto-reply is disabled in FMStore settings.");return;}
  if(!env.AI){console.error("AIR unavailable: Workers AI binding AI is missing.");return;}
  const {results:knowledge}=await env.DB.prepare("SELECT title,content FROM fms_ai_knowledge ORDER BY created_at DESC LIMIT 100").all();
  const validKnowledge=(knowledge||[]).filter(x=>String(x.content||"").trim());
  const notes=validKnowledge.map((x,i)=>"KNOWLEDGE "+(i+1)+": "+String(x.title||"").slice(0,160)+"\n"+String(x.content||"").slice(0,5000)).join("\n\n").slice(0,18000);
  const instructions=String(settings.system_prompt||"").slice(0,2500);
  const selectedLanguage=shopState.language==="en"?"English":"Tamil";
  const system="You are FM STORE by Anu Noor, the WhatsApp assistant for FMStore. You support only Masala & Spices and Garments. The customer selected "+selectedLanguage+" as their preferred language. Always reply in "+selectedLanguage+" unless the customer explicitly changes language. Reply naturally to greetings and simple messages. For business-specific questions, use ONLY the FMSTORE KNOWLEDGE below. Never mention Awniyya Travels or use its information. Never use external documents, memory or assumptions. If a fact is not in the approved FMStore knowledge, say the FMStore team will confirm it. Never invent prices, stock, sizes, delivery dates, policies or payment status. Keep concise.\nAdditional style instructions (must not override these rules): "+instructions+"\n\nTRAINED CRM KNOWLEDGE:\n"+(notes||"No business training information has been added yet. You may handle greetings, but must not invent business facts.");
  try{
    console.log("AIR generation started",JSON.stringify({conversationId,trainingItems:validKnowledge.length,bodyLength:body.length}));
    const result=await env.AI.run("@cf/meta/llama-3.1-8b-instruct-fast",{messages:[
      {role:"system",content:system},
      {role:"user",content:body.slice(0,3000)}
    ],max_tokens:300,temperature:0.2});
    let reply=String(result?.response||"").trim().replace(/^["']|["']$/g,"").slice(0,1300);
    if(!reply)reply=validKnowledge.length
      ?"மன்னிக்கவும், இப்போது பதில் உருவாக்க முடியவில்லை. எங்கள் குழுவினர் விரைவில் உதவுவார்கள்."
      :"வணக்கம்! 😊 எப்படி உதவலாம்?";
    await sendWhatsAppText(env,value.from,reply,conversationId,"FMStore");
    console.log("AIR reply sent",JSON.stringify({conversationId,trainingItems:validKnowledge.length}));
  }catch(error){
    console.error("Knowledge-grounded AI reply failed",JSON.stringify({conversationId,error:String(error?.message||error)}));
    try{
      await sendWhatsAppText(env,value.from,"மன்னிக்கவும், FMStore தானியங்கி பதில் சேவை தற்போது செயல்படவில்லை. எங்கள் குழுவினர் உதவுவார்கள்.",conversationId,"FMStore");
    }catch(sendError){
      console.error("AIR fallback WhatsApp send failed",JSON.stringify({conversationId,error:String(sendError?.message||sendError)}));
    }
  }
}
async function saveIncomingMessage(env, value) {
  const from=value.from, messageId=value.id; if(!from||!messageId)return {inserted:false};
  const contactId="wa_"+from, conversationId="conv_"+from;
  await env.DB.prepare(`INSERT INTO contacts (id,wa_id,phone,name) VALUES (?,?,?,?)
    ON CONFLICT(wa_id) DO UPDATE SET updated_at=datetime('now'), name=COALESCE(excluded.name,contacts.name)`)
    .bind(contactId,from,from,value.contacts?.[0]?.profile?.name||null).run();
  await env.DB.prepare(`INSERT INTO conversations (id,contact_id,last_message_at) VALUES (?,?,datetime('now'))
    ON CONFLICT(id) DO UPDATE SET last_message_at=datetime('now'),updated_at=datetime('now'),unread_count=unread_count+1`).bind(conversationId,contactId).run();
  const body=value.text?.body||value.button?.text||value.interactive?.button_reply?.title||value.interactive?.list_reply?.title||null;
  const inserted=await env.DB.prepare(`INSERT OR IGNORE INTO messages (id,conversation_id,wa_message_id,direction,message_type,body,raw_json)
    VALUES (?,?,?,'inbound',?,?,?)`).bind(id("msg"),conversationId,messageId,value.type||"unknown",body,JSON.stringify(value)).run();
  return {inserted:Number(inserted.meta?.changes||0)>0,conversationId};
}
async function handle(request,env) {
  const url=new URL(request.url), path=url.pathname;
  if(request.method==="GET"&&path==="/webhook"){
    const mode=url.searchParams.get("hub.mode")||"";
    const suppliedToken=(url.searchParams.get("hub.verify_token")||"").trim();
    const configuredToken=typeof env.META_VERIFY_TOKEN==="string"?env.META_VERIFY_TOKEN.trim():"";
    const challenge=url.searchParams.get("hub.challenge")||"";
    const ok=mode==="subscribe"&&Boolean(configuredToken)&&Boolean(suppliedToken)&&suppliedToken===configuredToken&&Boolean(challenge);
    console.log("Meta webhook verification",JSON.stringify({ok,modeIsSubscribe:mode==="subscribe",tokenProvided:Boolean(suppliedToken),tokenConfigured:Boolean(configuredToken),challengeProvided:Boolean(challenge)}));
    return ok?new Response(challenge,{status:200,headers:{"content-type":"text/plain; charset=utf-8","cache-control":"no-store"}}):new Response("Webhook verification failed",{status:403,headers:{"content-type":"text/plain; charset=utf-8","cache-control":"no-store"}});
  }
  if(request.method==="POST"&&path==="/webhook"){
    const raw=await request.text();
    const verification = await verifySignature(request,raw,env.META_APP_SECRET);
    if(!verification.ok){
      console.error("Meta webhook signature rejected",JSON.stringify({reason:verification.reason,appSecretConfigured:Boolean(env.META_APP_SECRET),signatureHeaderPresent:Boolean(request.headers.get("x-hub-signature-256"))}));
      return new Response("Invalid signature",{status:401});
    }
    let payload;try{payload=JSON.parse(raw)}catch{return new Response("Invalid JSON",{status:400})}

    // Accept both Meta's standard WhatsApp envelope and the direct field/value
    // sample payload used by the Developers webhook test tool.
    const changes=[];
    if(payload.object==="whatsapp_business_account"){
      for(const entry of payload.entry||[])for(const change of entry.changes||[])changes.push(change);
    }else if(payload.field&&payload.value){
      changes.push({field:payload.field,value:payload.value});
    }
    let received=0;
    for(const change of changes){
      const value=change.value||{};
      for(const message of value.messages||[]){
        const saved=await saveIncomingMessage(env,{...message,contacts:value.contacts});
        received++;
        console.log("CRM inbound message",JSON.stringify({messageId:message.id||null,type:message.type||null,hasFrom:Boolean(message.from),inserted:saved.inserted,conversationId:saved.conversationId||null}));
        if(saved.inserted&&saved.conversationId){try{await notifyInbound(env,saved.conversationId,{...message,contacts:value.contacts})}catch(error){console.error("Inbound notification failed",String(error?.message||error))}}
        if(saved.inserted&&(message.type==="text"||message.type==="interactive"||message.type==="image")){
          try{
            if(message.type==="image"){
              const extracted=await extractWhatsAppImageText(env,message);
              const caption=String(message.image?.caption||"").trim();
              await runAutoReply(env,{...message,type:"text",text:{body:(caption?caption+"\\n":"")+extracted},contacts:value.contacts},saved.conversationId);
            }else{
              await runAutoReply(env,{...message,contacts:value.contacts},saved.conversationId);
            }
          }catch(error){console.error("AI auto-reply failed",JSON.stringify({messageId:message.id,error:String(error?.message||error)}));}
        }else if(!saved.inserted){
          console.log("AIR skipped: duplicate or unpersisted inbound message.",JSON.stringify({messageId:message.id||null}));
        }else{
          console.log("AIR skipped: unsupported inbound message type.",JSON.stringify({messageId:message.id||null,type:message.type||null}));
        }
      }
      for(const status of value.statuses||[]){
        if(status.id)await env.DB.prepare("UPDATE messages SET status=? WHERE wa_message_id=?")
          .bind(status.status||"unknown",status.id).run();
      }
    }
    console.log("CRM webhook processed",JSON.stringify({object:payload.object||null,field:payload.field||null,changes:changes.length,messages:received}));
    return new Response("EVENT_RECEIVED");
  }
  if(path==="/health")return json({ok:true,service:"yaseeni-whatsapp-crm"});
  if(path.startsWith("/api/auth/")){
    await ensureAuth(env);
    if(request.method==="POST"&&path==="/api/auth/setup"){
      if(!env.CRM_SETUP_TOKEN||!env.CRM_SESSION_SECRET)return json({error:"Setup secrets are not configured"},503);
      let data;try{data=await request.json()}catch{return json({error:"Invalid JSON"},400)}
      if(data.setupToken!==env.CRM_SETUP_TOKEN)return json({error:"Invalid setup token"},403);
      const count=await env.DB.prepare("SELECT COUNT(*) AS n FROM admins").first();
      if(count.n>0)return json({error:"Owner account already created"},409);
      const username=String(data.username||"").trim().toLowerCase(),password=String(data.password||"");
      if(username!=="yaseeninoor"||password.length<12)return json({error:"Use username yaseeninoor and a password of at least 12 characters"},400);
      const salt=crypto.getRandomValues(new Uint8Array(16)),hash=await passwordHash(password,salt);
      await env.DB.prepare("INSERT INTO admins(id,username,password_hash,password_salt,role,created_at) VALUES(?,?,?,?, 'owner',datetime('now'))")
        .bind(id("adm"),username,hash,b64u(salt)).run();
      const session=await issueSession(username,"owner",env.CRM_SESSION_SECRET);
      return json({ok:true,username,role:"owner"},200,{"set-cookie":sessionCookie(session)});
    }
    if(request.method==="POST"&&path==="/api/auth/login"){
      if(!env.CRM_SESSION_SECRET)return json({error:"Session secret is not configured"},503);
      let data;try{data=await request.json()}catch{return json({error:"Invalid JSON"},400)}
      const username=String(data.username||"").trim().toLowerCase(),password=String(data.password||"");
      const admin=await env.DB.prepare("SELECT * FROM admins WHERE username=? AND is_active=1").bind(username).first();
      if(!admin)return json({error:"Invalid username or password"},401);
      const hash=await passwordHash(password,unb64u(admin.password_salt));
      if(hash!==admin.password_hash)return json({error:"Invalid username or password"},401);
      const session=await issueSession(admin.username,admin.role,env.CRM_SESSION_SECRET);
      return json({ok:true,username:admin.username,role:admin.role},200,{"set-cookie":sessionCookie(session)});
    }
    if(request.method==="POST"&&path==="/api/auth/logout")return json({ok:true},200,{"set-cookie":"crm_session=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0"});
    if(request.method==="GET"&&path==="/api/auth/me"){
      const s=await readSession(request,env);
      if(!s)return json({authenticated:false},401);
      const renewed=await issueSession(s.sub,s.role,env.CRM_SESSION_SECRET);
      return json({authenticated:true,username:s.sub,role:s.role},200,{"set-cookie":sessionCookie(renewed)});
    }
  }
  if(path.startsWith("/api/fms/")){ const fmsResponse=await handleFmsCommerce(request,env,path,await readSession(request,env)); if(fmsResponse)return fmsResponse; }
  if(path.startsWith("/api/")){
    const session=await readSession(request,env);
    if(!session)return json({error:"Unauthorized"},401);
    await ensureCrmFeatures(env);
    const awniyyaStatusMatch=path.match(/^\/api\/awniyya\/enquiries\/([^/]+)$/);
    if(awniyyaStatusMatch&&request.method==="PATCH"){
      let data;try{data=await request.json()}catch{return json({error:"Invalid JSON"},400)}
      const status=String(data.status||"");
      if(!["new","pending","confirmed","completed","cancelled"].includes(status))return json({error:"Invalid booking status"},400);
      const result=await env.DB.prepare("UPDATE awniyya_travel_enquiries SET status=?,updated_at=datetime('now') WHERE id=? AND business_id='awniyya'").bind(status,decodeURIComponent(awniyyaStatusMatch[1])).run();
      if(!result.meta?.changes)return json({error:"Enquiry not found"},404);
      return json({ok:true,status});
    }
    if(path==="/api/awniyya/enquiries"&&request.method==="GET"){
      const status=url.searchParams.get("status");
      const sql=status
        ?"SELECT id,business_id,customer_name,phone,service_type,pickup_location,drop_location,travel_date,passengers,vehicle_type,notes,status,created_by,created_at,updated_at FROM awniyya_travel_enquiries WHERE status=? ORDER BY created_at DESC LIMIT 200"
        :"SELECT id,business_id,customer_name,phone,service_type,pickup_location,drop_location,travel_date,passengers,vehicle_type,notes,status,created_by,created_at,updated_at FROM awniyya_travel_enquiries ORDER BY created_at DESC LIMIT 200";
      const result=status?await env.DB.prepare(sql).bind(status).all():await env.DB.prepare(sql).all();
      return json({enquiries:result.results||[]});
    }
    if(path==="/api/ai/settings"){
      await ensureAiTables(env);
      if(request.method==="GET"){
        const settings=await env.DB.prepare("SELECT enabled,system_prompt,updated_by,updated_at FROM fms_ai_agent_settings WHERE id=1").first();
        return json({settings:settings||{enabled:0,system_prompt:""}});
      }
      if(request.method==="PATCH"){
        let data;try{data=await request.json()}catch{return json({error:"Invalid JSON"},400)}
        if(session.role!=="owner")return json({error:"Only the owner can change AI agent settings"},403);
        const enabled=data.enabled===true||data.enabled===1?1:0;
        const systemPrompt=String(data.systemPrompt||"").trim().slice(0,4000);
        await env.DB.prepare("UPDATE fms_ai_agent_settings SET enabled=?,system_prompt=?,updated_by=?,updated_at=datetime('now') WHERE id=1").bind(enabled,systemPrompt||"You are a helpful, polite WhatsApp customer support assistant. Reply in the customer's language. Use only trained knowledge for business facts; if unsure, ask a human team member to follow up.",session.sub).run();
        return json({ok:true,enabled});
      }
    }
    if(path==="/api/ai/knowledge"){
      await ensureAiTables(env);
      if(request.method==="GET"){
        const {results}=await env.DB.prepare("SELECT id,title,content,created_by,created_at FROM fms_ai_knowledge ORDER BY created_at DESC LIMIT 100").all();
        return json({knowledge:results});
      }
      if(request.method==="POST"){
        let data;try{data=await request.json()}catch{return json({error:"Invalid JSON"},400)}
        const title=String(data.title||"").trim().slice(0,120),content=String(data.content||"").trim().slice(0,12000);
        if(!title||!content)return json({error:"Enter a title and training content"},400);
        const count=await env.DB.prepare("SELECT COUNT(*) AS n FROM fms_ai_knowledge").first();
        if(Number(count?.n||0)>=200)return json({error:"Training limit reached (200 entries)"},409);
        await env.DB.prepare("INSERT INTO fms_ai_knowledge(id,title,content,created_by) VALUES(?,?,?,?)").bind(id("know"),title,content,session.sub).run();
        return json({ok:true});
      }
      if(request.method==="DELETE"){
        let data;try{data=await request.json()}catch{return json({error:"Invalid JSON"},400)}
        if(!data.id)return json({error:"Knowledge ID required"},400);
        await env.DB.prepare("DELETE FROM fms_ai_knowledge WHERE id=?").bind(String(data.id)).run();
        return json({ok:true});
      }
    }
    if(request.method==="GET"&&path==="/api/analytics"){
      const [daily,byAdmin,tags]=await Promise.all([
        env.DB.prepare("SELECT date(created_at) AS day,COUNT(*) AS total FROM messages WHERE created_at>=datetime('now','-6 days') GROUP BY date(created_at) ORDER BY day").all(),
        env.DB.prepare("SELECT assigned_to,COUNT(*) AS total FROM conversation_meta WHERE assigned_to IS NOT NULL GROUP BY assigned_to ORDER BY total DESC").all(),
        env.DB.prepare("SELECT tags_json FROM conversation_meta").all()
      ]);
      const tagCounts={};for(const row of tags.results||[]){try{for(const tag of JSON.parse(row.tags_json||"[]"))tagCounts[tag]=(tagCounts[tag]||0)+1}catch{}}
      return json({daily:daily.results||[],byAdmin:byAdmin.results||[],tags:tagCounts});
    }
    if(request.method==="GET"&&path==="/api/quick-replies"){
      const {results}=await env.DB.prepare("SELECT id,title,body,created_by,created_at FROM quick_replies ORDER BY title LIMIT 100").all();return json({quickReplies:results});
    }
    if(request.method==="POST"&&path==="/api/quick-replies"){
      let data;try{data=await request.json()}catch{return json({error:"Invalid JSON"},400)}
      const title=String(data.title||"").trim().slice(0,60),body=String(data.body||"").trim().slice(0,4096);
      if(!title||!body)return json({error:"Title and reply text are required"},400);
      await env.DB.prepare("INSERT INTO quick_replies(id,title,body,created_by) VALUES(?,?,?,?)").bind(id("qr"),title,body,session.sub).run();return json({ok:true});
    }
    if(path.startsWith("/api/conversations/")&&path.endsWith("/meta")){
      const cid=decodeURIComponent(path.slice("/api/conversations/".length,-"/meta".length));
      if(request.method==="GET"){
        const meta=await env.DB.prepare("SELECT conversation_id,assigned_to,tags_json,updated_at FROM conversation_meta WHERE conversation_id=?").bind(cid).first();
        const notes=await env.DB.prepare("SELECT id,admin_username,note,created_at FROM conversation_notes WHERE conversation_id=? ORDER BY created_at DESC LIMIT 50").bind(cid).all();
        const admins=await env.DB.prepare("SELECT username FROM admins WHERE is_active=1 ORDER BY username").all();
        return json({meta:meta||{conversation_id:cid,assigned_to:null,tags_json:"[]"},notes:notes.results||[],admins:admins.results||[]});
      }
      if(request.method==="PATCH"){
        let data;try{data=await request.json()}catch{return json({error:"Invalid JSON"},400)}
        const current=await env.DB.prepare("SELECT assigned_to,tags_json FROM conversation_meta WHERE conversation_id=?").bind(cid).first();
        let assigned=current?.assigned_to??null,tags=[];try{tags=JSON.parse(current?.tags_json||"[]")}catch{}
        if(Object.hasOwn(data,"assignedTo")){assigned=data.assignedTo?String(data.assignedTo):null;if(assigned){const a=await env.DB.prepare("SELECT username FROM admins WHERE username=? AND is_active=1").bind(assigned).first();if(!a)return json({error:"Active admin not found"},400)}}
        if(Object.hasOwn(data,"tags")){if(!Array.isArray(data.tags))return json({error:"Tags must be a list"},400);tags=[...new Set(data.tags.map(x=>String(x).trim()).filter(Boolean))].slice(0,12)}
        await env.DB.prepare("INSERT INTO conversation_meta(conversation_id,assigned_to,tags_json,updated_at) VALUES(?,?,?,datetime('now')) ON CONFLICT(conversation_id) DO UPDATE SET assigned_to=excluded.assigned_to,tags_json=excluded.tags_json,updated_at=datetime('now')").bind(cid,assigned,JSON.stringify(tags)).run();return json({ok:true,assignedTo:assigned,tags});
      }
    }
    if(path.startsWith("/api/conversations/")&&path.endsWith("/notes")&&request.method==="POST"){
      const cid=decodeURIComponent(path.slice("/api/conversations/".length,-"/notes".length));let data;try{data=await request.json()}catch{return json({error:"Invalid JSON"},400)}
      const note=String(data.note||"").trim().slice(0,2000);if(!note)return json({error:"Note cannot be empty"},400);
      await env.DB.prepare("INSERT INTO conversation_notes(id,conversation_id,admin_username,note) VALUES(?,?,?,?)").bind(id("note"),cid,session.sub,note).run();return json({ok:true});
    }
    if(request.method==="GET"&&path==="/api/overview"){
      const [contacts,conversations,messages,admins]=await Promise.all([
        env.DB.prepare("SELECT COUNT(*) AS total FROM contacts").first(),
        env.DB.prepare("SELECT COUNT(*) AS total FROM conversations WHERE status='open'").first(),
        env.DB.prepare("SELECT COUNT(*) AS total FROM messages WHERE date(created_at)=date('now')").first(),
        env.DB.prepare("SELECT COUNT(*) AS total FROM admins WHERE is_active=1").first()
      ]);
      return json({contacts:contacts.total,openConversations:conversations.total,messagesToday:messages.total,teamMembers:admins.total});
    }
    if(path.startsWith("/api/admins")){
      if(session.role!=="owner")return json({error:"Owner permission required"},403);
      if(request.method==="GET"&&path==="/api/admins"){
        const {results}=await env.DB.prepare("SELECT id,username,role,is_active,created_at FROM admins ORDER BY CASE role WHEN 'owner' THEN 0 ELSE 1 END,created_at").all();
        return json({admins:results});
      }
      if(request.method==="POST"&&path==="/api/admins"){
        let data;try{data=await request.json()}catch{return json({error:"Invalid JSON"},400)}
        const username=String(data.username||"").trim().toLowerCase(),password=String(data.password||"");
        if(!/^[a-z0-9_]{3,24}$/.test(username))return json({error:"Username must be 3-24 characters: letters, numbers or underscore"},400);
        if(password.length<12)return json({error:"Password must be at least 12 characters"},400);
        const count=await env.DB.prepare("SELECT COUNT(*) AS n FROM admins").first();
        if(count.n>=4)return json({error:"Maximum 4 admin accounts including owner"},409);
        const salt=crypto.getRandomValues(new Uint8Array(16)),hash=await passwordHash(password,salt);
        try{await env.DB.prepare("INSERT INTO admins(id,username,password_hash,password_salt,role,created_at) VALUES(?,?,?,?, 'admin',datetime('now'))").bind(id("adm"),username,hash,b64u(salt)).run();}
        catch(e){if(String(e.message||e).toLowerCase().includes("unique"))return json({error:"Username already exists"},409);throw e;}
        return json({ok:true});
      }
      const adminId=decodeURIComponent(path.slice("/api/admins/".length));
      if(request.method==="PATCH"&&adminId){
        let data;try{data=await request.json()}catch{return json({error:"Invalid JSON"},400)}
        const target=await env.DB.prepare("SELECT id,username,role FROM admins WHERE id=?").bind(adminId).first();
        if(!target)return json({error:"Admin not found"},404);
        if(target.role==="owner")return json({error:"Owner account cannot be changed here"},403);
        if(data.action==="deactivate"||data.action==="activate"){
          await env.DB.prepare("UPDATE admins SET is_active=? WHERE id=?").bind(data.action==="activate"?1:0,adminId).run();
          return json({ok:true});
        }
        if(data.action==="password"){
          const password=String(data.password||"");if(password.length<12)return json({error:"Password must be at least 12 characters"},400);
          const salt=crypto.getRandomValues(new Uint8Array(16)),hash=await passwordHash(password,salt);
          await env.DB.prepare("UPDATE admins SET password_hash=?,password_salt=? WHERE id=?").bind(hash,b64u(salt),adminId).run();
          return json({ok:true});
        }
        if(data.action==="username"){
          const username=String(data.username||"").trim().toLowerCase();
          if(!/^[a-z0-9_]{3,24}$/.test(username))return json({error:"Username must be 3-24 characters: letters, numbers or underscore"},400);
          try{await env.DB.prepare("UPDATE admins SET username=? WHERE id=?").bind(username,adminId).run();}
          catch(e){if(String(e.message||e).toLowerCase().includes("unique"))return json({error:"Username already exists"},409);throw e;}
          return json({ok:true});
        }
        return json({error:"Unsupported action"},400);
      }
      if(request.method==="DELETE"&&adminId){
        const target=await env.DB.prepare("SELECT id,username,role FROM admins WHERE id=?").bind(adminId).first();
        if(!target)return json({error:"Admin not found"},404);
        if(target.role==="owner")return json({error:"Owner account cannot be deleted"},403);
        if(target.id===session.sub)return json({error:"You cannot delete your own account while signed in"},403);
        await env.DB.prepare("DELETE FROM admins WHERE id=?").bind(adminId).run();
        return json({ok:true});
      }
      return json({error:"Not found"},404);
    }
    if(request.method==="POST"&&path.startsWith("/api/conversations/")&&path.endsWith("/media")){
      const conversationId=decodeURIComponent(path.slice("/api/conversations/".length,-"/media".length));
      const target=await env.DB.prepare("SELECT p.wa_id FROM conversations c JOIN contacts p ON p.id=c.contact_id WHERE c.id=?").bind(conversationId).first();
      if(!target?.wa_id)return json({error:"Conversation or WhatsApp recipient not found"},404);
      let form;try{form=await request.formData()}catch{return json({error:"Invalid upload"},400)}
      const file=form.get("file");
      if(!file||typeof file.arrayBuffer!=="function")return json({error:"Choose a file to upload"},400);
      if(file.size<1||file.size>16*1024*1024)return json({error:"File must be smaller than 16 MB"},400);
      try{const result=await sendWhatsAppMedia(env,target.wa_id,conversationId,file,session.sub);return json({ok:true,messageId:result.messages?.[0]?.id||null})}
      catch(error){console.error("WhatsApp media send failed",String(error?.message||error));return json({error:error?.message||"Media send failed"},502)}
    }
    if(path.startsWith("/api/conversations/")&&path.endsWith("/reminders")){
      const conversationId=decodeURIComponent(path.slice("/api/conversations/".length,-"/reminders".length));
      if(request.method==="GET"){
        const {results}=await env.DB.prepare("SELECT id,note,due_at,status,created_at,completed_at FROM followup_reminders WHERE conversation_id=? ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END,due_at ASC LIMIT 50").bind(conversationId).all();
        return json({reminders:results});
      }
      if(request.method==="POST"){
        let data;try{data=await request.json()}catch{return json({error:"Invalid JSON"},400)}
        const note=String(data.note||"").trim().slice(0,240),dueAt=String(data.dueAt||"");
        const date=Date.parse(dueAt);
        if(!note||!Number.isFinite(date))return json({error:"Reminder note and valid date/time are required"},400);
        if(date<Date.now()-60000)return json({error:"Choose a future reminder time"},400);
        const exists=await env.DB.prepare("SELECT id FROM conversations WHERE id=?").bind(conversationId).first();
        if(!exists)return json({error:"Conversation not found"},404);
        const rid=id("rem");
        await env.DB.prepare("INSERT INTO followup_reminders(id,conversation_id,admin_username,note,due_at) VALUES(?,?,?,?,?)").bind(rid,conversationId,session.sub,note,new Date(date).toISOString()).run();
        return json({ok:true,id:rid});
      }
    }
    if(request.method==="PATCH"&&path.startsWith("/api/reminders/")){
      const reminderId=decodeURIComponent(path.slice("/api/reminders/".length));
      let data;try{data=await request.json()}catch{return json({error:"Invalid JSON"},400)}
      if(data.status!=="done"&&data.status!=="pending")return json({error:"Invalid reminder status"},400);
      const result=await env.DB.prepare("UPDATE followup_reminders SET status=?,completed_at=CASE WHEN ?='done' THEN datetime('now') ELSE NULL END WHERE id=?").bind(data.status,data.status,reminderId).run();
      if(!Number(result.meta?.changes||0))return json({error:"Reminder not found"},404);
      return json({ok:true});
    }
    if(path==="/api/notifications"&&request.method==="GET"){
      const {results}=await env.DB.prepare("SELECT id,title,body,sender_name,sender_phone,conversation_id,business,created_at,read_at FROM crm_notifications ORDER BY created_at DESC LIMIT 60").all();
      const unread=await env.DB.prepare("SELECT COUNT(*) AS total FROM crm_notifications WHERE read_at IS NULL").first();
      return json({notifications:results,unread:Number(unread?.total||0)});
    }
    if(path==="/api/notifications/read"&&request.method==="POST"){
      await env.DB.prepare("UPDATE crm_notifications SET read_at=datetime('now') WHERE read_at IS NULL").run();return json({ok:true});
    }
    if(path==="/api/push/public-key"&&request.method==="GET")return json({publicKey:env.VAPID_PUBLIC_KEY||""});
    if(path==="/api/push/subscribe"&&request.method==="POST"){
      let data;try{data=await request.json()}catch{return json({error:"Invalid subscription"},400)}
      const sub=data.subscription||{},endpoint=String(sub.endpoint||"");
      const p256dh=String(sub.keys?.p256dh||""),auth=String(sub.keys?.auth||"");
      if(!endpoint.startsWith("https://")||!p256dh||!auth)return json({error:"Invalid browser push subscription"},400);
      await env.DB.prepare("INSERT INTO push_subscriptions(id,admin_username,endpoint,p256dh,auth) VALUES(?,?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET admin_username=excluded.admin_username,p256dh=excluded.p256dh,auth=excluded.auth").bind(id("push"),session.sub,endpoint,p256dh,auth).run();
      return json({ok:true});
    }
    if(path==="/api/push/subscribe"&&request.method==="DELETE"){
      let data={};try{data=await request.json()}catch{}
      if(data.endpoint)await env.DB.prepare("DELETE FROM push_subscriptions WHERE endpoint=? AND admin_username=?").bind(String(data.endpoint),session.sub).run();
      return json({ok:true});
    }
    if(request.method==="GET"&&path==="/api/contacts"){
      const {results}=await env.DB.prepare("SELECT id,name,phone,wa_id,opt_in_status,created_at FROM contacts ORDER BY COALESCE(name,phone,wa_id) LIMIT 250").all();
      return json({contacts:results});
    }
    if(request.method==="POST"&&path.startsWith("/api/conversations/")&&path.endsWith("/send")){
      if(!env.META_ACCESS_TOKEN||!env.META_PHONE_NUMBER_ID||!env.META_GRAPH_VERSION)return json({error:"WhatsApp API secrets missing. Configure META_ACCESS_TOKEN, META_PHONE_NUMBER_ID and META_GRAPH_VERSION in Cloudflare."},503);
      const conversationId=decodeURIComponent(path.slice("/api/conversations/".length,-"/send".length));
      let data;try{data=await request.json()}catch{return json({error:"Invalid JSON"},400)}
      const body=String(data.text||"").trim();
      if(!body||body.length>4096)return json({error:"Message must contain 1-4096 characters"},400);
      const target=await env.DB.prepare("SELECT p.wa_id FROM conversations c JOIN contacts p ON p.id=c.contact_id WHERE c.id=?").bind(conversationId).first();
      if(!target?.wa_id)return json({error:"Conversation or WhatsApp recipient not found"},404);
      try{const result=await sendWhatsAppText(env,target.wa_id,body,conversationId,session.sub);return json({ok:true,messageId:result.messages?.[0]?.id||null})}
      catch(error){console.error("WhatsApp send failed",String(error?.message||error));return json({error:error?.message||"WhatsApp API rejected the message"},502)}
    }
    if(request.method==="GET"&&path.startsWith("/api/conversations/")&&path.endsWith("/messages")){
      const conversationId=decodeURIComponent(path.slice("/api/conversations/".length,-"/messages".length));
      const {results}=await env.DB.prepare("SELECT id,direction,message_type,body,status,created_at,raw_json FROM messages WHERE conversation_id=? ORDER BY created_at ASC LIMIT 300").bind(conversationId).all();
      await env.DB.prepare("UPDATE conversations SET unread_count=0 WHERE id=?").bind(conversationId).run();
      return json({messages:results});
    }
    if(request.method==="GET"&&path==="/api/conversations"){
      const {results}=await env.DB.prepare(`SELECT c.id,c.status,c.unread_count,c.last_message_at,p.name,p.phone,
        (SELECT body FROM messages m WHERE m.conversation_id=c.id ORDER BY m.created_at DESC LIMIT 1) AS last_message
        FROM conversations c JOIN contacts p ON p.id=c.contact_id ORDER BY COALESCE(c.last_message_at,c.updated_at) DESC LIMIT 100`).all();
      return json({conversations:results});
    }
    return json({error:"Not found"},404);
  }
  if(request.method==="GET"&&env.ASSETS)return env.ASSETS.fetch(request);
  return json({service:"Yaseeni WhatsApp CRM",status:"ready"});
}
export default { async fetch(request,env){try{return await handle(request,env)}catch(error){console.error("CRM request failed",error);const path=new URL(request.url).pathname;return json({error:path==="/api/auth/setup"||path==="/api/auth/login"?(error?.message||"Unknown server error"):"Internal server error"},500)}} };
