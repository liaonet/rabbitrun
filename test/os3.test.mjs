// Test for app/src/os3.ts with a fake WebSocket and fake fetch. Run: npm test (in app/). No network is used.
import assert from "node:assert/strict";
import { Os3Link, parseGatewayKey, TOOL } from "../app/src/os3.ts";
const KEY = "os3g_gw_0123456789abcdef_" + "A".repeat(43);   // made up, right shape
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sockets = [];
class FakeWS { constructor(url) { this.url = url; this.readyState = 0; this.sent = []; sockets.push(this); }
  send(s) { this.sent.push(JSON.parse(s)); } close() { this.readyState = 3; this.onclose && this.onclose(); }
  open() { this.readyState = 1; this.onopen && this.onopen(); } frame(o) { this.onmessage && this.onmessage({ data: JSON.stringify(o) }); } }
globalThis.WebSocket = FakeWS;
let mode = "any";
globalThis.fetch = async () => { if (mode === "fail") throw new TypeError("blocked"); return { ok: true, json: async () => (mode === "route" ? { kind: "route", instanceId: "abc123" } : { kind: "any" }) }; };

assert.equal(parseGatewayKey("os3g_gw_xyz_short"), null);
assert.equal(parseGatewayKey(" " + KEY + "\n").id, "gw_0123456789abcdef");
assert.ok(JSON.stringify(TOOL.inputSchema).length < 8192 && /^[A-Za-z0-9_-]{1,64}$/.test(TOOL.name));

// 1. connect, init, publish, call -> shown -> result
{ const states = [], shown = [];
  const link = new Os3Link(KEY, { onState: (s) => states.push(s), onText: async (t) => { shown.push(t); return true; } });
  link.start(); await sleep(20);
  const ws = sockets.at(-1); assert.equal(ws.url, "wss://os3.rabbit.tech/ws");
  ws.open(); assert.deepEqual([ws.sent[0].type, ws.sent[0].channel, ws.sent[0].version], ["init", "gw:gw_0123456789abcdef", 1]);
  ws.frame({ type: "init_ack" }); assert.equal(ws.sent[1].type, "tools.publish"); assert.equal(ws.sent[1].tools.length, 1); assert.equal(ws.sent[1].tools[0].name, "RabbitRun");
  assert.equal(link.state, "waiting");
  ws.frame({ type: "tools.call", callId: "c1", name: "RabbitRun", input: { text: "Hello Bill" } }); await sleep(5);
  assert.deepEqual(shown, ["Hello Bill"]); assert.deepEqual([ws.sent[2].type, ws.sent[2].callId, ws.sent[2].isError], ["tools.result", "c1", false]);
  assert.equal(link.state, "ready");
  ws.frame({ type: "tools.call", callId: "c2", name: "RabbitRun", input: { nope: 1 } }); await sleep(5);
  assert.equal(ws.sent[3].isError, true); assert.equal(shown.length, 1);
  ws.frame({ type: "chat.message", role: "agent", text: "ignored" }); assert.equal(ws.sent.length, 4);   // chat is not handled
  // 2. socket drops -> reconnects and publishes again
  ws.close(); assert.equal(link.state, "connecting"); await sleep(1100);
  const ws2 = sockets.at(-1); assert.notEqual(ws2, ws); ws2.open(); ws2.frame({ type: "init_ack" }); assert.equal(ws2.sent[1].type, "tools.publish");
  // 3. superseded -> stops for good
  ws2.frame({ type: "closing", reason: "superseded" }); assert.equal(link.state, "failed"); const n = sockets.length; await sleep(1200); assert.equal(sockets.length, n);
}
// 4. glasses refuse the text -> error result
{ const link = new Os3Link(KEY, { onText: async () => false }); link.start(); await sleep(20); const ws = sockets.at(-1); ws.open(); ws.frame({ type: "init_ack" });
  ws.frame({ type: "tools.call", callId: "x", name: "RabbitRun", input: { text: "t" } }); await sleep(5); assert.equal(ws.sent[2].isError, true); link.stop(); }
// 5. route names another host; a blocked lookup falls back to the main host
{ mode = "route"; const l = new Os3Link(KEY); l.start(); await sleep(20); assert.equal(sockets.at(-1).url, "wss://os3-abc123.rabbit.tech/ws"); l.stop();
  mode = "fail"; const m = new Os3Link(KEY); m.start(); await sleep(20); assert.equal(sockets.at(-1).url, "wss://os3.rabbit.tech/ws"); m.stop(); }
// 6. bad key and rejected tool list stop for good
{ mode = "any"; const notes = []; const l = new Os3Link(KEY, { onState: (s, n) => notes.push(s + ":" + n) }); l.start(); await sleep(20); const ws = sockets.at(-1); ws.open();
  ws.frame({ type: "error", code: "AUTH_FAILED" }); assert.equal(l.state, "failed"); assert.match(notes.at(-1), /did not accept that key/); }
console.log("os3 tests passed");
