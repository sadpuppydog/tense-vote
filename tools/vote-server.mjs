// Classroom phone-vote server for Node 18+ (Render, NAS, classroom PC). No npm packages required.
// The vote logic itself lives in vote-core.mjs, shared with the Cloudflare Worker.
// Serves this folder (video player at "/", phone page at "/vote/", host console at "/host/") and a tiny vote API.
// Run on a NAS or the classroom PC:  npm run vote   (PORT, HOST, TEACHER_KEY, PUBLIC_URL are optional)
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { networkInterfaces } from "node:os";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createVoteRoom } from "./vote-core.mjs";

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

const room = createVoteRoom({ hostKey });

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

// The classroom video player may be opened as a file or from another address, so the API allows any origin.
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Content-Type, X-Host-Key", "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Max-Age": "86400" };
function send(res, code, body) {
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...cors });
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
async function api(req, res, url) {
  const body = req.method === "POST" ? await readJson(req) : {};
  const out = room.handle({
    method: req.method, path: url.pathname, params: url.searchParams, body, headers: req.headers,
    health: { lanUrls: lanUrls(), publicUrl },
  });
  return send(res, out.status, out.body);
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
    if (url.pathname.startsWith("/api/") && req.method === "OPTIONS") res.writeHead(204, cors).end();
    else if (url.pathname.startsWith("/api/")) await api(req, res, url);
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
