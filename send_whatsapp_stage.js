export default defineComponent({
  async run({ steps, $ }) {
    const codeOut =
      steps.stage_change_notify?.$return_value ||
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

    // For stage-change notifications, template messages are required to reach
    // users outside the 24-hour customer service window.
    const templateName = String(process.env.WA_STAGE_TEMPLATE_NAME || "").trim();
    const templateLanguage = String(process.env.WA_STAGE_TEMPLATE_LANG || "ar").trim();

    if (templateName) {
      const p1 = String(codeOut.name || "عميلنا العزيز").trim();
      const p2 = String(codeOut.opportunityName || "طلبكم").trim();
      const p3 = String(codeOut.newStage || "").trim() || String(codeOut.stage_id || "").trim() || "مرحلة جديدة";

      payload = {
        messaging_product: "whatsapp",
        to: payload.to,
        type: "template",
        template: {
          name: templateName,
          language: { code: templateLanguage },
          components: [
            {
              type: "body",
              parameters: [
                { type: "text", text: p1 },
                { type: "text", text: p2 },
                { type: "text", text: p3 },
              ],
            },
          ],
        },
      };
    }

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
      if (code === 131047 || code === 470) {
        return $.flow.exit(
          "WhatsApp blocked free-form message outside 24h window. Configure WA_STAGE_TEMPLATE_NAME to send a template."
        );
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
      source: "stage_change_notify",
    };
  },
});
