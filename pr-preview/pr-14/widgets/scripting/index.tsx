// Family Hub widgets for the Scripting app (iPhone): the setup menu.
//
// WHAT THIS FILE DOES
//   Runs when you tap the script inside the Scripting app. A menu to:
//     - paste the widget code (checked against Family Hub's database before
//       it is saved, then kept in this script's Keychain)
//     - pick a photo for each widget (shrunk, then kept in this script's Storage)
//     - preview the widget
//     - forget the widget code on this phone
//
// DEPENDS ON
//   - ./app_intents.tsx: api(), parseCode, readCode, loadSummary, forgetCache,
//     KEYCHAIN_CODE, PHOTO_KEY_PREFIX.
//   - Scripting APIs: Dialog, Pasteboard, Photos, Keychain, Storage, UIImage,
//     Widget.preview, Script.exit.
//   - The widget code from Family Hub > Family sync > Home screen widgets.

import { Script, Widget } from "scripting"
import { api, parseCode, readCode, loadSummary, forgetCache, KEYCHAIN_CODE, PHOTO_KEY_PREFIX } from "./app_intents"

const KINDS = [
  { kind: "todos", label: "To-dos" },
  { kind: "calendar", label: "Calendar" },
  { kind: "chores", label: "Housekeeping" },
  { kind: "habits", label: "Habits" },
]
const PHOTO_MAX_SIDE = 900        // px: plenty for a widget, small enough for its memory limit
const PHOTO_JPEG_QUALITY = 0.75

async function alert(title: string, message: string) {
  await api("Dialog").alert({ title, message })
}

/** Paste the code: read the clipboard, let the person check it, validate the
 *  format (no network), then confirm with the database before saving, so a
 *  bad code fails here and not on the home screen. */
async function pasteCode() {
  let clip: string | null = null
  try { clip = await api("Pasteboard").getString() } catch { /* clipboard unavailable: start empty */ }
  const raw = await api("Dialog").prompt({
    title: "Paste widget code",
    message: "From Family Hub > Family sync > Home screen widgets.",
    defaultValue: clip && clip.trim().startsWith("FHW1-") ? clip.trim() : "",
    placeholder: "FHW1-…",
  })
  if (raw === null) return                                   // cancelled
  const code = parseCode(raw)                                // throws a plain reason if wrong
  const got = await loadSummary(code)
  if (got.error === "bad-key") throw new Error("Family Hub doesn't recognise that code. It may have been replaced: copy the newest one.")
  if (got.error === "offline") throw new Error("No connection, so the code couldn't be checked. Try again when online.")
  if (got.error === "server") throw new Error("Family Hub's database didn't answer properly. Try again in a minute.")
  const saved = api("Keychain").set(KEYCHAIN_CODE, String(raw).trim())
  if (saved === false) throw new Error("The phone wouldn't save the code to its Keychain.")
  console.log("[FamilyHub] widget code saved")
  await alert("Saved", got.summary ? "Widget code works." : "Widget code works. Open Family Hub once so it sends the first summary.")
}

/** Pick a photo for one widget kind, shrink it, store it as JPEG (base64). */
async function pickPhoto() {
  const which = await api("Dialog").actionSheet({ title: "Photo for which widget?", actions: KINDS.map(k => ({ label: k.label })) })
  if (which === null) return
  const kind = KINDS[which].kind
  const picked: any[] = await api("Photos").pickPhotos(1)
  if (!picked || !picked.length) return                      // cancelled
  const img = picked[0]
  // Keep the shape, shrink the longer side to PHOTO_MAX_SIDE.
  const scale = Math.min(1, PHOTO_MAX_SIDE / Math.max(img.width, img.height))
  const small = scale < 1 ? img.preparingThumbnail({ width: Math.round(img.width * scale), height: Math.round(img.height * scale) }) : img
  if (!small) throw new Error("Couldn't shrink that photo. Try another one.")
  const jpeg = small.toJPEGData(PHOTO_JPEG_QUALITY)
  if (!jpeg) throw new Error("Couldn't convert that photo.")
  api("Storage").set(PHOTO_KEY_PREFIX + kind, jpeg.toBase64String())
  console.log(`[FamilyHub] photo saved for ${kind}: ${Math.round(small.width)}x${Math.round(small.height)}, ${jpeg.size} bytes`)
  await alert("Photo saved", `The ${KINDS[which].label} widget will use it the next time it redraws.`)
}

async function removePhoto() {
  const which = await api("Dialog").actionSheet({ title: "Remove the photo from which widget?", actions: KINDS.map(k => ({ label: k.label })) })
  if (which === null) return
  api("Storage").remove(PHOTO_KEY_PREFIX + KINDS[which].kind)
}

async function forgetCode() {
  const ok = await api("Dialog").confirm({ title: "Forget the widget code?", message: "Widgets on this phone stop showing Family Hub until a code is pasted again.", confirmLabel: "Forget" })
  if (!ok) return
  api("Keychain").remove(KEYCHAIN_CODE)
  forgetCache()
  console.log("[FamilyHub] widget code removed")
}

async function main() {
  // Logged first so the Scripting console shows the script started, even if
  // a later step fails before any menu can appear.
  console.log("[FamilyHub] setup started")
  for (;;) {
    const hasCode = !!readCode()
    const items: { label: string; run: () => Promise<void> }[] = [
      { label: hasCode ? "Replace widget code" : "Paste widget code", run: pasteCode },
      { label: "Pick a photo for a widget", run: pickPhoto },
      { label: "Remove a widget's photo", run: removePhoto },
    ]
    if (hasCode) items.push({ label: "Preview the widget", run: async () => { await Widget.preview() } })
    if (hasCode) items.push({ label: "Forget widget code", run: forgetCode })

    const i = await api("Dialog").actionSheet({
      title: "Family Hub widgets",
      message: hasCode ? "Widget code is saved on this phone." : "Start by pasting the widget code from Family Hub.",
      actions: items.map(x => ({ label: x.label })),
    })
    if (i === null || i === undefined) break                 // Cancel = done
    try {
      await items[i].run()
    } catch (err) {
      console.error("[FamilyHub] setup step failed: " + String((err as any)?.stack ?? err))
      await alert("That didn't work", String((err as any)?.message ?? err))
    }
  }
  Script.exit()
}

// Catch-all: a crash must never look like "nothing happened". Log it, then
// try to show it on screen; if even the alert API is missing, the console
// line is the record. Exit only after the person has seen the message.
main().catch(async err => {
  const msg = String((err as any)?.message ?? err)
  console.error("[FamilyHub] setup crashed: " + String((err as any)?.stack ?? err))
  try {
    await api("Dialog").alert({ title: "Family Hub setup stopped", message: msg })
  } catch (alertErr) {
    console.error("[FamilyHub] could not show the error on screen: " + String(alertErr))
  }
  Script.exit()
})
