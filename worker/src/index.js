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
    env.DB.prepare("CREATE TABLE IF NOT EXISTS push_subscriptions (id TEXT PRIMARY KEY, admin_username TEXT NOT NULL, endpoint TEXT NOT NULL UNIQUE, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS crm_payments (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, reference_id TEXT NOT NULL UNIQUE, payment_link_id TEXT UNIQUE, short_url TEXT, amount_paise INTEGER NOT NULL, currency TEXT NOT NULL DEFAULT 'INR', description TEXT, status TEXT NOT NULL DEFAULT 'created', customer_phone TEXT, razorpay_payload TEXT, created_by TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')))"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS anunoor_products (id TEXT PRIMARY KEY, sku TEXT UNIQUE, name TEXT NOT NULL, category TEXT NOT NULL, brand TEXT, gender TEXT NOT NULL DEFAULT 'Unisex', size TEXT NOT NULL, color TEXT, quantity INTEGER NOT NULL DEFAULT 0, cost_paise INTEGER NOT NULL DEFAULT 0, price_paise INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')))"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS anunoor_stock_movements (id TEXT PRIMARY KEY, product_id TEXT NOT NULL, movement_type TEXT NOT NULL, quantity INTEGER NOT NULL, note TEXT, created_by TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS crm_invoices (id TEXT PRIMARY KEY, invoice_number TEXT NOT NULL UNIQUE, conversation_id TEXT NOT NULL, customer_name TEXT NOT NULL, customer_phone TEXT, business_name TEXT NOT NULL, currency TEXT NOT NULL DEFAULT 'INR', subtotal_paise INTEGER NOT NULL, tax_paise INTEGER NOT NULL DEFAULT 0, total_paise INTEGER NOT NULL, invoice_json TEXT NOT NULL, pdf_base64 TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'issued', created_by TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))"),
  ]);
}

