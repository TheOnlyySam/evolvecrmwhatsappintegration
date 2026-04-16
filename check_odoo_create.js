export default defineComponent({
  async run({ steps, $ }) {
    const codeOut =
      steps.order_status_lookup?.$return_value ||
      steps.other_inquiry_logic?.$return_value ||
      steps.code?.$return_value ||
      {};

    function shouldCreateOdooOpportunity(output = {}) {
      return (
        output.shouldCreateOpportunity === true &&
        output.opportunityCreateApproved === true
      );
    }

    const shouldCreate = shouldCreateOdooOpportunity(codeOut);
    const source = String(codeOut.opportunityCreateSource || "");
    const description = String(codeOut?.odooLeadPayload?.description || "").trim();
    const payload = codeOut.odooLeadPayload || null;

    if (!shouldCreate || !payload || !description) {
      $.flow.exit("Skipping Odoo creation (missing approval flag and/or payload/description)");
    }

    return {
      shouldRunOdoo: true,
      odooLeadPayload: payload,
      phone: codeOut.phone || "",
      name: codeOut.name || "",
      incomingMessage: codeOut.incomingMessage || "",
      createSource: source,
    };
  },
});
