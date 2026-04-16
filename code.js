export default defineComponent({
  async run({ steps, $ }) {
    const triggerEvent = steps.trigger.event || {};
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
    const hasMessages = Array.isArray(value.messages) && value.messages.length > 0;
    const hasStatuses = Array.isArray(value.statuses) && value.statuses.length > 0;

    const msg = value.messages?.[0] || change.messages?.[0] || event.messages?.[0] || {};
    const contact = value.contacts?.[0] || change.contacts?.[0] || event.contacts?.[0] || {};

    if (!hasMessages && hasStatuses) {
      return {
        phone: "",
        name: "WhatsApp Lead",
        incomingMessage: "No message",
        buttonId: "",
        buttonTitle: "",
        shouldCreateOpportunity: false,
        skipSend: true,
        whatsappPayloadJson: "",
        error: "Status callback event (no inbound user message)",
      };
    }

    function extractCustomerPhoneFromPayload(payload = {}) {
      const m = payload.msg || {};
      const c = payload.contact || {};
      const v = payload.value || {};
      const ch = payload.change || {};
      const ev = payload.event || {};
      return String(
        m.from ||
        c.wa_id ||
        v.contacts?.[0]?.wa_id ||
        ch.contacts?.[0]?.wa_id ||
        ev.contacts?.[0]?.wa_id ||
        ""
      ).trim();
    }

    const phone = extractCustomerPhoneFromPayload({ msg, contact, value, change, event });
    const name = String(contact.profile?.name || phone || "WhatsApp Lead").trim();

    const buttonId = String(
      msg.interactive?.button_reply?.id ||
      msg.interactive?.list_reply?.id ||
      msg.button?.payload ||
      ""
    ).trim();

    const buttonTitle = String(
      msg.interactive?.button_reply?.title ||
      msg.interactive?.list_reply?.title ||
      msg.button?.text ||
      ""
    ).trim();

    let textBody = "";
    if (msg.type === "text") {
      textBody = String(msg.text?.body || "").trim();
    } else if (msg.type === "button" || msg.type === "interactive") {
      textBody = buttonTitle;
    }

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

    const incomingRaw = textBody || buttonTitle || "";
    const incoming = cleanText(incomingRaw);
    const hasTextInput = (
      msg.type === "text" ||
      msg.type === "button" ||
      msg.type === "interactive"
    ) && incomingRaw.trim().length > 0;
    const stateDb = $.service?.db || $.db || null;
    const memoryStore = globalThis.__evolveBotState || (globalThis.__evolveBotState = new Map());
    const dbBackend = $.service?.db ? "$.service.db" : ($.db ? "$.db" : "memory");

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

    async function dbDelete(key) {
      if (!stateDb?.delete) {
        memoryStore.delete(String(key));
        return;
      }
      try {
        await stateDb.delete(key);
      } catch {}
    }

    function extractIncomingMessageId(payload = {}) {
      const m = payload.msg || {};
      const v = payload.value || {};
      const c = payload.change || {};
      const e = payload.event || {};
      return String(
        m.id ||
        v.messages?.[0]?.id ||
        c.messages?.[0]?.id ||
        e.messages?.[0]?.id ||
        ""
      ).trim();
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
      function normalizeButtonTitle(title = "") {
        // WhatsApp button title must be short (max 20 chars).
        return String(title).trim().slice(0, 20);
      }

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
              reply: { id: b.id, title: normalizeButtonTitle(b.title) },
            })),
          },
        },
      };
    }

    function confirmationWithMainMenuButton(body) {
      return sendButtons(body, [
        { id: "go_main_menu", title: "القائمة الرئيسية" },
      ]);
    }

    function sendList(body, buttonText, sections) {
      return {
        messaging_product: "whatsapp",
        to: phone,
        type: "interactive",
        interactive: {
          type: "list",
          body: { text: body },
          action: { button: buttonText, sections },
        },
      };
    }

    function mainMenu() {
      return sendButtons(
        "أهلاً وسهلاً بكم في Evolve 🌿\nيسعدنا خدمتك، يرجى اختيار نوع الطلب:\n\n1- أريد طلب جديد\n2- أريد متابعة طلبي الحالي\n3- لدي استفسار آخر",
        [
          { id: "main_new_request", title: "طلب جديد" },
          { id: "main_order_status", title: "متابعة الطلب" },
          { id: "main_other_inquiry", title: "استفسار آخر" },
        ]
      );
    }

    function newRequestMenu() {
      return sendButtons(
        "ممتاز\nيرجى اختيار نوع الطلب الجديد:\n\n1- أريد معرفة سعر تقريبي\n2- أريد معرفة المنتجات والخامات المتوفرة\n3- أريد موقع الشركة وساعات الدوام",
        [
          { id: "nr_estimate", title: "معرفة سعر تقريبي" },
          { id: "nr_materials", title: "المنتجات والخامات" },
          { id: "nr_location", title: "موقع الشركة والدوام" },
        ]
      );
    }

    function locationReply() {
      return sendButtons(
        "أهلاً وسهلاً بكم في EVOLVE 🌿\n\nموقعنا:\nبغداد - المنصور - الداودي - شارع مطعم الساعة - قرب العناية NVN للعيانة بالسيارات\n\nأوقات الدوام:\nيومياً من 9:00 صباحاً إلى 9:00 مساءً\nعدا يوم الجمعة"
        ,
        [{ id: "go_main_menu", title: "القائمة الرئيسية" }]
      );
    }

    function materialsProductsMenu() {
      return sendButtons(
        "ممتاز\nيرجى اختيار نوع الاستفسار:\n\n1- اريد معرفة الخامات المتوفرة\n2- اريد معرفة المنتجات التي ننفذها\n3- اريد مساعدة لاختيار الخيار المناسب لي",
        [
          { id: "mat_materials", title: "الخامات المتوفرة" },
          { id: "mat_products", title: "المنتجات التي ننفذها" },
          { id: "mat_help", title: "مساعدة بالاختيار" },
        ]
      );
    }

    function productsMenu() {
      return sendText(
        "ننّفذ أعمال خشبية متكاملة حسب الطلب، وتشمل EVOLVE في:\n\nالمطابخ\nغرف النوم\nغرف الملابس\nغرف الغسيل\nديكورات الصالة\nتغليف الجدران بالأخشاب\nالأبواب الداخلية\nالأثاث مثل ميز الطعام والكراسي والطاولات\n\nيمكنكم إرسال نوع الطلب أو تفاصيل المساحة، وسنوضح لكم إمكانية التنفيذ والخطوة المناسبة للبدء."
      );
    }

    function materialsThenMenu() {
      return sendButtons(
        "نوفر عدة خامات بحسب نوع التصميم والاحتياج، وتشمل على سبيل المثال:\n\nالميلامين\nPVC\nPET\nلاكر\nVeneer\nPowder Coating\nQuartz\nPorcelain\n\nللمتابعة، يمكنك اختيار:\n\n1- أريد معرفة الفرق بين الخامات\n2- أريد ترشيح الخامة الأنسب لي\n3- الرجوع للقائمة السابقة",
        [
          { id: "mat_then_diff", title: "الفرق بين الخامات" },
          { id: "mat_then_recommend", title: "ترشيح الأنسب" },
          { id: "mat_then_back", title: "الرجوع للقائمة" },
        ]
      );
    }

    function estimateMenu() {
      return sendButtons(
        "ممتاز\nلمساعدتك في معرفة السعر التقريبي، يرجى اختيار الطريقة المناسبة:",
        [
          { id: "est_quick", title: "تقدير سريع" },
          { id: "est_style", title: "ستايل مناسب" },
          { id: "est_drawings", title: "مخطط أو صور" },
        ]
      );
    }

    const STYLE_REASON = {
      OBSIDIAN: "أسلوب فخم وجريء مع حضور بصري قوي.",
      AURUM: "طابع راقٍ بلمسات دافئة وفخامة متوازنة.",
      BLUSH: "خيار هادئ وناعم بتفاصيل مريحة.",
      LINEA: "تصميم نظيف بخطوط واضحة وعملية عالية.",
      CHROMA: "ألوان وحضور بصري واضح لمن يحب التميز.",
      BALANCE: "توازن ممتاز بين الشكل العملي والجمال.",
      NORD: "ستايل هادئ، بسيط، ومرتب جدًا.",
      ZENWOOD: "إحساس طبيعي دافئ بخامات قريبة من الخشب.",
      HERITAGE: "روح كلاسيكية بلمسة عصرية محترمة.",
      REGAL: "مظهر ملكي فاخر بتفاصيل قوية.",
    };

    const QUIZ_QUESTIONS = [
      {
        key: "q1",
        text: "س1: أي طابع بصري أقرب لك؟",
        options: [
          { id: "a", label: "فاخر وجريء" },
          { id: "b", label: "بسيط ومرتب" },
          { id: "c", label: "دافئ وطبيعي" },
        ],
      },
      {
        key: "q2",
        text: "س2: أي خامة تشدك أكثر؟",
        options: [
          { id: "a", label: "رخام ولمعة" },
          { id: "b", label: "ألوان هادئة مطفية" },
          { id: "c", label: "خشب وتدرجات طبيعية" },
        ],
      },
      {
        key: "q3",
        text: "س3: تفضّل المساحة تكون؟",
        options: [
          { id: "a", label: "ملفتة وفخمة" },
          { id: "b", label: "عملية وسهلة الاستخدام" },
          { id: "c", label: "مريحة وعائلية" },
        ],
      },
      {
        key: "q4",
        text: "س4: بالنسبة للألوان؟",
        options: [
          { id: "a", label: "غامقة/غنية" },
          { id: "b", label: "محايدة وفاتحة" },
          { id: "c", label: "أرضية وطبيعية" },
        ],
      },
      {
        key: "q5",
        text: "س5: النتيجة التي تريدها من التصميم؟",
        options: [
          { id: "a", label: "إبهار بصري" },
          { id: "b", label: "راحة وعملية" },
          { id: "c", label: "دفء وأناقة هادئة" },
        ],
      },
    ];

    const QUIZ_WEIGHTS = {
      q1: {
        a: { REGAL: 4, OBSIDIAN: 3, AURUM: 2, CHROMA: 2 },
        b: { LINEA: 4, NORD: 3, BALANCE: 2 },
        c: { ZENWOOD: 4, HERITAGE: 3, BLUSH: 2, BALANCE: 1 },
      },
      q2: {
        a: { AURUM: 3, REGAL: 3, CHROMA: 2, OBSIDIAN: 1 },
        b: { LINEA: 3, NORD: 3, BALANCE: 2, BLUSH: 1 },
        c: { ZENWOOD: 3, HERITAGE: 3, BLUSH: 2, BALANCE: 1 },
      },
      q3: {
        a: { REGAL: 3, OBSIDIAN: 3, CHROMA: 2, AURUM: 1 },
        b: { BALANCE: 3, LINEA: 3, NORD: 2 },
        c: { ZENWOOD: 3, BLUSH: 3, HERITAGE: 2, BALANCE: 1 },
      },
      q4: {
        a: { OBSIDIAN: 3, REGAL: 3, CHROMA: 2, AURUM: 1 },
        b: { NORD: 3, LINEA: 3, BALANCE: 2, BLUSH: 1 },
        c: { ZENWOOD: 3, HERITAGE: 3, BLUSH: 2, AURUM: 1 },
      },
      q5: {
        a: { REGAL: 4, OBSIDIAN: 3, CHROMA: 2, AURUM: 2 },
        b: { BALANCE: 4, LINEA: 3, NORD: 3 },
        c: { ZENWOOD: 4, BLUSH: 3, HERITAGE: 3, AURUM: 1 },
      },
    };

    const awaitingKey = `awaiting_help_details:${phone}`;
    const awaitingMaterialRecommendKey = `awaiting_material_recommend:${phone}`;
    const awaitingMaterialThenKey = `awaiting_material_then:${phone}`;
    const awaitingMaterialDiffKey = `awaiting_material_diff:${phone}`;
    const productsContextKey = `products_context:${phone}`;
    const awaitingOpenTextStageKey = `awaiting_open_text_stage:${phone}`;
    const awaitingOpenTextStageBackupKey = "awaiting_open_text_stage:last";
    const estimateFlowKey = `estimate_flow:${phone}`;
    const estimateFlowBackupKey = "estimate_flow:last";
    const estimateResultKey = `estimate_result:${phone}`;
    const awaitingPlanAssetsKey = `awaiting_plan_assets:${phone}`;
    const styleQuizKey = `style_quiz:${phone}`;
    const styleQuizBackupKey = "style_quiz:last";

    async function setAwaitingHelp(value) {
      try {
        if (value) {
          await dbSet(awaitingKey, { armed: true, ts: Date.now() });
        } else {
          await dbDelete(awaitingKey);
        }
      } catch {
        // no-op
      }
    }

    async function setAwaitingMaterialRecommend(value) {
      try {
        if (value) {
          await dbSet(awaitingMaterialRecommendKey, { armed: true, ts: Date.now() });
        } else {
          await dbDelete(awaitingMaterialRecommendKey);
        }
      } catch {
        // no-op
      }
    }

    async function getAwaitingMaterialRecommend() {
      try {
        const state = await dbGet(awaitingMaterialRecommendKey);
        if (!state?.armed) return false;
        if (state.ts && Date.now() - Number(state.ts) > 6 * 60 * 60 * 1000) {
          await dbDelete(awaitingMaterialRecommendKey);
          return false;
        }
        return true;
      } catch {
        return false;
      }
    }

    async function setProductsContext(value) {
      try {
        if (value) {
          await dbSet(productsContextKey, { armed: true, ts: Date.now() });
        } else {
          await dbDelete(productsContextKey);
        }
      } catch {
        // no-op
      }
    }

    async function setAwaitingMaterialThen(value) {
      try {
        if (value) {
          await dbSet(awaitingMaterialThenKey, { armed: true, ts: Date.now() });
        } else {
          await dbDelete(awaitingMaterialThenKey);
        }
      } catch {
        // no-op
      }
    }

    async function setAwaitingMaterialDiff(value) {
      try {
        if (value) {
          await dbSet(awaitingMaterialDiffKey, { armed: true, ts: Date.now() });
        } else {
          await dbDelete(awaitingMaterialDiffKey);
        }
      } catch {
        // no-op
      }
    }

    async function setAwaitingOpenTextStage(stage = "") {
      try {
        if (stage) {
          const payload = { stage, phone, ts: Date.now() };
          await dbSet(awaitingOpenTextStageKey, payload);
          await dbSet(awaitingOpenTextStageBackupKey, payload);
        } else {
          await dbDelete(awaitingOpenTextStageKey);
          const backup = await dbGet(awaitingOpenTextStageBackupKey);
          if (!backup?.phone || backup.phone === phone) {
            await dbDelete(awaitingOpenTextStageBackupKey);
          }
        }
      } catch {
        // no-op
      }
    }

    async function setEstimateFlow(state = null) {
      try {
        if (state && typeof state === "object") {
          const payload = { ...state, phone, ts: Date.now() };
          await dbSet(estimateFlowKey, payload);
          await dbSet(estimateFlowBackupKey, payload);
        } else {
          await dbDelete(estimateFlowKey);
          const backup = await dbGet(estimateFlowBackupKey);
          if (!backup?.phone || backup.phone === phone) {
            await dbDelete(estimateFlowBackupKey);
          }
        }
      } catch {
        // no-op
      }
    }

    async function getEstimateFlow() {
      try {
        let state = await dbGet(estimateFlowKey);
        if (!state?.step) {
          const backup = await dbGet(estimateFlowBackupKey);
          if (backup?.step && (!backup.phone || backup.phone === phone)) {
            state = backup;
          }
        }
        if (!state?.step) return null;
        if (state.ts && Date.now() - Number(state.ts) > 6 * 60 * 60 * 1000) {
          await dbDelete(estimateFlowKey);
          const backup = await dbGet(estimateFlowBackupKey);
          if (backup?.phone === phone) {
            await dbDelete(estimateFlowBackupKey);
          }
          return null;
        }
        return state;
      } catch {
        return null;
      }
    }

    async function setEstimateResultContext(ctx = null) {
      try {
        if (ctx && typeof ctx === "object") {
          await dbSet(estimateResultKey, { ...ctx, ts: Date.now() });
        } else {
          await dbDelete(estimateResultKey);
        }
      } catch {
        // no-op
      }
    }

    async function getEstimateResultContext() {
      try {
        const ctx = await dbGet(estimateResultKey);
        if (!ctx?.estimateUsd) return null;
        return ctx;
      } catch {
        return null;
      }
    }

    async function setAwaitingPlanAssets(value) {
      try {
        if (value) {
          await dbSet(awaitingPlanAssetsKey, { armed: true, ts: Date.now() });
        } else {
          await dbDelete(awaitingPlanAssetsKey);
        }
      } catch {
        // no-op
      }
    }

    async function getAwaitingPlanAssets() {
      try {
        const state = await dbGet(awaitingPlanAssetsKey);
        if (!state?.armed) return false;
        if (state.ts && Date.now() - Number(state.ts) > 12 * 60 * 60 * 1000) {
          await dbDelete(awaitingPlanAssetsKey);
          return false;
        }
        return true;
      } catch {
        return false;
      }
    }

    async function setStyleQuizState(state = null) {
      try {
        if (state && typeof state === "object") {
          const payload = { ...state, phone, ts: Date.now() };
          await dbSet(styleQuizKey, payload);
          await dbSet(styleQuizBackupKey, payload);
        } else {
          await dbDelete(styleQuizKey);
          const backup = await dbGet(styleQuizBackupKey);
          if (!backup?.phone || backup.phone === phone) {
            await dbDelete(styleQuizBackupKey);
          }
        }
      } catch {
        // no-op
      }
    }

    async function getStyleQuizState() {
      try {
        let state = await dbGet(styleQuizKey);
        if (!state?.currentIndex && state?.currentIndex !== 0) {
          const backup = await dbGet(styleQuizBackupKey);
          if ((backup?.currentIndex || backup?.currentIndex === 0) && (!backup.phone || backup.phone === phone)) {
            state = backup;
          }
        }
        if (!state?.currentIndex && state?.currentIndex !== 0) return null;
        if (state.ts && Date.now() - Number(state.ts) > 12 * 60 * 60 * 1000) {
          await dbDelete(styleQuizKey);
          const backup = await dbGet(styleQuizBackupKey);
          if (backup?.phone === phone) {
            await dbDelete(styleQuizBackupKey);
          }
          return null;
        }
        return state;
      } catch {
        return null;
      }
    }

    function getQuizQuestionPayload(index) {
      const q = QUIZ_QUESTIONS[index];
      if (!q) return null;
      return sendButtons(
        `${q.text}\n\nاختر الخيار المناسب:`,
        q.options.map((opt) => ({
          id: `quiz_${q.key}_${opt.id}`,
          title: opt.label,
        }))
      );
    }

    function getQuizQuestionIndexByKey(questionKey = "") {
      return QUIZ_QUESTIONS.findIndex((q) => q.key === questionKey);
    }

    function initQuizScores() {
      return {
        OBSIDIAN: 0, AURUM: 0, BLUSH: 0, LINEA: 0, CHROMA: 0,
        BALANCE: 0, NORD: 0, ZENWOOD: 0, HERITAGE: 0, REGAL: 0,
      };
    }

    function applyQuizWeights(scores, questionKey, answerId) {
      const weights = QUIZ_WEIGHTS[questionKey]?.[answerId] || {};
      for (const [style, points] of Object.entries(weights)) {
        scores[style] = Number(scores[style] || 0) + Number(points || 0);
      }
      return scores;
    }

    function getQuizTopTwo(scores = {}, answers = {}) {
      const entries = Object.entries(scores);
      const q1 = answers.q1;
      const q5 = answers.q5;
      const q1w = QUIZ_WEIGHTS.q1?.[q1] || {};
      const q5w = QUIZ_WEIGHTS.q5?.[q5] || {};
      entries.sort((a, b) => {
        const diff = Number(b[1]) - Number(a[1]);
        if (diff !== 0) return diff;
        const aBoost = Number(q1w[a[0]] || 0) + Number(q5w[a[0]] || 0);
        const bBoost = Number(q1w[b[0]] || 0) + Number(q5w[b[0]] || 0);
        if (bBoost !== aBoost) return bBoost - aBoost;
        return String(a[0]).localeCompare(String(b[0]));
      });
      return { first: entries[0]?.[0] || "BALANCE", second: entries[1]?.[0] || "NORD" };
    }

    function parseLayout(text = "") {
      const t = cleanText(text);
      if (/\bu\b/.test(t) || t.includes("يو") || t.includes("u shape")) return { key: "U", factor: 1.2 };
      if (/\bl\b/.test(t) || t.includes("l shape") || t.includes("زاوية") || t.includes("حرف l")) return { key: "L", factor: 1.1 };
      if (t.includes("line") || t.includes("خط") || t.includes("مستقيم")) return { key: "LINE", factor: 1.0 };
      return { key: "LINE", factor: 1.0 };
    }

    function extractLinearMeters(text = "") {
      const normalized = normalizeArabicDigits(String(text))
        .replace(/[٫,]/g, ".")
        .replace(/m2|m²|م2|م²|متر مربع/gi, " sqm ");
      const nums = normalized.match(/\d+(\.\d+)?/g);
      if (!nums?.length) return null;
      const meters = Number(nums[0]);
      if (!Number.isFinite(meters) || meters <= 0) return null;
      return meters;
    }

    function buildEstimateResultMessage(ctx) {
      return (
        `ممتاز، هذا تقدير أولي تقريبي:\n` +
        `نوع الطلب: ${ctx.requestType}\n` +
        `الأبعاد/المقاسات: ${ctx.dimensionsText}\n` +
        `شكل التخطيط: ${ctx.layoutKey}\n` +
        `المتر الطولي المحتسب: ${ctx.linearMeters}\n` +
        `السعر التقريبي: ${ctx.estimateUsd.toFixed(0)} USD\n\n` +
        `تنويه مهم: هذا السعر تقديري فقط، والسعر النهائي يعتمد على القياسات الدقيقة، نوع الخامات، التشطيبات، وتفاصيل التصميم.`
      );
    }

    function formatEstimateContextForDescription(ctx = null) {
      if (!ctx || typeof ctx !== "object") return "";
      const requestType = String(ctx.requestType || "غير محدد").trim();
      const dimensionsText = String(ctx.dimensionsText || "").trim();
      const layoutKey = String(ctx.layoutKey || "").trim();
      const estimateUsd = Number(ctx.estimateUsd || 0);
      const estimateText = Number.isFinite(estimateUsd) && estimateUsd > 0
        ? `${estimateUsd.toFixed(0)} USD`
        : "";

      const parts = [
        `نوع الطلب: ${requestType}`,
        dimensionsText ? `المقاسات: ${dimensionsText}` : "",
        layoutKey ? `التخطيط: ${layoutKey}` : "",
        estimateText ? `التقدير: ${estimateText}` : "",
      ].filter(Boolean);

      return parts.join(" | ");
    }

    function normalizeQuizAnswerFromText(question, text = "") {
      const t = cleanText(text);
      if (!question || !t) return "";
      const match = question.options.find((opt) => {
        const label = cleanText(opt.label);
        return t === label || t.includes(label) || label.includes(t);
      });
      if (match) return match.id;
      if (["1", "a"].includes(t)) return "a";
      if (["2", "b"].includes(t)) return "b";
      if (["3", "c"].includes(t)) return "c";
      return "";
    }

    function looksLikeEstimateDimensionsText(text = "") {
      const t = normalizeArabicDigits(String(text)).replace(/[٫,]/g, ".");
      if (!t.trim()) return false;
      const hasNumber = /\d+(\.\d+)?/.test(t);
      const hasUnitHint = /(?:\bm\b|متر|طولي|sqm|متر مربع)/i.test(t);
      return hasNumber && hasUnitHint;
    }

    function detectRequestTypeText(text = "") {
      const t = cleanText(text);
      if (!t) return false;
      const markers = [
        "مطبخ",
        "صالة",
        "صاله",
        "مجلس",
        "غرفة ملابس",
        "غرفة نوم",
        "اثاث",
        "أثاث",
        "ديكور",
        "ابواب",
        "أبواب",
      ];
      return markers.some((m) => t.includes(cleanText(m)));
    }
    async function getAwaitingOpenTextStage() {
      try {
        let state = await dbGet(awaitingOpenTextStageKey);
        if (!state?.stage) {
          const backup = await dbGet(awaitingOpenTextStageBackupKey);
          if (backup?.stage && (!backup.phone || backup.phone === phone)) {
            state = backup;
          }
        }
        if (!state?.stage) return "";
        if (state.ts && Date.now() - Number(state.ts) > 6 * 60 * 60 * 1000) {
          await dbDelete(awaitingOpenTextStageKey);
          const backup = await dbGet(awaitingOpenTextStageBackupKey);
          if (backup?.phone === phone) {
            await dbDelete(awaitingOpenTextStageBackupKey);
          }
          return "";
        }
        return String(state.stage);
      } catch {
        return "";
      }
    }

    async function getAwaitingMaterialDiff() {
      try {
        const state = await dbGet(awaitingMaterialDiffKey);
        if (!state?.armed) return false;
        if (state.ts && Date.now() - Number(state.ts) > 6 * 60 * 60 * 1000) {
          await dbDelete(awaitingMaterialDiffKey);
          return false;
        }
        return true;
      } catch {
        return false;
      }
    }

    async function getAwaitingMaterialThen() {
      try {
        const state = await dbGet(awaitingMaterialThenKey);
        if (!state?.armed) return false;
        if (state.ts && Date.now() - Number(state.ts) > 6 * 60 * 60 * 1000) {
          await dbDelete(awaitingMaterialThenKey);
          return false;
        }
        return true;
      } catch {
        return false;
      }
    }

    async function getProductsContext() {
      try {
        const state = await dbGet(productsContextKey);
        if (!state?.armed) return false;
        if (state.ts && Date.now() - Number(state.ts) > 6 * 60 * 60 * 1000) {
          await dbDelete(productsContextKey);
          return false;
        }
        return true;
      } catch {
        return false;
      }
    }

    function looksLikeProjectDetails(raw = "") {
      const text = cleanText(raw);
      if (!text) return false;
      const strongKeywords = [
        "مطبخ",
        "غرفة",
        "مساحة",
        "متر",
        "مخطط",
        "تصميم",
        "تنفيذ",
        "تفصيل",
        "شقة",
        "منزل",
        "فيلا",
      ];
      const hasKeyword = strongKeywords.some((k) => text.includes(k));
      const hasNumber = /\d/.test(text);
      return text.length >= 20 && (hasKeyword || hasNumber);
    }

    function isMenuChoiceText(text = "") {
      const t = cleanText(text);
      if (!t) return false;
      if (["1", "2", "3", "4"].includes(t)) return true;
      return (
        t.includes("طلب جديد") ||
        t.includes("متابعة الطلب") ||
        t.includes("استفسار") ||
        t.includes("الرجوع") ||
        t.includes("رجوع للقائمة الرئيسية")
      );
    }

    function isGreetingText(text = "") {
      const t = cleanText(text);
      if (!t) return false;
      const greetings = [
        "السلام عليكم",
        "سلام عليكم",
        "مرحبا",
        "اهلا",
        "هلا",
        "هاي",
        "hello",
        "hi",
      ];
      return greetings.some((g) => t === g || t.startsWith(`${g} `));
    }

    function looksLikeComparisonFollowupText(text = "") {
      const t = cleanText(text);
      if (!t) return false;
      const tokens = t.split(/\s+/).filter(Boolean);
      const keywordTokens = new Set([
        "الفرق",
        "فرق",
        "خشب",
        "خامة",
        "خامات",
        "مقارنة",
        "افضل",
        "pvc",
        "pet",
      ]);
      const phraseParts = [
        "بين",
        "شنو الفرق",
        "ايهما افضل",
        "فرق بين",
      ];
      const hasToken = tokens.some((x) => keywordTokens.has(x));
      const hasPhrase = phraseParts.some((p) => t.includes(p));
      return hasToken || hasPhrase;
    }

    async function getAwaitingHelp() {
      try {
        const state = await dbGet(awaitingKey);
        if (!state?.armed) return false;
        // Auto-expire stale state after 6 hours
        if (state.ts && Date.now() - Number(state.ts) > 6 * 60 * 60 * 1000) {
          await dbDelete(awaitingKey);
          return false;
        }
        return true;
      } catch {
        return false;
      }
    }

    let shouldCreateOpportunity = false;
    let opportunityCreateApproved = false;
    let opportunityCreateSource = "";
    let description = "";
    let whatsappPayload = null;
    let needsOrderStatusLookup = false;

    if (!phone) {
      return {
        phone: "",
        name,
        incomingMessage: incomingRaw || "No message",
        buttonId,
        buttonTitle,
        shouldCreateOpportunity: false,
        skipSend: true,
        whatsappPayloadJson: "",
        error: "Missing phone number in trigger payload",
      };
    }

    const awaitingHelp = await getAwaitingHelp();
    const awaitingMaterialRecommend = await getAwaitingMaterialRecommend();
    const awaitingMaterialThen = await getAwaitingMaterialThen();
    const awaitingMaterialDiff = await getAwaitingMaterialDiff();
    const productsContext = await getProductsContext();
    const awaitingOpenTextStage = await getAwaitingOpenTextStage();
    const estimateFlowState = await getEstimateFlow();
    const estimateResultCtx = await getEstimateResultContext();
    const awaitingPlanAssets = await getAwaitingPlanAssets();
    const styleQuizState = await getStyleQuizState();
    const currentQuizQuestion = styleQuizState
      ? QUIZ_QUESTIONS[Number(styleQuizState.currentIndex || 0)]
      : null;
    const quizTextAnswerId = normalizeQuizAnswerFromText(currentQuizQuestion, incomingRaw);
    const shouldHandleQuizNow = Boolean(styleQuizState) && (
      buttonId.startsWith("quiz_q") ||
      (Boolean(quizTextAnswerId) && !isMenuChoiceText(incomingRaw))
    );
    const estimateStep = String(estimateFlowState?.step || "").trim();
    const effectiveEstimateStage = (
      awaitingOpenTextStage ||
      (estimateStep === "ask_request_type" ? "estimate_request_type" : "") ||
      (estimateStep === "ask_dimensions" ? "estimate_dimensions" : "") ||
      (estimateStep === "ask_layout" ? "estimate_layout" : "")
    );
    const incomingMessageId = extractIncomingMessageId({ msg, value, change, event });
    if (incomingMessageId) {
      const processedKey = `processed_msg_id:${incomingMessageId}`;
      const alreadyProcessed = await dbGet(processedKey);
      if (alreadyProcessed?.processed) {
        return {
          phone,
          name,
          incomingMessage: incomingRaw || "No message",
          buttonId,
          buttonTitle,
          shouldCreateOpportunity: false,
          skipSend: true,
          whatsappPayloadJson: "",
          error: "Duplicate inbound message ignored",
        };
      }
      await dbSet(processedKey, { processed: true, ts: Date.now() });
    }

    // Secondary dedupe in case provider retries without stable message id.
    const inboundFingerprint = [
      String(phone || "").trim(),
      String(msg.type || "").trim(),
      String(buttonId || "").trim(),
      cleanText(incomingRaw || ""),
    ].join("|");
    const inboundFingerprintKey = `processed_fingerprint:${inboundFingerprint}`;
    const inboundFingerprintSeen = await dbGet(inboundFingerprintKey);
    if (
      inboundFingerprintSeen?.ts &&
      Date.now() - Number(inboundFingerprintSeen.ts) < 8000
    ) {
      return {
        phone,
        name,
        incomingMessage: incomingRaw || "No message",
        buttonId,
        buttonTitle,
        shouldCreateOpportunity: false,
        skipSend: true,
        whatsappPayloadJson: "",
        error: "Duplicate inbound fingerprint ignored",
      };
    }
    await dbSet(inboundFingerprintKey, { ts: Date.now() });
    if (msg.type === "image" || msg.type === "document" || msg.type === "video") {
      shouldCreateOpportunity = true;
      opportunityCreateApproved = true;
      opportunityCreateSource = "plan_images_dimensions_flow";
      description =
        `طلب يحتوي على مخطط/أبعاد/صور.\n` +
        `has_media: yes\n` +
        `message_type: ${msg.type}\n` +
        `details: ${incomingRaw || "(media without caption)"}`;
      await setAwaitingPlanAssets(false);
      await setAwaitingOpenTextStage("");
      await setEstimateFlow(null);
      whatsappPayload = confirmationWithMainMenuButton(
        "تم استلام المخطط/الصور بنجاح ✅\nتم تحويل الطلب لفريق المبيعات والمصمم، وسيتم التواصل معك خلال 24 ساعة."
      );
    } else if (awaitingPlanAssets && msg.type === "text") {
      const hasMedia = false;
      shouldCreateOpportunity = true;
      opportunityCreateApproved = true;
      opportunityCreateSource = "plan_images_dimensions_flow";
      description =
        `طلب يحتوي على مخطط/أبعاد/صور.\n` +
        `has_media: ${hasMedia ? "yes" : "no"}\n` +
        `message_type: ${msg.type}\n` +
        `details: ${incomingRaw || "(media without caption)"}`;
      await setAwaitingPlanAssets(false);
      await setAwaitingOpenTextStage("");
      whatsappPayload = confirmationWithMainMenuButton(
        "تم استلام المخطط/الصور بنجاح ✅\nتم تحويل الطلب لفريق المبيعات والمصمم، وسيتم التواصل معك خلال 24 ساعة."
      );
    } else if (
      hasTextInput &&
      (
        buttonId === "quiz_book_designer" ||
        buttonId === "style_book_designer" ||
        buttonId === "book_designer" ||
        buttonId === "need_assistant_followup" ||
        incoming.includes("حجز مناقشة مع المصمم") ||
        incoming.includes("حجز مناقشة مصمم") ||
        incoming.includes("اريد حجز مناقشة مع المصمم")
      )
    ) {
      // Force booking action to always create opportunity before any quiz/state logic.
      shouldCreateOpportunity = true;
      opportunityCreateApproved = true;
      opportunityCreateSource = "style_assistant_followup";
      description = "طلب حجز مناقشة مع المصمم";
      await setAwaitingHelp(false);
      await setAwaitingMaterialRecommend(false);
      await setAwaitingMaterialThen(false);
      await setAwaitingMaterialDiff(false);
      await setProductsContext(false);
      await setAwaitingOpenTextStage("");
      await setStyleQuizState(null);
      whatsappPayload = confirmationWithMainMenuButton(
        "تم تأكيد طلبك بنجاح ✅\nتم تحويل الطلب لفريق المبيعات، وسيتم التواصل معك قريباً."
      );
    } else if (shouldHandleQuizNow) {
      const currentIndex = Number(styleQuizState.currentIndex || 0);
      const currentQuestion = QUIZ_QUESTIONS[currentIndex];
      const currentScores = { ...(styleQuizState.scores || initQuizScores()) };
      const currentAnswers = { ...(styleQuizState.answers || {}) };
      const parts = buttonId.split("_");
      const buttonQuestionKey = parts[1] || "";
      const answerIdFromButton = parts[2] || "";

      if (!currentQuestion) {
        const { first, second } = getQuizTopTwo(currentScores, currentAnswers);
        await setStyleQuizState(null);
        whatsappPayload = sendButtons(
          `شكراً لإجاباتك 🌿\n` +
          `الستايل الأقرب لك: ${first}\n` +
          `الاختيار الثاني المناسب: ${second}\n\n` +
          `سبب الاختيار 1: ${STYLE_REASON[first]}\n` +
          `سبب الاختيار 2: ${STYLE_REASON[second]}\n\n` +
          `إذا رغبت، يمكنك المتابعة الآن:`,
          [
            { id: "quiz_book_designer", title: "حجز مناقشة مع المصمم" },
            { id: "go_main_menu", title: "القائمة الرئيسية" },
          ]
        );
      } else if (
        buttonId.startsWith("quiz_q") &&
        buttonQuestionKey &&
        buttonQuestionKey !== currentQuestion.key
      ) {
        // Ignore stale/out-of-order button clicks from older quiz messages.
        whatsappPayload = getQuizQuestionPayload(currentIndex);
      } else {
        const answerId = answerIdFromButton || quizTextAnswerId;
        if (!answerId) {
          whatsappPayload = sendText("اختر أحد الخيارات الظاهرة في السؤال الحالي، أو أرسل 1 / 2 / 3.");
        } else {
          applyQuizWeights(currentScores, currentQuestion.key, answerId);
          currentAnswers[currentQuestion.key] = answerId;
          const nextIndex = currentIndex + 1;
          if (nextIndex < QUIZ_QUESTIONS.length) {
            await setStyleQuizState({
              currentIndex: nextIndex,
              answers: currentAnswers,
              scores: currentScores,
            });
            whatsappPayload = getQuizQuestionPayload(nextIndex);
          } else {
            const { first, second } = getQuizTopTwo(currentScores, currentAnswers);
            await setStyleQuizState(null);
            whatsappPayload = sendButtons(
              `شكراً لإجاباتك 🌿\n` +
              `الستايل الأقرب لك: ${first}\n` +
              `الاختيار الثاني المناسب: ${second}\n\n` +
              `سبب الاختيار 1: ${STYLE_REASON[first]}\n` +
              `سبب الاختيار 2: ${STYLE_REASON[second]}\n\n` +
              `إذا رغبت، يمكنك المتابعة الآن:`,
              [
                { id: "quiz_book_designer", title: "حجز مناقشة مع المصمم" },
                { id: "go_main_menu", title: "القائمة الرئيسية" },
              ]
            );
          }
        }
      }
    } else if (
      hasTextInput &&
      (
        buttonId === "estimate_book_measure" ||
        buttonId === "estimate_designer_discuss" ||
        buttonId === "estimate_showroom_visit" ||
        incoming.includes("حجز موعد قياسات") ||
        incoming.includes("مناقشة مع مصمم") ||
        incoming.includes("زيارة المعرض")
      )
    ) {
      if (buttonId === "estimate_book_measure" || incoming.includes("حجز موعد قياسات")) {
        shouldCreateOpportunity = true;
        opportunityCreateApproved = true;
        opportunityCreateSource = "estimate_booking_measurement";
        const ctxText = formatEstimateContextForDescription(estimateResultCtx);
        description = ctxText
          ? `طلب حجز موعد قياسات.\n${ctxText}`
          : "طلب حجز موعد قياسات.";
        await setEstimateFlow(null);
        await setAwaitingOpenTextStage("");
        await setEstimateResultContext(null);
        whatsappPayload = confirmationWithMainMenuButton(
          "تم تسجيل طلب حجز موعد القياسات بنجاح ✅\nسيتم التواصل معك قريباً لتأكيد الموعد."
        );
      } else if (buttonId === "estimate_designer_discuss" || incoming.includes("مناقشة مع مصمم")) {
        shouldCreateOpportunity = true;
        opportunityCreateApproved = true;
        opportunityCreateSource = "estimate_designer_discussion";
        const ctxText = formatEstimateContextForDescription(estimateResultCtx);
        description = ctxText
          ? `طلب مناقشة التصميم مع المصمم.\n${ctxText}`
          : "طلب مناقشة التصميم مع المصمم.";
        await setEstimateFlow(null);
        await setAwaitingOpenTextStage("");
        await setEstimateResultContext(null);
        whatsappPayload = confirmationWithMainMenuButton(
          "تم تسجيل طلب مناقشة التصميم بنجاح ✅\nتم تحويله للفريق المختص وسيتم التواصل معك قريباً."
        );
      } else {
        await setEstimateFlow(null);
        await setAwaitingOpenTextStage("");
        await setEstimateResultContext(null);
        whatsappPayload = locationReply();
      }
    } else if (msg.type === "text" && incoming.includes("اريد حجز مناقشة مع المصمم")) {
      // THIS CREATES AN ODOO OPPORTUNITY
      shouldCreateOpportunity = true;
      opportunityCreateApproved = true;
      opportunityCreateSource = "style_assistant_followup";
      description = "طلب حجز مناقشة مع المصمم";
      whatsappPayload = confirmationWithMainMenuButton(
        "تم تأكيد طلبك بنجاح ✅\nتم تحويل الطلب لفريق المبيعات والمصمم، وسيتم التواصل معك قريباً."
      );
    } else if (msg.type === "text" && incoming.includes("معرفة سعر تقريبي")) {
      await setEstimateFlow(null);
      await setAwaitingOpenTextStage("");
      whatsappPayload = estimateMenu();
    } else if (msg.type === "text" && incoming.includes("تقدير سريع")) {
      await setEstimateFlow({ step: "ask_request_type" });
      await setAwaitingOpenTextStage("estimate_request_type");
      whatsappPayload = sendText(
        "ممتاز 👌\nالخطوة 1: أرسل نوع الطلب.\nمثال: مطبخ / غرفة ملابس / أثاث"
      );
    } else if (msg.type === "text" && incoming.includes("ستايل مناسب")) {
      await setStyleQuizState({
        currentIndex: 0,
        answers: {},
        scores: initQuizScores(),
      });
      whatsappPayload = getQuizQuestionPayload(0);
    } else if (msg.type === "text" && (incoming.includes("مخطط") || incoming.includes("صور") || incoming.includes("ابعاد") || incoming.includes("أبعاد"))) {
      await setAwaitingPlanAssets(true);
      whatsappPayload = sendText(
        "ممتاز.\nيرجى إرسال المخطط أو الأبعاد أو الصور مع أي تفاصيل إضافية.\nبعد الاستلام، يقوم الفريق بالمراجعة وإعطائك توجيه سعري تقريبي.\nالسعر النهائي يتأكد بعد مراجعة القياسات والتفاصيل المعتمدة."
      );
    } else if (
      hasTextInput &&
      !styleQuizState &&
      !effectiveEstimateStage &&
      !awaitingHelp &&
      !awaitingMaterialRecommend &&
      !awaitingMaterialThen &&
      !awaitingMaterialDiff &&
      !productsContext &&
      detectRequestTypeText(incomingRaw)
    ) {
      await setEstimateFlow({
        step: "ask_dimensions",
        requestType: incomingRaw.trim(),
      });
      await setAwaitingOpenTextStage("estimate_dimensions");
      whatsappPayload = sendText(
        "تم استلام نوع الطلب ✅\nالخطوة 2: أرسل المقاسات أو الأبعاد التقريبية.\nمثال: 4 متر طولي أو 3.5 متر."
      );
    } else if (
      msg.type === "text" &&
      incomingRaw.trim().length > 0 &&
      isGreetingText(incomingRaw) &&
      !estimateFlowState &&
      !styleQuizState &&
      !awaitingOpenTextStage
    ) {
      whatsappPayload = mainMenu();
    } else if (!styleQuizState && buttonId.startsWith("quiz_q")) {
      const parts = buttonId.split("_");
      const questionKey = parts[1] || "";
      const answerId = parts[2] || "";
      const qIndex = getQuizQuestionIndexByKey(questionKey);

      if (qIndex < 0 || !answerId) {
        await setStyleQuizState({
          currentIndex: 0,
          answers: {},
          scores: initQuizScores(),
        });
        whatsappPayload = getQuizQuestionPayload(0);
      } else {
        const scores = initQuizScores();
        const answers = { [questionKey]: answerId };
        applyQuizWeights(scores, questionKey, answerId);
        const nextIndex = qIndex + 1;
        if (nextIndex < QUIZ_QUESTIONS.length) {
          await setStyleQuizState({
            currentIndex: nextIndex,
            answers,
            scores,
          });
          whatsappPayload = getQuizQuestionPayload(nextIndex);
        } else {
          const { first, second } = getQuizTopTwo(scores, answers);
          await setStyleQuizState(null);
          whatsappPayload = sendButtons(
            `شكراً لإجاباتك 🌿\n` +
            `الستايل الأقرب لك: ${first}\n` +
            `الاختيار الثاني المناسب: ${second}\n\n` +
            `سبب الاختيار 1: ${STYLE_REASON[first]}\n` +
            `سبب الاختيار 2: ${STYLE_REASON[second]}\n\n` +
            `إذا رغبت، يمكنك المتابعة الآن:`,
            [
              { id: "quiz_book_designer", title: "حجز مناقشة مع المصمم" },
              { id: "go_main_menu", title: "القائمة الرئيسية" },
            ]
          );
        }
      }
    } else if (hasTextInput && effectiveEstimateStage === "estimate_request_type") {
      if (looksLikeEstimateDimensionsText(incomingRaw)) {
        const state = estimateFlowState || {};
        await setEstimateFlow({
          step: "ask_layout",
          requestType: String(state.requestType || "").trim() || "غير محدد",
          dimensionsText: incomingRaw.trim(),
        });
        await setAwaitingOpenTextStage("estimate_layout");
        whatsappPayload = sendText(
          "تم استلام المقاس ✅\nالخطوة 3: أرسل شكل التخطيط إن أمكن (LINE / L / U).\nمثال: L"
        );
      } else {
        await setEstimateFlow({
          step: "ask_dimensions",
          requestType: incomingRaw.trim(),
        });
        await setAwaitingOpenTextStage("estimate_dimensions");
        whatsappPayload = sendText(
          "ممتاز 👌\nالخطوة 2: أرسل المقاسات أو الأبعاد التقريبية.\nمثال: 4 متر طولي أو 3.5 متر."
        );
      }
    } else if (hasTextInput && effectiveEstimateStage === "estimate_dimensions") {
      const state = estimateFlowState || {};
      await setEstimateFlow({
        step: "ask_layout",
        requestType: state.requestType || "غير محدد",
        dimensionsText: incomingRaw.trim(),
      });
      await setAwaitingOpenTextStage("estimate_layout");
      whatsappPayload = sendText(
        "رائع 👍\nالخطوة 3: أرسل شكل التخطيط إن أمكن (LINE / L / U).\nمثال: L"
      );
    } else if (hasTextInput && effectiveEstimateStage === "estimate_layout") {
      const state = estimateFlowState || {};
      const requestType = String(state.requestType || "").trim() || "غير محدد";
      const dimensionsText = String(state.dimensionsText || "").trim();
      const linearMeters = extractLinearMeters(dimensionsText);
      if (!linearMeters) {
        if (looksLikeEstimateDimensionsText(incomingRaw)) {
          await setEstimateFlow({
            step: "ask_layout",
            requestType,
            dimensionsText: incomingRaw.trim(),
          });
          whatsappPayload = sendText(
            "تم تحديث المقاس ✅\nالآن أرسل شكل التخطيط (LINE / L / U).\nمثال: L"
          );
        } else {
          whatsappPayload = sendText(
            "لم أتمكن من قراءة المقاس بشكل صحيح.\nأرسل رقم واضح للمتر الطولي.\nمثال: 4.2 متر"
          );
        }
      } else {
        const layout = parseLayout(incomingRaw);
        const estimateUsd = linearMeters * 800 * layout.factor;
        const ctx = { requestType, dimensionsText, layoutKey: layout.key, linearMeters, estimateUsd };
        await setEstimateResultContext(ctx);
        await setEstimateFlow(null);
        await setAwaitingOpenTextStage("");
        whatsappPayload = sendButtons(
          `${buildEstimateResultMessage(ctx)}\n\nاختر الخطوة التالية:`,
          [
            { id: "estimate_book_measure", title: "حجز موعد قياسات" },
            { id: "estimate_designer_discuss", title: "مناقشة مع مصمم" },
            { id: "estimate_showroom_visit", title: "زيارة المعرض" },
          ]
        );
      }
    } else if (msg.type === "text" && incomingRaw.trim().length > 0 && awaitingOpenTextStage && !isMenuChoiceText(incomingRaw)) {
      shouldCreateOpportunity = true;
      opportunityCreateApproved = true;
      const sourceByStage = {
        mat_help: "mat_help_followup_text",
        materials_diff: "materials_diff_followup_text",
        materials_recommend: "materials_recommend_followup_text",
        products_context: "products_followup_text",
      };
      opportunityCreateSource = sourceByStage[awaitingOpenTextStage] || "final_open_text_stage";
      description = incomingRaw.trim();
      await setAwaitingHelp(false);
      await setAwaitingMaterialRecommend(false);
      await setAwaitingMaterialThen(false);
      await setAwaitingMaterialDiff(false);
      await setProductsContext(false);
      await setAwaitingOpenTextStage("");
      whatsappPayload = confirmationWithMainMenuButton(
        "تم تسجيل طلبك بنجاح ✅\nتم تحويله لفريق المبيعات، وسيقوم أحد أعضاء الفريق بالتواصل معك قريباً."
      );
    } else if (awaitingHelp && msg.type === "text" && incomingRaw.trim().length > 0) {
      shouldCreateOpportunity = true;
      opportunityCreateApproved = true;
      opportunityCreateSource = "mat_help_followup_text";
      description = incomingRaw.trim();
      await setAwaitingHelp(false);
      await setAwaitingOpenTextStage("");
      whatsappPayload = confirmationWithMainMenuButton(
        "تم تسجيل طلبك بنجاح ✅\nتم تحويله لفريق المبيعات، وسيقوم أحد أعضاء الفريق بالتواصل معك قريباً."
      );
    } else if (awaitingMaterialDiff && msg.type === "text" && incomingRaw.trim().length > 0) {
      shouldCreateOpportunity = true;
      opportunityCreateApproved = true;
      opportunityCreateSource = "materials_diff_followup_text";
      description = incomingRaw.trim();
      await setAwaitingMaterialDiff(false);
      await setAwaitingOpenTextStage("");
      whatsappPayload = confirmationWithMainMenuButton(
        "تم تسجيل طلبك بنجاح ✅\nتم تحويله إلى فريق المبيعات، وسيقوم أحد أعضاء الفريق بالتواصل معك قريباً."
      );
    } else if (awaitingMaterialRecommend && msg.type === "text" && incomingRaw.trim().length > 0) {
      shouldCreateOpportunity = true;
      opportunityCreateApproved = true;
      opportunityCreateSource = "materials_recommend_followup_text";
      description = incomingRaw.trim();
      await setAwaitingMaterialRecommend(false);
      await setAwaitingOpenTextStage("");
      whatsappPayload = confirmationWithMainMenuButton(
        "تم تسجيل طلبك بنجاح ✅\nتم تحويله لفريق المبيعات، وسيقوم أحد أعضاء الفريق بالتواصل معك قريباً."
      );
    } else if (productsContext && msg.type === "text" && incomingRaw.trim().length > 0) {
      if (looksLikeProjectDetails(incomingRaw)) {
        shouldCreateOpportunity = true;
        opportunityCreateApproved = true;
        opportunityCreateSource = "products_followup_text";
        description = incomingRaw.trim();
        await setProductsContext(false);
        await setAwaitingOpenTextStage("");
        whatsappPayload = confirmationWithMainMenuButton(
          "تم تسجيل طلبك بنجاح ✅\nتم تحويله لفريق المبيعات، وسيقوم أحد أعضاء الفريق بالتواصل معك قريباً."
        );
      } else {
        await setProductsContext(false);
        await setAwaitingOpenTextStage("");
        whatsappPayload = sendText(
          "إذا كان لديك مشروع واضح أو تفاصيل مساحة يمكن متابعتها، أرسلها ليتم تحويلها مباشرة إلى المبيعات.\nأما إذا كان الاستفسار عاماً فسيبقى ضمن FAQ."
        );
      }
    } else if (buttonId === "mat_help") {
      await setAwaitingHelp(true);
      await setAwaitingMaterialThen(false);
      await setAwaitingOpenTextStage("mat_help");
      whatsappPayload = sendText(
        "يسعدنا مساعدتك\nيرجى إرسال نبذة مختصرة عن الطلب، مثل:\n\nنوع المساحة أو المشروع\nما الذي ترغب بتنفيذه\nوأي تفاصيل أو صور أو مخطط إن توفرت\n\nوبناءً على ذلك سنرشدك إلى الخيار الأنسب من حيث المنتج أو الخامة أو الخطوة التالية."
      );
    } else if (awaitingMaterialThen && (incoming === "1" || incoming.includes("الفرق بين الخامات"))) {
      await setAwaitingMaterialThen(false);
      await setAwaitingMaterialDiff(true);
      await setAwaitingOpenTextStage("materials_diff");
      whatsappPayload = sendText(
        "ممتاز.\nاكتب لي الخامات التي تريد مقارنتها (مثلاً: PVC و PET)، وسنوضح لك الفروقات من حيث الشكل، التحمل، والاستخدام الأنسب."
      );
    } else if (awaitingMaterialThen && (incoming === "2" || incoming.includes("الخامة الانسب"))) {
      await setAwaitingMaterialThen(false);
      await setAwaitingMaterialRecommend(true);
      await setAwaitingOpenTextStage("materials_recommend");
      whatsappPayload = sendText(
        "رائع.\nأرسل ذوقك ونوع المشروع وأي تفاصيل عن المساحة، وسنرشّح لك الخامة الأنسب."
      );
    } else if (awaitingMaterialThen && (incoming === "3" || incoming.includes("الرجوع"))) {
      await setAwaitingMaterialThen(false);
      await setAwaitingOpenTextStage("");
      whatsappPayload = materialsProductsMenu();
    } else if (
      [
        "quiz_book_designer",
        "style_book_designer",
        "book_designer",
        "need_assistant_followup",
      ].includes(buttonId)
      || cleanText(buttonTitle).includes("مصمم")
      || cleanText(buttonTitle).includes("حجز موعد")
    ) {
      shouldCreateOpportunity = true;
      opportunityCreateApproved = true;
      opportunityCreateSource = "style_assistant_followup";
      description = incomingRaw?.trim() || "طلب متابعة مع مصمم";
      await setAwaitingHelp(false);
      await setAwaitingMaterialRecommend(false);
      await setAwaitingMaterialThen(false);
      await setAwaitingMaterialDiff(false);
      await setProductsContext(false);
      await setAwaitingOpenTextStage("");
      whatsappPayload = confirmationWithMainMenuButton(
        "تم تأكيد طلبك بنجاح ✅\nتم تحويل الطلب لفريق المبيعات، وسيتم التواصل معك قريباً."
      );
    } else if (buttonId === "main_new_request" || incoming === "1" || incoming.includes("طلب جديد")) {
      await setProductsContext(false);
      await setAwaitingMaterialRecommend(false);
      await setAwaitingMaterialThen(false);
      await setAwaitingMaterialDiff(false);
      await setAwaitingOpenTextStage("");
      await setEstimateFlow(null);
      await setEstimateResultContext(null);
      await setAwaitingPlanAssets(false);
      await setStyleQuizState(null);
      whatsappPayload = newRequestMenu();
    } else if (buttonId === "go_main_menu") {
      await setAwaitingHelp(false);
      await setAwaitingMaterialRecommend(false);
      await setAwaitingMaterialThen(false);
      await setAwaitingMaterialDiff(false);
      await setProductsContext(false);
      await setAwaitingOpenTextStage("");
      await setEstimateFlow(null);
      await setEstimateResultContext(null);
      await setAwaitingPlanAssets(false);
      await setStyleQuizState(null);
      whatsappPayload = mainMenu();
    } else if (incoming.includes("رجوع للقائمة الرئيسية") || incoming.includes("الرجوع للقائمة الرئيسية")) {
      await setAwaitingHelp(false);
      await setAwaitingMaterialRecommend(false);
      await setAwaitingMaterialThen(false);
      await setAwaitingMaterialDiff(false);
      await setProductsContext(false);
      await setAwaitingOpenTextStage("");
      await setEstimateFlow(null);
      await setEstimateResultContext(null);
      await setAwaitingPlanAssets(false);
      await setStyleQuizState(null);
      whatsappPayload = mainMenu();
    } else if (buttonId === "main_order_status" || incoming === "2" || incoming.includes("متابعة الطلب")) {
      needsOrderStatusLookup = true;
      whatsappPayload = sendButtons(
        "شكراً لك.\nجاري التحقق من حالة طلبك الآن...",
        [{ id: "go_main_menu", title: "القائمة الرئيسية" }]
      );
    } else if (buttonId === "nr_estimate") {
      await setEstimateFlow(null);
      await setAwaitingOpenTextStage("");
      whatsappPayload = estimateMenu();
    } else if (buttonId === "est_quick") {
      await setEstimateFlow(null);
      await setAwaitingOpenTextStage("");
      await setEstimateFlow({ step: "ask_request_type" });
      await setAwaitingOpenTextStage("estimate_request_type");
      whatsappPayload = sendText(
        "ممتاز 👌\nالخطوة 1: أرسل نوع الطلب.\nمثال: مطبخ / غرفة ملابس / أثاث"
      );
    } else if (buttonId === "est_style") {
      await setStyleQuizState({
        currentIndex: 0,
        answers: {},
        scores: initQuizScores(),
      });
      whatsappPayload = getQuizQuestionPayload(0);
    } else if (buttonId === "est_drawings") {
      await setAwaitingPlanAssets(true);
      whatsappPayload = sendText(
        "ممتاز.\nيرجى إرسال المخطط أو الأبعاد أو الصور مع أي تفاصيل إضافية.\nبعد الاستلام، يقوم الفريق بالمراجعة وإعطائك توجيه سعري تقريبي.\nالسعر النهائي يتأكد بعد مراجعة القياسات والتفاصيل المعتمدة."
      );
    } else if (buttonId === "nr_materials") {
      await setAwaitingHelp(false);
      await setAwaitingMaterialRecommend(false);
      await setAwaitingMaterialThen(false);
      await setAwaitingMaterialDiff(false);
      await setProductsContext(false);
      await setAwaitingOpenTextStage("");
      whatsappPayload = materialsProductsMenu();
    } else if (buttonId === "mat_materials") {
      await setAwaitingMaterialThen(true);
      await setAwaitingMaterialDiff(false);
      await setAwaitingOpenTextStage("");
      whatsappPayload = materialsThenMenu();
    } else if (buttonId === "mat_products") {
      await setProductsContext(true);
      await setAwaitingMaterialThen(false);
      await setAwaitingOpenTextStage("products_context");
      whatsappPayload = productsMenu();
    } else if (buttonId === "mat_then_diff") {
      await setAwaitingMaterialThen(false);
      await setAwaitingMaterialDiff(true);
      await setAwaitingOpenTextStage("materials_diff");
      whatsappPayload = sendText(
        "ممتاز.\nاكتب لي الخامات التي تريد مقارنتها (مثلاً: PVC و PET)، وسنوضح لك الفروقات من حيث الشكل، التحمل، والاستخدام الأنسب."
      );
    } else if (buttonId === "mat_then_recommend") {
      await setAwaitingMaterialThen(false);
      await setAwaitingMaterialDiff(false);
      await setAwaitingMaterialRecommend(true);
      await setAwaitingOpenTextStage("materials_recommend");
      whatsappPayload = sendText(
        "رائع.\nأرسل ذوقك ونوع المشروع وأي تفاصيل عن المساحة، وسنرشّح لك الخامة الأنسب."
      );
    } else if (buttonId === "mat_then_back") {
      await setAwaitingMaterialThen(false);
      await setAwaitingMaterialDiff(false);
      await setAwaitingOpenTextStage("");
      whatsappPayload = materialsProductsMenu();
    } else if (buttonId === "nr_location") {
      whatsappPayload = locationReply();
    } else if (
      msg.type === "text" &&
      incomingRaw.trim().length > 0 &&
      !isMenuChoiceText(incomingRaw) &&
      !isGreetingText(incomingRaw) &&
      looksLikeComparisonFollowupText(incomingRaw)
    ) {
      shouldCreateOpportunity = true;
      opportunityCreateApproved = true;
      opportunityCreateSource = "materials_diff_followup_text";
      description = incomingRaw.trim();
      await setAwaitingHelp(false);
      await setAwaitingMaterialRecommend(false);
      await setAwaitingMaterialThen(false);
      await setAwaitingMaterialDiff(false);
      await setProductsContext(false);
      await setAwaitingOpenTextStage("");
      whatsappPayload = confirmationWithMainMenuButton(
        "تم تسجيل طلبك بنجاح ✅\nتم تحويله لفريق المبيعات، وسيقوم أحد أعضاء الفريق بالتواصل معك قريباً."
      );
    } else if (msg.type === "text" && incomingRaw.trim().length > 0 && isGreetingText(incomingRaw)) {
      whatsappPayload = mainMenu();
    } else {
      whatsappPayload = mainMenu();
    }

    function shouldCreateOdooOpportunity() {
      return shouldCreateOpportunity === true && opportunityCreateApproved === true;
    }

    function buildOdooOpportunityPayload() {
      return {
        name: `WhatsApp - ${name || phone}`,
        type: "opportunity",
        contact_name: name,
        phone,
        description,
      };
    }

    return {
      phone,
      name,
      sender: {
        phone,
        waId: String(contact.wa_id || msg.from || "").trim(),
        profileName: String(contact.profile?.name || "").trim(),
      },
      incomingMessage: incomingRaw || "No message",
      buttonId,
      buttonTitle,
      shouldCreateOpportunity: shouldCreateOdooOpportunity(),
      opportunityCreateApproved,
      opportunityCreateSource,
      odooLeadPayload: buildOdooOpportunityPayload(),
      needsOrderStatusLookup,
      whatsappPayload,
      whatsappPayloadJson: JSON.stringify(whatsappPayload),
      debug: {
        dbBackend,
        needsOrderStatusLookup,
      },
    };
  },
});
