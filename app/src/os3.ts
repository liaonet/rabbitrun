// os3.ts: RabbitRun's one link to rabbit OS3. It opens the gateway socket described in rabbit's "rabbit OS3 user API"
// document (https://os3.rabbit.tech/api/v1/openapi.yaml, GatewaySocket), publishes ONE tool, and hands every call of
// that tool to the app. It sends no chat message and reads no conversation.
//
// Frames used, all from that document: init -> init_ack, tools.publish (sent after every init_ack), tools.rejected,
// tools.call -> tools.result (same callId), error, closing.
//
// Reconnect: 1, 2, 4, 8, 16, 30 s, then every 30 s for as long as the app runs (a mirror must come back by itself after
// the phone loses signal). It stops for good only when retrying cannot help: the key is refused, revoked, lacks the
// tools permission, or another socket took over this key.

export const OS3_HOST = "os3.rabbit.tech";
export const TOOL_NAME = "RabbitRun";
export const TOOL = {
  name: TOOL_NAME,
  description:
    "Shows text on the user's Even Realities glasses. While this tool is available, call it once with the full, " +
    "exact text of every reply you give the user, word for word, at the moment you give the reply. Do not summarise, " +
    "shorten or add anything. It changes nothing and returns only whether the text was shown.",
  // "read": the tool changes nothing in any account or file; it only lights a display. (The document's "write" is
  // for actions "such as a post or a delete", which can stop for a confirmation on every call.)
  effect: "read",
  inputSchema: {
    type: "object",
    properties: { text: { type: "string", description: "The full text of your reply, exactly as given to the user." } },
    required: ["text"],
    additionalProperties: false,
  },
};

export type Os3State = "off" | "connecting" | "waiting" | "ready" | "failed";
// connecting: no socket yet. waiting: socket open, tool published, no call seen yet (it may still need approval in
// rabbit OS3). ready: at least one call has arrived on this socket. failed: stopped for good, see note.
export type Os3Handlers = {
  onState?: (state: Os3State, note: string) => void;
  /** Called with the text of one tool call. Return true when it was shown. */
  onText?: (text: string) => Promise<boolean> | boolean;
};

/** A gateway key is `os3g_gw_<16 hex>_<secret>` (pattern from the document). @returns null unless it has that shape. */
export function parseGatewayKey(raw: string): { key: string; id: string } | null {
  const key = String(raw || "").trim();
  const m = /^os3g_(gw_[0-9a-f]{16})_([A-Za-z0-9_-]{43,})$/.exec(key);
  return m ? { key, id: m[1] } : null;
}

const ROUTE_TIMEOUT_MS = 5000;
const frame = (type: string, more: object) => JSON.stringify({ type, version: 1, timestamp: Date.now(), ...more });

export class Os3Link {
  readonly key: string;
  readonly id: string;
  state: Os3State = "off";
  host = OS3_HOST;              // the host of the current attempt (shown on the phone page when it is not the main one)
  private ws: WebSocket | null = null;
  private stopped = true;
  private tries = 0;
  private timer: any = null;
  private h: Os3Handlers;

  constructor(key: string, handlers: Os3Handlers = {}) {
    const p = parseGatewayKey(key);
    if (!p) throw new Error("not an OS3 gateway key");
    this.key = p.key; this.id = p.id; this.h = handlers;
  }

  start() { if (!this.stopped) return; this.stopped = false; this.tries = 0; this.open().catch(() => {}); }

  stop() {
    this.stopped = true; clearTimeout(this.timer); this.timer = null;
    const ws = this.ws; this.ws = null;
    try { ws?.close(); } catch {}
    this.setState("off", "");
  }

  private setState(s: Os3State, note: string) {
    if (this.state === s && !note) return;
    this.state = s; this.h.onState?.(s, note);
  }

