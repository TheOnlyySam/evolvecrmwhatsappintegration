export default defineComponent({
  async run({ steps, $ }) {
    const codeOut =
      steps.order_status_lookup?.$return_value ||
      steps.order_status?.$return_value ||
      steps.code?.$return_value ||
      {};
    let payload = null;
    if (codeOut.whatsappPayload && typeof codeOut.whatsappPayload === "object") {
      payload = codeOut.whatsappPayload;
    } else if (codeOut.whatsappPayloadJson) {
      try {
        payload = JSON.parse(codeOut.whatsappPayloadJson);
      } catch {
        payload = null;
      }
    }

    if (codeOut.skipSend || codeOut.error) {
      return $.flow.exit(`Skipping WhatsApp send: ${codeOut.error || "No reply needed"}`);
    }

    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return $.flow.exit("No WhatsApp payload found");
    }

    if (!payload.to) {
      return $.flow.exit("Skipping WhatsApp send: payload missing recipient number");
    }

    const stateDb = $.service?.db || $.db || null;
    const memoryStore = globalThis.__evolveSendState || (globalThis.__evolveSendState = new Map());
    async function dbSet(key, value) {
      if (!stateDb?.set) {
        memoryStore.set(String(key), value);
        return;
      }
      try {
        await stateDb.set(key, value);
      } catch {}
    }
    async function dbGet(key) {
      if (!stateDb?.get) {
        return memoryStore.has(String(key)) ? memoryStore.get(String(key)) : null;
      }
      try {
        return await stateDb.get(key);
      } catch {
        return null;
      }
    }

    const dedupeWindowMs = 15 * 1000;
    const payloadJson = JSON.stringify(payload);
    const outboundKey = `wa_outbound_last:${String(payload.to).trim()}`;
    const lastOutbound = await dbGet(outboundKey);
    if (
      lastOutbound?.payloadJson === payloadJson &&
      lastOutbound?.ts &&
      Date.now() - Number(lastOutbound.ts) < dedupeWindowMs
    ) {
      return $.flow.exit("Skipping WhatsApp send: duplicate outbound payload in short window");
    }

    await dbSet(outboundKey, { payloadJson, ts: Date.now() });

    const res = await fetch("https://graph.facebook.com/v23.0/960262400498496/messages", {
      method: "POST",
      headers: {
        "Authorization": "Bearer EAAK9qudL0SwBQzYbsgbfUHpYhhoUwPeLJzaD9AZBkW5j0YMxzZCj2BXc1DQXyhndI9MHTvPO5jOzIUxgZCqxkKkebuZCzYi1pN631QNcPJOP0CxZCxkxC8TAmOJPmLF2FjwPHirws7cFJ3xh1YgolVxbK2Hp5aI9Yo4YZBEiWQdjJji2SxAZC0HQnYKklVXSAZDZD",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });

    const data = await res.json();

    if (!res.ok) {
      const code = Number(data?.error?.code || 0);
      if (code === 131056) {
        return $.flow.exit("Skipping WhatsApp send: pair rate limit hit (131056)");
      }
      throw new Error(JSON.stringify(data));
    }

    return {
      sender: {
        phone: codeOut.phone || "",
        name: codeOut.name || "",
        waId: codeOut.sender?.waId || "",
      },
      sentTo: payload.to,
      apiResponse: data,
    };
  },
});
