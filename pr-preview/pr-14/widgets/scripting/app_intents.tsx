// Family Hub widgets for the Scripting app (iPhone): actions + shared helpers.
//
// WHAT THIS FILE DOES
//   1. Registers the actions a widget tap can run (AppIntents):
//        FamilyHubCheckOffTodo   tick a to-do off in Family Hub
//        FamilyHubCheckOffChore  mark a Housekeeping job done
//        FamilyHubToggleHabit    tick / untick a habit for today (this week if weekly)
//        FamilyHubPage           next / previous page of a widget's list
//      Scripting requires AppIntents to live in this file (app_intents.tsx).
//      They run in Scripting's "app_intents" environment, which allows network
//      requests, then ask iOS to redraw the widget (Widget.reloadAll).
//   2. Exports the helpers widget.tsx and index.tsx share: reading the widget
//      code, calling Family Hub's database, the offline copy, and the photos.
//
// DEPENDS ON
//   - The Scripting app (iOS 17+). APIs used: AppIntentManager, Widget, fetch,
//     Keychain, Storage, Data, UIImage.
//   - Family Hub's widget SQL (WIDGET_SETUP_SQL in index.html), run once in
//     Supabase, INCLUDING the check-off part (family_hub_widget_act).
//   - A widget code from Family Hub > Family sync > Home screen widgets:
//     FHW1- + base64url(JSON {u: project URL, k: public project key, w: widget key}).
//     Saved in this script's Keychain by index.tsx; never written in this file.
//   - The summary shape v:1 sent by widgetSummary() in index.html.
//
// USED BY: widget.tsx (draws the widget), index.tsx (setup menu).
//
// WHAT A TAP CAN DO
//   family_hub_widget_act only accepts listed actions (todo.done, chore.done,
//   habit.toggle) on items already on the board, at most 60 per hour per code.
//   It can't add, edit text, delete, or read anything beyond the widget summary.

import * as S from "scripting"
import { AppIntentManager, AppIntentProtocol, Widget } from "scripting"

