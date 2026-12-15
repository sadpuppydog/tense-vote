// Vote logic shared by the Node server (Render, classroom PC) and the Cloudflare Worker.
// No Node or Cloudflare APIs here: plain JavaScript in, plain objects out.

const KEYS = ["A", "B", "C", "D"];
const clip = (v, n) => String(v ?? "").slice(0, n);

export function createVoteRoom({ hostKey = "", now = () => Date.now() } = {}) {
  // One round at a time is enough for this show. The teacher console drives every phase change.
  let state = freshState();
  // Phones that polled within the last few seconds, so the teacher can see who is connected.
  const seen = new Map();

  function freshState() {
    return {
      round: "", question: "", prompt: "", options: { A: "", B: "" },
      phase: "idle", // idle | open | held | closed
      closesAt: 0, remainingMs: 0, votes: new Map(), rev: 0,
      reveal: null, // { answer, feedback } once the teacher reveals it; never sent before that
    };
  }
  function phonesOnline(t) {
    let n = 0;
    for (const [id, at] of seen) { if (t - at < 6000) n++; else seen.delete(id); }
    return n;
  }
  function effectivePhase(t) {
    if (state.phase === "open" && t >= state.closesAt) state.phase = "closed";
    return state.phase;
  }
  function counts() {
    const c = {};
    for (const k of Object.keys(state.options)) c[k] = 0;
    for (const v of state.votes.values()) if (v in c) c[v]++;
    return c;
  }
  function snapshot(forHost) {
    const t = now(), phase = effectivePhase(t);
    const remainingMs = phase === "open" ? state.closesAt - t : phase === "held" ? state.remainingMs : 0;
    const c = counts();
    const out = {
      rev: state.rev, round: state.round, question: state.question, prompt: state.prompt, options: state.options,
      // Infinity (no time limit) is sent as null.
      phase, remainingMs: Number.isFinite(remainingMs) ? Math.max(0, remainingMs) : null,
      total: Object.values(c).reduce((x, y) => x + y, 0),
    };
    // Phones only see the split after voting closes, so the live count cannot sway the class.
    if (forHost || phase === "closed") out.counts = c;
    if (phase === "closed" && state.reveal) out.reveal = state.reveal;
    if (forHost) out.phones = phonesOnline(t);
    return out;
  }

  // Returns { status, body, changed }. `changed` tells a caller with storage to save.
  function handle({ method, path, params, body = {}, headers = {}, health = {} }) {
    if (path === "/api/health") return { status: 200, body: { ok: true, needsKey: !!hostKey, ...health } };

    if (path === "/api/state" && method === "GET") {
      const voter = clip(params.get("voter"), 64);
      if (voter && seen.size < 500) seen.set(voter, now());
      return { status: 200, body: snapshot(params.get("view") === "host") };
    }

    if (path === "/api/vote" && method === "POST") {
      const voter = clip(body.voter, 64), choice = body.choice;
      if (!voter || !Object.hasOwn(state.options, choice)) return { status: 400, body: { error: "bad_vote" } };
      if (body.round !== state.round) return { status: 409, body: { error: "wrong_round", ...snapshot(false) } };
      if (effectivePhase(now()) !== "open") return { status: 409, body: { error: "closed", ...snapshot(false) } };
      state.votes.set(voter, choice); // one vote per phone; changing your mind while open is allowed
      state.rev++;
      return { status: 200, body: { ok: true, choice, ...snapshot(false) }, changed: true };
    }

    if (path === "/api/control" && method === "POST") {
      if (hostKey && headers["x-host-key"] !== hostKey) return { status: 403, body: { error: "host_key" } };
      const action = body.action;
      if (!["idle", "open", "held", "closed"].includes(action)) return { status: 400, body: { error: "bad_action" } };
      if (body.options) {
        const next = {};
        for (const k of KEYS) if (body.options[k] !== undefined && body.options[k] !== "") next[k] = clip(body.options[k], 300);
        if (Object.keys(next).length < 2) return { status: 400, body: { error: "need_two_options" } };
        state.options = next;
      }
      if (body.round !== undefined && body.round !== state.round) { state.round = clip(body.round, 40); state.reveal = null; }
      if (body.question !== undefined) state.question = clip(body.question, 300);
      if (body.prompt !== undefined) state.prompt = clip(body.prompt, 300);
      if (body.reset) { state.votes.clear(); state.reveal = null; }
      if (action !== "closed") state.reveal = null;
      else if (body.reveal && Object.hasOwn(state.options, body.reveal.answer)) state.reveal = { answer: body.reveal.answer, feedback: clip(body.reveal.feedback, 400) };
      // unlimited: the vote stays open until the teacher ends it.
      const remaining = body.unlimited ? Infinity : Math.max(0, Math.min(120, Number(body.remaining) || 0)) * 1000;
      if (action === "open") { state.closesAt = now() + remaining; state.remainingMs = remaining; }
      if (action === "held") { state.remainingMs = remaining; }
      state.phase = action;
      state.rev++;
      return { status: 200, body: snapshot(true), changed: true };
    }
    return { status: 404, body: { error: "not_found" } };
  }

  // For hosts that may restart the room (Cloudflare can evict an idle Durable Object).
  function exportState() {
    return { ...state, votes: [...state.votes], closesAt: Number.isFinite(state.closesAt) ? state.closesAt : null, remainingMs: Number.isFinite(state.remainingMs) ? state.remainingMs : null };
  }
  function importState(saved) {
    if (!saved) return;
    state = { ...freshState(), ...saved, votes: new Map(saved.votes || []),
      closesAt: saved.closesAt ?? Infinity, remainingMs: saved.remainingMs ?? Infinity };
  }

  return { handle, exportState, importState };
}
