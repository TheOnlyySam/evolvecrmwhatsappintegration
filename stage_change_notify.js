export default defineComponent({
  async run({ steps, $ }) {
    const triggerEvent = steps.trigger?.event || {};
    let event = triggerEvent;

    if (triggerEvent && typeof triggerEvent.body === "string") {
      try {
        event = JSON.parse(triggerEvent.body);
      } catch {
        event = triggerEvent;
      }
    } else if (triggerEvent && typeof triggerEvent.body === "object" && triggerEvent.body !== null) {
      event = triggerEvent.body;
    }

    const payload = event?.data || event?.record || event || {};

    function asText(v) {
      return String(v ?? "").trim();
    }

    function asNumber(v) {
      const n = Number(v);
      return Number.isFinite(n) ? n : 0;
    }

    function extractStageId(value) {
      if (Array.isArray(value)) return asNumber(value[0]);
      if (value && typeof value === "object") {
        return asNumber(value.id || value.stage_id || value[0]);
      }
      return asNumber(value);
    }

    function extractStageName(value) {
      if (Array.isArray(value)) return asText(value[1] || "");
      if (value && typeof value === "object") {
        return asText(value.name || value.stage_name || value[1] || "");
      }
      return "";
    }

    function normalizePhone(raw = "") {
      return asText(raw).replace(/[^\d]/g, "");
    }

    function phoneForWhatsApp(raw = "") {
      const p = normalizePhone(raw);
      if (!p) return "";
      if (p.startsWith("964")) return p;
      if (p.startsWith("0") && p.length > 1) return `964${p.slice(1)}`;
      return p;
    }

    const leadId = asNumber(
      payload.lead_id || payload.id || payload.res_id || payload.record_id || payload.opportunity_id
    );

    const incomingPhone =
      asText(payload.phone) ||
      asText(payload.mobile) ||
      asText(payload.customer_phone) ||
      asText(payload.partner_phone);

    const incomingName =
      asText(payload.contact_name) ||
      asText(payload.partner_name) ||
      asText(payload.customer_name) ||
      "";
    const incomingOpportunityName =
      asText(payload.opportunity_name) ||
      asText(payload.lead_name) ||
      asText(payload.name) ||
      "";

    let oldStageId = extractStageId(
      payload.old_stage_id || payload.previous_stage_id || payload.from_stage_id || payload.stage_from
    );

    let oldStageName = extractStageName(
      payload.old_stage_name || payload.previous_stage_name || payload.from_stage_name || payload.stage_from_name
    );

    let newStageId = extractStageId(
      payload.new_stage_id || payload.stage_id || payload.to_stage_id || payload.stage_to
    );

    let newStageName = extractStageName(
      payload.new_stage_name || payload.stage_name || payload.to_stage_name || payload.stage_to_name
    );

    let phone = incomingPhone;
    let name = incomingName || "عميلنا العزيز";
    let opportunityName = incomingOpportunityName;

    async function fetchLeadFromOdooById(id) {
      if (!id) return null;
      const baseUrl = "https://evolve3.odoo.com";
      const db = process.env.ODOO_DB || process.env.ODOO_DATABASE || "";
      const login = process.env.ODOO_LOGIN || process.env.ODOO_USERNAME || "";
      const password = process.env.ODOO_PASSWORD || "";
      if (!db || !login || !password) return null;

      const authBody = {
        jsonrpc: "2.0",
        method: "call",
        params: { db, login, password },
        id: 1,
      };

      const authRes = await fetch(`${baseUrl}/web/session/authenticate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(authBody),
      });
      if (!authRes.ok) return null;

      const setCookie = authRes.headers.get("set-cookie") || "";
      const cookie = setCookie.split(";")[0].trim();
      if (!cookie) return null;

      const readBody = {
        jsonrpc: "2.0",
        method: "call",
        params: {
          model: "crm.lead",
          method: "read",
          args: [[id], ["id", "name", "phone", "contact_name", "stage_id"]],
          kwargs: {},
        },
        id: 2,
      };

      const readRes = await fetch(`${baseUrl}/web/dataset/call_kw`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: cookie,
        },
        body: JSON.stringify(readBody),
      });

      const readData = await readRes.json();
      if (!readRes.ok || readData?.error) return null;

      const row = Array.isArray(readData?.result) ? readData.result[0] : null;
      if (!row) return null;

      return {
        id: asNumber(row.id),
        name: asText(row.contact_name || row.name),
        opportunityName: asText(row.name),
        phone: asText(row.phone),
        stageId: extractStageId(row.stage_id),
        stageName: extractStageName(row.stage_id),
      };
    }

    // Fallback: fetch from Odoo when webhook payload is minimal.
    if ((!phone || !newStageId || !newStageName) && leadId) {
      const lead = await fetchLeadFromOdooById(leadId);
      if (lead) {
        phone = phone || lead.phone;
        name = name === "عميلنا العزيز" ? (lead.name || name) : name;
        opportunityName = opportunityName || lead.opportunityName || "";
        newStageId = newStageId || lead.stageId;
        newStageName = newStageName || lead.stageName;
      }
    }

    const waTo = phoneForWhatsApp(phone);
    if (!waTo) {
      return {
        skipSend: true,
        error: "Stage change event ignored: missing customer phone",
        leadId,
      };
    }

    if (!newStageId && !newStageName) {
      return {
        skipSend: true,
        error: "Stage change event ignored: missing target stage",
        leadId,
        phone: waTo,
      };
    }

    const stateDb = $.service?.db || $.db || null;
    const memoryStore = globalThis.__evolveStageNotifyState || (globalThis.__evolveStageNotifyState = new Map());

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

    const stageKey = leadId ? `lead_stage_last:${leadId}` : `lead_stage_last:phone:${waTo}`;
    const previous = await dbGet(stageKey);

    const prevId = asNumber(previous?.stageId) || oldStageId;
    const prevName = asText(previous?.stageName || oldStageName || "");
    const nextId = asNumber(newStageId);
    const nextName = asText(newStageName || `المرحلة رقم ${nextId}`);

    if ((prevId && nextId && prevId === nextId) || (prevName && nextName && prevName === nextName)) {
      return {
        skipSend: true,
        error: "No stage transition detected",
        leadId,
        phone: waTo,
        stage_id: nextId,
        stage_name: nextName,
      };
    }

    await dbSet(stageKey, {
      stageId: nextId || 0,
      stageName: nextName,
      ts: Date.now(),
    });

    const lines = [
      `مرحباً ${name || "عميلنا العزيز"} 🌿`,
      "نود إبلاغك بأنه تم تحديث حالة طلبك.",
      opportunityName ? `اسم الفرصة: ${opportunityName}` : null,
      prevName
        ? `تم نقل الطلب من مرحلة: ${prevName}`
        : "تم نقل الطلب إلى مرحلة جديدة.",
      `المرحلة الحالية: ${nextName}`,
      "لأي استفسار، نحن بخدمتك دائماً.",
    ].filter(Boolean);

    const whatsappPayload = {
      messaging_product: "whatsapp",
      to: waTo,
      type: "text",
      text: { body: lines.join("\n") },
    };

    return {
      phone: waTo,
      name,
      leadId,
      previousStage: prevName || null,
      newStage: nextName,
      opportunityName: opportunityName || null,
      stage_id: nextId || null,
      shouldCreateOpportunity: false,
      opportunityCreateApproved: false,
      opportunityCreateSource: "stage_change_notification",
      whatsappPayload,
      whatsappPayloadJson: JSON.stringify(whatsappPayload),
    };
  },
});
