// Family Hub widgets for the Scripting app (iPhone): what the widget draws.
//
// WHAT THIS FILE DOES
//   Draws the widget picked by its Parameter (long-press the widget > Edit
//   Widget > Parameter):
//     todos (default)  open to-dos; tap a row to tick it off in Family Hub;
//                      arrows page through the rest (widgets can't scroll)
//     calendar, chores, habits  "coming next" until those are built
//   Order: read the saved code, fetch the summary (network, the slow part),
//   then draw once. Scripting runs nothing after Widget.present(), so all data
//   is ready before it is called.
//
// DEPENDS ON
//   - ./app_intents.tsx: helpers (readCode, loadSummary, readPhoto, todoPage,
//     takeLastActionError, APP_URL) and the tap actions (FamilyHubCheckOffTodo,
//     FamilyHubTodoPage). See its header for the database side.
//   - Scripting app UI parts: Widget, VStack, HStack, ZStack, Text, Image,
//     Button, Spacer, Rectangle, Link.
//
// LIMITS (iOS, not this code)
//   - About 30 MB of memory: photos are shrunk when picked (index.tsx).
//   - iOS decides when to redraw; reloadPolicy below only asks for ~15 minutes.
//     A tap on a row or arrow redraws straight away.

import { Widget, VStack, HStack, ZStack, Text, Image, Button, Spacer, Rectangle, Link, Script } from "scripting"
import {
  APP_URL, readCode, loadSummary, readPhoto, todoPage, takeLastActionError,
  FamilyHubCheckOffTodo, FamilyHubTodoPage, type Loaded,
} from "./app_intents"

// ---------------------------------------------------------------------------
// Look: coral frame, photo with a soft shade, handwritten-style titles.
// Font names are built into iOS; an unknown name falls back to the system font.
// ---------------------------------------------------------------------------
const THEME = {
  frame: "#F0857A",
  pill: "#E84E5F",
  text: "white",
  soft: "rgba(255,255,255,0.82)",
  late: "#FFD1D1",
  noPhoto: { gradient: [{ color: "#F7A78F", location: 0 }, { color: "#E8607A", location: 1 }], startPoint: { x: 0, y: 0 }, endPoint: { x: 1, y: 1 } },
  shade: { gradient: [{ color: "rgba(0,0,0,0.10)", location: 0 }, { color: "rgba(0,0,0,0.55)", location: 1 }], startPoint: { x: 0.5, y: 0 }, endPoint: { x: 0.5, y: 1 } },
  title: { name: "MarkerFelt-Wide", size: 20 },
  item: (size: number) => ({ name: "Noteworthy-Bold", size }),
}
const KINDS = ["todos", "calendar", "chores", "habits"]
const KIND_LABEL: Record<string, string> = { todos: "To-dos", calendar: "Calendar", chores: "Housekeeping", habits: "Habits" }
// Rows per page by widget size. Small fits fewer; large fits a full list.
const ROWS: Record<string, number> = { systemSmall: 3, systemMedium: 3, systemLarge: 8 }
const REFRESH_MINUTES = 15
const STALE_HOURS = 6

// ---------------------------------------------------------------------------
// Pieces
// ---------------------------------------------------------------------------

/** Coral frame (the widget background), the photo or a gradient, the shade,
 *  then the content on top. */
function Frame(props: { kind: string; children: any }) {
  const photo = readPhoto(props.kind)
  return (
    <ZStack widgetBackground={THEME.frame} frame={{ maxWidth: "infinity", maxHeight: "infinity" }}>
      {photo
        ? <Image image={photo} resizable scaleToFill frame={{ maxWidth: "infinity", maxHeight: "infinity" }} />
        : <Rectangle fill={THEME.noPhoto} />}
      {photo ? <Rectangle fill={THEME.shade} /> : null}
      <VStack alignment="leading" spacing={5} padding={{ horizontal: 12, vertical: 10 }}
              frame={{ maxWidth: "infinity", maxHeight: "infinity", alignment: "topLeading" }}>
        {props.children}
      </VStack>
    </ZStack>
  )
}

