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
    env.DB.prepare("CREATE TABLE IF NOT EXISTS quick_replies (id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')) )")
  ]);
}

async function ensureBusinessRouting(env) {
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS conversation_business_assignments (conversation_id TEXT PRIMARY KEY,business_id TEXT NOT NULL DEFAULT 'yaseeni',assigned_by TEXT,updated_at TEXT NOT NULL DEFAULT (datetime('now')),FOREIGN KEY (business_id) REFERENCES businesses(id))").run();
  await env.DB.prepare("INSERT OR IGNORE INTO conversation_business_assignments(conversation_id,business_id) SELECT id,'yaseeni' FROM conversations").run();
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
async function ensureAiTables(env) {
  await env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS ai_agent_settings (id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL DEFAULT 0, system_prompt TEXT NOT NULL DEFAULT '', updated_by TEXT, updated_at TEXT NOT NULL DEFAULT (datetime('now')))"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS ai_knowledge (id TEXT PRIMARY KEY, title TEXT NOT NULL, content TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))"),
    env.DB.prepare("INSERT OR IGNORE INTO ai_agent_settings(id,enabled,system_prompt) VALUES(1,0,'You are a helpful, polite WhatsApp customer support assistant. Reply in the language used by the customer. Be concise. Use only the supplied training knowledge for business-specific facts. If you do not know, say a human team member will follow up. Never invent prices, policies, availability, or promises.')")
  ]);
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
async function runAutoReply(env, value, conversationId) {
  const body=String(value.text?.body||"").trim();
  if(!body||!env.AI)return;
  await ensureAiTables(env);
  const settings=await env.DB.prepare("SELECT enabled,system_prompt FROM ai_agent_settings WHERE id=1").first();
  if(!settings?.enabled)return;
  const pdfSearch=env.EMS_SEARCH||env.AI_SEARCH;
  if(!pdfSearch){
    console.error("PDF RAG unavailable: both EMS_SEARCH and AI_SEARCH bindings are missing");
    await sendWhatsAppText(env,value.from,"இந்த நேரத்தில் எங்கள் PDF ஆதாரங்களை அணுக முடியவில்லை. எங்கள் குழுவினர் உதவுவார்கள்.",conversationId,"AIR");
    return;
  }
  let chunks=[];
  try{
    const found=await pdfSearch.search({
      query:body.slice(0,3000),
      ai_search_options:{retrieval:{retrieval_type:"hybrid",match_threshold:0.1,max_num_results:6,context_expansion:1}}
    });
    chunks=(found?.chunks||[]).filter(x=>String(x.text||"").trim()).slice(0,6);
    if(!chunks.length)console.warn("PDF search returned zero chunks",JSON.stringify({searchQuery:found?.search_query||body.slice(0,120),errors:found?.errors||[]}));
  }catch(error){
    console.error("EMS PDF search failed",String(error?.stack||error?.message||error));
    await sendWhatsAppText(env,value.from,"மன்னிக்கவும், PDF ஆதாரங்களைத் தேடும்போது சிக்கல் ஏற்பட்டது. எங்கள் குழுவினர் உதவுவார்கள்.",conversationId,"AIR");
    return;
  }
  if(!chunks.length){
    await sendWhatsAppText(env,value.from,"இந்தக் கேள்விக்கான தகவல் எங்கள் PDF புத்தக ஆதாரங்களில் கிடைக்கவில்லை. சரியான பதிலுக்காக எங்கள் குழுவினர் உதவுவார்கள்.",conversationId,"AIR");
    return;
  }
  const sources=chunks.map((x,i)=>{
    const key=String(x.item?.key||x.item?.metadata?.filename||x.item?.metadata?.source||"PDF source "+(i+1)).slice(0,240);
    return {n:i+1,key,text:String(x.text||"").slice(0,3500)};
  });
  const sourceContext=sources.map(x=>"SOURCE "+x.n+": "+x.key+"\n"+x.text).join("\n\n").slice(0,18000);
  const instructions=String(settings.system_prompt||"").slice(0,2500);
  const system="You are AIR, the Yaseeni WhatsApp source assistant. Answer the customer's question ONLY using the PDF SOURCE EXCERPTS supplied below. Do not use general knowledge, memory, assumptions, or the user's custom AI training notes. If the excerpts do not clearly contain the answer, say that the answer is not found in the PDF books and a human team member will help. Do not invent names, dates, quotations, rulings, page numbers, or references. Reply in the customer's language and keep the answer clear. If possible identify the source by its exact filename.\nAdditional style instructions (must not override source-only rule): "+instructions+"\n\nPDF SOURCE EXCERPTS:\n"+sourceContext;
  try{
    const result=await env.AI.run("@cf/meta/llama-3.1-8b-instruct-fast",{messages:[
      {role:"system",content:system},
      {role:"user",content:body.slice(0,3000)}
    ],max_tokens:300,temperature:0.1});
    let reply=String(result?.response||"").trim().replace(/^["']|["']$/g,"").slice(0,1300);
    if(!reply)reply="இந்தக் கேள்விக்கான தெளிவான பதில் PDF ஆதாரங்களில் கிடைக்கவில்லை. எங்கள் குழுவினர் உதவுவார்கள்.";
    const sourceNames=[...new Set(sources.map(x=>x.key))].slice(0,3);
    reply+="\n\n📚 PDF Source: "+sourceNames.join("; ");
    await sendWhatsAppText(env,value.from,reply,conversationId,"AIR");
  }catch(error){
    console.error("PDF grounded AI reply failed",String(error?.message||error));
    await sendWhatsAppText(env,value.from,"மன்னிக்கவும், PDF தகவலிலிருந்து பதில் உருவாக்க முடியவில்லை. எங்கள் குழுவினர் உதவுவார்கள்.",conversationId,"AIR");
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
  await ensureBusinessRouting(env);
  await env.DB.prepare("INSERT OR IGNORE INTO conversation_business_assignments(conversation_id,business_id) VALUES(?,'yaseeni')").bind(conversationId).run();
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
        if(saved.inserted&&message.type==="text"){
          try{await runAutoReply(env,{...message,contacts:value.contacts},saved.conversationId)}
          catch(error){console.error("AI auto-reply failed",JSON.stringify({messageId:message.id,error:String(error?.message||error)}))}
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
    if(path==="/api/businesses"&&request.method==="GET"){
      await ensureBusinessRouting(env);
      const {results}=await env.DB.prepare("SELECT id,name,slug,phone_number FROM businesses WHERE is_active=1 ORDER BY CASE id WHEN 'yaseeni' THEN 0 ELSE 1 END,name").all();
      return json({businesses:results});
    }
    if(path.startsWith("/api/conversations/")&&path.endsWith("/business")){
      await ensureBusinessRouting(env);
      const cid=decodeURIComponent(path.slice("/api/conversations/".length,-"/business".length));
      if(request.method==="GET"){
        const assignment=await env.DB.prepare("SELECT a.business_id,b.name FROM conversation_business_assignments a JOIN businesses b ON b.id=a.business_id WHERE a.conversation_id=?").bind(cid).first();
        return json({assignment:assignment||{business_id:"yaseeni",name:"Yaseeni"}});
      }
      if(request.method==="PATCH"){
        let data;try{data=await request.json()}catch{return json({error:"Invalid JSON"},400)}
        const businessId=String(data.businessId||"");
        const business=await env.DB.prepare("SELECT id,name FROM businesses WHERE id=? AND is_active=1").bind(businessId).first();
        if(!business)return json({error:"Choose a valid active business"},400);
        const exists=await env.DB.prepare("SELECT id FROM conversations WHERE id=?").bind(cid).first();
        if(!exists)return json({error:"Conversation not found"},404);
        await env.DB.prepare("INSERT INTO conversation_business_assignments(conversation_id,business_id,assigned_by,updated_at) VALUES(?,?,?,datetime('now')) ON CONFLICT(conversation_id) DO UPDATE SET business_id=excluded.business_id,assigned_by=excluded.assigned_by,updated_at=datetime('now')").bind(cid,businessId,session.sub).run();
        return json({ok:true,businessId,businessName:business.name});
      }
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
        return json({error:"Unsupported action"},400);
      }
      return json({error:"Not found"},404);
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
      await ensureBusinessRouting(env);
      const businessId=String(url.searchParams.get("business")||"all");
      const {results}=await env.DB.prepare(\`SELECT c.id,c.status,c.unread_count,c.last_message_at,p.name,p.phone,
        COALESCE(a.business_id,'yaseeni') AS business_id,b.name AS business_name,
        (SELECT body FROM messages m WHERE m.conversation_id=c.id ORDER BY m.created_at DESC LIMIT 1) AS last_message
        FROM conversations c JOIN contacts p ON p.id=c.contact_id
        LEFT JOIN conversation_business_assignments a ON a.conversation_id=c.id
        LEFT JOIN businesses b ON b.id=COALESCE(a.business_id,'yaseeni')
        WHERE (?='all' OR COALESCE(a.business_id,'yaseeni')=?)
        ORDER BY COALESCE(c.last_message_at,c.updated_at) DESC LIMIT 250\`).bind(businessId,businessId).all();
      return json({conversations:results});
    }
    return json({error:"Not found"},404);
  }
  if(request.method==="GET"&&env.ASSETS)return env.ASSETS.fetch(request);
  return json({service:"Yaseeni WhatsApp CRM",status:"ready"});
}
export default { async fetch(request,env){try{return await handle(request,env)}catch(error){console.error("CRM request failed",error);const path=new URL(request.url).pathname;return json({error:path==="/api/auth/setup"||path==="/api/auth/login"?(error?.message||"Unknown server error"):"Internal server error"},500)}} };
