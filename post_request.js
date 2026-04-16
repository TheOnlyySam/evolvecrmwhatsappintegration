export default defineComponent({
  name: "Format Cookies from Set-Cookie Headers",
  description: "Extract and format cookie name-value pairs from set-cookie headers for use in Cookie headers",
  type: "action",
  props: {
    setCookieHeaders: {
      type: "any",
      label: "Set-Cookie Headers",
      description: "set-cookie header value, array of values, or headers object",
      optional: true,
    },
  },
  async run({ steps, $ }) {
    let input = this.setCookieHeaders;

    // Fallback: pull directly from login step if nothing was passed in
    if (!input) {
      input =
        steps.post_request1?.headers?.["set-cookie"] ??
        steps.post_request1?.headers?.["Set-Cookie"] ??
        steps.post_request1?.$return_value?.headers?.["set-cookie"] ??
        steps.post_request1?.$return_value?.headers?.["Set-Cookie"] ??
        [];
    }

    let headers = [];

    // Case 1: already an array
    if (Array.isArray(input)) {
      headers = input;
    }
    // Case 2: single header string
    else if (typeof input === "string") {
      headers = [input];
    }
    // Case 3: whole headers object passed in by mistake
    else if (input && typeof input === "object") {
      const maybeSetCookie =
        input["set-cookie"] ??
        input["Set-Cookie"] ??
        input.headers?.["set-cookie"] ??
        input.headers?.["Set-Cookie"] ??
        [];

      if (Array.isArray(maybeSetCookie)) {
        headers = maybeSetCookie;
      } else if (typeof maybeSetCookie === "string") {
        headers = [maybeSetCookie];
      }
    }

    const formattedCookies = headers
      .map((header) => String(header).split(";")[0].trim())
      .filter((cookie) => cookie.includes("=") && cookie.length > 0)
      .join("; ");

    $.export(
      "$summary",
      `Formatted ${headers.length} set-cookie headers into Cookie header format`
    );

    return {
      cookieHeader: formattedCookies,
      originalHeaders: headers,
      formattedCount: headers.length,
      sourceDetected: headers.length ? "set-cookie found" : "no set-cookie found",
    };
  },
});