// Cloudflare Worker: static pages come from the assets folder, /api/* goes to one Durable Object
// that holds the class's vote. Same vote logic as the Node server (tools/vote-core.mjs).
import { DurableObject } from "cloudflare:workers";
import { createVoteRoom } from "../tools/vote-core.mjs";

export class VoteRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.room = createVoteRoom({ hostKey: env.TEACHER_KEY || "" });
    // Restore the current question if Cloudflare restarted this object between requests.
    ctx.blockConcurrencyWhile(async () => { this.room.importState(await ctx.storage.get("state")); });
  }
  async fetch(request) {
    const url = new URL(request.url);
    let body = {};
    if (request.method === "POST") {
      const text = await request.text();
      if (text.length > 10000) return json(413, { error: "too_large" });
      try { body = text ? JSON.parse(text) : {}; } catch { return json(400, { error: "bad_request" }); }
    }
    const headers = { "x-host-key": request.headers.get("x-host-key") || "" };
    const out = this.room.handle({ method: request.method, path: url.pathname, params: url.searchParams, body, headers, health: { lanUrls: [], publicUrl: "" } });
    if (out.changed) await this.ctx.storage.put("state", this.room.exportState());
    return json(out.status, out.body);
  }
}

// The classroom video player may be opened as a file or from another address, so the API allows any origin.
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Content-Type, X-Host-Key", "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Max-Age": "86400" };
function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...cors } });
}

// Streams the video from R2 with Range support, so the player can seek without downloading it all.
async function serveVideo(request, env, key) {
  if (!env.VIDEO) return new Response("R2 bucket not bound", { status: 500 });
  const object = await env.VIDEO.get(key, { range: request.headers, onlyIf: request.headers });
  if (object === null) return new Response("找不到影片：請把 " + key + " 上傳到 R2 的 tense-vote-video 空間。", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("etag", object.httpEtag);
  headers.set("accept-ranges", "bytes");
  if (!headers.has("content-type")) headers.set("content-type", "video/mp4");
  headers.set("cache-control", "public, max-age=3600");
  if (!("body" in object) || !object.body) return new Response(null, { status: 304, headers });
  const r = object.range;
  if (r && request.headers.has("range")) {
    let start, end;
    if ("suffix" in r) { start = object.size - r.suffix; end = object.size - 1; }
    else { start = r.offset ?? 0; end = r.length !== undefined ? start + r.length - 1 : object.size - 1; }
    headers.set("content-range", `bytes ${start}-${end}/${object.size}`);
    headers.set("content-length", String(end - start + 1));
    return new Response(object.body, { status: 206, headers });
  }
  headers.set("content-length", String(object.size));
  return new Response(object.body, { status: 200, headers });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/") && request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (url.pathname.startsWith("/api/")) return env.VOTE.get(env.VOTE.idFromName("classroom")).fetch(request);
    // The video is too big for Workers assets (25 MB per file), so it lives in the R2 bucket.
    if (url.pathname.endsWith(".mp4")) return serveVideo(request, env, decodeURIComponent(url.pathname.slice(1)));
    return env.ASSETS.fetch(request);
  },
};
