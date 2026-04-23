export default defineComponent({
  async run({ steps }) {
    const latestOut =
      steps.order_status_lookup?.$return_value ||
      steps.other_inquiry_logic?.$return_value ||
      steps.code?.$return_value ||
      {};

    const baseUrl = "https://evolve3.odoo.com";
    const cookieHeader =
      steps.post_request?.$return_value?.cookieHeader ||
      steps.code1?.$return_value ||
      "";

    if (!cookieHeader) {
      throw new Error("Missing Odoo session cookie. Check post_request / code1 output.");
    }

    const leadPayload = latestOut.odooLeadPayload;
    if (!leadPayload || typeof leadPayload !== "object") {
      throw new Error("Missing odooLeadPayload from latest flow output.");
    }

    const uid = steps.post_request1?.$return_value?.result?.uid || null;
    const phone = String(leadPayload.phone || "").trim();
    const targetStageId = 32;

    const createValues = {
      ...leadPayload,
      active: true,
      stage_id: targetStageId,
    };

    // Assign to authenticated user to avoid "My Pipeline" filter hiding it.
    if (uid && !createValues.user_id) {
      createValues.user_id = uid;
    }

    // THIS CREATES AN ODOO OPPORTUNITY
    // Strict mode: always create a NEW opportunity, never merge/update old opportunities.
    const createBody = {
      jsonrpc: "2.0",
      method: "call",
      params: {
        model: "crm.lead",
        method: "create",
        args: [{ ...createValues, type: "opportunity" }],
        kwargs: {},
      },
      id: 2,
    };

    const createRes = await fetch(`${baseUrl}/web/dataset/call_kw`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: cookieHeader,
      },
      body: JSON.stringify(createBody),
    });

    const createData = await createRes.json();
    if (!createRes.ok || createData.error) {
      throw new Error(JSON.stringify(createData));
    }

    const createdLeadId = createData.result;
    const updatedExisting = false;
    const createResponse = createData;

    // Force record to opportunity in case server-side defaults set it as lead.
    const forceOpportunityBody = {
      jsonrpc: "2.0",
      method: "call",
      params: {
        model: "crm.lead",
        method: "write",
        args: [[createdLeadId], { type: "opportunity", stage_id: targetStageId }],
        kwargs: {},
      },
      id: 3,
    };

    await fetch(`${baseUrl}/web/dataset/call_kw`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: cookieHeader,
      },
      body: JSON.stringify(forceOpportunityBody),
    });

    // Read back the created record to verify exact type/owner/team/location in CRM.
    const readBody = {
      jsonrpc: "2.0",
      method: "call",
      params: {
        model: "crm.lead",
        method: "read",
        args: [[createdLeadId], ["id", "name", "type", "active", "user_id", "team_id", "stage_id", "create_date"]],
        kwargs: {},
      },
      id: 2,
    };

    const readRes = await fetch(`${baseUrl}/web/dataset/call_kw`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: cookieHeader,
      },
      body: JSON.stringify(readBody),
    });

    const readData = await readRes.json();

    return {
      ok: true,
      createdLeadId,
      updatedExisting,
      matchedExistingId: null,
      response: createResponse,
      verifyRead: readData?.result?.[0] || null,
    };
  },
});
