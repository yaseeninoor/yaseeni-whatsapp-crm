import { PDFDocument, rgb } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
const enc = new TextEncoder();
const json = (data,status=200)=>new Response(JSON.stringify(data),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"}});
const uid = (p)=>p+"_"+crypto.randomUUID();
const money = (n)=>Math.round(Number(n)*100)/100;
async function init(env){
 await env.DB.batch([
  env.DB.prepare("CREATE TABLE IF NOT EXISTS fms_products(id TEXT PRIMARY KEY,division TEXT NOT NULL,name TEXT NOT NULL,sku TEXT UNIQUE,description TEXT,unit TEXT NOT NULL DEFAULT 'piece',price_paise INTEGER NOT NULL,base_weight_grams INTEGER NOT NULL DEFAULT 500,price_ready INTEGER NOT NULL DEFAULT 1,stock_qty INTEGER NOT NULL DEFAULT 0,is_active INTEGER NOT NULL DEFAULT 1,created_at TEXT NOT NULL DEFAULT(datetime('now')))"),
  env.DB.prepare("CREATE TABLE IF NOT EXISTS fms_orders(id TEXT PRIMARY KEY,reference TEXT NOT NULL UNIQUE,customer_name TEXT NOT NULL,customer_phone TEXT NOT NULL,customer_address TEXT,division TEXT NOT NULL,subtotal_paise INTEGER NOT NULL,total_paise INTEGER NOT NULL,currency TEXT NOT NULL DEFAULT 'INR',status TEXT NOT NULL DEFAULT 'pending_payment',payment_status TEXT NOT NULL DEFAULT 'unpaid',razorpay_order_id TEXT,razorpay_payment_id TEXT,invoice_number TEXT UNIQUE,source TEXT NOT NULL DEFAULT 'web',created_at TEXT NOT NULL DEFAULT(datetime('now')),updated_at TEXT NOT NULL DEFAULT(datetime('now')))"),
  env.DB.prepare("CREATE TABLE IF NOT EXISTS fms_order_items(id TEXT PRIMARY KEY,order_id TEXT NOT NULL REFERENCES fms_orders(id) ON DELETE CASCADE,product_id TEXT NOT NULL,product_name TEXT NOT NULL,sku TEXT,unit TEXT NOT NULL,quantity INTEGER NOT NULL,weight_grams INTEGER NOT NULL DEFAULT 500,unit_price_paise INTEGER NOT NULL,line_total_paise INTEGER NOT NULL)"),
  env.DB.prepare("CREATE TABLE IF NOT EXISTS fms_payment_events(id TEXT PRIMARY KEY,order_id TEXT NOT NULL,event_type TEXT NOT NULL,payment_id TEXT,payload_json TEXT,created_at TEXT NOT NULL DEFAULT(datetime('now')))"),
  env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_fms_orders_created ON fms_orders(created_at DESC)")
 ]);
 const productCols=await env.DB.prepare("PRAGMA table_info(fms_products)").all();
 const productColNames=new Set((productCols.results||[]).map(x=>x.name));
 if(!productColNames.has("base_weight_grams"))await env.DB.prepare("ALTER TABLE fms_products ADD COLUMN base_weight_grams INTEGER NOT NULL DEFAULT 500").run();
 if(!productColNames.has("price_ready"))await env.DB.prepare("ALTER TABLE fms_products ADD COLUMN price_ready INTEGER NOT NULL DEFAULT 1").run();
 const itemCols=await env.DB.prepare("PRAGMA table_info(fms_order_items)").all();
 if(!(itemCols.results||[]).some(x=>x.name==="weight_grams"))await env.DB.prepare("ALTER TABLE fms_order_items ADD COLUMN weight_grams INTEGER NOT NULL DEFAULT 500").run();
 await env.DB.prepare("UPDATE fms_products SET price_ready=0,price_paise=0 WHERE sku<>'FMS-MAS-005'").run();
 await env.DB.prepare("UPDATE fms_products SET price_ready=1,price_paise=10000,base_weight_grams=500,unit='g' WHERE sku='FMS-MAS-005'").run();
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
function refNo(){
 const d=new Date(),date=d.getUTCFullYear()+String(d.getUTCMonth()+1).padStart(2,"0")+String(d.getUTCDate()).padStart(2,"0");
 return "FMS-"+date+"-"+crypto.randomUUID().replaceAll("-","").slice(0,6).toUpperCase();
}
function rupees(p){return "INR "+(Number(p||0)/100).toFixed(2)}
function safeText(v,max=250){return String(v??"").replace(/[<>\r\n]/g," ").trim().slice(0,max)}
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
const FMSTORE_LOGO_JPEG_B64 = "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";
let tamilFontPromise;
async function getTamilFont(){
 if(!tamilFontPromise)tamilFontPromise=(async()=>{
  const r=await fetch("https://raw.githubusercontent.com/openmaptiles/fonts/master/noto-sans/NotoSansTamil-Regular.ttf");
  if(!r.ok)throw new Error("Tamil invoice font could not be loaded ("+r.status+")");
  return new Uint8Array(await r.arrayBuffer());
 })();
 return tamilFontPromise;
}
async function await makePdf(lines){
 const pdf=await PDFDocument.create();pdf.registerFontkit(fontkit);
 const font=await pdf.embedFont(await getTamilFont(),{subset:true});
 const logoBytes=Uint8Array.from(atob(FMSTORE_LOGO_JPEG_B64),c=>c.charCodeAt(0));
 const logo=await pdf.embedJpg(logoBytes);
 const green=rgb(.055,.24,.18),gold=rgb(.80,.61,.28),cream=rgb(.97,.95,.89),ink=rgb(.13,.18,.15),muted=rgb(.35,.40,.36),pale=rgb(.92,.95,.91),white=rgb(1,1,1);
 let page,y;
 const addPage=()=>{page=pdf.addPage([595.28,841.89]);y=page.getHeight();page.drawRectangle({x:0,y:y-142,width:595.28,height:142,color:green});page.drawRectangle({x:0,y:y-149,width:595.28,height:7,color:gold});page.drawImage(logo,{x:34,y:y-126,width:105,height:105});page.drawText("FM ANU NOOR",{x:154,y:y-55,size:25,font,color:white});page.drawText("SPICES & GARMENTS",{x:156,y:y-79,size:12,font,color:cream});page.drawText("noor@yaseenis.com  |  wa.yaseenis.com",{x:156,y:y-101,size:9,font,color:white});y-=174;page.drawRectangle({x:28,y:30,width:539,height:1,color:gold});page.drawText("FM ANU NOOR  •  நன்றி! மீண்டும் வருக",{x:34,y:15,size:9,font,color:green})};
 const measure=(s,size)=>font.widthOfTextAtSize(String(s),size);
 const wrap=(s,size,maxWidth)=>{const words=String(s??"").split(/\s+/);const out=[];let line="";for(const word of words){const test=line?line+" "+word:word;if(measure(test,size)>maxWidth&&line){out.push(line);line=word}else line=test}if(line)out.push(line);return out};
 const get=(prefix)=>lines.find(v=>v.startsWith(prefix+"|"))?.split("|").slice(1).join("|")||"—";
 addPage();
 page.drawText("வாடிக்கையாளர் ஆர்டர் ரசீது",{x:34,y:y,size:21,font,color:green});y-=34;
 const ref=get("REFERENCE"),status=get("PAYMENT"),paid=status.toLowerCase().includes("செலுத்தப்பட்டது")||status.toLowerCase().includes("paid");
 page.drawRectangle({x:30,y:y-66,width:535,height:58,color:cream,borderColor:gold,borderWidth:1});
 page.drawText("ஆர்டர் எண்",{x:44,y:y-29,size:10,font,color:muted});page.drawText(ref,{x:44,y:y-51,size:15,font,color:green});
 page.drawRectangle({x:420,y:y-48,width:128,height:28,color:paid?green:gold});page.drawText(status,{x:430,y:y-39,size:11,font,color:white});y-=88;
 page.drawText("வாடிக்கையாளர் விவரங்கள்",{x:34,y:y,size:15,font,color:green});y-=12;
 page.drawRectangle({x:30,y:y-112,width:535,height:104,color:pale});
 const labelValue=(label,value,x,yy,width=240)=>{page.drawText(label,{x,y:yy,size:10,font,color:muted});const rows=wrap(value||"-",12,width);let ty=yy-20;for(const row of rows){page.drawText(row,{x,y:ty,size:12,font,color:ink});ty-=17}return Math.max(yy-43,ty-4)};
 const top=y-22;labelValue("பெயர்",get("CUSTOMER"),44,top,235);labelValue("தொலைபேசி / WhatsApp",get("PHONE"),310,top,235);labelValue("டெலிவரி முகவரி",get("ADDRESS"),44,top-49,480);labelValue("தேதி",get("DATE"),310,top-49,235);y-=132;
 page.drawText("பொருட்களின் விவரம்",{x:34,y:y,size:15,font,color:green});y-=24;
 page.drawRectangle({x:30,y:y-24,width:535,height:25,color:green});
 page.drawText("பொருள் / SKU",{x:39,y:y-16,size:9,font,color:white});page.drawText("விலை / கிலோ",{x:280,y:y-16,size:9,font,color:white});page.drawText("அளவு",{x:378,y:y-16,size:9,font,color:white});page.drawText("தொகை",{x:493,y:y-16,size:9,font,color:white});y-=40;
 for(const row of lines.filter(v=>v.startsWith("ITEM|"))){const p=row.split("|"),nameRows=wrap(p[1]||"",11,225),qtyRows=wrap(p[3]||"",9,100),rowH=Math.max(42,nameRows.length*15,qtyRows.length*13);if(y-rowH<150){addPage();y-=5}page.drawRectangle({x:30,y:y-rowH+7,width:535,height:rowH,color:cream});let ty=y-9;for(const t of nameRows){page.drawText(t,{x:39,y:ty,size:11,font,color:ink});ty-=15}page.drawText(p[2]||"",{x:280,y:y-10,size:9,font,color:muted});ty=y-9;for(const t of qtyRows){page.drawText(t,{x:378,y:ty,size:8,font,color:muted});ty-=13}page.drawText(p[4]||"",{x:493,y:y-10,size:9,font,color:green});y-=rowH+5}
 y-=8;if(y<205){addPage();y-=5}
 page.drawRectangle({x:300,y:y-122,width:265,height:112,color:pale});
 const totals=[["மொத்தம்",get("SUBTOTAL")],["CGST",get("CGST")],["SGST",get("SGST")],["IGST",get("IGST")]];let ty=y-27;for(const [k,v] of totals){page.drawText(k,{x:314,y:ty,size:10,font,color:muted});page.drawText(v,{x:465,y:ty,size:10,font,color:ink});ty-=19}
 page.drawRectangle({x:310,y:y-111,width:245,height:29,color:green});page.drawText("செலுத்த வேண்டிய மொத்தம்",{x:319,y:y-101,size:10,font,color:white});page.drawText(get("TOTAL"),{x:470,y:y-101,size:12,font,color:white});y-=139;
 const drawWrapped=(s,x,yy,size,color,maxWidth)=>{for(const row of wrap(s,size,maxWidth)){if(yy<110){addPage();yy=y}page.drawText(row,{x,y:yy,size,font,color});yy-=size+6}return yy};
 y=drawWrapped("கட்டண குறிப்பு: "+get("TAXNOTE"),34,y,9,muted,525);y=drawWrapped("Razorpay கட்டண குறிப்பு: "+get("PAYMENTREF"),34,y-3,9,muted,525);y=drawWrapped("GSTIN நிலை: "+get("GSTIN"),34,y-3,9,muted,525);
 page.drawRectangle({x:30,y:58,width:535,height:42,color:cream});page.drawText("FM ANU NOOR-ஐ தேர்ந்தெடுத்ததற்கு நன்றி!",{x:43,y:83,size:12,font,color:green});page.drawText("ஆர்டர் உதவி: WhatsApp wa.yaseenis.com  |  noor@yaseenis.com",{x:43,y:67,size:9,font,color:muted});
 return new Uint8Array(await pdf.save());
}
async function getOrder(env,idOrRef){
 return env.DB.prepare("SELECT * FROM fms_orders WHERE id=? OR reference=? OR razorpay_order_id=?").bind(idOrRef,idOrRef,idOrRef).first();
}
async function invoiceLines(env,order){
 const {results}=await env.DB.prepare("SELECT product_name,sku,unit,quantity,weight_grams,unit_price_paise,line_total_paise FROM fms_order_items WHERE order_id=? ORDER BY rowid").bind(order.id).all();
 const paid=String(order.payment_status).toLowerCase()==="paid";
 const lines=["வாடிக்கையாளர் ஆர்டர் ரசீது","INVOICE|"+(order.invoice_number||order.reference),"REFERENCE|"+order.reference,"DATE|"+order.created_at,"PAYMENT|"+(paid?"செலுத்தப்பட்டது / PAID":"நிலுவையில் / UNPAID"),"CUSTOMER|"+order.customer_name,"PHONE|"+order.customer_phone,"ADDRESS|"+(order.customer_address||"குறிப்பிடப்படவில்லை"),"DIVISION|"+order.division.toUpperCase(),"GSTIN|விண்ணப்பம் நிலுவையில்"];
 for(const item of results){const grams=Number(item.weight_grams||0)*Number(item.quantity||0);const ratePerKg=grams>0?Math.round(Number(item.line_total_paise)*1000/grams):0;lines.push("ITEM|"+item.product_name+" ["+(item.sku||"-")+"]|₹"+(ratePerKg/100).toFixed(2)+" / kg|"+item.quantity+" பொதி · "+item.weight_grams+" கிராம் / பொதி · மொத்தம் "+grams+" கிராம்|"+rupees(item.line_total_paise))}
 lines.push("SUBTOTAL|"+rupees(order.subtotal_paise),"CGST|₹0.00","SGST|₹0.00","IGST|₹0.00","TOTAL|"+rupees(order.total_paise),"TAXNOTE|GST பதிவு செயல்பாட்டில் இல்லாததால் இந்த சோதனை ரசீதில் GST வசூலிக்கப்படவில்லை. GST பதிவு செயல்படும் வரை இதனை GST வரி விலைப்பட்டியலாக கருத வேண்டாம்.","PAYMENTREF|"+(order.razorpay_payment_id||"கட்டணம் உறுதிப்படுத்தப்படவில்லை"));
 return {items:results,lines};
}
async function sendWhatsAppText(env,phone,text){
 const token=env.META_ACCESS_TOKEN||env.WHATSAPP_ACCESS_TOKEN,numberId=env.META_PHONE_NUMBER_ID||env.WHATSAPP_PHONE_NUMBER_ID,version=env.META_GRAPH_VERSION||"v27.0";
 if(!token||!numberId)throw new Error("WhatsApp Cloud API secrets are not configured");
 const r=await fetch("https://graph.facebook.com/"+version+"/"+numberId+"/messages",{method:"POST",headers:{"Authorization":"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify({messaging_product:"whatsapp",to:phone.replace(/\D/g,""),type:"text",text:{body:text}})});
 const data=await r.json().catch(()=>({}));if(!r.ok)throw new Error(data.error?.message||"WhatsApp message failed");return data;
}
async function sendInvoiceWhatsApp(env,order,pdf){
 const token=env.META_ACCESS_TOKEN||env.WHATSAPP_ACCESS_TOKEN,numberId=env.META_PHONE_NUMBER_ID||env.WHATSAPP_PHONE_NUMBER_ID,version=env.META_GRAPH_VERSION||"v27.0";
 if(!token||!numberId)throw new Error("WhatsApp Cloud API secrets are not configured");
 const form=new FormData();form.set("messaging_product","whatsapp");form.set("type","application/pdf");form.set("file",new Blob([pdf],{type:"application/pdf"}),"invoice-"+order.reference+".pdf");
 const upload=await fetch("https://graph.facebook.com/"+version+"/"+numberId+"/media",{method:"POST",headers:{"Authorization":"Bearer "+token},body:form});
 const media=await upload.json().catch(()=>({}));if(!upload.ok||!media.id)throw new Error(media.error?.message||"Invoice upload failed");
 const sent=await fetch("https://graph.facebook.com/"+version+"/"+numberId+"/messages",{method:"POST",headers:{"Authorization":"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify({messaging_product:"whatsapp",to:order.customer_phone.replace(/\D/g,""),type:"document",document:{id:media.id,filename:"FMStore-Invoice-"+order.reference+".pdf",caption:"Your FMStore invoice. Reference: "+order.reference}})});
 const data=await sent.json().catch(()=>({}));if(!sent.ok)throw new Error(data.error?.message||"Invoice WhatsApp delivery failed");return data;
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
 if(path==="/api/fms/catalog"&&request.method==="GET"){
  const division=url.searchParams.get("division");
  const {results}=await env.DB.prepare("SELECT id,division,name,sku,description,unit,price_paise,base_weight_grams,price_ready,stock_qty FROM fms_products WHERE is_active=1 AND (? IS NULL OR division=?) ORDER BY division,name").bind(division,division).all();
  return json({products:results,currency:"INR",sample:true});
 }
 if(path==="/api/fms/orders"&&request.method==="POST"){
  let data;try{data=await request.json()}catch{return json({error:"Invalid JSON"},400)}
  const name=safeText(data.customerName,100),phone=safeText(data.customerPhone,30),address=safeText(data.address,500),division=safeText(data.division,20).toLowerCase();
  if(!name||!/^\+?[0-9 ()-]{8,20}$/.test(phone)||!["masala","garments"].includes(division)||!Array.isArray(data.items)||!data.items.length||data.items.length>20)return json({error:"Enter customer name, valid phone, division and at least one item"},400);
  const orderId=uid("ord"),reference=refNo();let total=0,items=[];
  for(const line of data.items){
   const product=await env.DB.prepare("SELECT id,division,name,sku,unit,price_paise,price_ready,base_weight_grams FROM fms_products WHERE id=? AND is_active=1").bind(String(line.productId||"")).first();
   const qty=Math.floor(Number(line.quantity));
   if(!product||product.division!==division||!Number.isInteger(qty)||qty<1||qty>100)return json({error:"Invalid product or quantity"},400);
   if(!Number(product.price_ready))return json({error:product.name+" price is pending. Please contact FMStore."},409);
   const weightGrams=product.unit==="g"?Math.floor(Number(line.weightGrams)):0;
   if(product.unit==="g"&&(!Number.isInteger(weightGrams)||weightGrams<1||weightGrams>5000))return json({error:"Choose a valid weight between 1 and 5000 grams for "+product.name},400);
   if(product.unit!=="g"&&String(line.size||"").length>12)return json({error:"Invalid garment size"},400);
   const lineUnit=product.unit==="g"?Math.round(product.price_paise*weightGrams/Number(product.base_weight_grams||500)):product.price_paise;
   const lineTotal=lineUnit*qty;total+=lineTotal;items.push({...product,quantity:qty,weightGrams,selectedUnitPrice:lineUnit,lineTotal});
  }
  await env.DB.prepare("INSERT INTO fms_orders(id,reference,customer_name,customer_phone,customer_address,division,subtotal_paise,total_paise,invoice_number,source) VALUES(?,?,?,?,?,?,?,?,?,'web')").bind(orderId,reference,name,phone,address,division,total,total,reference).run();
  for(const item of items)await env.DB.prepare("INSERT INTO fms_order_items(id,order_id,product_id,product_name,sku,unit,quantity,weight_grams,unit_price_paise,line_total_paise) VALUES(?,?,?,?,?,?,?,?,?,?)").bind(uid("itm"),orderId,item.id,item.name,item.sku,String(item.weightGrams)+" g",item.quantity,item.weightGrams,item.selectedUnitPrice,item.lineTotal).run();
  try{await sendWhatsAppText(env,phone,"FMStore order received. Reference: "+reference+". Total: "+rupees(total)+". Complete payment using the secure checkout link in your order page. We will update you after payment verification.");}catch(e){console.warn("Order WhatsApp notification not sent",e.message)}
  return json({ok:true,orderId,reference,totalPaise:total,currency:"INR",items},201);
 }
 const detailMatch=path.match(/^\/api\/fms\/orders\/([^/]+)$/);
 if(detailMatch&&request.method==="GET"){
  if(!session)return json({error:"Sign in required"},401);
  const order=await getOrder(env,decodeURIComponent(detailMatch[1]));if(!order)return json({error:"Order not found"},404);
  const {results:items}=await env.DB.prepare("SELECT product_name,sku,unit,quantity,weight_grams,unit_price_paise,line_total_paise FROM fms_order_items WHERE order_id=? ORDER BY rowid").bind(order.id).all();
  const {results:events}=await env.DB.prepare("SELECT event_type,payment_id,created_at FROM fms_payment_events WHERE order_id=? ORDER BY created_at DESC").bind(order.id).all();
  return json({order,items,paymentEvents:events});
 }
 const statusMatch=path.match(/^\/api\/fms\/orders\/([^/]+)\/status$/);
 if(statusMatch&&request.method==="PATCH"){
  if(!session)return json({error:"Sign in required"},401);
  let data;try{data=await request.json()}catch{return json({error:"Invalid JSON"},400)}
  const allowed=["new","confirmed","processing","shipped","delivered","cancelled","pending_payment","payment_link_failed"];
  if(!allowed.includes(String(data.status)))return json({error:"Invalid order status"},400);
  const order=await getOrder(env,decodeURIComponent(statusMatch[1]));if(!order)return json({error:"Order not found"},404);
  await env.DB.prepare("UPDATE fms_orders SET status=?,updated_at=datetime('now') WHERE id=?").bind(String(data.status),order.id).run();
  return json({ok:true,status:String(data.status)});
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
  const {lines}=await invoiceLines(env,order),pdf=await makePdf(lines);
  return new Response(pdf,{headers:{"content-type":"application/pdf","content-disposition":'attachment; filename="FMStore-'+order.reference+'.pdf"',"cache-control":"no-store"}});
 }
 const shareMatch=path.match(/^\/api\/fms\/orders\/([^/]+)\/send-invoice$/);
 if(shareMatch&&request.method==="POST"){
  if(!session)return json({error:"Sign in required"},401);
  const order=await getOrder(env,decodeURIComponent(shareMatch[1]));if(!order)return json({error:"Order not found"},404);
  try{const {lines}=await invoiceLines(env,order),pdf=await makePdf(lines);await sendInvoiceWhatsApp(env,order,pdf);return json({ok:true,reference:order.reference});}
  catch(e){return json({error:e.message},502)}
 }
 if(path==="/api/fms/orders"&&request.method==="GET"){
  if(!session)return json({error:"Sign in required"},401);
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
  if(!session)return json({error:"Sign in required"},401);
  const {results}=await env.DB.prepare("SELECT * FROM fms_products ORDER BY division,name").all();return json({products:results});
 }
 if(path==="/api/fms/products"&&request.method==="POST"){
  if(!session)return json({error:"Sign in required"},401);
  let d;try{d=await request.json()}catch{return json({error:"Invalid JSON"},400)}
  const division=safeText(d.division,20).toLowerCase(),name=safeText(d.name,120),sku=safeText(d.sku,40).toUpperCase(),unit=safeText(d.unit,12).toLowerCase(),description=safeText(d.description,1000);
  const weight=Math.floor(Number(d.base_weight_grams||500)),price=Math.round(Number(d.price_rupees||0)*100),stock=Math.floor(Number(d.stock_qty||0));
  if(!["masala","garments"].includes(division)||!name||!sku||!["g","piece"].includes(unit)||!Number.isInteger(weight)||weight<1||weight>5000||!Number.isSafeInteger(price)||price<0||price>100000000||!Number.isInteger(stock)||stock<0||stock>1000000)return json({error:"Check category, product name, SKU, unit, weight, price and stock values."},400);
  const productId=uid("prd");
  try{await env.DB.prepare("INSERT INTO fms_products(id,division,name,sku,description,unit,price_paise,base_weight_grams,price_ready,stock_qty,is_active) VALUES(?,?,?,?,?,?,?,?,?,?,1)").bind(productId,division,name,sku,description,unit,price,weight,d.price_ready?1:0,stock).run()}catch(e){return json({error:e.message.includes("UNIQUE")?"This SKU already exists. Use a unique SKU.":e.message},409)}
  return json({ok:true,id:productId});
 }
 const productMatch=path.startsWith("/api/fms/products/") ? [null, path.slice("/api/fms/products/".length).split("/")[0]] : null;
 if(productMatch&&request.method==="PATCH"){
  if(!session)return json({error:"Sign in required"},401);
  let d;try{d=await request.json()}catch{return json({error:"Invalid JSON"},400)}
  const id=decodeURIComponent(productMatch[1]),existing=await env.DB.prepare("SELECT * FROM fms_products WHERE id=?").bind(id).first();
  if(!existing)return json({error:"Product not found"},404);
  const division=safeText(d.division??existing.division,20).toLowerCase(),name=safeText(d.name??existing.name,120),sku=safeText(d.sku??existing.sku,40).toUpperCase(),unit=safeText(d.unit??existing.unit,12).toLowerCase(),description=safeText(d.description??existing.description,1000);
  const weight=Math.floor(Number(d.base_weight_grams??existing.base_weight_grams)),price=Math.round(Number(d.price_rupees??(Number(existing.price_paise)/100))*100),stock=Math.floor(Number(d.stock_qty??existing.stock_qty));
  if(!["masala","garments"].includes(division)||!name||!sku||!["g","piece"].includes(unit)||!Number.isInteger(weight)||weight<1||weight>5000||!Number.isSafeInteger(price)||price<0||price>100000000||!Number.isInteger(stock)||stock<0||stock>1000000)return json({error:"Invalid product details."},400);
  try{await env.DB.prepare("UPDATE fms_products SET division=?,name=?,sku=?,description=?,unit=?,price_paise=?,base_weight_grams=?,price_ready=?,stock_qty=?,is_active=? WHERE id=?").bind(division,name,sku,description,unit,price,weight,d.price_ready===undefined?existing.price_ready:(d.price_ready?1:0),stock,d.is_active===undefined?existing.is_active:(d.is_active?1:0),id).run()}catch(e){return json({error:e.message.includes("UNIQUE")?"This SKU already exists.":e.message},409)}
  return json({ok:true,id});
 }

 return json({error:"FMS route not found"},404);
}