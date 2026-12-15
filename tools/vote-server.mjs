// Classroom phone-vote server. No npm packages required (Node 18+).
// Serves this folder (video player at "/", phone page at "/vote/", host console at "/host/") and a tiny vote API.
// Run on a NAS or the classroom PC:  npm run vote   (PORT, HOST, TEACHER_KEY, PUBLIC_URL are optional)
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { networkInterfaces } from "node:os";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const port = Number(process.env.PORT || 4180);
const host = process.env.HOST || "0.0.0.0";
// Optional. When set, the teacher console must be opened with ?key=... . Left unset on purpose for this class:
// the console is simply /host/. (The old HOST_KEY variable is ignored, so a leftover value on Render does nothing.)
const hostKey = process.env.TEACHER_KEY || "";
const publicUrl = process.env.PUBLIC_URL || ""; // optional: e.g. https://nas.example.com/vote/
const blocked = new Set([".git", "node_modules", "tools", "tests"]);
const mime = {
  ".css": "text/css; charset=utf-8", ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8", ".json": "application/json; charset=utf-8",
  ".png": "image/png", ".webp": "image/webp", ".svg": "image/svg+xml", ".ico": "image/x-icon",
  ".mp4": "video/mp4", ".webm": "video/webm", ".wav": "audio/wav",
  ".m4a": "audio/mp4", ".mp3": "audio/mpeg", ".txt": "text/plain; charset=utf-8", ".csv": "text/csv; charset=utf-8", ".md": "text/plain; charset=utf-8",
};

// One round at a time is enough for this show. The big screen drives every phase change.
const KEYS = ["A", "B", "C", "D"];
const state = {
  round: "", question: "", prompt: "", options: { A: "", B: "" },
  phase: "idle", // idle | open | held | closed
  closesAt: 0, remainingMs: 0, votes: new Map(), rev: 0,
  reveal: null, // { answer, feedback } once the teacher reveals it; never sent before that
};
// Phones that polled within the last few seconds, so the teacher can see who is connected.
const seen = new Map();
function phonesOnline(now = Date.now()) {
  let n = 0;
  for (const [id, at] of seen) { if (now - at < 6000) n++; else seen.delete(id); }
  return n;
}
function effectivePhase(now = Date.now()) {
  if (state.phase === "open" && now >= state.closesAt) state.phase = "closed";
  return state.phase;
}
function counts() {
  const c = {};
  for (const k of Object.keys(state.options)) c[k] = 0;
  for (const v of state.votes.values()) if (v in c) c[v]++;
  return c;
}
function snapshot(forHost) {
  const now = Date.now(), phase = effectivePhase(now);
  const remainingMs = phase === "open" ? state.closesAt - now : phase === "held" ? state.remainingMs : 0;
  const out = { rev: state.rev, round: state.round, question: state.question, prompt: state.prompt, options: state.options, phase, remainingMs: Math.max(0, remainingMs), total: Object.values(counts()).reduce((x, y) => x + y, 0) };
  // Phones only see the split after voting closes, so the live count cannot sway the class.
  if (forHost || phase === "closed") out.counts = counts();
  if (phase === "closed" && state.reveal) out.reveal = state.reveal;
  if (forHost) out.phones = phonesOnline(now);
  return out;
}
// Rank addresses so the QR code points at the real Wi-Fi/LAN, not a VPN or virtual adapter.
const virtualName = /vmware|virtualbox|vbox|vethernet|hyper-v|wsl|docker|radmin|hamachi|zerotier|tailscale|wireguard|openvpn|tap|tun|loopback|bluetooth/i;
function addressScore(name, ip) {
  let score = 0;
  if (/^192\.168\./.test(ip)) score += 30;
  else if (/^10\./.test(ip)) score += 25;
  else if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) score += 15;
  else if (/^169\.254\./.test(ip)) score -= 50; // no DHCP, unreachable
  else score -= 20; // public or VPN ranges such as Radmin's 26.x
  if (virtualName.test(name)) score -= 40;
  if (/wi-?fi|wlan|wireless|無線|乙太網路|ethernet|^en\d|^eth\d|^wl/i.test(name)) score += 10;
  if (/\.1$/.test(ip)) score -= 8; // x.x.x.1 is usually a hotspot or virtual host adapter, not this PC on the class Wi-Fi
  return score;
}
function lanAddresses() {
  const found = [];
  for (const [name, list] of Object.entries(networkInterfaces())) for (const a of list || [])
    if (a.family === "IPv4" && !a.internal) found.push({ name, ip: a.address, score: addressScore(name, a.address) });
  return found.sort((x, y) => y.score - x.score);
}
function lanUrls() { return lanAddresses().map(a => `http://${a.ip}:${port}/vote/`); }

function send(res, code, body) {
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}
function readJson(req) {
  return new Promise((ok, fail) => {
    let data = "";
    req.on("data", chunk => { data += chunk; if (data.length > 10_000) { fail(new Error("too large")); req.destroy(); } });
    req.on("end", () => { try { ok(data ? JSON.parse(data) : {}); } catch (e) { fail(e); } });
    req.on("error", fail);
  });
}
const clip = (v, n) => String(v ?? "").slice(0, n);

