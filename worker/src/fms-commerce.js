import regeneratorRuntime from "regenerator-runtime";
globalThis.regeneratorRuntime = regeneratorRuntime;
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
// Product photos are stored as validated, compressed JPEG data URLs and rendered by the storefront.
const enc = new TextEncoder();
const json = (data,status=200,extraHeaders={})=>new Response(JSON.stringify(data),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store",...extraHeaders}});
const uid = (p)=>p+"_"+crypto.randomUUID();
const money = (n)=>Math.round(Number(n)*100)/100;
async function init(env){
 await env.DB.batch([
  env.DB.prepare("CREATE TABLE IF NOT EXISTS fms_products(id TEXT PRIMARY KEY,division TEXT NOT NULL,name TEXT NOT NULL,sku TEXT UNIQUE,description TEXT,image_url TEXT,unit TEXT NOT NULL DEFAULT 'piece',price_paise INTEGER NOT NULL,base_weight_grams INTEGER NOT NULL DEFAULT 500,price_ready INTEGER NOT NULL DEFAULT 1,stock_qty INTEGER NOT NULL DEFAULT 0,is_active INTEGER NOT NULL DEFAULT 1,created_at TEXT NOT NULL DEFAULT(datetime('now')))"),
  env.DB.prepare("CREATE TABLE IF NOT EXISTS fms_store_settings(setting_key TEXT PRIMARY KEY,setting_value TEXT NOT NULL,updated_at TEXT NOT NULL DEFAULT(datetime('now')))") ,
  env.DB.prepare("CREATE TABLE IF NOT EXISTS fms_orders(id TEXT PRIMARY KEY,reference TEXT NOT NULL UNIQUE,customer_name TEXT NOT NULL,customer_phone TEXT NOT NULL,customer_address TEXT,division TEXT NOT NULL,subtotal_paise INTEGER NOT NULL,total_paise INTEGER NOT NULL,currency TEXT NOT NULL DEFAULT 'INR',status TEXT NOT NULL DEFAULT 'pending_payment',payment_status TEXT NOT NULL DEFAULT 'unpaid',razorpay_order_id TEXT,razorpay_payment_id TEXT,invoice_number TEXT UNIQUE,source TEXT NOT NULL DEFAULT 'web',created_at TEXT NOT NULL DEFAULT(datetime('now')),updated_at TEXT NOT NULL DEFAULT(datetime('now')))"),
  env.DB.prepare("CREATE TABLE IF NOT EXISTS fms_order_items(id TEXT PRIMARY KEY,order_id TEXT NOT NULL REFERENCES fms_orders(id) ON DELETE CASCADE,product_id TEXT NOT NULL,product_name TEXT NOT NULL,sku TEXT,unit TEXT NOT NULL,quantity INTEGER NOT NULL,weight_grams INTEGER NOT NULL DEFAULT 500,unit_price_paise INTEGER NOT NULL,line_total_paise INTEGER NOT NULL)"),
  env.DB.prepare("CREATE TABLE IF NOT EXISTS fms_payment_events(id TEXT PRIMARY KEY,order_id TEXT NOT NULL,event_type TEXT NOT NULL,payment_id TEXT,payload_json TEXT,created_at TEXT NOT NULL DEFAULT(datetime('now')))"),
  env.DB.prepare("CREATE TABLE IF NOT EXISTS fms_customers(id TEXT PRIMARY KEY,full_name TEXT NOT NULL DEFAULT '',email TEXT UNIQUE,phone TEXT UNIQUE,email_verified INTEGER NOT NULL DEFAULT 0,phone_verified INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL DEFAULT(datetime('now')),updated_at TEXT NOT NULL DEFAULT(datetime('now')))"),
  env.DB.prepare("CREATE TABLE IF NOT EXISTS fms_customer_addresses(id TEXT PRIMARY KEY,customer_id TEXT NOT NULL REFERENCES fms_customers(id) ON DELETE CASCADE,label TEXT NOT NULL DEFAULT 'Home',full_name TEXT NOT NULL,phone TEXT NOT NULL,address TEXT NOT NULL,is_default INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL DEFAULT(datetime('now')),updated_at TEXT NOT NULL DEFAULT(datetime('now')))"),
  env.DB.prepare("CREATE TABLE IF NOT EXISTS fms_customer_otps(id TEXT PRIMARY KEY,identifier TEXT NOT NULL,channel TEXT NOT NULL,otp_hash TEXT NOT NULL,expires_at TEXT NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL DEFAULT(datetime('now')))"),
  env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_fms_customer_otps_identifier ON fms_customer_otps(identifier,channel,created_at DESC)"),
  env.DB.prepare("CREATE TABLE IF NOT EXISTS fms_customer_sessions(token_hash TEXT PRIMARY KEY,customer_id TEXT NOT NULL,expires_at TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT(datetime('now')))"),
  env.DB.prepare("CREATE TABLE IF NOT EXISTS fms_customer_carts(owner_key TEXT PRIMARY KEY,owner_type TEXT NOT NULL,items_json TEXT NOT NULL DEFAULT '[]',updated_at TEXT NOT NULL DEFAULT(datetime('now')))"),
  env.DB.prepare("CREATE TABLE IF NOT EXISTS fms_customer_activity(id TEXT PRIMARY KEY,customer_id TEXT,guest_key TEXT,event_type TEXT NOT NULL,query_text TEXT,product_id TEXT,created_at TEXT NOT NULL DEFAULT(datetime('now')))"),
  env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_fms_customer_activity ON fms_customer_activity(customer_id,created_at DESC)"),
  env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_fms_orders_created ON fms_orders(created_at DESC)")
 ]);
 const productCols0=await env.DB.prepare("PRAGMA table_info(fms_products)").all();
 if(!(productCols0.results||[]).some(x=>x.name==="image_url"))await env.DB.prepare("ALTER TABLE fms_products ADD COLUMN image_url TEXT").run();
 const orderCols=await env.DB.prepare("PRAGMA table_info(fms_orders)").all();
 const orderColNames=new Set((orderCols.results||[]).map(x=>x.name));
 if(!orderColNames.has("customer_id"))await env.DB.prepare("ALTER TABLE fms_orders ADD COLUMN customer_id TEXT").run();
 if(!orderColNames.has("guest_key"))await env.DB.prepare("ALTER TABLE fms_orders ADD COLUMN guest_key TEXT").run();
 const productCols=await env.DB.prepare("PRAGMA table_info(fms_products)").all();
 const productColNames=new Set((productCols.results||[]).map(x=>x.name));
 if(!productColNames.has("base_weight_grams"))await env.DB.prepare("ALTER TABLE fms_products ADD COLUMN base_weight_grams INTEGER NOT NULL DEFAULT 500").run();
 if(!productColNames.has("price_ready"))await env.DB.prepare("ALTER TABLE fms_products ADD COLUMN price_ready INTEGER NOT NULL DEFAULT 1").run();
 const itemCols=await env.DB.prepare("PRAGMA table_info(fms_order_items)").all();
 if(!(itemCols.results||[]).some(x=>x.name==="weight_grams"))await env.DB.prepare("ALTER TABLE fms_order_items ADD COLUMN weight_grams INTEGER NOT NULL DEFAULT 500").run();
 const count=await env.DB.prepare("SELECT COUNT(*) AS n FROM fms_products").first();
 if(!Number(count?.n||0)){
  const rows=[
   ["masala","Chicken Masala","FMS-MAS-001","100 g / 200 g / 250 g / 500 g / 1 kg · price pending",0,"g"],
   ["masala","Chicken Gravy Masala","FMS-MAS-002","100 g / 200 g / 250 g / 500 g / 1 kg · price pending",0,"g"],
   ["masala","Red Chilli Powder","FMS-MAS-003","100 g / 200 g / 250 g / 500 g / 1 kg · price pending",0,"g"],
   ["masala","Coriander Powder","FMS-MAS-004","100 g / 200 g / 250 g / 500 g / 1 kg · price pending",0,"g"],
   ["masala","Fish Masala","FMS-MAS-005","₹100 per 500 g · choose your weight",10000,"g"],
   ["masala","Mutton Masala","FMS-MAS-006","100 g / 200 g / 250 g / 500 g / 1 kg · price pending",0,"g"],
   ["garments","Men's T-Shirt","FMS-GAR-001","Sizes S–XXL; colour options to be confirmed",49900,"piece"],
   ["garments","Women's Kurti","FMS-GAR-002","Sizes and colours to be confirmed",69900,"piece"],
   ["garments","Jeans","FMS-GAR-003","Waist sizes to be confirmed",89900,"piece"]
  ];
  for(const [division,name,sku,description,price,unit] of rows) await env.DB.prepare("INSERT OR IGNORE INTO fms_products(id,division,name,sku,description,price_paise,unit,stock_qty,price_ready,base_weight_grams) VALUES(?,?,?,?,?,?,?,0,?,500)").bind(uid("prd"),division,name,sku,description,price,unit,sku==="FMS-MAS-005"?1:0).run();
 }
}
function validProductImage(value){return !value||(/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(value)&&value.length<=650000)||(/^https:\/\//i.test(value)&&value.length<=2000)}
function refNo(){
 const d=new Date(),date=d.getUTCFullYear()+String(d.getUTCMonth()+1).padStart(2,"0")+String(d.getUTCDate()).padStart(2,"0");
 return "FMS-"+date+"-"+crypto.randomUUID().replaceAll("-","").slice(0,6).toUpperCase();
}
function rupees(p){return "INR "+(Number(p||0)/100).toFixed(2)}
function safeText(v,max=250){return String(v??"").replace(/[<>\r\n]/g," ").trim().slice(0,max)}
function readCookie(request,name){
 const raw=request.headers.get("cookie")||"";
 return raw.split(";").map(x=>x.trim()).find(x=>x.startsWith(name+"="))?.slice(name.length+1)||"";
}
function cookie(name,value,maxAge){
 return name+"="+value+"; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age="+maxAge;
}
async function sha256Hex(value){
 const out=await crypto.subtle.digest("SHA-256",enc.encode(String(value)));
 return [...new Uint8Array(out)].map(x=>x.toString(16).padStart(2,"0")).join("");
}
function guestIdFrom(value){
 const id=String(value||"").trim().toLowerCase();
 return /^[a-f0-9-]{36}$/.test(id)?id:"";
}
async function customerFromRequest(request,env){
 const token=readCookie(request,"fms_customer_session");
 if(!token)return null;
 const hash=await sha256Hex(token);
 const row=await env.DB.prepare("SELECT c.id,c.full_name,c.email,c.phone FROM fms_customer_sessions s JOIN fms_customers c ON c.id=s.customer_id WHERE s.token_hash=? AND s.expires_at>datetime('now')").bind(hash).first();
 return row||null;
}
async function deliverCustomerOtp(env,channel,identifier,otp){
 if(channel==="email"){
  if(!env.RESEND_API_KEY)throw new Error("Email OTP is not configured. Add RESEND_API_KEY and FMS_EMAIL_FROM Worker secrets.");
  const from=env.FMS_EMAIL_FROM||"FM ANU NOOR <orders@yaseenis.com>";
  const response=await fetch("https://api.resend.com/emails",{method:"POST",headers:{Authorization:"Bearer "+env.RESEND_API_KEY,"Content-Type":"application/json"},body:JSON.stringify({from,to:[identifier],subject:"Your FMStore verification code",html:"<div style='font-family:Arial,sans-serif;max-width:520px;margin:auto;padding:28px;color:#18342b'><h1 style='color:#126b4f'>FM ANU NOOR</h1><h2>Your verification code</h2><p style='font-size:32px;font-weight:800;letter-spacing:8px'>"+otp+"</p><p>This code expires in 10 minutes. Do not share it with anyone.</p></div>"})});
  const result=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(result.message||result.error||"Email delivery failed");
  return {ok:true};
 }
 if(!env.META_ACCESS_TOKEN||!env.META_PHONE_NUMBER_ID||!env.META_GRAPH_VERSION)throw new Error("Phone OTP requires WhatsApp Cloud API credentials.");
 const url="https://graph.facebook.com/"+encodeURIComponent(env.META_GRAPH_VERSION)+"/"+encodeURIComponent(env.META_PHONE_NUMBER_ID)+"/messages";
 const response=await fetch(url,{method:"POST",headers:{Authorization:"Bearer "+env.META_ACCESS_TOKEN,"Content-Type":"application/json"},body:JSON.stringify({messaging_product:"whatsapp",to:identifier,type:"text",text:{preview_url:false,body:"Your FMStore login code is "+otp+". It expires in 10 minutes. Do not share this code."}})});
 const result=await response.json().catch(()=>({}));
 if(!response.ok)throw new Error(result.error?.message||"WhatsApp OTP delivery failed. If outside the 24-hour service window, configure an approved authentication template.");
 return {ok:true};
}
async function mergeCustomerCart(env,customerId,guestKey){
 if(!guestKey)return;
 const guest=await env.DB.prepare("SELECT items_json FROM fms_customer_carts WHERE owner_key=? AND owner_type='guest'").bind(guestKey).first();
 if(!guest)return;
 const current=await env.DB.prepare("SELECT items_json FROM fms_customer_carts WHERE owner_key=? AND owner_type='customer'").bind(customerId).first();
 let a=[],b=[];try{a=JSON.parse(current?.items_json||"[]")}catch{}try{b=JSON.parse(guest.items_json||"[]")}catch{}
 const merged=[...a];
 for(const item of b){
  const key=x=>[x.productId,Number(x.weightGrams||0),String(x.size||"")].join("|");
  const existing=merged.find(x=>key(x)===key(item));
  if(existing)existing.quantity=Math.min(100,Number(existing.quantity||0)+Number(item.quantity||0));else merged.push(item);
 }
 await env.DB.prepare("INSERT INTO fms_customer_carts(owner_key,owner_type,items_json,updated_at) VALUES(?,'customer',?,datetime('now')) ON CONFLICT(owner_key) DO UPDATE SET items_json=excluded.items_json,updated_at=datetime('now')").bind(customerId,JSON.stringify(merged)).run();
 await env.DB.prepare("DELETE FROM fms_customer_carts WHERE owner_key=? AND owner_type='guest'").bind(guestKey).run();
 await env.DB.prepare("UPDATE fms_orders SET customer_id=? WHERE guest_key=? AND customer_id IS NULL").bind(customerId,guestKey).run();
 await env.DB.prepare("UPDATE fms_customer_activity SET customer_id=?,guest_key=NULL WHERE guest_key=? AND customer_id IS NULL").bind(customerId,guestKey).run();
}
async function razorpay(path,env,body){
 if(!env.RAZORPAY_KEY_ID||!env.RAZORPAY_KEY_SECRET)throw new Error("Razorpay is not configured. Add RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET as Worker secrets.");
 const auth=btoa(env.RAZORPAY_KEY_ID+":"+env.RAZORPAY_KEY_SECRET);
 const response=await fetch("https://api.razorpay.com/v1"+path,{method:"POST",headers:{"Authorization":"Basic "+auth,"Content-Type":"application/json"},body:JSON.stringify(body)});
 const data=await response.json().catch(()=>({}));
 if(!response.ok)throw new Error(data.error?.description||"Razorpay request failed");
 return data;
}
async function hmacHex(secret,message){
 const key=await crypto.subtle.importKey("raw",enc.encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
 return [...new Uint8Array(await crypto.subtle.sign("HMAC",key,enc.encode(message)))].map(x=>x.toString(16).padStart(2,"0")).join("");
}

async function makePdf(lines){
 const pdf=await PDFDocument.create();
 const regular=await pdf.embedFont(StandardFonts.Helvetica);
 const bold=await pdf.embedFont(StandardFonts.HelveticaBold);
 const green=rgb(.055,.24,.18),gold=rgb(.80,.61,.28),cream=rgb(.97,.95,.89),ink=rgb(.13,.18,.15),muted=rgb(.35,.40,.36),pale=rgb(.92,.95,.91),white=rgb(1,1,1);
 const W=595.28,H=841.89,M=42;
 let page,y;
 const get=(prefix)=>lines.find(v=>v.startsWith(prefix+"|"))?.split("|").slice(1).join("|")||"—";
 const wrap=(value,font,size,max)=>{const words=String(value??"—").split(/\\s+/);const out=[];let line="";for(const word of words){const test=line?line+" "+word:word;if(font.widthOfTextAtSize(test,size)>max&&line){out.push(line);line=word}else line=test}if(line)out.push(line);return out};
 const drawLine=(value,x,yy,size=10,font=regular,color=ink)=>page.drawText(String(value??"—"),{x,y:yy,size,font,color});
 const newPage=()=>{
  page=pdf.addPage([W,H]);y=H;
  page.drawRectangle({x:0,y:H-138,width:W,height:138,color:green});
  page.drawRectangle({x:0,y:H-145,width:W,height:7,color:gold});
  page.drawCircle({x:91,y:H-72,size:48,color:cream,borderColor:gold,borderWidth:2});
  drawLine("FM",69,H-82,28,bold,green);
  drawLine("FM ANU NOOR",160,H-59,25,bold,white);
  drawLine("SPICES & GARMENTS",162,H-83,11,bold,cream);
  drawLine("noor@yaseenis.com  |  wa.yaseenis.com",162,H-105,9,regular,white);
  y=H-176;
  page.drawRectangle({x:M,y:31,width:W-2*M,height:1,color:gold});
  drawLine("FM ANU NOOR  |  THANK YOU FOR YOUR ORDER",M,16,8,bold,green);
 };
 const textBlock=(value,x,yy,maxWidth,size=10,font=regular,color=ink,lineGap=5)=>{
  let cursor=yy;
  for(const line of wrap(value,font,size,maxWidth)){if(cursor<100){newPage();cursor=y}drawLine(line,x,cursor,size,font,color);cursor-=size+lineGap}
  return cursor;
 };
 newPage();
 drawLine("CUSTOMER INVOICE",M,y,23,bold,green);y-=36;
 const ref=get("REFERENCE"),status=get("PAYMENT"),paid=status.toUpperCase().includes("PAID")&&!status.toUpperCase().includes("UNPAID");
 page.drawRectangle({x:M,y:y-61,width:W-2*M,height:58,color:cream,borderColor:gold,borderWidth:1});
 drawLine("INVOICE / ORDER REFERENCE",M+13,y-22,9,bold,muted);
 drawLine(ref,M+13,y-45,15,bold,green);
 page.drawRectangle({x:W-174,y:y-48,width:115,height:27,color:paid?green:gold});
 drawLine(status.toUpperCase(),W-164,y-39,10,bold,white);
 y-=84;
 drawLine("CUSTOMER DETAILS",M,y,15,bold,green);y-=14;
 page.drawRectangle({x:M,y:y-105,width:W-2*M,height:98,color:pale});
 const col2=310, top=y-23;
 drawLine("CUSTOMER NAME",M+13,top,9,bold,muted);textBlock(get("CUSTOMER"),M+13,top-22,220,13,bold);
 drawLine("PHONE / WHATSAPP",col2,top,9,bold,muted);textBlock(get("PHONE"),col2,top-22,220,13,bold);
 drawLine("DELIVERY ADDRESS",M+13,top-52,9,bold,muted);textBlock(get("ADDRESS"),M+13,top-73,220,11,regular);
 drawLine("ORDER DATE",col2,top-52,9,bold,muted);textBlock(get("DATE"),col2,top-73,220,11,regular);
 y-=126;
 drawLine("ORDER ITEMS",M,y,15,bold,green);y-=23;
 const xName=M+9,xRate=300,xQty=397,xAmount=493;
 page.drawRectangle({x:M,y:y-27,width:W-2*M,height:27,color:green});
 drawLine("PRODUCT / SKU",xName,y-18,8,bold,white);
 drawLine("RATE / KG",xRate,y-18,8,bold,white);
 drawLine("QUANTITY",xQty,y-18,8,bold,white);
 drawLine("AMOUNT",xAmount,y-18,8,bold,white);
 y-=36;
 for(const item of lines.filter(v=>v.startsWith("ITEM|"))){
  const p=item.split("|"),nameRows=wrap(p[1]||"Product",regular,10,225),qtyRows=wrap(p[3]||"",regular,8,88);
  const rowH=Math.max(43,nameRows.length*13+12,qtyRows.length*11+12);
  if(y-rowH<175){newPage();y-=12}
  page.drawRectangle({x:M,y:y-rowH+5,width:W-2*M,height:rowH,color:cream});
  let yy=y-12;for(const t of nameRows){drawLine(t,xName,yy,10,bold,ink);yy-=13}
  drawLine(p[2]||"",xRate,y-13,8,regular,muted);
  yy=y-12;for(const t of qtyRows){drawLine(t,xQty,yy,8,regular,muted);yy-=11}
  drawLine(p[4]||"",xAmount,y-13,8,bold,green);
  y-=rowH+5;
 }
 y-=10;if(y<220){newPage();y-=10}
 const boxX=300,boxY=y-130,boxW=W-M-boxX;
 page.drawRectangle({x:boxX,y:boxY,width:boxW,height:122,color:pale});
 const totals=[["SUBTOTAL",get("SUBTOTAL")],["CGST",get("CGST")],["SGST",get("SGST")],["IGST",get("IGST")]];
 let ty=y-28;
 for(const [label,value] of totals){drawLine(label,boxX+13,ty,10,bold,muted);drawLine(value,boxX+145,ty,10,bold,ink);ty-=20}
 page.drawRectangle({x:boxX+8,y:boxY+8,width:boxW-16,height:31,color:green});
 drawLine("TOTAL PAYABLE",boxX+17,boxY+19,10,bold,white);
 drawLine(get("TOTAL"),boxX+155,boxY+19,12,bold,white);
 y=boxY-20;
 y=textBlock("TAX NOTE: "+get("TAXNOTE"),M,y,W-2*M,9,regular,muted,4)-5;
 y=textBlock("PAYMENT REFERENCE: "+get("PAYMENTREF"),M,y,W-2*M,9,regular,muted,4)-5;
 y=textBlock("GST STATUS: "+get("GSTIN"),M,y,W-2*M,9,regular,muted,4);
 if(y<112){newPage();y-=10}
 page.drawRectangle({x:M,y:65,width:W-2*M,height:43,color:pale});
 drawLine("THANK YOU FOR CHOOSING FM ANU NOOR!",M+13,91,12,bold,green);
 drawLine("Order support: wa.yaseenis.com  |  noor@yaseenis.com",M+13,75,9,regular,muted);
 return new Uint8Array(await pdf.save());
}
async function getOrder(env,idOrRef){
 return env.DB.prepare("SELECT * FROM fms_orders WHERE id=? OR reference=? OR razorpay_order_id=?").bind(idOrRef,idOrRef,idOrRef).first();
}
async function invoiceLines(env,order){
 const {results}=await env.DB.prepare("SELECT product_name,sku,unit,quantity,weight_grams,unit_price_paise,line_total_paise FROM fms_order_items WHERE order_id=? ORDER BY rowid").bind(order.id).all();
 const paid=String(order.payment_status).toLowerCase()==="paid";
 const lines=["CUSTOMER INVOICE","INVOICE|"+(order.invoice_number||order.reference),"REFERENCE|"+order.reference,"DATE|"+order.created_at,"PAYMENT|"+(paid?"PAID":"UNPAID"),"CUSTOMER|"+order.customer_name,"PHONE|"+order.customer_phone,"ADDRESS|"+(order.customer_address||"Not provided"),"DIVISION|"+order.division.toUpperCase(),"GSTIN|Registration pending"];
 for(const item of results){const grams=Number(item.weight_grams||0)*Number(item.quantity||0);const ratePerKg=grams>0?Math.round(Number(item.line_total_paise)*1000/grams):0;lines.push("ITEM|"+item.product_name+" ["+(item.sku||"-")+"]|INR "+(ratePerKg/100).toFixed(2)+" / kg|"+item.quantity+" pack(s) · "+item.weight_grams+" g each · "+grams+" g total|"+rupees(item.line_total_paise))}
 lines.push("SUBTOTAL|"+rupees(order.subtotal_paise),"CGST|INR 0.00","SGST|INR 0.00","IGST|INR 0.00","TOTAL|"+rupees(order.total_paise),"TAXNOTE|GST has not been charged because GST registration is pending. This receipt is not a GST tax invoice.","PAYMENTREF|"+(order.razorpay_payment_id||"Not confirmed"));
 return {items:results,lines};
}
function whatsappNumber(phone){
 let digits=String(phone||"").replace(/\D/g,"");
 if(digits.length===10)digits="91"+digits;
 return digits;
}
async function sendWhatsAppText(env,phone,text,reference,status){
 const token=env.META_ACCESS_TOKEN||env.WHATSAPP_ACCESS_TOKEN,numberId=env.META_PHONE_NUMBER_ID||env.WHATSAPP_PHONE_NUMBER_ID,version=env.META_GRAPH_VERSION||"v27.0";
 if(!token||!numberId)throw new Error("WhatsApp Cloud API secrets are not configured");
 const to=whatsappNumber(phone);if(to.length<10||to.length>15)throw new Error("Customer WhatsApp number is invalid. Save it with country code, e.g. +91XXXXXXXXXX.");
 let payload={messaging_product:"whatsapp",to,type:"text",text:{preview_url:false,body:text}};
 if(env.FMS_ORDER_UPDATE_TEMPLATE_NAME){
  payload={messaging_product:"whatsapp",to,type:"template",template:{name:env.FMS_ORDER_UPDATE_TEMPLATE_NAME,language:{code:env.FMS_WHATSAPP_TEMPLATE_LANGUAGE||"en"},components:[{type:"body",parameters:[{type:"text",text:String(reference||"")},{type:"text",text:String(status||"").replaceAll("_"," ")}]}]}};
 }
 const r=await fetch("https://graph.facebook.com/"+version+"/"+numberId+"/messages",{method:"POST",headers:{"Authorization":"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify(payload)});
 const data=await r.json().catch(()=>({}));if(!r.ok)throw new Error(data.error?.message||"WhatsApp message failed");
 return {messageId:data.messages?.[0]?.id||null,accepted:true,template:!!env.FMS_ORDER_UPDATE_TEMPLATE_NAME};
}
async function sendInvoiceWhatsApp(env,order,pdf){
 const token=env.META_ACCESS_TOKEN||env.WHATSAPP_ACCESS_TOKEN,numberId=env.META_PHONE_NUMBER_ID||env.WHATSAPP_PHONE_NUMBER_ID,version=env.META_GRAPH_VERSION||"v27.0";
 if(!token||!numberId)throw new Error("WhatsApp Cloud API secrets are not configured");
 const form=new FormData();form.set("messaging_product","whatsapp");form.set("type","application/pdf");form.set("file",new Blob([pdf],{type:"application/pdf"}),"invoice-"+order.reference+".pdf");
 const upload=await fetch("https://graph.facebook.com/"+version+"/"+numberId+"/media",{method:"POST",headers:{"Authorization":"Bearer "+token},body:form});
 const media=await upload.json().catch(()=>({}));if(!upload.ok||!media.id)throw new Error(media.error?.message||"Invoice upload failed");
 const to=whatsappNumber(order.customer_phone);
 const messagePayload=env.FMS_INVOICE_TEMPLATE_NAME?{messaging_product:"whatsapp",to,type:"template",template:{name:env.FMS_INVOICE_TEMPLATE_NAME,language:{code:env.FMS_WHATSAPP_TEMPLATE_LANGUAGE||"en"},components:[{type:"header",parameters:[{type:"document",document:{id:media.id,filename:"FMStore-Invoice-"+order.reference+".pdf"}}]},{type:"body",parameters:[{type:"text",text:order.reference}]}]}}:{messaging_product:"whatsapp",to,type:"document",document:{id:media.id,filename:"FMStore-Invoice-"+order.reference+".pdf",caption:"Your FMStore invoice. Reference: "+order.reference}};
 const sent=await fetch("https://graph.facebook.com/"+version+"/"+numberId+"/messages",{method:"POST",headers:{"Authorization":"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify(messagePayload)});
 const data=await sent.json().catch(()=>({}));if(!sent.ok)throw new Error(data.error?.message||"Invoice WhatsApp delivery failed");return {messageId:data.messages?.[0]?.id||null,accepted:true};
}

export async function sendFmsInvoiceToWhatsAppByReference(env, phone, reference, customerName){
 await init(env);
 const order=await env.DB.prepare("SELECT * FROM fms_orders WHERE reference=?").bind(String(reference||"").trim().toUpperCase()).first();
 if(!order)return {ok:false,reason:"not_found"};
 const normalise=s=>String(s||"").normalize("NFKC").toLocaleLowerCase().replace(/[^\p{L}\p{N}]/gu,"");
 if(normalise(order.customer_phone)!==normalise(String(phone||"").replace(/\\D/g,"")))return {ok:false,reason:"not_found"};
 if(normalise(order.customer_name)!==normalise(customerName))return {ok:false,reason:"name_mismatch"};
 const {lines}=await invoiceLines(env,order);
 const pdf=await makePdf(lines);
 await sendInvoiceWhatsApp(env,order,pdf);
 return {ok:true,reference:order.reference,paymentStatus:order.payment_status,status:order.status,total:rupees(order.total_paise),customerName:order.customer_name};
}

export async function createFmsWhatsAppCheckout(env,data){
 await init(env);
 const name=safeText(data.customerName,100),phone=safeText(data.customerPhone,30),address=safeText(data.address,500),division=safeText(data.division,20).toLowerCase();
 if(!name||!/^[0-9]{8,15}$/.test(String(phone).replace(/\D/g,""))||!address||!["masala","garments"].includes(division)||!Array.isArray(data.items)||!data.items.length||data.items.length>20)throw new Error("பெயர், தொலைபேசி, முகவரி மற்றும் பொருட்களைச் சரிபார்க்கவும்");
 let total=0,items=[];
 for(const line of data.items){
  const p=await env.DB.prepare("SELECT id,division,name,sku,unit,price_paise,base_weight_grams,price_ready,stock_qty FROM fms_products WHERE id=? AND is_active=1").bind(String(line.productId||"")).first();
  const qty=Math.floor(Number(line.quantity)),weight=Math.floor(Number(line.weightGrams||500));
  if(!p||p.division!==division||!Number.isInteger(qty)||qty<1||qty>100||!Number.isInteger(weight)||weight<50||weight>5000)throw new Error("Cart-ல் தவறான பொருள், எடை அல்லது quantity உள்ளது");
  if(!Number(p.price_ready))throw new Error(p.name+" விலை இன்னும் உறுதி செய்யப்படவில்லை. FMStore குழுவைத் தொடர்புகொள்ளுங்கள்.");
  if(Number(p.stock_qty)>0&&qty>Number(p.stock_qty))throw new Error(p.name+"-க்கு போதுமான stock இல்லை");
  const unitPrice=Math.round(Number(p.price_paise)*weight/Number(p.base_weight_grams||500));
  total+=unitPrice*qty;items.push({...p,quantity:qty,weightGrams:weight,selectedUnitPrice:unitPrice,lineTotal:unitPrice*qty});
 }
 const orderId=uid("ord"),reference=refNo();
 await env.DB.prepare("INSERT INTO fms_orders(id,reference,customer_name,customer_phone,customer_address,division,subtotal_paise,total_paise,invoice_number,source) VALUES(?,?,?,?,?,?,?,?,?,'whatsapp')").bind(orderId,reference,name,String(phone).replace(/\D/g,""),address,division,total,total,reference).run();
 for(const item of items)await env.DB.prepare("INSERT INTO fms_order_items(id,order_id,product_id,product_name,sku,unit,quantity,weight_grams,unit_price_paise,line_total_paise) VALUES(?,?,?,?,?,?,?,?,?,?)").bind(uid("itm"),orderId,item.id,item.name,item.sku,String(item.weightGrams)+" g",item.quantity,item.weightGrams,item.selectedUnitPrice,item.lineTotal).run();
 try{
  const link=await razorpay("/payment_links",env,{amount:total,currency:"INR",accept_partial:false,reference_id:reference,description:"FMStore order "+reference,customer:{name,contact:String(phone).replace(/\D/g,"")},notify:{sms:false,email:false},reminder_enable:false,notes:{fms_order_id:orderId,fms_reference:reference}});
  await env.DB.prepare("UPDATE fms_orders SET razorpay_order_id=?,updated_at=datetime('now') WHERE id=?").bind(link.id,orderId).run();
  return {orderId,reference,amount:total,paymentUrl:link.short_url,paymentLinkId:link.id};
 }catch(e){await env.DB.prepare("UPDATE fms_orders SET status='payment_link_failed' WHERE id=?").bind(orderId).run();throw e}
}
export async function handleFmsCommerce(request,env,path,session){
 if(!path.startsWith("/api/fms/")&&path!=="/api/razorpay/webhook")return null;
 await init(env);
 const url=new URL(request.url);
 if(path==="/api/fms/store/settings"&&request.method==="GET"){
  const row=await env.DB.prepare("SELECT setting_value FROM fms_store_settings WHERE setting_key='logo'").first();
  return json({logo:row?.setting_value||""});
 }
 if(path==="/api/fms/store/settings"&&request.method==="PUT"){
  if(!session||!["owner","admin"].includes(session.role))return json({error:"Admin login required"},401);
  let d;try{d=await request.json()}catch{return json({error:"Invalid JSON"},400)}
  const logo=String(d.logo||"");
  if(logo&&!validProductImage(logo))return json({error:"Logo must be a valid compressed image."},400);
  if(logo.length>450000)return json({error:"Logo is too large. Choose a smaller image."},400);
  if(logo)await env.DB.prepare("INSERT INTO fms_store_settings(setting_key,setting_value,updated_at) VALUES('logo',?,datetime('now')) ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value,updated_at=datetime('now')").bind(logo).run();
  else await env.DB.prepare("DELETE FROM fms_store_settings WHERE setting_key='logo'").run();
  return json({ok:true});
 }
 if(path==="/api/fms/catalog"&&request.method==="GET"){
  const division=url.searchParams.get("division");
  let {results}=await env.DB.prepare("SELECT id,division,name,sku,description,image_url,unit,price_paise,base_weight_grams,price_ready,stock_qty FROM fms_products WHERE is_active=1 AND (? IS NULL OR division=?) ORDER BY division,name").bind(division,division).all();
  // Recovery: older catalogue rows may exist but have been left inactive.
  if(!results.length){
   const any=await env.DB.prepare("SELECT COUNT(*) AS n FROM fms_products WHERE (? IS NULL OR division=?)").bind(division,division).first();
   if(Number(any?.n||0)>0){
    await env.DB.prepare("UPDATE fms_products SET is_active=1 WHERE (? IS NULL OR division=?)").bind(division,division).run();
    const recovered=await env.DB.prepare("SELECT id,division,name,sku,description,unit,price_paise,base_weight_grams,price_ready,stock_qty FROM fms_products WHERE is_active=1 AND (? IS NULL OR division=?) ORDER BY division,name").bind(division,division).all();
    results=recovered.results||[];
   }
  }
  return json({products:results,currency:"INR",sample:true});
 }
 const guestId=guestIdFrom(url.searchParams.get("guestId")||request.headers.get("x-fms-guest-id"));
 const guestKey=guestId?await sha256Hex("fms-guest:"+guestId):"";
 const customer=await customerFromRequest(request,env);
 if(path==="/api/fms/customer/google/config"&&request.method==="GET"){
  return json({clientId:String(env.GOOGLE_CLIENT_ID||"")});
 }
 if(path==="/api/fms/customer/google"&&request.method==="POST"){
  let data;try{data=await request.json()}catch{return json({error:"Invalid JSON"},400)}
  const credential=String(data.credential||"");
  if(!credential||credential.length>10000)return json({error:"Google sign-in credential is missing."},400);
  if(!env.GOOGLE_CLIENT_ID)return json({error:"Google sign-in is not configured yet. Add GOOGLE_CLIENT_ID to the Cloudflare Worker."},503);
  let google;
  try{
   const verify=await fetch("https://oauth2.googleapis.com/tokeninfo?id_token="+encodeURIComponent(credential));
   google=await verify.json().catch(()=>({}));
   if(!verify.ok)throw new Error("Google could not verify this sign-in. Please try again.");
  }catch(e){return json({error:e.message||"Google verification failed."},401)}
  const issuer=String(google.iss||"");
  if(google.aud!==env.GOOGLE_CLIENT_ID||!["accounts.google.com","https://accounts.google.com"].includes(issuer)||String(google.email_verified)!=="true"||!google.email){
   return json({error:"Google account verification failed. Use a verified Google account."},401);
  }
  const email=String(google.email).trim().toLowerCase();
  const fullName=safeText(google.name||google.given_name||email.split("@")[0],100);
  let found=await env.DB.prepare("SELECT * FROM fms_customers WHERE email=?").bind(email).first();
  const customerId=found?.id||uid("cus");
  if(!found){
   await env.DB.prepare("INSERT INTO fms_customers(id,full_name,email,email_verified) VALUES(?,?,?,1)").bind(customerId,fullName,email).run();
  }else{
   await env.DB.prepare("UPDATE fms_customers SET email_verified=1,full_name=CASE WHEN full_name='' THEN ? ELSE full_name END,updated_at=datetime('now') WHERE id=?").bind(fullName,customerId).run();
  }
  const token=crypto.randomUUID()+crypto.randomUUID(),tokenHash=await sha256Hex(token);
  await env.DB.prepare("INSERT INTO fms_customer_sessions(token_hash,customer_id,expires_at) VALUES(?,?,datetime('now','+30 days'))").bind(tokenHash,customerId).run();
  const g=guestIdFrom(data.guestId);if(g)await mergeCustomerCart(env,customerId,await sha256Hex("fms-guest:"+g));
  return json({ok:true,customer:{id:customerId,fullName,email,phone:found?.phone||null}},200,{"set-cookie":cookie("fms_customer_session",token,2592000)});
 }
 if(path==="/api/fms/customer/otp/start"&&request.method==="POST"){
  let data;try{data=await request.json()}catch{return json({error:"Invalid JSON"},400)}
  const channel=String(data.channel||"").toLowerCase();
  let identifier=String(data.identifier||"").trim();
  if(channel==="email")identifier=identifier.toLowerCase();
  if(channel==="phone")identifier=identifier.replace(/[^0-9]/g,"");
  if(!["email","phone"].includes(channel))return json({error:"Choose email or phone."},400);
  if(channel==="email"&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(identifier))return json({error:"Enter a valid email address."},400);
  if(channel==="phone"&&(identifier.length<8||identifier.length>15))return json({error:"Enter phone number with country code."},400);
  const recent=await env.DB.prepare("SELECT COUNT(*) AS n FROM fms_customer_otps WHERE identifier=? AND created_at>datetime('now','-15 minutes')").bind(identifier).first();
  if(Number(recent?.n||0)>=3)return json({error:"Too many codes requested. Please wait 15 minutes."},429);
  const otp=String(crypto.getRandomValues(new Uint32Array(1))[0]%1000000).padStart(6,"0");
  const secret=env.CRM_SESSION_SECRET||env.FMS_OTP_SECRET;
  if(!secret)return json({error:"OTP security secret is not configured."},503);
  const otpHash=await hmacHex(secret,channel+"|"+identifier+"|"+otp);
  await env.DB.prepare("DELETE FROM fms_customer_otps WHERE identifier=? AND channel=?").bind(identifier,channel).run();
  await env.DB.prepare("INSERT INTO fms_customer_otps(id,identifier,channel,otp_hash,expires_at) VALUES(?,?,?,?,datetime('now','+10 minutes'))").bind(uid("otp"),identifier,channel,otpHash).run();
  try{await deliverCustomerOtp(env,channel,identifier,otp)}catch(e){await env.DB.prepare("DELETE FROM fms_customer_otps WHERE identifier=? AND channel=?").bind(identifier,channel).run();return json({error:e.message},503)}
  return json({ok:true,message:"Verification code sent. It expires in 10 minutes."});
 }
 if(path==="/api/fms/customer/otp/verify"&&request.method==="POST"){
  let data;try{data=await request.json()}catch{return json({error:"Invalid JSON"},400)}
  const channel=String(data.channel||"").toLowerCase();
  let identifier=String(data.identifier||"").trim();
  if(channel==="email")identifier=identifier.toLowerCase();else if(channel==="phone")identifier=identifier.replace(/[^0-9]/g,"");
  const otp=String(data.otp||"").replace(/\D/g,"");
  if(!["email","phone"].includes(channel)||otp.length!==6)return json({error:"Enter the six-digit verification code."},400);
  const row=await env.DB.prepare("SELECT * FROM fms_customer_otps WHERE identifier=? AND channel=? AND expires_at>datetime('now') ORDER BY created_at DESC LIMIT 1").bind(identifier,channel).first();
  if(!row)return json({error:"Code expired. Request a new code."},400);
  if(Number(row.attempts)>=5)return json({error:"Too many incorrect attempts. Request a new code."},429);
  const secret=env.CRM_SESSION_SECRET||env.FMS_OTP_SECRET;
  const actual=await hmacHex(secret,channel+"|"+identifier+"|"+otp);
  if(actual!==row.otp_hash){await env.DB.prepare("UPDATE fms_customer_otps SET attempts=attempts+1 WHERE id=?").bind(row.id).run();return json({error:"Incorrect verification code."},400)}
  const found=channel==="email"?await env.DB.prepare("SELECT * FROM fms_customers WHERE email=?").bind(identifier).first():await env.DB.prepare("SELECT * FROM fms_customers WHERE phone=?").bind(identifier).first();
  const customerId=found?.id||uid("cus"),fullName=safeText(data.fullName||found?.full_name||"",100);
  if(!found)await env.DB.prepare("INSERT INTO fms_customers(id,full_name,email,phone,email_verified,phone_verified) VALUES(?,?,?,?,?,?)").bind(customerId,fullName,channel==="email"?identifier:null,channel==="phone"?identifier:null,channel==="email"?1:0,channel==="phone"?1:0).run();
  else await env.DB.prepare(channel==="email"?"UPDATE fms_customers SET email_verified=1,updated_at=datetime('now') WHERE id=?":"UPDATE fms_customers SET phone_verified=1,updated_at=datetime('now') WHERE id=?").bind(customerId).run();
  await env.DB.prepare("DELETE FROM fms_customer_otps WHERE identifier=? AND channel=?").bind(identifier,channel).run();
  const token=crypto.randomUUID()+crypto.randomUUID(),tokenHash=await sha256Hex(token);
  await env.DB.prepare("INSERT INTO fms_customer_sessions(token_hash,customer_id,expires_at) VALUES(?,?,datetime('now','+30 days'))").bind(tokenHash,customerId).run();
  const g=guestIdFrom(data.guestId);if(g)await mergeCustomerCart(env,customerId,await sha256Hex("fms-guest:"+g));
  return json({ok:true,customer:{id:customerId,fullName:fullName,email:channel==="email"?identifier:(found?.email||null),phone:channel==="phone"?identifier:(found?.phone||null)}},200,{"set-cookie":cookie("fms_customer_session",token,2592000)});
 }
 if(path==="/api/fms/customer/logout"&&request.method==="POST"){
  const token=readCookie(request,"fms_customer_session");if(token)await env.DB.prepare("DELETE FROM fms_customer_sessions WHERE token_hash=?").bind(await sha256Hex(token)).run();
  return json({ok:true},200,{"set-cookie":cookie("fms_customer_session","",0)});
 }
 if(path==="/api/fms/customer/me"&&request.method==="GET")return customer?json({authenticated:true,customer:{id:customer.id,fullName:customer.full_name,email:customer.email,phone:customer.phone}}):json({authenticated:false});

 if(path==="/api/fms/customer/addresses"&&request.method==="GET"){
  if(!customer)return json({error:"Please sign in to manage saved addresses."},401);
  const rows=await env.DB.prepare("SELECT id,label,full_name,phone,address,is_default FROM fms_customer_addresses WHERE customer_id=? ORDER BY is_default DESC,created_at DESC").bind(customer.id).all();
  return json({addresses:rows.results||[],customer:{fullName:customer.full_name,email:customer.email,phone:customer.phone}});
 }
 if(path==="/api/fms/customer/addresses"&&request.method==="POST"){
  if(!customer)return json({error:"Please sign in to save an address."},401);
  let data;try{data=await request.json()}catch{return json({error:"Invalid JSON"},400)}
  const fullName=safeText(data.fullName||customer.full_name,100),phone=safeText(data.phone||customer.phone,30),address=safeText(data.address,500),label=safeText(data.label||"Home",30),addressId=safeText(data.addressId,100);
  if(!fullName||phone.replace(/[^0-9]/g,"").length<8||phone.replace(/[^0-9]/g,"").length>15||address.length<8)return json({error:"Enter your name, valid WhatsApp number and complete delivery address."},400);
  await env.DB.prepare("UPDATE fms_customers SET full_name=?,phone=?,updated_at=datetime('now') WHERE id=?").bind(fullName,phone,customer.id).run();
  if(addressId){
   const updated=await env.DB.prepare("UPDATE fms_customer_addresses SET label=?,full_name=?,phone=?,address=?,updated_at=datetime('now') WHERE id=? AND customer_id=?").bind(label,fullName,phone,address,addressId,customer.id).run();
   if(!updated.meta?.changes)return json({error:"Saved address was not found."},404);
  }else{
   const id=uid("addr"),count=await env.DB.prepare("SELECT COUNT(*) AS n FROM fms_customer_addresses WHERE customer_id=?").bind(customer.id).first();
   await env.DB.prepare("INSERT INTO fms_customer_addresses(id,customer_id,label,full_name,phone,address,is_default) VALUES(?,?,?,?,?,?,?)").bind(id,customer.id,label,fullName,phone,address,Number(count?.n||0)===0?1:0).run();
  }
  const rows=await env.DB.prepare("SELECT id,label,full_name,phone,address,is_default FROM fms_customer_addresses WHERE customer_id=? ORDER BY is_default DESC,created_at DESC").bind(customer.id).all();
  return json({ok:true,addresses:rows.results||[]});
 }
 if(path==="/api/fms/customer/addresses"&&request.method==="DELETE"){
  if(!customer)return json({error:"Please sign in to manage saved addresses."},401);
  const id=safeText(url.searchParams.get("id"),100);if(!id)return json({error:"Address ID is required."},400);
  await env.DB.prepare("DELETE FROM fms_customer_addresses WHERE id=? AND customer_id=?").bind(id,customer.id).run();return json({ok:true});
 }
 if(path==="/api/fms/popular"&&request.method==="GET"){
  const {results}=await env.DB.prepare("SELECT oi.product_id,COUNT(DISTINCT oi.order_id) AS order_count,SUM(oi.quantity) AS units_sold FROM fms_order_items oi INNER JOIN fms_orders o ON o.id=oi.order_id INNER JOIN fms_products p ON p.id=oi.product_id WHERE o.payment_status='paid' AND o.status!='cancelled' AND p.is_active=1 GROUP BY oi.product_id ORDER BY units_sold DESC,order_count DESC LIMIT 12").all();
  return json({products:results||[]});
 }
 if(path==="/api/fms/cart"&&request.method==="GET"){
  const key=customer?customer.id:guestKey;if(!key)return json({items:[]});
  const row=await env.DB.prepare("SELECT items_json FROM fms_customer_carts WHERE owner_key=?").bind(key).first();
  let items=[];try{items=JSON.parse(row?.items_json||"[]")}catch{}
  return json({items,owner:customer?"customer":"guest"});
 }
 if(path==="/api/fms/cart"&&request.method==="PUT"){
  let data;try{data=await request.json()}catch{return json({error:"Invalid JSON"},400)}
  const key=customer?customer.id:guestKey,ownerType=customer?"customer":"guest";
  if(!key)return json({error:"Guest session missing."},400);
  if(!Array.isArray(data.items)||data.items.length>50)return json({error:"Invalid cart items."},400);
  const clean=[];
  for(const x of data.items){
   const productId=safeText(x.productId,100),quantity=Math.floor(Number(x.quantity));
   if(!productId||!Number.isInteger(quantity)||quantity<1||quantity>100)continue;
   const product=await env.DB.prepare("SELECT id,unit,price_ready FROM fms_products WHERE id=? AND is_active=1").bind(productId).first();
   if(!product||!Number(product.price_ready))continue;
   const weightGrams=product.unit==="g"?Math.floor(Number(x.weightGrams)):0;
   if(product.unit==="g"&&(!Number.isInteger(weightGrams)||weightGrams<1||weightGrams>5000))continue;
   clean.push({productId,quantity,...(product.unit==="g"?{weightGrams}:{size:safeText(x.size,12)})});
  }
  await env.DB.prepare("INSERT INTO fms_customer_carts(owner_key,owner_type,items_json,updated_at) VALUES(?,?,?,datetime('now')) ON CONFLICT(owner_key) DO UPDATE SET items_json=excluded.items_json,owner_type=excluded.owner_type,updated_at=datetime('now')").bind(key,ownerType,JSON.stringify(clean)).run();
  return json({ok:true,items:clean});
 }
 if(path==="/api/fms/activity"&&request.method==="POST"){
  let data;try{data=await request.json()}catch{return json({error:"Invalid JSON"},400)}
  const type=String(data.type||"");
  if(!["search","view"].includes(type))return json({error:"Unsupported activity."},400);
  const query=safeText(data.query,120),productId=safeText(data.productId,100);
  if(type==="search"&&!query)return json({ok:true});
  await env.DB.prepare("INSERT INTO fms_customer_activity(id,customer_id,guest_key,event_type,query_text,product_id) VALUES(?,?,?,?,?,?)").bind(uid("act"),customer?.id||null,customer?null:guestKey||null,type,query||null,productId||null).run();
  return json({ok:true});
 }
 if(path==="/api/fms/customer/recent"&&request.method==="GET"){
  const owner=customer?customer.id:guestKey;if(!owner)return json({activity:[]});
  const field=customer?"customer_id":"guest_key";
  const {results}=await env.DB.prepare("SELECT event_type,query_text,product_id,created_at FROM fms_customer_activity WHERE "+field+"=? ORDER BY created_at DESC LIMIT 30").bind(owner).all();
  return json({activity:results});
 }
 if(path==="/api/fms/track"&&request.method==="GET"){const reference=safeText(url.searchParams.get("reference"),80).toUpperCase(),phone=normalise(url.searchParams.get("phone")||"");if(!reference||phone.length<8)return json({error:"Enter a valid order reference and phone number."},400);const order=await env.DB.prepare("SELECT id,reference,total_paise,currency,status,payment_status,created_at,updated_at,customer_phone FROM fms_orders WHERE reference=?").bind(reference).first();if(!order||normalise(order.customer_phone)!==phone)return json({error:"No order matched those details. Check the reference and phone number."},404);return json({order:{id:order.id,reference:order.reference,total_paise:order.total_paise,currency:order.currency,status:order.status,payment_status:order.payment_status,created_at:order.created_at,updated_at:order.updated_at}});}
  if(path==="/api/fms/customer/orders"&&request.method==="GET"){
  if(!customer)return json({error:"Please sign in to view your orders."},401);
  const {results}=await env.DB.prepare("SELECT id,reference,invoice_number,division,total_paise,currency,status,payment_status,created_at FROM fms_orders WHERE customer_id=? ORDER BY created_at DESC LIMIT 100").bind(customer.id).all();
  return json({orders:results});
 }
 if(path==="/api/fms/orders"&&request.method==="POST"){
  let data;try{data=await request.json()}catch{return json({error:"Invalid JSON"},400)}
  const name=safeText(data.customerName,100),phone=safeText(data.customerPhone,30),address=safeText(data.address,500),division=safeText(data.division,20).toLowerCase();
  if(!name||!/^\+?[0-9 ()-]{8,20}$/.test(phone)||!["masala","garments","mixed"].includes(division)||!Array.isArray(data.items)||!data.items.length||data.items.length>20)return json({error:"Enter customer name, valid phone, division and at least one item"},400);
  const orderId=uid("ord"),reference=refNo();let total=0,items=[];
  for(const line of data.items){
   const product=await env.DB.prepare("SELECT id,division,name,sku,unit,price_paise,price_ready,base_weight_grams FROM fms_products WHERE id=? AND is_active=1").bind(String(line.productId||"")).first();
   const qty=Math.floor(Number(line.quantity));
   if(!product||(division!=="mixed"&&product.division!==division)||!Number.isInteger(qty)||qty<1||qty>100)return json({error:"Invalid product or quantity"},400);
   if(!Number(product.price_ready))return json({error:product.name+" price is pending. Please contact FMStore."},409);
   const weightGrams=product.unit==="g"?Math.floor(Number(line.weightGrams)):0;
   if(product.unit==="g"&&(!Number.isInteger(weightGrams)||weightGrams<1||weightGrams>5000))return json({error:"Choose a valid weight between 1 and 5000 grams for "+product.name},400);
   if(product.unit!=="g"&&String(line.size||"").length>12)return json({error:"Invalid garment size"},400);
   const lineUnit=product.unit==="g"?Math.round(product.price_paise*weightGrams/Number(product.base_weight_grams||500)):product.price_paise;
   const lineTotal=lineUnit*qty;total+=lineTotal;items.push({...product,quantity:qty,weightGrams,selectedUnitPrice:lineUnit,lineTotal});
  }
  await env.DB.prepare("INSERT INTO fms_orders(id,reference,customer_name,customer_phone,customer_address,division,subtotal_paise,total_paise,invoice_number,source,customer_id,guest_key) VALUES(?,?,?,?,?,?,?,?,?,'web',?,?)").bind(orderId,reference,name,phone,address,division,total,total,reference,customer?.id||null,customer?null:guestKey||null).run();
  for(const item of items)await env.DB.prepare("INSERT INTO fms_order_items(id,order_id,product_id,product_name,sku,unit,quantity,weight_grams,unit_price_paise,line_total_paise) VALUES(?,?,?,?,?,?,?,?,?,?)").bind(uid("itm"),orderId,item.id,item.name,item.sku,String(item.weightGrams)+" g",item.quantity,item.weightGrams,item.selectedUnitPrice,item.lineTotal).run();
  try{await sendWhatsAppText(env,phone,"FMStore order received. Reference: "+reference+". Total: "+rupees(total)+". Complete payment using the secure checkout link in your order page. We will update you after payment verification.");}catch(e){console.warn("Order WhatsApp notification not sent",e.message)}
  return json({ok:true,orderId,reference,totalPaise:total,currency:"INR",items},201);
 }
 const detailMatch=path.match(/^\/api\/fms\/orders\/([^/]+)$/);
 if(detailMatch&&request.method==="GET"){
  if(!session||!["owner","admin"].includes(session.role))return json({error:"Admin login required"},401);
  const order=await getOrder(env,decodeURIComponent(detailMatch[1]));if(!order)return json({error:"Order not found"},404);
  const {results:items}=await env.DB.prepare("SELECT product_name,sku,unit,quantity,weight_grams,unit_price_paise,line_total_paise FROM fms_order_items WHERE order_id=? ORDER BY rowid").bind(order.id).all();
  const {results:events}=await env.DB.prepare("SELECT event_type,payment_id,created_at FROM fms_payment_events WHERE order_id=? ORDER BY created_at DESC").bind(order.id).all();
  return json({order,items,paymentEvents:events});
 }
 const statusMatch=path.match(/^\/api\/fms\/orders\/([^/]+)\/status$/);
 if(statusMatch&&request.method==="PATCH"){
  if(!session||!["owner","admin"].includes(session.role))return json({error:"Admin login required"},401);
  let data;try{data=await request.json()}catch{return json({error:"Invalid JSON"},400)}
  const allowed=["new","confirmed","processing","packed","shipped","out_for_delivery","delivered","cancelled","pending_payment","payment_link_failed"];
  if(!allowed.includes(String(data.status)))return json({error:"Invalid order status"},400);
  const order=await getOrder(env,decodeURIComponent(statusMatch[1]));if(!order)return json({error:"Order not found"},404);
  await env.DB.prepare("UPDATE fms_orders SET status=?,updated_at=datetime('now') WHERE id=?").bind(String(data.status),order.id).run();
  let notification={sent:false,error:"WhatsApp notification was not sent."};
  try{const sent=await sendWhatsAppText(env,order.customer_phone,"FMStore order "+order.reference+" update: "+String(data.status).replaceAll("_"," ")+". Thank you.",order.reference,data.status);notification={sent:true,acceptedByMeta:true,messageId:sent.messageId,template:sent.template||false};}
  catch(e){console.warn("Order status WhatsApp notification failed",e.message);notification={sent:false,error:e.message};}
  return json({ok:true,status:String(data.status),notification});
 }
 const payMatch=path.match(/^\/api\/fms\/orders\/([^/]+)\/payment$/);
 if(payMatch&&request.method==="POST"){
  const order=await getOrder(env,decodeURIComponent(payMatch[1]));if(!order)return json({error:"Order not found"},404);
  if(order.payment_status==="paid")return json({error:"Order is already paid"},409);
  try{
   const rp=await razorpay("/orders",env,{amount:order.total_paise,currency:"INR",receipt:order.reference,notes:{fms_reference:order.reference,order_id:order.id}});
   await env.DB.prepare("UPDATE fms_orders SET razorpay_order_id=?,updated_at=datetime('now') WHERE id=?").bind(rp.id,order.id).run();
   return json({keyId:env.RAZORPAY_KEY_ID,razorpayOrderId:rp.id,amount:rp.amount,currency:rp.currency,reference:order.reference,customerName:order.customer_name,customerPhone:order.customer_phone});
  }catch(e){return json({error:e.message},503)}
 }
 const verifyMatch=path.match(/^\/api\/fms\/orders\/([^/]+)\/verify-payment$/);
 if(verifyMatch&&request.method==="POST"){
  let data;try{data=await request.json()}catch{return json({error:"Invalid JSON"},400)}
  const order=await getOrder(env,decodeURIComponent(verifyMatch[1]));if(!order?.razorpay_order_id)return json({error:"Payment order not found"},404);
  const signature=String(data.razorpay_signature||""),paymentId=String(data.razorpay_payment_id||""),orderId=String(data.razorpay_order_id||"");
  if(orderId!==order.razorpay_order_id||!paymentId)return json({error:"Payment details do not match this order"},400);
  const expected=await hmacHex(env.RAZORPAY_KEY_SECRET,orderId+"|"+paymentId);
  if(signature.length!==expected.length||![...signature].every((c,i)=>c===expected[i]))return json({error:"Payment signature verification failed"},400);
  const paymentResponse=await fetch("https://api.razorpay.com/v1/payments/"+encodeURIComponent(paymentId),{headers:{"Authorization":"Basic "+btoa(env.RAZORPAY_KEY_ID+":"+env.RAZORPAY_KEY_SECRET)}});
  const paymentData=await paymentResponse.json().catch(()=>({}));
  if(!paymentResponse.ok||paymentData.order_id!==orderId||paymentData.status!=="captured")return json({error:"Razorpay has not confirmed a captured payment yet. Please retry shortly."},409);
  await env.DB.prepare("UPDATE fms_orders SET payment_status='paid',status='confirmed',razorpay_payment_id=?,updated_at=datetime('now') WHERE id=?").bind(paymentId,order.id).run();
  await env.DB.prepare("INSERT INTO fms_payment_events(id,order_id,event_type,payment_id,payload_json) VALUES(?,?,?,?,?)").bind(uid("pay"),order.id,"checkout.verified",paymentId,JSON.stringify({razorpay_order_id:orderId})).run();
  try{await sendWhatsAppText(env,order.customer_phone,"Payment received for "+order.reference+". Your FMStore order is confirmed.");const paidOrder=await getOrder(env,order.id);const {lines}=await invoiceLines(env,paidOrder);await sendInvoiceWhatsApp(env,paidOrder,await makePdf(lines));}catch(e){console.warn("Paid-order WhatsApp invoice delivery failed",e.message)}
  return json({ok:true,reference:order.reference,paymentStatus:"paid"});
 }
 if((path==="/api/fms/razorpay/webhook"||path==="/api/razorpay/webhook")&&request.method==="POST"){
  const raw=await request.text(),signature=request.headers.get("x-razorpay-signature")||"";
  if(!env.RAZORPAY_WEBHOOK_SECRET)return json({error:"Webhook secret is not configured"},503);
  const expected=await hmacHex(env.RAZORPAY_WEBHOOK_SECRET,raw);
  if(signature.length!==expected.length||![...signature].every((c,i)=>c===expected[i]))return json({error:"Invalid webhook signature"},401);
  let event;try{event=JSON.parse(raw)}catch{return json({error:"Invalid webhook JSON"},400)}
  const payment=event.payload?.payment?.entity||null;
  const link=event.payload?.payment_link?.entity||null;
  const isLinkPaid=event.event==="payment_link.paid"&&link?.status==="paid";
  const isCapturedPayment=["payment.captured","order.paid"].includes(event.event)&&payment?.status==="captured";
  if(isLinkPaid||isCapturedPayment){
   const reference=isLinkPaid?(link.reference_id||link.notes?.fms_reference):(payment?.notes?.fms_reference||payment?.notes?.fms_order_id||payment?.order_id);
   const order=await getOrder(env,reference);
   const paidAmount=isLinkPaid?Number(link.amount_paid??payment?.amount??0):Number(payment?.amount??0);
   const paymentId=payment?.id||link?.payments?.[0]?.payment_id||null;
   if(order&&paidAmount>=Number(order.total_paise)){
    const alreadyPaid=order.payment_status==="paid";
    await env.DB.prepare("UPDATE fms_orders SET payment_status='paid',status=CASE WHEN status IN ('cancelled','delivered','shipped','processing') THEN status ELSE 'confirmed' END,razorpay_payment_id=COALESCE(?,razorpay_payment_id),updated_at=datetime('now') WHERE id=?").bind(paymentId,order.id).run();
    if(paymentId){
     const prior=await env.DB.prepare("SELECT id FROM fms_payment_events WHERE order_id=? AND event_type=? AND payment_id=? LIMIT 1").bind(order.id,event.event,paymentId).first();
     if(!prior)await env.DB.prepare("INSERT INTO fms_payment_events(id,order_id,event_type,payment_id,payload_json) VALUES(?,?,?,?,?)").bind(uid("pay"),order.id,event.event,paymentId,raw.slice(0,10000)).run();
    }
    if(!alreadyPaid){
     try{
      const paidOrder=await getOrder(env,order.id);
      await sendWhatsAppText(env,paidOrder.customer_phone,"✅ FMStore payment received!\nReference: "+paidOrder.reference+"\nAmount: "+rupees(paidOrder.total_paise)+"\nYour order is confirmed.");
      const {lines}=await invoiceLines(env,paidOrder);
      await sendInvoiceWhatsApp(env,paidOrder,await makePdf(lines));
     }catch(e){console.warn("Paid-order WhatsApp confirmation/invoice delivery failed",e.message)}
    }
   }else if(!order){console.warn("Razorpay paid event did not match an FMStore order",String(reference||"missing reference"))}
   else{console.warn("Razorpay payment amount does not cover FMStore order",order.reference,paidAmount,order.total_paise)}
  }
  return json({received:true});
 }
 const invoiceMatch=path.match(/^\/api\/fms\/orders\/([^/]+)\/invoice$/);
 if(invoiceMatch&&request.method==="GET"){
  const order=await getOrder(env,decodeURIComponent(invoiceMatch[1]));if(!order)return json({error:"Order not found"},404);
  try{const {lines}=await invoiceLines(env,order),pdf=await makePdf(lines);
  return new Response(pdf,{headers:{"content-type":"application/pdf","content-disposition":'inline; filename="FMStore-'+order.reference+'.pdf"',"cache-control":"no-store"}});
  }catch(e){console.error("FMStore invoice PDF generation failed",e);return json({error:"Invoice PDF generation failed",detail:String(e?.message||e)},502)}
 }
 const shareMatch=path.match(/^\/api\/fms\/orders\/([^/]+)\/send-invoice$/);
 if(shareMatch&&request.method==="POST"){
  if(!session||!["owner","admin"].includes(session.role))return json({error:"Admin login required"},401);
  const order=await getOrder(env,decodeURIComponent(shareMatch[1]));if(!order)return json({error:"Order not found"},404);
  try{const {lines}=await invoiceLines(env,order),pdf=await makePdf(lines),sent=await sendInvoiceWhatsApp(env,order,pdf);return json({ok:true,acceptedByMeta:true,reference:order.reference,messageId:sent.messageId||null,deliveryStatus:"accepted_pending_delivery"});}
  catch(e){return json({error:e.message},502)}
 }
 if(path==="/api/fms/orders"&&request.method==="GET"){
  if(!session||!["owner","admin"].includes(session.role))return json({error:"Admin login required"},401);
  const search=String(url.searchParams.get("search")||"").trim().slice(0,100);
  const payment=String(url.searchParams.get("payment")||"").trim();
  const limit=Math.min(500,Math.max(1,Number(url.searchParams.get("limit")||200)));
  const offset=Math.max(0,Number(url.searchParams.get("offset")||0));
  const where="WHERE (?='' OR reference LIKE ? OR invoice_number LIKE ? OR customer_phone LIKE ? OR customer_name LIKE ?) AND (?='' OR payment_status=?)";
  const args=[search,"%"+search+"%","%"+search+"%","%"+search+"%","%"+search+"%",payment,payment];
  const total=await env.DB.prepare("SELECT COUNT(*) AS total FROM fms_orders "+where).bind(...args).first();
  const {results}=await env.DB.prepare("SELECT id,reference,invoice_number,customer_name,customer_phone,customer_address,division,subtotal_paise,total_paise,currency,status,payment_status,razorpay_order_id,razorpay_payment_id,source,created_at,updated_at FROM fms_orders "+where+" ORDER BY created_at DESC LIMIT ? OFFSET ?").bind(...args,limit,offset).all();
  return json({orders:results,total:Number(total?.total||0),limit,offset,retention:"Invoice records are retained in D1."});
 }
   if(path==="/api/fms/products"&&request.method==="GET"){
  if(!session||!["owner","admin"].includes(session.role))return json({error:"Admin login required"},401);
  const {results}=await env.DB.prepare("SELECT * FROM fms_products ORDER BY division,name").all();return json({products:results});
 }
 if(path==="/api/fms/products"&&request.method==="POST"){
  if(!session||!["owner","admin"].includes(session.role))return json({error:"Admin login required"},401);
  let d;try{d=await request.json()}catch{return json({error:"Invalid JSON"},400)}
  const division=safeText(d.division,20).toLowerCase(),name=safeText(d.name,120),sku=safeText(d.sku,40).toUpperCase(),unit=safeText(d.unit,12).toLowerCase(),description=safeText(d.description,1000),image_url=String(d.image_url||"").slice(0,650000);
  const weight=Math.floor(Number(d.base_weight_grams||500)),price=Math.round(Number(d.price_rupees||0)*100),stock=Math.floor(Number(d.stock_qty||0));
  if(!["masala","garments"].includes(division)||!name||!sku||!["g","piece"].includes(unit)||!Number.isInteger(weight)||weight<1||weight>5000||!Number.isSafeInteger(price)||price<0||price>100000000||!Number.isInteger(stock)||stock<0||stock>1000000||!validProductImage(image_url))return json({error:"Check category, product name, SKU, unit, weight, price, stock and image."},400);
  const productId=uid("prd");
  try{await env.DB.prepare("INSERT INTO fms_products(id,division,name,sku,description,image_url,unit,price_paise,base_weight_grams,price_ready,stock_qty,is_active) VALUES(?,?,?,?,?,?,?,?,?,?,?,1)").bind(productId,division,name,sku,description,image_url||null,unit,price,weight,d.price_ready?1:0,stock).run()}catch(e){return json({error:e.message.includes("UNIQUE")?"This SKU already exists. Use a unique SKU.":e.message},409)}
  return json({ok:true,id:productId});
 }
 const productMatch=path.startsWith("/api/fms/products/") ? [null, path.slice("/api/fms/products/".length).split("/")[0]] : null;
 if(productMatch&&request.method==="PATCH"){
  if(!session||!["owner","admin"].includes(session.role))return json({error:"Admin login required"},401);
  let d;try{d=await request.json()}catch{return json({error:"Invalid JSON"},400)}
  const id=decodeURIComponent(productMatch[1]),existing=await env.DB.prepare("SELECT * FROM fms_products WHERE id=?").bind(id).first();
  if(!existing)return json({error:"Product not found"},404);
  const division=safeText(d.division??existing.division,20).toLowerCase(),name=safeText(d.name??existing.name,120),sku=safeText(d.sku??existing.sku,40).toUpperCase(),unit=safeText(d.unit??existing.unit,12).toLowerCase(),description=safeText(d.description??existing.description,1000),image_url=String(d.image_url??existing.image_url??"").slice(0,650000);
  const weight=Math.floor(Number(d.base_weight_grams??existing.base_weight_grams)),price=Math.round(Number(d.price_rupees??(Number(existing.price_paise)/100))*100),stock=Math.floor(Number(d.stock_qty??existing.stock_qty));
  if(!["masala","garments"].includes(division)||!name||!sku||!["g","piece"].includes(unit)||!Number.isInteger(weight)||weight<1||weight>5000||!Number.isSafeInteger(price)||price<0||price>100000000||!Number.isInteger(stock)||stock<0||stock>1000000||!validProductImage(image_url))return json({error:"Invalid product details or image."},400);
  try{await env.DB.prepare("UPDATE fms_products SET division=?,name=?,sku=?,description=?,image_url=?,unit=?,price_paise=?,base_weight_grams=?,price_ready=?,stock_qty=?,is_active=? WHERE id=?").bind(division,name,sku,description,image_url||null,unit,price,weight,d.price_ready===undefined?existing.price_ready:(d.price_ready?1:0),stock,d.is_active===undefined?existing.is_active:(d.is_active?1:0),id).run()}catch(e){return json({error:e.message.includes("UNIQUE")?"This SKU already exists.":e.message},409)}
  return json({ok:true,id});
 }

 return json({error:"FMS route not found"},404);
}