function hex(bytes){return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,"0")).join("");}
function makeInvoicePdf(lines){
  const clean=v=>String(v??"").normalize("NFKD").replace(/[^\x20-\x7E]/g,"?").replace(/\\/g,"\\\\").replace(/\(/g,"\\(").replace(/\)/g,"\\)");
  const commands=["BT","/F1 18 Tf","50 790 Td","("+clean(lines[0])+") Tj","/F1 10 Tf"];
  for(const line of lines.slice(1)){commands.push("0 -22 Td","("+clean(line).slice(0,110)+") Tj")}
  commands.push("ET");
  const stream=commands.join("\n");
  const objs=[
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Length "+stream.length+" >>\nstream\n"+stream+"\nendstream"
  ];
  let pdf="%PDF-1.4\n",offsets=[0];
  for(let i=0;i<objs.length;i++){offsets.push(pdf.length);pdf+=(i+1)+" 0 obj\n"+objs[i]+"\nendobj\n"}
  const xref=pdf.length;pdf+="xref\n0 "+(objs.length+1)+"\n0000000000 65535 f \n";
  for(const off of offsets.slice(1))pdf+=String(off).padStart(10,"0")+" 00000 n \n";
  pdf+="trailer\n<< /Size "+(objs.length+1)+" /Root 1 0 R >>\nstartxref\n"+xref+"\n%%EOF";
  return btoa(unescape(encodeURIComponent(pdf)));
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
    env.DB.prepare("CREATE TABLE IF NOT EXISTS awniyya_booking_sessions (conversation_id TEXT PRIMARY KEY, state_json TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT (datetime('now')))"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS awniyya_travel_enquiries (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, customer_phone TEXT NOT NULL, customer_name TEXT, pickup TEXT, destination TEXT, travel_date TEXT, trip_type TEXT, vehicle_type TEXT, passengers INTEGER, days INTEGER, email TEXT, status TEXT NOT NULL DEFAULT 'new', source TEXT NOT NULL DEFAULT 'whatsapp', created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')))"),
    env.DB.prepare("INSERT OR IGNORE INTO ai_agent_settings(id,enabled,system_prompt) VALUES(1,0,'You are AIR, a helpful WhatsApp customer support assistant. Reply in the customer language. Use only approved business knowledge for business facts. Never invent prices, policies, availability, routes, or booking confirmations.')"),
    env.DB.prepare("INSERT OR IGNORE INTO ai_knowledge(id,title,content,created_by) VALUES('awniyya-website-v1','Awniyya Travels — official website information',?,'system')").bind(AWNIYYA_WEBSITE_KNOWLEDGE)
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
async function sendWhatsAppMenu(env, to, conversationId) {
  if(!env.META_ACCESS_TOKEN||!env.META_PHONE_NUMBER_ID||!env.META_GRAPH_VERSION)throw new Error("WhatsApp API credentials are not configured");
  const graphUrl="https://graph.facebook.com/"+encodeURIComponent(env.META_GRAPH_VERSION)+"/"+encodeURIComponent(env.META_PHONE_NUMBER_ID)+"/messages";
  const interactive={
    type:"list",
    header:{type:"text",text:"AIR | Yaseeni & Awniyya"},
    body:{text:"வணக்கம்! 😊 எங்கள் சேவையைத் தேர்வு செய்யுங்கள். கீழே உள்ள Open Menu பொத்தானை அழுத்தவும்."},
    footer:{text:"Choose one option"},
    action:{button:"Open Menu",sections:[
      {title:"Awniyya Travels",rows:[
        {id:"menu_book_cab",title:"Book a Cab",description:"Taxi, airport pickup and trips"},
        {id:"menu_travel_info",title:"Travel Services",description:"Ask about travel services"},
        {id:"menu_booking_help",title:"Booking Help",description:"Existing booking or enquiry"}
      ]},
      {title:"Yaseeni Support",rows:[
        {id:"menu_yaseeni",title:"Yaseeni Services",description:"Website and general support"},
        {id:"menu_human",title:"Talk to Our Team",description:"Request a team member"}
      ]}
    ]}
  };
  const response=await fetch(graphUrl,{method:"POST",headers:{"authorization":"Bearer "+env.META_ACCESS_TOKEN,"content-type":"application/json"},body:JSON.stringify({messaging_product:"whatsapp",recipient_type:"individual",to,type:"interactive",interactive})});
  const result=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(result.error?.message||"WhatsApp interactive menu was rejected");
  if(conversationId){
    const textBody="AIR: Main menu sent (interactive list)";
    await env.DB.prepare("INSERT INTO messages(id,conversation_id,wa_message_id,direction,message_type,body,status,raw_json) VALUES(?,?,?,'outbound','interactive',?,'sent',?)")
      .bind(id("msg"),conversationId,result.messages?.[0]?.id||null,textBody,JSON.stringify(result)).run();
    await env.DB.prepare("UPDATE conversations SET last_message_at=datetime('now'),updated_at=datetime('now'),status='open' WHERE id=?").bind(conversationId).run();
  }
  console.log("AIR interactive menu sent",JSON.stringify({conversationId,to}));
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
async function runAutoReply(env, value, conversationId) {
  const selection=String(value.interactive?.list_reply?.id||value.interactive?.button_reply?.id||"").trim();
  const body=String(value.text?.body||value.interactive?.list_reply?.title||value.interactive?.button_reply?.title||"").trim();
  if(!body&&!selection){console.log("AIR skipped: empty or unsupported message.");return;}
  await ensureAiTables(env);
  const settings=await env.DB.prepare("SELECT enabled,system_prompt FROM ai_agent_settings WHERE id=1").first();
  if(!settings?.enabled){console.log("AIR skipped: auto-reply is disabled in CRM settings.");return;}
  if(selection==="menu_book_cab"){
    const booking=await handleAwniyyaBooking(env,value,conversationId,"Book cab");
    if(booking.handled)return;
  }
  if(selection==="menu_travel_info"){
    await sendWhatsAppText(env,value.from,"Awniyya Travels-க்கு வரவேற்கிறோம்! 😊 Cab booking, airport pickup/drop மற்றும் பயண enquiry-க்கு உதவுகிறோம். Booking தொடங்க Book a Cab-ஐ தேர்வு செய்யுங்கள் அல்லது MENU என அனுப்புங்கள்.",conversationId,"AIR");
    await sendWhatsAppMenu(env,value.from,conversationId);
    return;
  }
  if(selection==="menu_booking_help"){
    await sendWhatsAppText(env,value.from,"உங்கள் ஏற்கனவே உள்ள booking / enquiry பற்றி உதவி வேண்டுமா? உங்கள் booking reference அல்லது பயணத் தேதி மற்றும் பெயரை அனுப்புங்கள். எங்கள் குழு சரிபார்த்து உதவும்.",conversationId,"AIR");
    return;
  }
  if(selection==="menu_yaseeni"){
    await sendWhatsAppText(env,value.from,"Yaseeni Support-க்கு வரவேற்கிறோம்! 😊 உங்கள் கேள்வியை எழுதுங்கள். எங்களிடம் பயிற்சி அளிக்கப்பட்ட தகவல்களின் அடிப்படையில் உதவுகிறேன்.",conversationId,"AIR");
    return;
  }
  if(selection==="menu_human"){
    await sendWhatsAppText(env,value.from,"எங்கள் குழுவினர் உங்களைத் தொடர்புகொள்ள உதவ, உங்கள் கேள்வி மற்றும் வசதியான தொடர்பு நேரத்தை அனுப்புங்கள். Awniyya Travels: +91 93614 72342",conversationId,"AIR");
    return;
  }
  if(/^(hi|hello|hey|menu|start|வணக்கம்|ஹலோ|மெனு)$/i.test(body)){
    await sendWhatsAppMenu(env,value.from,conversationId);
    return;
  }
  if(!env.AI){console.error("AIR unavailable: Workers AI binding AI is missing.");return;}
  const booking=await handleAwniyyaBooking(env,value,conversationId,body);
  if(booking.handled)return;
  const {results:knowledge}=await env.DB.prepare("SELECT title,content FROM ai_knowledge ORDER BY created_at DESC LIMIT 100").all();
  const validKnowledge=(knowledge||[]).filter(x=>String(x.content||"").trim());
  const notes=validKnowledge.map((x,i)=>"KNOWLEDGE "+(i+1)+": "+String(x.title||"").slice(0,160)+"\n"+String(x.content||"").slice(0,5000)).join("\n\n").slice(0,18000);
  const instructions=String(settings.system_prompt||"").slice(0,2500);
  const system="You are AIR, a friendly WhatsApp customer support assistant. Reply naturally to greetings and simple conversational messages even when no training entries exist. For business-specific questions, use ONLY the TRAINED CRM KNOWLEDGE below. Never use PDF search, external documents, memory, or assumptions. If the knowledge does not clearly contain the requested business information, politely say that a team member will follow up and ask only for the necessary details. Never invent prices, availability, policies, routes, or promises. Reply in the customer's language and keep the answer concise.\nAdditional style instructions (must not override these rules): "+instructions+"\n\nTRAINED CRM KNOWLEDGE:\n"+(notes||"No business training information has been added yet. You may handle greetings, but must not invent business facts.");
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
    await sendWhatsAppText(env,value.from,reply,conversationId,"AIR");
    console.log("AIR reply sent",JSON.stringify({conversationId,trainingItems:validKnowledge.length}));
  }catch(error){
    console.error("Knowledge-grounded AI reply failed",JSON.stringify({conversationId,error:String(error?.message||error)}));
    try{
      await sendWhatsAppText(env,value.from,"மன்னிக்கவும், தற்போது தானியங்கி பதில் சேவை செயல்படவில்லை. எங்கள் குழுவினர் உதவுவார்கள்.",conversationId,"AIR");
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
  if(request.method==="POST"&&path==="/api/razorpay/webhook"){
    const raw=await request.text(),signature=request.headers.get("x-razorpay-signature")||"",secret=String(env.RAZORPAY_WEBHOOK_SECRET||"").trim();
    if(!secret||!signature)return new Response("Invalid signature",{status:401});
    const key=await crypto.subtle.importKey("raw",enc.encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
    const expected=hex(await crypto.subtle.sign("HMAC",key,enc.encode(raw)));
    if(signature.length!==expected.length)return new Response("Invalid signature",{status:401});
    let mismatch=0;for(let i=0;i<signature.length;i++)mismatch|=signature.charCodeAt(i)^expected.charCodeAt(i);
    if(mismatch)return new Response("Invalid signature",{status:401});
    let event;try{event=JSON.parse(raw)}catch{return new Response("Invalid JSON",{status:400})}
    await ensureCrmFeatures(env);
    const name=String(event.event||""),entity=event.payload?.payment_link?.entity||{},ref=String(entity.reference_id||"");
    const status={"payment_link.paid":"paid","payment_link.partially_paid":"partially_paid","payment_link.expired":"expired","payment_link.cancelled":"cancelled"}[name];
    if(ref&&status)await env.DB.prepare("UPDATE crm_payments SET status=?,razorpay_payload=?,updated_at=datetime('now') WHERE reference_id=?").bind(status,raw,ref).run();
    return new Response("EVENT_RECEIVED",{status:200});
  }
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
        if(saved.inserted&&(message.type==="text"||message.type==="interactive")){
          try{await runAutoReply(env,{...message,contacts:value.contacts},saved.conversationId)}
          catch(error){console.error("AI auto-reply failed",JSON.stringify({messageId:message.id,error:String(error?.message||error)}))}
        }else if(!saved.inserted){
          console.log("AIR skipped: duplicate or unpersisted inbound message.",JSON.stringify({messageId:message.id||null}));
        }else{
          console.log("AIR skipped: supported auto-reply currently handles text messages only.",JSON.stringify({messageId:message.id||null,type:message.type||null}));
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
  if(path.startsWith("/api/")){
    const session=await readSession(request,env);
    if(!session)return json({error:"Unauthorized"},401);
    await ensureCrmFeatures(env);
    if(request.method==="POST"&&/^\/api\/conversations\/[^/]+\/payment-link$/.test(path)){
      if(!env.RAZORPAY_KEY_ID||!env.RAZORPAY_KEY_SECRET)return json({error:"Razorpay API keys are not configured."},503);
      const match=path.match(/^\/api\/conversations\/([^/]+)\/payment-link$/),conversationId=decodeURIComponent(match[1]);
      let data;try{data=await request.json()}catch{return json({error:"Invalid JSON"},400)}
      const amount=Number(data.amount),description=String(data.description||"Payment").trim().slice(0,180);
      if(!Number.isFinite(amount)||amount<=0||amount>10000000||Math.round(amount*100)!==amount*100)return json({error:"Enter a valid INR amount with up to 2 decimals."},400);
      const customer=await env.DB.prepare("SELECT p.wa_id,p.phone,p.name FROM conversations c JOIN contacts p ON p.id=c.contact_id WHERE c.id=?").bind(conversationId).first();
      if(!customer?.wa_id)return json({error:"Conversation or WhatsApp recipient not found."},404);
      const amountPaise=Math.round(amount*100),reference="crm"+crypto.randomUUID().replaceAll("-","").slice(0,30);
      const auth=btoa(String(env.RAZORPAY_KEY_ID)+":"+String(env.RAZORPAY_KEY_SECRET));
      const payload={amount:amountPaise,currency:"INR",accept_partial:false,reference_id:reference,description,customer:{name:String(customer.name||"Customer").slice(0,80),contact:String(customer.phone||customer.wa_id).replace(/[^0-9+]/g,"")},notify:{sms:false,email:false},reminder_enable:false};
      const response=await fetch("https://api.razorpay.com/v1/payment_links",{method:"POST",headers:{authorization:"Basic "+auth,"content-type":"application/json"},body:JSON.stringify(payload)});
      const result=await response.json().catch(()=>({}));
      if(!response.ok||!result.short_url)return json({error:result.error?.description||"Razorpay could not create the link."},502);
      const paymentId=id("pay");
      await env.DB.prepare("INSERT INTO crm_payments(id,conversation_id,reference_id,payment_link_id,short_url,amount_paise,currency,description,status,customer_phone,razorpay_payload,created_by) VALUES(?,?,?,?,?,?,?,?,'created',?,?,?)").bind(paymentId,conversationId,reference,String(result.id),String(result.short_url),amountPaise,"INR",description,String(customer.phone||customer.wa_id),JSON.stringify(result),session.sub).run();
      try{await sendWhatsAppText(env,customer.wa_id,"Payment Request\n"+description+"\nAmount: ₹"+amount.toFixed(2)+"\nPay securely: "+result.short_url,conversationId,session.sub)}
      catch(error){return json({ok:true,paymentId,shortUrl:result.short_url,warning:"Link created; WhatsApp send failed. Share the link manually."})}
      return json({ok:true,paymentId,shortUrl:result.short_url,amount});
    }
    if(request.method==="GET"&&path==="/api/payments"){
      const {results}=await env.DB.prepare("SELECT id,conversation_id,short_url,amount_paise,currency,description,status,customer_phone,created_at FROM crm_payments ORDER BY created_at DESC LIMIT 100").all();
      return json({payments:results||[]});
    }
    if(path==="/api/anunoor/products"&&request.method==="GET"){
      const {results}=await env.DB.prepare("SELECT id,sku,name,category,brand,gender,size,color,quantity,cost_paise,price_paise FROM anunoor_products ORDER BY category,name,size").all();
      return json({products:results||[]});
    }
    if(path==="/api/anunoor/products"&&request.method==="POST"){
      let data;try{data=await request.json()}catch{return json({error:"Invalid JSON"},400)}
      const name=String(data.name||"").trim().slice(0,120),category=String(data.category||"").trim().slice(0,60),size=String(data.size||"").trim().slice(0,20);
      const quantity=Number(data.quantity??0),price=Number(data.price??0),cost=Number(data.cost??0);
      if(!name||!category||!size||!Number.isInteger(quantity)||quantity<0||!Number.isFinite(price)||price<0||!Number.isFinite(cost)||cost<0)return json({error:"Enter product, category, size, valid stock and INR prices."},400);
      const productId=id("anu"),sku=String(data.sku||("ANU-"+crypto.randomUUID().slice(0,8).toUpperCase())).trim().slice(0,40);
      try{
        await env.DB.prepare("INSERT INTO anunoor_products(id,sku,name,category,brand,gender,size,color,quantity,cost_paise,price_paise) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
          .bind(productId,sku,name,category,String(data.brand||"").trim().slice(0,80),String(data.gender||"Unisex").slice(0,20),size,String(data.color||"").trim().slice(0,40),quantity,Math.round(cost*100),Math.round(price*100)).run();
        if(quantity>0)await env.DB.prepare("INSERT INTO anunoor_stock_movements(id,product_id,movement_type,quantity,note,created_by) VALUES(?,?,'opening',?,'Opening stock',?)").bind(id("stk"),productId,quantity,session.sub).run();
      }catch(error){return json({error:String(error?.message||"Could not save product")},409)}
      return json({ok:true,id:productId,sku});
    }
    if(/^\/api\/anunoor\/products\/[^/]+\/stock$/.test(path)&&request.method==="POST"){
      let data;try{data=await request.json()}catch{return json({error:"Invalid JSON"},400)}
      const productId=decodeURIComponent(path.split("/")[4]),quantity=Number(data.quantity),type=String(data.type||"add"),note=String(data.note||"").trim().slice(0,160);
      if(!Number.isInteger(quantity)||quantity<=0||!["add","remove"].includes(type))return json({error:"Enter valid stock quantity."},400);
      const product=await env.DB.prepare("SELECT quantity FROM anunoor_products WHERE id=?").bind(productId).first();
      if(!product)return json({error:"Product not found."},404);
      const next=type==="add"?Number(product.quantity)+quantity:Number(product.quantity)-quantity;
      if(next<0)return json({error:"Stock cannot become negative."},400);
      await env.DB.batch([
        env.DB.prepare("UPDATE anunoor_products SET quantity=?,updated_at=datetime('now') WHERE id=?").bind(next,productId),
        env.DB.prepare("INSERT INTO anunoor_stock_movements(id,product_id,movement_type,quantity,note,created_by) VALUES(?,?,?,?,?,?)").bind(id("stk"),productId,type,quantity,note,session.sub)
      ]);
      return json({ok:true,quantity:next});
    }
    if(request.method==="POST"&&/^\/api\/conversations\/[^/]+\/invoice$/.test(path)){
      const match=path.match(/^\/api\/conversations\/([^/]+)\/invoice$/),conversationId=decodeURIComponent(match[1]);
      let data;try{data=await request.json()}catch{return json({error:"Invalid JSON"},400)}
      const business=String(data.businessName||"Yaseeni").trim().slice(0,100);
      const items=Array.isArray(data.items)?data.items.slice(0,20):[];
      if(!items.length)return json({error:"Add at least one invoice item."},400);
      let subtotal=0;const normalized=[];
      for(const item of items){
        const description=String(item.description||"").trim().slice(0,120),qty=Number(item.quantity),rate=Number(item.rate);
        if(!description||!Number.isFinite(qty)||qty<=0||qty>10000||!Number.isFinite(rate)||rate<0||rate>10000000)return json({error:"Check item description, quantity and rate."},400);
        const line=Math.round(qty*rate*100);subtotal+=line;normalized.push({description,quantity:qty,rate,totalPaise:line});
      }
      const taxPercent=Number(data.taxPercent||0);
      if(!Number.isFinite(taxPercent)||taxPercent<0||taxPercent>100)return json({error:"Tax percentage must be between 0 and 100."},400);
      const tax=Math.round(subtotal*taxPercent/100),total=subtotal+tax;
      const customer=await env.DB.prepare("SELECT p.wa_id,p.phone,p.name FROM conversations c JOIN contacts p ON p.id=c.contact_id WHERE c.id=?").bind(conversationId).first();
      if(!customer?.wa_id)return json({error:"Conversation or WhatsApp recipient not found."},404);
      const invoiceId=id("inv"),invoicePrefix=business.toUpperCase()==="ANUNOOR"?"ANU":"YS",invoiceNumber=invoicePrefix+"-"+new Date().toISOString().slice(0,10).replace(/-/g,"")+"-"+crypto.randomUUID().slice(0,6).toUpperCase();
      const customerName=String(data.customerName||customer.name||"Customer").trim().slice(0,100);
      const invoice={invoiceNumber,businessName:business,customerName,customerPhone:String(customer.phone||customer.wa_id),date:new Date().toISOString().slice(0,10),currency:"INR",items:normalized,subtotalPaise:subtotal,taxPercent,taxPaise:tax,totalPaise:total};
      const fmt=n=>"INR "+(n/100).toFixed(2);
      const lines=[business+" - INVOICE","Invoice No: "+invoiceNumber,"Date: "+invoice.date,"Bill To: "+customerName,"WhatsApp: "+invoice.customerPhone,"----------------------------------------------"];
      normalized.forEach((it,i)=>lines.push((i+1)+". "+it.description+" | Qty "+it.quantity+" | Rate "+fmt(Math.round(it.rate*100))+" | "+fmt(it.totalPaise)));
      lines.push("----------------------------------------------","Subtotal: "+fmt(subtotal),"Tax ("+taxPercent+"%): "+fmt(tax),"TOTAL: "+fmt(total),"Thank you for your business.");
      const pdfBase64=makeInvoicePdf(lines);
      await env.DB.prepare("INSERT INTO crm_invoices(id,invoice_number,conversation_id,customer_name,customer_phone,business_name,currency,subtotal_paise,tax_paise,total_paise,invoice_json,pdf_base64,created_by) VALUES(?,?,?,?,? ,?,'INR',?,?,?,?,?,?)")
        .bind(invoiceId,invoiceNumber,conversationId,customerName,invoice.customerPhone,business,subtotal,tax,total,JSON.stringify(invoice),pdfBase64,session.sub).run();
      try{
        const binary=Uint8Array.from(atob(pdfBase64),ch=>ch.charCodeAt(0));
        const file=new File([binary],invoiceNumber+".pdf",{type:"application/pdf"});
        await sendWhatsAppMedia(env,customer.wa_id,conversationId,file,session.sub);
        await sendWhatsAppText(env,customer.wa_id,"Invoice "+invoiceNumber+" has been issued. Total: "+fmt(total)+". Thank you!",conversationId,session.sub);
      }catch(error){console.error("Invoice saved but WhatsApp delivery failed",String(error?.message||error));return json({ok:true,invoiceId,invoiceNumber,totalPaise:total,warning:"Invoice saved in CRM, but WhatsApp delivery failed. Retry or download from invoice history."})}
      return json({ok:true,invoiceId,invoiceNumber,totalPaise:total});
    }
    const invoicePdfMatch=path.match(/^\/api\/invoices\/([^/]+)\/pdf$/);
    if(request.method==="GET"&&invoicePdfMatch){
      const row=await env.DB.prepare("SELECT invoice_number,pdf_base64 FROM crm_invoices WHERE id=?").bind(decodeURIComponent(invoicePdfMatch[1])).first();
      if(!row)return json({error:"Invoice not found."},404);
      const bytes=Uint8Array.from(atob(row.pdf_base64),ch=>ch.charCodeAt(0));
      return new Response(bytes,{headers:{"content-type":"application/pdf","content-disposition":"inline; filename="+JSON.stringify(row.invoice_number+".pdf"),"cache-control":"private, no-store"}});
    }
    if(request.method==="GET"&&path==="/api/invoices"){
      const {results}=await env.DB.prepare("SELECT id,invoice_number,conversation_id,customer_name,customer_phone,business_name,total_paise,status,created_at FROM crm_invoices ORDER BY created_at DESC LIMIT 100").all();
      return json({invoices:results||[]});
    }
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
        const settings=await env.DB.prepare("SELECT enabled,system_prompt,updated_by,updated_at FROM ai_agent_settings WHERE id=1").first();
        return json({settings:settings||{enabled:0,system_prompt:""}});
      }
      if(request.method==="PATCH"){
        let data;try{data=await request.json()}catch{return json({error:"Invalid JSON"},400)}
        if(session.role!=="owner")return json({error:"Only the owner can change AI agent settings"},403);
        const enabled=data.enabled===true||data.enabled===1?1:0;
        const systemPrompt=String(data.systemPrompt||"").trim().slice(0,4000);
        await env.DB.prepare("UPDATE ai_agent_settings SET enabled=?,system_prompt=?,updated_by=?,updated_at=datetime('now') WHERE id=1").bind(enabled,systemPrompt||"You are a helpful, polite WhatsApp customer support assistant. Reply in the customer's language. Use only trained knowledge for business facts; if unsure, ask a human team member to follow up.",session.sub).run();
        return json({ok:true,enabled});
      }
    }
    if(path==="/api/ai/knowledge"){
      await ensureAiTables(env);
      if(request.method==="GET"){
        const {results}=await env.DB.prepare("SELECT id,title,content,created_by,created_at FROM ai_knowledge ORDER BY created_at DESC LIMIT 100").all();
        return json({knowledge:results});
      }
      if(request.method==="POST"){
        let data;try{data=await request.json()}catch{return json({error:"Invalid JSON"},400)}
        const title=String(data.title||"").trim().slice(0,120),content=String(data.content||"").trim().slice(0,12000);
        if(!title||!content)return json({error:"Enter a title and training content"},400);
        const count=await env.DB.prepare("SELECT COUNT(*) AS n FROM ai_knowledge").first();
        if(Number(count?.n||0)>=200)return json({error:"Training limit reached (200 entries)"},409);
        await env.DB.prepare("INSERT INTO ai_knowledge(id,title,content,created_by) VALUES(?,?,?,?)").bind(id("know"),title,content,session.sub).run();
        return json({ok:true});
      }
      if(request.method==="DELETE"){
        let data;try{data=await request.json()}catch{return json({error:"Invalid JSON"},400)}
        if(!data.id)return json({error:"Knowledge ID required"},400);
        await env.DB.prepare("DELETE FROM ai_knowledge WHERE id=?").bind(String(data.id)).run();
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
