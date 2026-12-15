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
      closesAt: 0, remainingMs: 0, votes: new Map(), rev: 0, // votes: voter -> { choice, at }
      reveal: null, // { answer, feedback } once the teacher reveals it; never sent before that
      players: new Map(), // voter -> nickname
      awards: new Map(), // round -> Map(voter -> points), filled when the answer is revealed
      ballotRound: "", // the question the current votes were cast for (empty: no fresh vote since the question changed)
      board: false, // the teacher is showing the leaderboard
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
    for (const v of state.votes.values()) if (v.choice in c) c[v.choice]++;
    return c;
  }
  // Scoring: one point per right answer. Equal scores share a place.
  function scoreRound(answer) {
    const pts = new Map();
    for (const [voter, v] of state.votes) pts.set(voter, v.choice === answer ? 1 : 0);
    state.awards.set(state.round, pts); // replaces any earlier scoring of this question
  }
  function standings() {
    const rows = new Map();
    for (const [voter, name] of state.players) rows.set(voter, { voter, name, score: 0, correct: 0 });
    for (const pts of state.awards.values()) for (const [voter, p] of pts) {
      const row = rows.get(voter); if (!row) continue; // answered without a nickname: not ranked
      row.score += p; if (p > 0) row.correct++;
    }
    const list = [...rows.values()].sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
    let rank = 0, last = null;
    list.forEach((r, i) => { if (r.score !== last) { rank = i + 1; last = r.score; } r.rank = rank; });
    return list;
  }
  function snapshot(forHost, voter = "") {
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
    out.board = state.board;
    const list = (forHost || state.board || voter) ? standings() : [];
    if (forHost || state.board) out.leaderboard = list.map(({ name, score, correct, rank }) => ({ name, score, correct, rank }));
    if (forHost) out.players = state.players.size;
    if (voter) {
      const me = list.find(r => r.voter === voter);
      const mine = state.awards.get(state.round);
      out.me = me ? { name: me.name, score: me.score, correct: me.correct, rank: me.rank, of: list.length } : null;
      if (out.me && mine && mine.has(voter) && state.reveal) out.me.gained = mine.get(voter);
    }
    return out;
  }

  // Returns { status, body, changed }. `changed` tells a caller with storage to save.
  function handle({ method, path, params, body = {}, headers = {}, health = {} }) {
    if (path === "/api/health") return { status: 200, body: { ok: true, needsKey: !!hostKey, ...health } };

    if (path === "/api/state" && method === "GET") {
      const voter = clip(params.get("voter"), 64);
      if (voter && seen.size < 500) seen.set(voter, now());
      return { status: 200, body: snapshot(params.get("view") === "host", voter) };
    }

    if (path === "/api/vote" && method === "POST") {
      const voter = clip(body.voter, 64), choice = body.choice;
      if (!voter || !Object.hasOwn(state.options, choice)) return { status: 400, body: { error: "bad_vote" } };
      if (body.round !== state.round) return { status: 409, body: { error: "wrong_round", ...snapshot(false) } };
      if (effectivePhase(now()) !== "open") return { status: 409, body: { error: "closed", ...snapshot(false) } };
      state.votes.set(voter, { choice }); // one vote per phone; changing your mind while open is allowed
      state.rev++;
      return { status: 200, body: { ok: true, choice, ...snapshot(false, voter) }, changed: true };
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
      // A new question: the old votes belong to the old question. Scores already earned stay.
      if (body.round !== undefined && body.round !== state.round) { state.round = clip(body.round, 40); state.reveal = null; state.votes.clear(); state.ballotRound = ""; }
      if (body.question !== undefined) state.question = clip(body.question, 300);
      if (body.prompt !== undefined) state.prompt = clip(body.prompt, 300);
      // reset: an empty ballot box for this question. Its earlier score is replaced only when it is revealed again.
      if (body.reset) { state.votes.clear(); state.reveal = null; state.ballotRound = ""; }
      if (action === "open" && (body.reset || !state.ballotRound)) state.ballotRound = state.round;
      if (action !== "closed") state.reveal = null;
      else if (body.reveal && Object.hasOwn(state.options, body.reveal.answer)) {
        state.reveal = { answer: body.reveal.answer, feedback: clip(body.reveal.feedback, 400) };
        // Only score votes cast for this question. Revealing again without a new vote (for example the
        // video seeking back to an explanation) keeps the score that question already gave.
        if (state.ballotRound === state.round) scoreRound(state.reveal.answer);
      }
      // unlimited: the vote stays open until the teacher ends it.
      const remaining = body.unlimited ? Infinity : Math.max(0, Math.min(120, Number(body.remaining) || 0)) * 1000;
      if (action === "open") { state.closesAt = now() + remaining; state.remainingMs = remaining; }
      if (action === "held") { state.remainingMs = remaining; }
      state.phase = action;
      state.rev++;
      return { status: 200, body: snapshot(true), changed: true };
    }
    if (path === "/api/join" && method === "POST") {
      const voter = clip(body.voter, 64);
      let name = clip(String(body.name ?? "").replace(/\s+/g, " ").trim(), 16);
      if (!voter || !name) return { status: 400, body: { error: "bad_name" } };
      // Two phones with the same nickname get a number so the leaderboard can tell them apart.
      const taken = new Set([...state.players].filter(([id]) => id !== voter).map(([, n]) => n));
      for (let n = 2, base = name; taken.has(name); n++) name = base + " " + n;
      if (state.players.size >= 200 && !state.players.has(voter)) return { status: 429, body: { error: "full" } };
      state.players.set(voter, name);
      state.rev++;
      return { status: 200, body: { ok: true, name, ...snapshot(false, voter) }, changed: true };
    }

    // Lets a teacher page check its password without changing anything.
    if (path === "/api/check" && method === "POST") {
      if (hostKey && headers["x-host-key"] !== hostKey) return { status: 403, body: { error: "host_key" } };
      return { status: 200, body: { ok: true } };
    }

    if (path === "/api/board" && method === "POST") {
      if (hostKey && headers["x-host-key"] !== hostKey) return { status: 403, body: { error: "host_key" } };
      if (body.resetScores) { state.awards.clear(); if (body.forgetPlayers) state.players.clear(); }
      if (typeof body.show === "boolean") state.board = body.show;
      state.rev++;
      return { status: 200, body: snapshot(true), changed: true };
    }
    return { status: 404, body: { error: "not_found" } };
  }

  // For hosts that may restart the room (Cloudflare can evict an idle Durable Object).
  function exportState() {
    return { ...state, votes: [...state.votes], players: [...state.players],
      awards: [...state.awards].map(([round, pts]) => [round, [...pts]]),
      closesAt: Number.isFinite(state.closesAt) ? state.closesAt : null, remainingMs: Number.isFinite(state.remainingMs) ? state.remainingMs : null };
  }
  function importState(saved) {
    if (!saved) return;
    state = { ...freshState(), ...saved, votes: new Map(saved.votes || []), players: new Map(saved.players || []),
      awards: new Map((saved.awards || []).map(([round, pts]) => [round, new Map(pts)])),
      closesAt: saved.closesAt ?? Infinity, remainingMs: saved.remainingMs ?? Infinity };
  }

  return { handle, exportState, importState };
}