// ---------------------------------------------------------------------------
// Scripting API lookup.
// The Scripting docs show UI parts and Widget/AppIntentManager imported from
// "scripting", but don't say whether Keychain, Storage, Data and UIImage are
// globals or exports. This finds them either way and names the missing one
// clearly instead of failing with "undefined is not an object".
// ---------------------------------------------------------------------------
export function api(name: string): any {
  const found = (globalThis as any)[name] ?? (S as any)[name]
  if (!found) throw new Error(`Scripting's ${name} isn't available here. Update the Scripting app and try again.`)
  return found
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------
export const APP_URL = "https://markingmyname.github.io/family-hub-ghanayem/"
export const KEYCHAIN_CODE = "familyhub.widgetCode"
const CACHE_KEY = "familyhub.lastSummary"        // Storage: last good summary, for offline
const ERROR_KEY = "familyhub.lastActionError"    // Storage: why the last tap failed, shown once
const PAGE_KEY = "familyhub.page."               // + kind; Storage: which page of that widget's list is showing
export const PHOTO_KEY_PREFIX = "familyhub.photo."  // + kind; Storage: JPEG as base64
const REQUEST_TIMEOUT_S = 15

export type WidgetCode = { u: string; k: string; w: string }
export type Loaded = { summary?: any; sentAt?: string; error?: "no-code" | "bad-key" | "offline" | "server" | "empty" }

// ---------------------------------------------------------------------------
// Widget code
// ---------------------------------------------------------------------------

/** FHW1-<base64url JSON> -> {u, k, w}. Throws with a plain reason if wrong.
 *  The checks stop a bad paste being sent anywhere: the address must be an
 *  https Supabase project and the widget key must have the exact shape the
 *  database makes. */
export function parseCode(raw: string | null | undefined): WidgetCode {
  const s = String(raw ?? "").trim()
  if (!s.startsWith("FHW1-")) throw new Error("That isn't a Family Hub widget code. It starts with FHW1-.")
  let b64 = s.slice(5).replace(/-/g, "+").replace(/_/g, "/")
  while (b64.length % 4) b64 += "="
  let obj: any
  try {
    const data = api("Data").fromBase64String(b64)
    obj = JSON.parse(data?.toRawString() ?? "")
  } catch {
    throw new Error("The widget code is incomplete. Copy it again from Family Hub.")
  }
  if (!obj || typeof obj !== "object") throw new Error("The widget code is incomplete.")
  if (!/^https:\/\/[a-z0-9-]+\.supabase\.(co|in|net)\/?$/i.test(String(obj.u))) throw new Error("The widget code has an unexpected database address.")
  if (typeof obj.k !== "string" || obj.k.length < 20) throw new Error("The widget code is missing its project key.")
  if (!/^fhw_[0-9a-f]{64}$/.test(String(obj.w))) throw new Error("The widget code is missing its widget key.")
  return { u: obj.u, k: obj.k, w: obj.w }
}

/** The saved widget code, or null if none / unreadable. */
export function readCode(): WidgetCode | null {
  try {
    const raw = api("Keychain").get(KEYCHAIN_CODE)
    return raw ? parseCode(raw) : null
  } catch (err) {
    console.error("[FamilyHub] saved widget code unreadable: " + String((err as any)?.message ?? err))
    return null
  }
}

// ---------------------------------------------------------------------------
// Database calls (Supabase REST /rpc). The public project key goes in the
// apikey header; older anon keys are JWTs and also go in Authorization, newer
// publishable keys must not (same rule as the app's _rpc()).
// ---------------------------------------------------------------------------
type RpcResult = { ok: true; data: any } | { ok: false; status: number; message: string; offline?: boolean }

async function rpc(code: WidgetCode, fn: string, body: object): Promise<RpcResult> {
  const headers: Record<string, string> = { apikey: code.k, "Content-Type": "application/json" }
  if (/^eyJ/.test(code.k)) headers.Authorization = "Bearer " + code.k
  let res: any
  try {
    res = await fetch(code.u.replace(/\/+$/, "") + "/rest/v1/rpc/" + fn, {
      method: "POST", headers, body: JSON.stringify(body), timeout: REQUEST_TIMEOUT_S,
    })
  } catch (err) {
    console.warn(`[FamilyHub] ${fn}: network error: ${String((err as any)?.message ?? err)}`)
    return { ok: false, status: 0, message: "No connection", offline: true }
  }
  const text: string = await res.text()
  if (!res.ok) {
    let message = text
    try { message = JSON.parse(text).message ?? text } catch { /* not JSON: keep the text */ }
    console.error(`[FamilyHub] ${fn}: HTTP ${res.status}: ${String(message).slice(0, 300)}`)
    return { ok: false, status: res.status, message: String(message) }
  }
  try { return { ok: true, data: text ? JSON.parse(text) : null } }
  catch { console.error(`[FamilyHub] ${fn}: reply was not JSON`); return { ok: false, status: res.status, message: "Unexpected reply" } }
}

/** Reads the widget summary. Success refreshes the offline copy; a network
 *  failure falls back to it; a rejected code does NOT (the family turned
 *  widgets off or replaced the code). */
export async function loadSummary(code: WidgetCode | null = readCode()): Promise<Loaded> {
  if (!code) return { error: "no-code" }
  const r = await rpc(code, "family_hub_widget_get", { widget_key: code.w })
  if (!r.ok) {
    if (/widget key not recognised/i.test(r.message)) { forgetCache(); return { error: "bad-key" } }
    const cached = readCache()
    return cached ? { ...cached, error: "offline" } : { error: r.offline ? "offline" : "server" }
  }
  if (!r.data || !r.data.summary) return { error: "empty" }
  if (r.data.summary.v !== 1) {
    console.error("[FamilyHub] summary version " + r.data.summary.v + " is newer than this script")
    return { error: "server" }
  }
  writeCache({ summary: r.data.summary, sentAt: r.data.updated_at })
  return { summary: r.data.summary, sentAt: r.data.updated_at }
}

function readCache(): Loaded | null {
  try { return api("Storage").get(CACHE_KEY) ?? null } catch { return null }
}
function writeCache(v: Loaded) {
  try { api("Storage").set(CACHE_KEY, v) } catch (err) { console.warn("[FamilyHub] offline copy not saved: " + String(err)) }
}
export function forgetCache() {
  try { api("Storage").remove(CACHE_KEY) } catch { /* nothing saved */ }
}

/** The reason the last tap failed, cleared once read so it shows only once. */
export function takeLastActionError(): string | null {
  try {
    const st = api("Storage")
    const msg = st.get(ERROR_KEY)
    if (msg) st.remove(ERROR_KEY)
    return msg ?? null
  } catch { return null }
}
function setLastActionError(msg: string) {
  try { api("Storage").set(ERROR_KEY, msg) } catch { /* the console log still has it */ }
}

/** Current page (0-based) of one widget's list. The widget clamps it to the
 *  pages that exist, since the list may have shrunk since the last tap. */
export function listPage(kind: string): number {
  try { const n = Number(api("Storage").get(PAGE_KEY + kind)); return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0 } catch { return 0 }
}

/** Date helpers matching the app: YYYY-MM-DD in the phone's time zone, and a
 *  habit's log key (weekly habits use their week's Sunday, like habitLogKey()). */
export function localDate(d: Date): string {
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0")
}
export function habitKey(id: string, type: string, now: Date = new Date()): string {
  const d = new Date(now)
  if (type === "weekly") d.setDate(d.getDate() - d.getDay())
  return id + "|" + localDate(d)
}

// ---------------------------------------------------------------------------
// Photos (picked in index.tsx, drawn by widget.tsx). Kept as a small JPEG in
// this script's Storage, so widget memory stays well under its ~30 MB limit.
// ---------------------------------------------------------------------------
export function readPhoto(kind: string): any | null {
  try {
    const b64 = api("Storage").get(PHOTO_KEY_PREFIX + kind)
    return b64 ? api("UIImage").fromBase64String(b64) : null
  } catch (err) {
    console.warn("[FamilyHub] photo unreadable for " + kind + ": " + String(err))
    return null
  }
}

// ---------------------------------------------------------------------------
// AppIntents: what a widget tap runs.
// ---------------------------------------------------------------------------

type ActKind = "todo.done" | "chore.done" | "habit.toggle"
const NOUN: Record<ActKind, string> = { "todo.done": "to-do", "chore.done": "job", "habit.toggle": "habit" }

/** One tap. Order: check the code (no network), call the database, then
 *  update the offline copy so the widget changes at once even if the next
 *  summary read is slow, then redraw. Any failure is saved for the widget to
 *  show once; nothing fails silently. */
async function runTap(kind: ActKind, params: { id: string; t?: string }) {
  try {
    const code = readCode()
    if (!code) { setLastActionError("Finish setup in the Scripting app first."); return }
    if (!params || typeof params.id !== "string" || !params.id) { setLastActionError(`That ${NOUN[kind]} couldn't be identified.`); return }

    const r = await rpc(code, "family_hub_widget_act", { widget_key: code.w, act: { do: kind, id: params.id } })
    if (!r.ok) {
      setLastActionError(
        r.offline ? "No connection, so nothing changed." :
        /no longer on the board/i.test(r.message) ? `That ${NOUN[kind]} was already removed.` :
        /too many widget taps/i.test(r.message) ? "Too many taps this hour. Try again later." :
        /not recognised/i.test(r.message) ? "Widget code no longer works. Paste the new one in Scripting." :
        "Couldn't update it: " + r.message.slice(0, 80))
      return
    }
    console.log(`[FamilyHub] ${kind} ${params.id}: ${JSON.stringify(r.data)}`)

    // Mirror the database's summary update in the offline copy.
    const cached = readCache()
    const s = cached?.summary
    if (s) {
      if (kind === "todo.done" && Array.isArray(s.todos)) {
        const before = s.todos.length
        s.todos = s.todos.filter((t: any) => t?.id !== params.id)
        if (s.todos.length < before) s.todoOpen = Math.max(0, (Number(s.todoOpen) || 1) - 1)
      } else if (kind === "chore.done" && Array.isArray(s.chores)) {
        const today = localDate(new Date())
        s.chores = s.chores.map((c: any) => (c?.id === params.id ? { ...c, l: today } : c))
      } else if (kind === "habit.toggle") {
        const key = habitKey(params.id, String(params.t ?? "daily"))
        const log: string[] = Array.isArray(s.habitLog) ? s.habitLog : []
        s.habitLog = r.data?.status === "undone" ? log.filter(k => k !== key) : (log.includes(key) ? log : [...log, key])
      }
      writeCache(cached as Loaded)
    }
  } catch (err) {
    console.error(`[FamilyHub] ${kind} failed: ` + String((err as any)?.stack ?? err))
    setLastActionError("Couldn't update it: " + String((err as any)?.message ?? err).slice(0, 80))
  } finally {
    Widget.reloadAll()
  }
}

/** Tick a to-do off. */
export const FamilyHubCheckOffTodo = AppIntentManager.register({
  name: "FamilyHubCheckOffTodo",
  protocol: AppIntentProtocol.AppIntent,
  perform: async (params: { id: string }) => runTap("todo.done", params),
})

/** Mark a Housekeeping job done (credited to the job's assigned person). */
export const FamilyHubCheckOffChore = AppIntentManager.register({
  name: "FamilyHubCheckOffChore",
  protocol: AppIntentProtocol.AppIntent,
  perform: async (params: { id: string }) => runTap("chore.done", params),
})

/** Tick or untick a habit. t is the habit's type, so the offline copy uses
 *  the same key as the app (weekly -> this week's Sunday). */
export const FamilyHubToggleHabit = AppIntentManager.register({
  name: "FamilyHubToggleHabit",
  protocol: AppIntentProtocol.AppIntent,
  perform: async (params: { id: string; t: string }) => runTap("habit.toggle", params),
})

/** Next / previous page of one widget's list (widgets can't scroll; a tap
 *  redraws instead). Each widget kind keeps its own page. */
export const FamilyHubPage = AppIntentManager.register({
  name: "FamilyHubPage",
  protocol: AppIntentProtocol.AppIntent,
  perform: async (params: { kind: string; delta: number }) => {
    try {
      const kind = /^[a-z]{1,20}$/.test(String(params?.kind)) ? params.kind : "todos"
      const next = Math.max(0, listPage(kind) + (params?.delta === -1 ? -1 : 1))
      api("Storage").set(PAGE_KEY + kind, next)
    } catch (err) {
      console.error("[FamilyHub] paging failed: " + String(err))
    } finally {
      Widget.reloadAll()
    }
  },
})
