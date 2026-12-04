const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

const hex = (buffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, "0")).join("");

async function verifySignature(request, rawBody, appSecret) {
  const signature = request.headers.get("x-hub-signature-256") || "";
  if (!signature.startsWith("sha256=") || !appSecret) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(appSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const digest = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(rawBody));
  const expected = "sha256=" + hex(digest);
  if (signature.length !== expected.length) return false;
  let mismatch = 0;
  for (let i = 0; i < signature.length; i++) mismatch |= signature.charCodeAt(i) ^ expected.charCodeAt(i);
  return mismatch === 0;
}

function id(prefix) {
  return prefix + "_" + crypto.randomUUID();
}

async function saveIncomingMessage(env, value) {
  const from = value.from;
  const messageId = value.id;
  if (!from || !messageId) return;
  const contactId = "wa_" + from;
  const conversationId = "conv_" + from;

  await env.DB.prepare(
    `INSERT INTO contacts (id, wa_id, phone, name)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(wa_id) DO UPDATE SET updated_at = datetime('now')`
  ).bind(contactId, from, from, value.contacts?.[0]?.profile?.name || null).run();

  await env.DB.prepare(
    `INSERT INTO conversations (id, contact_id, last_message_at)
     VALUES (?, ?, datetime('now'))
     ON CONFLICT(id) DO UPDATE SET last_message_at = datetime('now'), updated_at = datetime('now'), unread_count = unread_count + 1`
  ).bind(conversationId, contactId).run();

  const text = value.text?.body || value.button?.text || value.interactive?.button_reply?.title || value.interactive?.list_reply?.title || null;
  await env.DB.prepare(
    `INSERT OR IGNORE INTO messages (id, conversation_id, wa_message_id, direction, message_type, body, raw_json)
     VALUES (?, ?, ?, 'inbound', ?, ?, ?)`
  ).bind(id("msg"), conversationId, messageId, value.type || "unknown", text, JSON.stringify(value)).run();
}

async function handleWebhook(request, env) {
  const url = new URL(request.url);
  if (request.method === "GET" && url.pathname === "/webhook") {
    const mode = url.searchParams.get("hub.mode");
    const token = url.searchParams.get("hub.verify_token");
    const challenge = url.searchParams.get("hub.challenge");
    if (mode === "subscribe" && token && token === env.META_VERIFY_TOKEN) {
      return new Response(challenge || "", { status: 200, headers: { "content-type": "text/plain" } });
    }
    return new Response("Webhook verification failed", { status: 403 });
  }

  if (request.method === "POST" && url.pathname === "/webhook") {
    const raw = await request.text();
    const valid = await verifySignature(request, raw, env.META_APP_SECRET);
    if (!valid) return new Response("Invalid signature", { status: 401 });

    let payload;
    try { payload = JSON.parse(raw); } catch { return new Response("Invalid JSON", { status: 400 }); }

    if (payload.object === "whatsapp_business_account") {
      for (const entry of payload.entry || []) {
        for (const change of entry.changes || []) {
          const value = change.value || {};
          for (const message of value.messages || []) {
            await saveIncomingMessage(env, { ...message, contacts: value.contacts });
          }
          for (const status of value.statuses || []) {
            if (status.id) {
              await env.DB.prepare("UPDATE messages SET status = ? WHERE wa_message_id = ?")
                .bind(status.status || "unknown", status.id).run();
            }
          }
        }
      }
    }
    return new Response("EVENT_RECEIVED", { status: 200 });
  }

  if (url.pathname === "/health") return json({ ok: true, service: "yaseeni-whatsapp-crm" });

  if (url.pathname.startsWith("/api/")) {
    const supplied = request.headers.get("authorization") || "";
    if (!env.CRM_API_TOKEN || supplied !== "Bearer " + env.CRM_API_TOKEN) {
      return json({ error: "Unauthorized" }, 401);
    }
    if (request.method === "GET" && url.pathname === "/api/overview") {
      const [contacts, conversations, messages] = await Promise.all([
        env.DB.prepare("SELECT COUNT(*) AS total FROM contacts").first(),
        env.DB.prepare("SELECT COUNT(*) AS total FROM conversations WHERE status = 'open'").first(),
        env.DB.prepare("SELECT COUNT(*) AS total FROM messages WHERE date(created_at) = date('now')").first(),
      ]);
      return json({ contacts: contacts.total, openConversations: conversations.total, messagesToday: messages.total });
    }
    if (request.method === "GET" && url.pathname === "/api/conversations") {
      const { results } = await env.DB.prepare(
        `SELECT c.id, c.status, c.unread_count, c.last_message_at, p.name, p.phone,
          (SELECT body FROM messages m WHERE m.conversation_id = c.id ORDER BY m.created_at DESC LIMIT 1) AS last_message
         FROM conversations c JOIN contacts p ON p.id = c.contact_id
         ORDER BY COALESCE(c.last_message_at, c.updated_at) DESC LIMIT 100`
      ).all();
      return json({ conversations: results });
    }
    return json({ error: "Not found" }, 404);
  }

  if (request.method === "GET" && env.ASSETS) return env.ASSETS.fetch(request);
  return json({ service: "Yaseeni WhatsApp CRM", status: "ready" });
}

export default {
  async fetch(request, env) {
    try { return await handleWebhook(request, env); }
    catch (error) {
      console.error("CRM request failed", error);
      return json({ error: "Internal server error" }, 500);
    }
  },
};