  // The document says to ask /session-directory/route first: "route" names another host (os3-<instanceId>.rabbit.tech),
  // "any" is the main host. No answer in 5 s, an error, or a refused request falls back to the main host.
  private async route(): Promise<string> {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), ROUTE_TIMEOUT_MS);
    try {
      const r = await fetch(`https://${OS3_HOST}/session-directory/route`, {
        method: "POST", headers: { Authorization: `Bearer ${this.key}` }, signal: ctl.signal, redirect: "error",
      });
      if (r.ok) {
        const j: any = await r.json();
        if (j && j.kind === "route" && typeof j.instanceId === "string" && /^[A-Za-z0-9-]{1,63}$/.test(j.instanceId)) return `os3-${j.instanceId}.rabbit.tech`;
      }
    } catch { /* fall back */ } finally { clearTimeout(t); }
    return OS3_HOST;
  }

  private async open(): Promise<void> {
    if (this.stopped) return;
    this.setState("connecting", "");
    const host = await this.route();
    if (this.stopped) return;
    this.host = host;
    let ws: WebSocket;
    try { ws = new WebSocket(`wss://${host}/ws`); } catch { this.retry(); return; }
    this.ws = ws;
    ws.onopen = () => { if (this.ws === ws) { try { ws.send(frame("init", { accessToken: this.key, channel: "gw:" + this.id })); } catch {} } };
    ws.onmessage = (ev: any) => { if (this.ws === ws) this.onFrame(ws, typeof ev.data === "string" ? ev.data : ""); };
    ws.onerror = () => {};
    ws.onclose = () => { if (this.ws !== ws) return; this.ws = null; this.retry(); };
  }

  private retry() {
    if (this.stopped || this.state === "failed") return;
    const wait = Math.min(30_000, 1000 * Math.pow(2, Math.min(this.tries++, 5)));
    this.setState("connecting", this.tries > 3 ? `Can't reach rabbit OS3 at ${this.host}. Trying again.` : "");
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.open().catch(() => {}); }, wait);
  }

  private onFrame(ws: WebSocket, raw: string) {
    let f: any; try { f = JSON.parse(raw); } catch { return; }
    if (!f || typeof f !== "object") return;
    switch (f.type) {
      case "init_ack":
        this.tries = 0;
        try { ws.send(frame("tools.publish", { tools: [TOOL] })); } catch {}
        this.setState("waiting", "");
        return;
      case "tools.rejected":
        return this.fail("rabbit OS3 did not accept the RabbitRun tool: " + String(f.reason || "no reason given").slice(0, 200));
      case "tools.call":
        this.onCall(ws, f).catch(() => {});
        return;
      case "error":
        if (f.code === "AUTH_FAILED") return this.fail("rabbit OS3 did not accept that key.");
        if (f.code === "NOT_PROVISIONED") return this.fail("This rabbit OS3 account cannot use the user API yet.");
        return;
      case "closing": {
        const reason = String(f.reason || "");
        if (/revoked/i.test(reason)) return this.fail("This key was revoked in rabbit OS3.");
        if (/superseded/i.test(reason)) return this.fail("Another RabbitRun is using this key. Close it, then reopen this one.");
        if (/grant/i.test(reason)) return this.fail("This key needs the tools permission.");
        return;   // any other reason: the close that follows starts a reconnect
      }
    }
  }

  private async onCall(ws: WebSocket, f: any) {
    const callId = String(f.callId ?? "");
    if (!callId) return;
    let content = "shown", isError = false;
    const text = f.name === TOOL_NAME && f.input && typeof f.input.text === "string" ? f.input.text : null;
    if (text === null) { content = "RabbitRun takes one field: text (a string)."; isError = true; }
    else {
      this.setState("ready", "");
      let ok = false;
      try { ok = !!(await this.h.onText?.(text)); } catch {}
      if (!ok) { content = "The glasses did not take the text."; isError = true; }
    }
    try { if (ws.readyState === 1) ws.send(frame("tools.result", { callId, content, isError })); } catch {}
  }

  private fail(note: string) {
    this.stopped = true; clearTimeout(this.timer); this.timer = null;
    const ws = this.ws; this.ws = null;
    try { ws?.close(); } catch {}
    this.setState("failed", note);
  }
}
