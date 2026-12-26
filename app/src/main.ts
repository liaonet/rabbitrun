// main.ts: RabbitRun, an Even Hub app for Even G2 glasses with ONE function: while it is running, it shows on the lens
// the text that the wearer's rabbit (rabbit OS3) passes to the RabbitRun tool. Nothing else: no microphone, no chat,
// no relay, no clock.
//
// How text gets here: os3.ts keeps one socket to rabbit OS3 open and publishes one tool, "RabbitRun". The rabbit calls
// it with the text of each reply; this file draws that text. The newest text replaces the one before it.
//
// Lens: one text container fills the 576 x 288 lens. The Even host takes at most about 2,000 characters in one write,
// so a longer reply is cut at 1,990 with "..." (the phone page shows the same). Text scrolls on the lens with the
// temple swipe, which the Even firmware handles by itself for a text container.
//
// Exit: a double tap raises Even's own exit menu. Closing the app closes the socket, so nothing is shown when it is
// not running.
import {
  waitForEvenAppBridge, CreateStartUpPageContainer, TextContainerProperty, TextContainerUpgrade, OsEventTypeList,
} from "@evenrealities/even_hub_sdk";
import { Os3Link, parseGatewayKey, type Os3State } from "./os3";

declare const __VERSION__: string;

const KEY_SLOT = "rr.key";            // bridge storage (kept by the Even app for this plugin only)
const MAIN = { containerID: 1, containerName: "main" };
const NO_KEY = "RabbitRun\nAdd your rabbit OS3 key on the phone.";
const CONNECTING = "RabbitRun\nConnecting to your rabbit...";
const WAITING = "RabbitRun\nConnected. Waiting for your rabbit.";
const EXIT_AGAIN_MS = 1500;

let bridge: any;
let link: Os3Link | null = null;
let life: "on" | "off" = "on";
let onLens = "";                      // what the glasses last confirmed; "" forces the next write
let gotText = false;                  // a reply has been shown since launch: status screens no longer replace it
let exitAskedAt = 0;
const offs: (() => void)[] = [];
const $ = (id: string) => document.getElementById(id) as any;
const TE = new TextEncoder();
const utf8Len = (s: string) => TE.encode(s).length;
const cutBytes = (s: string, max: number) => { let out = ""; for (const ch of s) { if (utf8Len(out + ch) > max) break; out += ch; } return out; };

/** Cuts a text to what one lens write takes. Exported for the test. */
export function fit(text: string): string {
  const t = String(text ?? "").replace(/\r\n?/g, "\n");
  return t.length > 1990 ? t.slice(0, 1987) + "..." : t;
}

/** Draws `text` on the lens and on the phone page's lens box. @returns false when the glasses refused it. */
async function show(text: string): Promise<boolean> {
  if (life !== "on") return false;
  const t = fit(text) || " ";
  const el = $("lens"); if (el) el.textContent = t.trim() ? t : "(lens dark)";
  if (!bridge) return false;
  if (t === onLens) return true;
  onLens = t;
  let ok: any = false;
  try { ok = await bridge.textContainerUpgrade(new TextContainerUpgrade({ ...MAIN, content: t })); } catch {}
  if (ok !== false) return true;
  onLens = "";
  // Retry once, shorter: the Even simulator refuses more than 999 bytes in one write.
  if (utf8Len(t) > 999) {
    try { ok = await bridge.textContainerUpgrade(new TextContainerUpgrade({ ...MAIN, content: cutBytes(t, 990) + "..." })); } catch { ok = false; }
    return ok !== false;
  }
  return false;
}

async function save(k: string, v: string) { try { await bridge.setLocalStorage(k, v); } catch { try { localStorage.setItem(k, v); } catch {} } }
async function load(k: string) {
  let v = ""; try { v = (await bridge.getLocalStorage(k)) || ""; } catch {}
  if (v) return v;
  try { return localStorage.getItem(k) || ""; } catch { return ""; }
}