/** Plain screen for setup steps and errors. Tapping opens Family Hub. */
function Message(props: { title: string; detail: string }) {
  return (
    <VStack alignment="leading" spacing={6} padding={14} widgetBackground={THEME.frame}
            frame={{ maxWidth: "infinity", maxHeight: "infinity", alignment: "topLeading" }}>
      <Text font={{ name: THEME.title.name, size: 17 }} foregroundStyle={THEME.text}>{props.title}</Text>
      <Text font={12} foregroundStyle={THEME.text}>{props.detail}</Text>
      <Spacer />
      <Link url={APP_URL}><Text font={11} foregroundStyle={THEME.soft}>Open Family Hub ›</Text></Link>
    </VStack>
  )
}

/** "Today", "Tomorrow", "Late", a weekday within a week, else "Dec 21". */
function dueLabel(due: string, today: string): { text: string; late: boolean } | null {
  if (!due || !/^\d{4}-\d{2}-\d{2}$/.test(due)) return null
  if (due < today) return { text: "Late", late: true }
  if (due === today) return { text: "Today", late: false }
  const [y, m, d] = due.split("-").map(Number)
  const date = new Date(y, m - 1, d)
  const t = new Date(); t.setHours(0, 0, 0, 0)
  const days = Math.round((date.getTime() - t.getTime()) / 86400000)   // round absorbs a daylight-saving hour
  if (days === 1) return { text: "Tomorrow", late: false }
  if (days < 7) return { text: date.toLocaleDateString(undefined, { weekday: "short" }), late: false }
  return { text: date.toLocaleDateString(undefined, { month: "short", day: "numeric" }), late: false }
}

function localDate(d: Date): string {
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0")
}

/** Footer: when the data is from, so a stale widget is obvious. */
function footerText(got: Loaded): string {
  if (got.error === "offline") return "Offline: last saved copy"
  const sent = got.sentAt ? new Date(got.sentAt) : null
  const fmt = (d: Date) => d.toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" })
  if (sent && Date.now() - sent.getTime() > STALE_HOURS * 3600 * 1000) return "As of " + fmt(sent)
  return "Updated " + fmt(new Date())
}

/** To-do widget. Each row is a button: tapping it runs FamilyHubCheckOffTodo,
 *  which ticks it off in Family Hub and redraws. Rows come in the app's order
 *  (dated first, soonest first, then list order). */
