export default defineComponent({
  async run({ steps }) {
    const codeOut =
      steps.other_inquiry_logic?.$return_value ||
      steps.code?.$return_value ||
      {};

    if (!codeOut.needsOrderStatusLookup) {
      return codeOut;
    }

    const phone = String(codeOut.phone || "").trim();
    if (!phone) {
      return codeOut;
    }

    function normalizePhoneForMatch(raw = "") {
      return String(raw).replace(/[^\d]/g, "");
    }

    function buildPhoneCandidates(raw = "") {
      const base = normalizePhoneForMatch(raw);
      const out = new Set();
      if (!base) return [];
      out.add(base);

      // Iraq common variants:
      // +964773... <-> 964773... <-> 0773...
      if (base.startsWith("964") && base.length > 3) {
        const local = base.slice(3);
        out.add(local);
        if (!local.startsWith("0")) out.add(`0${local}`);
      }
      if (base.startsWith("0") && base.length > 1) {
        const local = base.slice(1);
        out.add(local);
        out.add(`964${local}`);
      }

      return Array.from(out).filter(Boolean);
    }

    function pickRowPhone(row = {}) {
      return String(row?.phone || "").trim();
    }

    function rowMatchesPhone(row = {}, candidates = []) {
      const p1 = normalizePhoneForMatch(row?.phone || "");
      const pool = [p1].filter(Boolean);
      if (!pool.length || !candidates.length) return false;

      return pool.some((stored) =>
        candidates.some((c) => {
          if (!c) return false;
          if (stored === c) return true;
          if (stored.length >= 7 && c.length >= 7) {
            // tolerate prefixes (country code / trunk code differences)
            return stored.endsWith(c) || c.endsWith(stored);
          }
          return false;
        })
      );
    }

    function sendButtons(body, buttons) {
      function normalizeButtonTitle(title = "") {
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

    function extractCookieHeaderFromAny(input) {
      if (!input) return "";
      if (typeof input === "string") {
        return input.includes("=") ? input : "";
      }
      if (Array.isArray(input)) {
        return input
          .map((h) => String(h).split(";")[0].trim())
          .filter((x) => x.includes("="))
          .join("; ");
      }
      if (typeof input === "object") {
        const setCookie =
          input["set-cookie"] ||
          input["Set-Cookie"] ||
          input.headers?.["set-cookie"] ||
          input.headers?.["Set-Cookie"] ||
          [];
        return extractCookieHeaderFromAny(setCookie);
      }
      return "";
    }

    async function getOdooCookieFromAuth() {
      const baseUrl = "https://evolve3.odoo.com";
      const db = process.env.ODOO_DB || process.env.ODOO_DATABASE || "";
      const login = process.env.ODOO_LOGIN || process.env.ODOO_USERNAME || "";
      const password = process.env.ODOO_PASSWORD || "";
      if (!db || !login || !password) return "";

      try {
        const body = {
          jsonrpc: "2.0",
          method: "call",
          params: { db, login, password },
          id: 1,
        };
        const res = await fetch(`${baseUrl}/web/session/authenticate`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        if (!res.ok) return "";
        const setCookie = res.headers.get("set-cookie") || "";
        if (!setCookie) return "";
        return setCookie.split(";")[0].trim();
      } catch {
        return "";
      }
    }

    async function getOpportunitiesByPhone() {
      const baseUrl = "https://evolve3.odoo.com";
      const phoneCandidates = buildPhoneCandidates(phone);
      let cookieHeader =
        steps.post_request?.$return_value?.cookieHeader ||
        steps.code1?.$return_value?.cookieHeader ||
        steps.code1?.$return_value ||
        extractCookieHeaderFromAny(steps.post_request1?.headers) ||
        extractCookieHeaderFromAny(steps.post_request1?.$return_value?.headers) ||
        "";

      if (!cookieHeader) {
        cookieHeader = await getOdooCookieFromAuth();
      }
      if (!cookieHeader) {
        return { ok: false, reason: "missing_cookie", found: false, phoneCandidates };
      }

      async function searchReadByDomain(domain) {
        const body = {
          jsonrpc: "2.0",
          method: "call",
          params: {
            model: "crm.lead",
            method: "search_read",
            args: [domain],
            kwargs: {
              fields: ["id", "name", "phone", "stage_id", "write_date", "create_date"],
              limit: 50,
              order: "write_date desc,id desc",
            },
          },
          id: 1,
        };

        const res = await fetch(`${baseUrl}/web/dataset/call_kw`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Cookie: cookieHeader,
          },
          body: JSON.stringify(body),
        });
        const data = await res.json();
        return { res, data };
      }

      try {
        const coarse = phoneCandidates[0] || phone;
        const domainPrimary = [
          "&",
          ["type", "=", "opportunity"],
          ["phone", "ilike", coarse],
        ];

        let { res, data } = await searchReadByDomain(domainPrimary);
        if (!res.ok || data?.error) {
          // Fallback domain in case instance rejects the primary domain.
          const domainFallback = [
            ["type", "=", "opportunity"],
            ["phone", "ilike", coarse],
          ];
          const second = await searchReadByDomain(domainFallback);
          res = second.res;
          data = second.data;
        }

        if (!res.ok || data?.error) {
          const errorMessage =
            data?.error?.data?.message ||
            data?.error?.message ||
            "Unknown Odoo error";
          return {
            ok: false,
            reason: "odoo_error",
            found: false,
            phoneCandidates,
            odooError: String(errorMessage),
          };
        }

        const rows = Array.isArray(data?.result) ? data.result : [];
        if (!rows.length) {
          return { ok: true, reason: "no_rows", found: false, phoneCandidates, checkedRows: 0 };
        }

        const matched = rows.filter((r) => rowMatchesPhone(r, phoneCandidates));
        if (!matched.length) {
          return {
            ok: true,
            reason: "no_strict_match",
            found: false,
            phoneCandidates,
            checkedRows: rows.length,
            samplePhones: rows.slice(0, 5).map((r) => pickRowPhone(r)),
          };
        }

        const items = matched.map((row) => {
          const stageName = Array.isArray(row?.stage_id) ? String(row.stage_id[1] || "").trim() : "";
          return {
            leadId: row?.id || null,
            leadName: String(row?.name || "Opportunity").trim(),
            stageName: stageName || "غير محددة",
            phone: pickRowPhone(row),
          };
        });

        return {
          ok: true,
          found: true,
          items,
          total: items.length,
          phoneCandidates,
          checkedRows: rows.length,
        };
      } catch {
        return { ok: false, reason: "lookup_exception", found: false, phoneCandidates };
      }
    }

    const status = await getOpportunitiesByPhone();

    let whatsappPayload = null;
    if (status?.found) {
      const lines = (status.items || []).slice(0, 8).map((x, i) =>
        `${i + 1}- ${x.leadName} - ${x.stageName}`
      );
      const hasMore = Number(status.total || 0) > lines.length;
      whatsappPayload = sendButtons(
        `شكراً لك 🌿\nتم العثور على ${status.total} طلب(ات) مرتبطة برقمك:\n\n${lines.join("\n")}${hasMore ? "\n..." : ""}`,
        [{ id: "go_main_menu", title: "القائمة الرئيسية" }]
      );
    } else if (status?.reason === "missing_cookie") {
      whatsappPayload = sendButtons(
        "شكراً لك.\nلا يمكنني حالياً الوصول المباشر لنظام المتابعة من هذه الجلسة.\nيرجى المحاولة بعد قليل أو اختيار القائمة الرئيسية.",
        [{ id: "go_main_menu", title: "القائمة الرئيسية" }]
      );
    } else {
      whatsappPayload = sendButtons(
        "شكراً لك.\nلم يتم العثور على طلب مرتبط بهذا الرقم حالياً.\nإذا كان الطلب جديداً، قد يحتاج بضع دقائق للظهور في النظام.",
        [{ id: "go_main_menu", title: "القائمة الرئيسية" }]
      );
    }

    return {
      ...codeOut,
      whatsappPayload,
      whatsappPayloadJson: JSON.stringify(whatsappPayload),
      orderStatusLookup: status,
    };
  },
});
