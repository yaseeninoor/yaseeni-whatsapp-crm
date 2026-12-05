const CACHE='yaseeni-crm-shell-v1';
self.addEventListener('install',event=>{event.waitUntil(caches.open(CACHE).then(cache=>cache.addAll(['/app-icon.svg'])));self.skipWaiting()});
self.addEventListener('activate',event=>{event.waitUntil((async()=>{for(const key of await caches.keys())if(key!==CACHE)await caches.delete(key);await self.clients.claim()})())});
self.addEventListener('fetch',event=>{
 const req=event.request,url=new URL(req.url);
 if(req.method!=='GET'||url.origin!==self.location.origin||url.pathname.startsWith('/api/')||url.pathname==='/webhook')return;
 if(req.mode==='navigate'){event.respondWith(fetch(req).catch(()=>caches.match('/')));return;}
});

self.addEventListener('push',event=>{
 let data={};try{data=event.data?event.data.json():{}}catch{data={body:event.data?.text()||'A customer sent a WhatsApp message'}}
 const title=data.title||'New WhatsApp message';
 const options={body:data.body||'A customer message is waiting.',icon:'/app-icon.svg',badge:'/app-icon.svg',tag:data.tag||'yaseeni-crm-message',data:{url:data.url||'/',conversationId:data.conversationId||null},renotify:true};
 event.waitUntil(self.registration.showNotification(title,options));
});
self.addEventListener('notificationclick',event=>{
 event.notification.close();
 const target=event.notification.data?.url||'/';
 event.waitUntil((async()=>{
  const clientsList=await self.clients.matchAll({type:'window',includeUncontrolled:true});
  for(const client of clientsList){if('focus' in client){await client.focus();if('navigate' in client)await client.navigate(target);return}}
  if(self.clients.openWindow)await self.clients.openWindow(target);
 })());
});