function Todos(props: { got: Loaded; family: string }) {
  const s = props.got.summary
  const todos: any[] = Array.isArray(s.todos) ? s.todos.filter((t: any) => t && typeof t.id === "string") : []
  const total = Number(s.todoOpen) || todos.length
  const rows = ROWS[props.family] ?? ROWS.systemLarge
  const pages = Math.max(1, Math.ceil(todos.length / rows))
  const page = Math.min(todoPage(), pages - 1)          // clamp: the list may have shrunk since the last tap
  const shown = todos.slice(page * rows, page * rows + rows)
  const today = localDate(new Date())
  const err = takeLastActionError()
  const small = props.family === "systemSmall"

  return (
    <Frame kind="todos">
      <HStack spacing={6}>
        <Text font={THEME.title} foregroundStyle={THEME.text}>To-Do</Text>
        <Spacer />
        <Text font={{ name: THEME.title.name, size: 15 }} foregroundStyle={THEME.text}
              padding={{ horizontal: 8, vertical: 1 }} background={THEME.pill}>{String(total)}</Text>
      </HStack>
      {err ? <Text font={10} foregroundStyle={THEME.late} lineLimit={2}>{err}</Text> : null}
      {shown.length === 0
        ? <Text font={THEME.item(14)} foregroundStyle={THEME.text}>Nothing to do. Nice.</Text>
        : shown.map((t: any) => {
            const due = dueLabel(String(t.due ?? ""), today)
            return (
              <HStack spacing={4}>
                <Button title={String(t.title ?? "").trim() || "Untitled"} systemImage="circle" buttonStyle="plain"
                        intent={FamilyHubCheckOffTodo({ id: t.id })}
                        font={THEME.item(small ? 12 : 14)} foregroundStyle={THEME.text} lineLimit={1} minScaleFactor={0.75} />
                <Spacer />
                {t.flag ? <Image systemName="flag.fill" font={10} foregroundStyle="#FFB347" /> : null}
                {due ? <Text font={10} foregroundStyle={due.late ? THEME.late : THEME.soft}>{due.text}</Text> : null}
              </HStack>
            )
          })}
      <Spacer />
      <HStack spacing={8}>
        {pages > 1 && page > 0
          ? <Button title="" systemImage="chevron.left.circle.fill" buttonStyle="plain" foregroundStyle={THEME.text} intent={FamilyHubTodoPage({ delta: -1 })} />
          : null}
        {pages > 1 ? <Text font={10} foregroundStyle={THEME.soft}>{`${page + 1}/${pages}`}</Text> : null}
        {pages > 1 && page < pages - 1
          ? <Button title="" systemImage="chevron.right.circle.fill" buttonStyle="plain" foregroundStyle={THEME.text} intent={FamilyHubTodoPage({ delta: 1 })} />
          : null}
        <Spacer />
        <Text font={9} foregroundStyle={THEME.soft}>{footerText(props.got)}</Text>
      </HStack>
    </Frame>
  )
}

/** Placeholder for the widgets still to come. */
function ComingNext(props: { kind: string }) {
  return (
    <Frame kind={props.kind}>
      <Text font={THEME.title} foregroundStyle={THEME.text}>{KIND_LABEL[props.kind] ?? props.kind}</Text>
      <Text font={THEME.item(14)} foregroundStyle={THEME.soft}>Coming in the next update.</Text>
      <Spacer />
    </Frame>
  )
}

// ---------------------------------------------------------------------------
// Run: data first, then one present. Everything inside one try so a failure
// draws a readable message instead of a blank widget.
// ---------------------------------------------------------------------------
async function run() {
  const reloadPolicy = { policy: "after" as const, date: new Date(Date.now() + REFRESH_MINUTES * 60 * 1000) }
  try {
    const p = String(Widget.parameter ?? "").trim().toLowerCase()
    const kind = KINDS.includes(p) ? p : "todos"

    if (kind !== "todos") { Widget.present(<ComingNext kind={kind} />, { reloadPolicy }); return }

    const code = readCode()
    if (!code) {
      Widget.present(<Message title="Finish setting up" detail="Open the Scripting app and run Family Hub to paste your widget code." />, { reloadPolicy })
      return
    }
    const got = await loadSummary(code)
    if (got.error === "bad-key") {
      Widget.present(<Message title="Widget code no longer works" detail="Make a new widget code in Family Hub > Family sync > Home screen widgets, then paste it in Scripting." />, { reloadPolicy })
      return
    }
    if (!got.summary) {
      const why: Record<string, string> = {
        offline: "No connection, and nothing saved from before. It will try again soon.",
        server: "Family Hub's database didn't answer properly. It will try again soon.",
        empty: "Open Family Hub once so it can send the first summary.",
      }
      Widget.present(<Message title="Nothing to show yet" detail={why[got.error ?? "server"] ?? why.server} />, { reloadPolicy })
      return
    }
    Widget.present(<Todos got={got} family={String(Widget.family)} />, { reloadPolicy })
  } catch (err) {
    console.error("[FamilyHub] widget failed: " + String((err as any)?.stack ?? err))
    Widget.present(<Message title="Family Hub widget hit a problem" detail={String((err as any)?.message ?? err)} />, { reloadPolicy })
  } finally {
    // Scripting's docs say to end scripts with Script.exit(); after present() it may never be reached.
    Script.exit()
  }
}
run()
