export default defineComponent({
  async run({ event, $respond }) {
    const q = event.query || {};
    const VERIFY_TOKEN = "evolve_whatsapp_odoo_2026"; // <-- must match Meta

    // Webhook verification (Meta sends GET)
    if (q["hub.mode"] === "subscribe") {
      if (q["hub.verify_token"] !== VERIFY_TOKEN) {
        return $respond({ status: 403, body: "Invalid verify token" });
      }
      return $respond({ status: 200, body: q["hub.challenge"] });
    }

    // For normal POST events, just continue workflow
    return { ok: true };
  }
});
