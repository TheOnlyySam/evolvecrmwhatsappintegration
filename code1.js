export default defineComponent({
  run({ steps }) {
    const raw = steps.post_request1.headers["set-cookie"][0];
    const cookie = raw.split(";")[0];   // "session_id=xxxx"

    return cookie;   // <-- return a STRING, not an object
  }
});