function renderPhone(state: Os3State | "nokey", note = "") {
  const s = $("state"), setup = $("setup"), conn = $("connected");
  const label = state === "nokey" ? "No key yet" : state === "connecting" ? "Connecting..." : state === "waiting" ? "Connected, waiting for your rabbit"
    : state === "ready" ? "Showing your rabbit's replies" : state === "failed" ? "Stopped" : "Off";
  if (s) { s.textContent = label; s.className = state === "ready" || state === "waiting" ? "ok" : ""; }
  if ($("note")) $("note").textContent = note;
  if (setup) setup.style.display = state === "nokey" || state === "failed" ? "" : "none";
  if (conn) conn.style.display = state === "nokey" ? "none" : "";
}

async function onState(state: Os3State, note: string) {
  renderPhone(state, note);
  if (state === "failed") { await show("RabbitRun stopped\n" + note); return; }
  if (gotText) return;                // a reply is on the lens: leave it there through reconnects
  if (state === "connecting") await show(CONNECTING);
  else if (state === "waiting") await show(WAITING);
}

async function onText(text: string): Promise<boolean> {
  if (!text.trim()) return true;      // nothing to draw; the lens keeps what it shows
  gotText = true;
  return show(text);
}

function startLink(key: string) {
  link?.stop();
  link = new Os3Link(key, { onState: (s, n) => { onState(s, n).catch(() => {}); }, onText });
  link.start();
}

function wirePhone() {
  $("ver").textContent = "RabbitRun " + __VERSION__;
  $("usekey").onclick = async () => {
    const p = parseGatewayKey($("key").value);
    if (!p) { $("keymsg").textContent = "That is not a rabbit OS3 key. It starts with os3g_gw_"; return; }
    $("key").value = ""; $("keymsg").textContent = "";
    await save(KEY_SLOT, p.key);
    gotText = false; startLink(p.key);
  };
  $("forget").onclick = async () => {
    link?.stop(); link = null; gotText = false;
    await save(KEY_SLOT, "");
    renderPhone("nokey"); await show(NO_KEY);
  };
}

function evType(e: any) {
  const raw = e?.textEvent?.eventType ?? e?.sysEvent?.eventType ?? e?.listEvent?.eventType;
  return OsEventTypeList.fromJson ? OsEventTypeList.fromJson(raw) : raw;
}
async function onEvent(e: any) {
  if (life === "off") return;
  const t = evType(e);
  if (t === OsEventTypeList.SYSTEM_EXIT_EVENT) return halt();
  if (t === OsEventTypeList.DOUBLE_CLICK_EVENT) {
    const now = Date.now();
    if (now - exitAskedAt < EXIT_AGAIN_MS) return;
    exitAskedAt = now;
    try { await bridge.shutDownPageContainer(1); } catch {}   // Even's own exit menu; SYSTEM_EXIT follows if confirmed
  }
}
/** The app was closed: stop the socket and every listener. Nothing is drawn after this. */
function halt() {
  life = "off";
  link?.stop(); link = null;
  for (const off of offs.splice(0)) { try { off(); } catch {} }
  const s = $("state"); if (s) { s.textContent = "Closed"; s.className = ""; }
}

async function boot() {
  bridge = await waitForEvenAppBridge();
  wirePhone();
  const key = await load(KEY_SLOT);
  const first = parseGatewayKey(key) ? CONNECTING : NO_KEY;
  const res = await bridge.createStartUpPageContainer(new CreateStartUpPageContainer({
    containerTotalNum: 1,
    textObject: [new TextContainerProperty({ xPosition: 0, yPosition: 0, width: 576, height: 288, borderWidth: 0, borderColor: 0,
      paddingLength: 6, ...MAIN, content: first, isEventCapture: 1 })],
  }));
  if (res === 0) onLens = first;
  const el = $("lens"); if (el) el.textContent = first;
  const off = bridge.onEvenHubEvent((e: any) => { onEvent(e).catch(() => {}); });
  if (typeof off === "function") offs.push(off);
  // A page the phone throws away without SYSTEM_EXIT must not keep a socket open behind the wearer's back.
  window.addEventListener("pagehide", () => { link?.stop(); });
  if (parseGatewayKey(key)) startLink(key); else renderPhone("nokey");
}

if (typeof document !== "undefined") boot().catch((e) => { const el = $("state"); if (el) el.textContent = "Couldn't start: " + e; });