async function api(req, res, url) {
  if (url.pathname === "/api/health") return send(res, 200, { ok: true, lanUrls: lanUrls(), publicUrl, needsKey: !!hostKey });
  if (url.pathname === "/api/state" && req.method === "GET") {
    const voter = clip(url.searchParams.get("voter"), 64);
    if (voter && seen.size < 500) seen.set(voter, Date.now());
    return send(res, 200, snapshot(url.searchParams.get("view") === "host"));
  }

  if (url.pathname === "/api/vote" && req.method === "POST") {
    const body = await readJson(req);
    const voter = clip(body.voter, 64), choice = body.choice;
    if (!voter || !Object.hasOwn(state.options, choice)) return send(res, 400, { error: "bad_vote" });
    if (body.round !== state.round) return send(res, 409, { error: "wrong_round", ...snapshot(false) });
    if (effectivePhase() !== "open") return send(res, 409, { error: "closed", ...snapshot(false) });
    state.votes.set(voter, choice); // one vote per phone; changing your mind while open is allowed
    state.rev++;
    return send(res, 200, { ok: true, choice, ...snapshot(false) });
  }

  if (url.pathname === "/api/control" && req.method === "POST") {
    if (hostKey && req.headers["x-host-key"] !== hostKey) return send(res, 403, { error: "host_key" });
    const body = await readJson(req);
    const action = body.action;
    if (!["idle", "open", "held", "closed"].includes(action)) return send(res, 400, { error: "bad_action" });
    if (body.round !== undefined && body.round !== state.round) { state.round = clip(body.round, 40); state.reveal = null; }
    if (body.question !== undefined) state.question = clip(body.question, 300);
    if (body.prompt !== undefined) state.prompt = clip(body.prompt, 300);
    if (body.options) {
      const next = {};
      for (const k of KEYS) if (body.options[k] !== undefined && body.options[k] !== "") next[k] = clip(body.options[k], 300);
      if (Object.keys(next).length < 2) return send(res, 400, { error: "need_two_options" });
      state.options = next;
    }
    if (body.reset) { state.votes.clear(); state.reveal = null; }
    if (action !== "closed") state.reveal = null;
    else if (body.reveal && Object.hasOwn(state.options, body.reveal.answer)) state.reveal = { answer: body.reveal.answer, feedback: clip(body.reveal.feedback, 400) };
    // unlimited: the vote stays open until the teacher ends it.
    const remaining = body.unlimited ? Infinity : Math.max(0, Math.min(120, Number(body.remaining) || 0)) * 1000;
    if (action === "open") { state.closesAt = Date.now() + remaining; state.remainingMs = remaining; }
    if (action === "held") { state.remainingMs = remaining; }
    state.phase = action;
    state.rev++;
    return send(res, 200, snapshot(true));
  }
  return send(res, 404, { error: "not_found" });
}

function serveFile(req, res, url) {
  let path = decodeURIComponent(url.pathname);
  if (path.endsWith("/")) path += "index.html";
  const target = resolve(root, "." + path);
  if (target !== root && !target.startsWith(root + sep)) return res.writeHead(403).end("Forbidden");
  const top = target.slice(root.length + 1).split(sep)[0];
  if (blocked.has(top) || top.startsWith(".")) return res.writeHead(404).end("Not found");
  let stat;
  try { stat = statSync(target); } catch { return res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("Not found"); }
  if (stat.isDirectory()) return res.writeHead(301, { Location: url.pathname + "/" }).end();
  const ext = extname(target).toLowerCase();
  const headers = { "Content-Type": mime[ext] || "application/octet-stream", "Cache-Control": "no-store", "Accept-Ranges": "bytes" };
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || "");
  if (range) {
    let start = range[1] ? Number(range[1]) : 0, end = range[2] ? Number(range[2]) : stat.size - 1;
    if (!range[1] && range[2]) { start = Math.max(0, stat.size - Number(range[2])); end = stat.size - 1; }
    end = Math.min(end, stat.size - 1);
    if (start > end) return res.writeHead(416, { "Content-Range": `bytes */${stat.size}` }).end();
    res.writeHead(206, { ...headers, "Content-Range": `bytes ${start}-${end}/${stat.size}`, "Content-Length": end - start + 1 });
    return req.method === "HEAD" ? res.end() : createReadStream(target, { start, end }).pipe(res);
  }
  res.writeHead(200, { ...headers, "Content-Length": stat.size });
  return req.method === "HEAD" ? res.end() : createReadStream(target).pipe(res);
}

createServer(async (req, res) => {
  const url = new URL(req.url || "/", "http://local");
  try {
    if (url.pathname.startsWith("/api/")) await api(req, res, url);
    else if (url.pathname === "/vote") res.writeHead(301, { Location: "/vote/" }).end();
    // Cloud copies carry no video player: the home page goes straight to the teacher console.
    else if (url.pathname === "/" && !existsSync(resolve(root, "index.html"))) res.writeHead(302, { Location: "/host/" + url.search }).end();
    else serveFile(req, res, url);
  } catch (e) {
    if (!res.headersSent) send(res, 400, { error: "bad_request" });
  }
}).listen(port, host, () => {
  console.log(`Big screen:  http://127.0.0.1:${port}/`);
  if (publicUrl) console.log(`Phone vote:  ${publicUrl}`);
  lanAddresses().forEach((a, n) => console.log(`${n ? "Other:      " : "Phone vote:  "}http://${a.ip}:${port}/vote/   (${a.name})`));
  console.log(`Teacher:     http://127.0.0.1:${port}/host/`);
  if (hostKey) console.log("Teacher key is set: open /host/?key=<TEACHER_KEY>");
});
