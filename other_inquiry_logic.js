export default defineComponent({
  async run({ steps, $ }) {
    const base = steps.code?.$return_value || {};
    const phone = String(base.phone || "").trim();
    if (!phone) return base;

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

    const entry = event.entry?.[0] || {};
    const change = entry.changes?.[0] || event.changes?.[0] || {};
    const value = change.value || event.value || {};
    const msg = value.messages?.[0] || change.messages?.[0] || event.messages?.[0] || {};

    const msgType = String(msg.type || "").trim();
    const buttonId = String(
      msg.interactive?.button_reply?.id ||
      msg.interactive?.list_reply?.id ||
      msg.button?.payload ||
      base.buttonId ||
      ""
    ).trim();
    const incomingMessage = String(base.incomingMessage || "").trim();

    function normalizeArabicDigits(str = "") {
      return String(str)
        .replace(/[٠-٩]/g, d => "٠١٢٣٤٥٦٧٨٩".indexOf(d))
        .replace(/[۰-۹]/g, d => "۰۱۲۳۴۵۶۷۸۹".indexOf(d))
        .trim()
        .toLowerCase();
    }

    function cleanText(str = "") {
      return normalizeArabicDigits(str)
        .replace(/\s+/g, " ")
        .replace(/[^\p{L}\p{N}\s-]/gu, "")
        .trim();
    }

    const incomingSimple = cleanText(incomingMessage);

    const stateDb = $.service?.db || $.db || null;
    const memoryStore = globalThis.__evolveOtherInquiryState || (globalThis.__evolveOtherInquiryState = new Map());
    const stageKey = `other_inquiry_stage:${phone}`;
    const stageBackupKey = "other_inquiry_stage:last";
    const armedKey = `other_inquiry_armed:${phone}`;

    async function dbSet(key, val) {
      if (!stateDb?.set) {
        memoryStore.set(String(key), val);
        return;
      }
      try {
        await stateDb.set(key, val);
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

    async function dbDelete(key) {
      if (!stateDb?.delete) {
        memoryStore.delete(String(key));
        return;
      }
      try {
        await stateDb.delete(key);
      } catch {}
    }

    async function setStage(stage = "") {
      if (!stage) {
        await dbDelete(stageKey);
        const backup = await dbGet(stageBackupKey);
        if (!backup?.phone || backup.phone === phone) {
          await dbDelete(stageBackupKey);
        }
        return;
      }
      const payload = { stage, phone, ts: Date.now() };
      await dbSet(stageKey, payload);
      await dbSet(stageBackupKey, payload);
    }

    async function setArmed(value) {
      if (!value) {
        await dbDelete(armedKey);
        return;
      }
      await dbSet(armedKey, { armed: true, ts: Date.now() });
    }

    async function getArmed() {
      const state = await dbGet(armedKey);
      if (!state?.armed) return false;
      if (state.ts && Date.now() - Number(state.ts) > 30 * 60 * 1000) {
        await dbDelete(armedKey);
        return false;
      }
      return true;
    }

    async function getStage() {
      let s = await dbGet(stageKey);
      if (!s?.stage) {
        const backup = await dbGet(stageBackupKey);
        if (backup?.stage && (!backup.phone || backup.phone === phone)) {
          s = backup;
        }
      }
      if (!s?.stage) return "";
      if (s.ts && Date.now() - Number(s.ts) > 12 * 60 * 60 * 1000) {
        await dbDelete(stageKey);
        const backup = await dbGet(stageBackupKey);
        if (backup?.phone === phone) {
          await dbDelete(stageBackupKey);
        }
        return "";
      }
      return String(s.stage);
    }

    function sendText(body) {
      return {
        messaging_product: "whatsapp",
        to: phone,
        type: "text",
        text: { body },
      };
    }

    function sendButtons(body, buttons) {
      return {
        messaging_product: "whatsapp",
        to: phone,
        type: "interactive",
        interactive: {
          type: "button",
          body: { text: body },
          action: {
            buttons: buttons.map((b) => ({
              type: "reply",
              reply: { id: b.id, title: String(b.title).trim().slice(0, 20) },
            })),
          },
        },
      };
    }

    function confirmation(body) {
      return sendButtons(body, [{ id: "go_main_menu", title: "القائمة الرئيسية" }]);
    }

    function otherInquiryMenu() {
      return sendButtons(
        "شكراً لك. يرجى اختيار نوع الاستفسار",
        [
          { id: "inq_partner", title: "تعاون أو شراكة" },
          { id: "inq_job", title: "التقديم على وظيفة" },
          { id: "inq_other", title: "استفسار آخر" },
        ]
      );
    }

    function buildMergedOpportunity(description, source) {
      const out = { ...base };
      out.shouldCreateOpportunity = true;
      out.opportunityCreateApproved = true;
      out.opportunityCreateSource = source;
      out.odooLeadPayload = {
        ...(base.odooLeadPayload || {}),
        name: base.odooLeadPayload?.name || `WhatsApp - ${base.name || phone}`,
        type: "opportunity",
        contact_name: base.name || phone,
        phone,
        description,
      };
      return out;
    }

    const stage = await getStage();
    const inquiryArmed = await getArmed();
    const choosePartnerByText =
      incomingSimple.includes("تعاون") || incomingSimple.includes("شراكة");
    const chooseJobByText =
      incomingSimple.includes("وظيفة") || incomingSimple.includes("وظيفه") || incomingSimple.includes("تقديم");
    const chooseOtherByText =
      incomingSimple === "استفسار اخر" || incomingSimple === "استفسار آخر";
    const hasActiveInquiryStage = Boolean(stage);

    if (
      buttonId === "main_other_inquiry" ||
      incomingSimple === "3" ||
      (
        !hasActiveInquiryStage &&
        (incomingSimple === "استفسار اخر" || incomingSimple === "استفسار آخر")
      )
    ) {
      await setArmed(true);
      const whatsappPayload = otherInquiryMenu();
      return { ...base, whatsappPayload, whatsappPayloadJson: JSON.stringify(whatsappPayload) };
    }

    if (!hasActiveInquiryStage && (buttonId === "inq_partner" || choosePartnerByText)) {
      await setArmed(true);
      await setStage("inq_partner_message");
      const whatsappPayload = sendText(
        "شكراً لاهتمامكم بالتعاون مع Evolve.\nيرجى إرسال تفاصيل التعاون أو الشراكة المقترحة، وسيتم تحويلها للفريق المختص."
      );
      return { ...base, whatsappPayload, whatsappPayloadJson: JSON.stringify(whatsappPayload) };
    }

    if (!hasActiveInquiryStage && (buttonId === "inq_job" || chooseJobByText)) {
      await setArmed(true);
      await setStage("inq_job_cv");
      const whatsappPayload = sendText(
        "شكراً لاهتمامكم بالانضمام إلى Evolve.\nيرجى إرسال السيرة الذاتية كملف PDF أو صورة واضحة، وسيتم مراجعتها من قبل الفريق المختص."
      );
      return { ...base, whatsappPayload, whatsappPayloadJson: JSON.stringify(whatsappPayload) };
    }

    if (!hasActiveInquiryStage && (buttonId === "inq_other" || chooseOtherByText)) {
      await setArmed(true);
      await setStage("inq_other_message");
      const whatsappPayload = sendText(
        "تفضل بكتابة استفسارك، وسيتم مراجعته والرد عليك بأقرب وقت."
      );
      return { ...base, whatsappPayload, whatsappPayloadJson: JSON.stringify(whatsappPayload) };
    }

    if (stage === "inq_partner_message" && msgType === "text" && incomingMessage) {
      await setStage("");
      await setArmed(false);
      const description = `طلب تعاون أو شراكة:\n${incomingMessage}`;
      const out = buildMergedOpportunity(description, "inq_partner_message");
      out.whatsappPayload = confirmation(
        "تم استلام طلب التعاون/الشراكة بنجاح ✅\nتم تحويله للفريق المختص وسيتم التواصل معكم قريباً."
      );
      out.whatsappPayloadJson = JSON.stringify(out.whatsappPayload);
      return out;
    }

    if (stage === "inq_other_message" && msgType === "text" && incomingMessage) {
      await setStage("");
      await setArmed(false);
      const description = `استفسار آخر:\n${incomingMessage}`;
      const out = buildMergedOpportunity(description, "inq_other_message");
      out.whatsappPayload = confirmation(
        "تم استلام استفسارك بنجاح ✅\nتم تحويله للفريق المختص وسيتم الرد عليك بأقرب وقت."
      );
      out.whatsappPayloadJson = JSON.stringify(out.whatsappPayload);
      return out;
    }

    if (
      (stage === "inq_partner_message" || stage === "inq_other_message") &&
      (msgType === "image" || msgType === "document" || msgType === "video")
    ) {
      await setStage("");
      await setArmed(false);
      const source = stage === "inq_partner_message"
        ? "inq_partner_attachment"
        : "inq_other_attachment";
      const header = stage === "inq_partner_message"
        ? "طلب تعاون أو شراكة"
        : "استفسار آخر";
      const description =
        `${header}.\n` +
        `has_attachment: yes\n` +
        `attachment_type: ${msgType}\n` +
        `details: ${incomingMessage || "(attachment without caption)"}`;
      const out = buildMergedOpportunity(description, source);
      out.whatsappPayload = confirmation(
        "تم استلام طلبك بنجاح ✅\nتم تحويله للفريق المختص وسيتم التواصل معك قريباً."
      );
      out.whatsappPayloadJson = JSON.stringify(out.whatsappPayload);
      return out;
    }

    if (stage === "inq_job_cv" && (msgType === "image" || msgType === "document")) {
      await setStage("");
      await setArmed(false);
      const description =
        `طلب تقديم على وظيفة.\n` +
        `has_attachment: yes\n` +
        `attachment_type: ${msgType}\n` +
        `details: ${incomingMessage || "(attachment without caption)"}`;
      const out = buildMergedOpportunity(description, "inq_job_cv_attachment");
      out.whatsappPayload = confirmation(
        "تم استلام طلب التقديم والسيرة الذاتية بنجاح ✅\nتم تحويله للفريق المختص وسيتم التواصل معك عند الحاجة."
      );
      out.whatsappPayloadJson = JSON.stringify(out.whatsappPayload);
      return out;
    }

    if (stage === "inq_job_cv" && msgType === "text") {
      const whatsappPayload = sendText(
        "يرجى إرسال السيرة الذاتية كملف PDF أو صورة واضحة.\nبعد الاستلام سيتم تحويل طلبك للفريق المختص."
      );
      return { ...base, whatsappPayload, whatsappPayloadJson: JSON.stringify(whatsappPayload) };
    }

    if (
      !hasActiveInquiryStage &&
      inquiryArmed &&
      (msgType === "text" || msgType === "image" || msgType === "document" || msgType === "video")
    ) {
      await setArmed(false);
      const isAttachment = msgType === "image" || msgType === "document" || msgType === "video";
      const description = isAttachment
        ? (
          `استفسار آخر.\n` +
          `has_attachment: yes\n` +
          `attachment_type: ${msgType}\n` +
          `details: ${incomingMessage || "(attachment without caption)"}`
        )
        : `استفسار آخر:\n${incomingMessage || "(no text)"}`;
      const out = buildMergedOpportunity(
        description,
        isAttachment ? "inq_fallback_attachment" : "inq_fallback_message"
      );
      out.whatsappPayload = confirmation(
        "تم استلام طلبك بنجاح ✅\nتم تحويله للفريق المختص وسيتم التواصل معك قريباً."
      );
      out.whatsappPayloadJson = JSON.stringify(out.whatsappPayload);
      return out;
    }

    return base;
  },
});
