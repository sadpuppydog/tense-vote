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

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/") && request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (url.pathname.startsWith("/api/")) return env.VOTE.get(env.VOTE.idFromName("classroom")).fetch(request);
    // Cloudflare cannot hold the 90 MB video (25 MB per file), so the player lives on Render only;
    // here the home page goes to the teacher console.
    if (url.pathname === "/") return Response.redirect(new URL("/host/" + url.search, url), 302);
    return env.ASSETS.fetch(request);
  },
};
