// Family Hub widgets for the Scripting app (iPhone): what the widget draws.
//
// WHAT THIS FILE DOES
//   Draws the widget picked by its Parameter (long-press the widget > Edit
//   Widget > Parameter):
//     todos (default)  open to-dos; tap a row to tick it off
//     chores           Housekeeping jobs that are due, grouped by whose job;
//                      tap a row to mark it done
//     habits           today's habits (this week's for weekly ones), grouped by
//                      person; tap a row to tick or untick it
//     calendar         the next 7 days at a glance, each day's events
//   Lists page with arrows when they don't fit (widgets can't scroll).
//   Order: read the saved code, fetch the summary (network, the slow part),
//   then draw once. Scripting runs nothing after Widget.present(), so all data
//   is ready before it is called.
//
// DEPENDS ON
//   - ./app_intents.tsx: helpers (readCode, loadSummary, readPhoto, listPage,
//     localDate, habitKey, takeLastActionError, APP_URL) and the tap actions
//     (FamilyHubCheckOffTodo, FamilyHubCheckOffChore, FamilyHubToggleHabit,
//     FamilyHubPage). See its header for the database side.
//   - Scripting app UI parts: Widget, VStack, HStack, ZStack, Text, Image,
//     Button, Spacer, Rectangle, Link.
//   - The summary shape v:1 from widgetSummary() in index.html (fields: today,
//     events, todos, todoOpen, people, chores, habits, habitLog).
//
// LIMITS (iOS, not this code)
//   - About 30 MB of memory: photos are shrunk when picked (index.tsx).
//   - iOS decides when to redraw; reloadPolicy below only asks for ~15 minutes.
//     A tap on a row or arrow redraws straight away.

import { Widget, VStack, HStack, ZStack, Text, Image, Button, Spacer, Rectangle, Link, Script } from "scripting"
import {
  APP_URL, readCode, loadSummary, readPhoto, listPage, localDate, habitKey, takeLastActionError,
  FamilyHubCheckOffTodo, FamilyHubCheckOffChore, FamilyHubToggleHabit, FamilyHubPage, type Loaded,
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
  today: "rgba(255,255,255,0.92)",
  noPhoto: { gradient: [{ color: "#F7A78F", location: 0 }, { color: "#E8607A", location: 1 }], startPoint: { x: 0, y: 0 }, endPoint: { x: 1, y: 1 } },
  shade: { gradient: [{ color: "rgba(0,0,0,0.10)", location: 0 }, { color: "rgba(0,0,0,0.55)", location: 1 }], startPoint: { x: 0.5, y: 0 }, endPoint: { x: 0.5, y: 1 } },
  title: { name: "MarkerFelt-Wide", size: 20 },
  item: (size: number) => ({ name: "Noteworthy-Bold", size }),
}
const KINDS = ["todos", "chores", "habits", "calendar"]
// Lines per page by widget size (a person heading counts as a line).
const LINES: Record<string, number> = { systemSmall: 3, systemMedium: 3, systemLarge: 8 }
const DUE_AT = 0.85              // same threshold as the app's Housekeeping "now" screen
const REFRESH_MINUTES = 15
const STALE_HOURS = 6

type Person = { id: string; name: string; c: string; e: string }
type Line = { head: Person | null } | { row: any }

// ---------------------------------------------------------------------------
// Shared pieces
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
      <VStack alignment="leading" spacing={4} padding={{ horizontal: 12, vertical: 10 }}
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

/** Title on the left, a count pill on the right, and a one-time error note. */
function Header(props: { title: string; count: string }) {
  const err = takeLastActionError()
  return (
    <VStack alignment="leading" spacing={2}>
      <HStack spacing={6}>
        <Text font={THEME.title} foregroundStyle={THEME.text}>{props.title}</Text>
        <Spacer />
        <Text font={{ name: THEME.title.name, size: 15 }} foregroundStyle={THEME.text}
              padding={{ horizontal: 8, vertical: 1 }} background={THEME.pill}>{props.count}</Text>
      </HStack>
      {err ? <Text font={10} foregroundStyle={THEME.late} lineLimit={2}>{err}</Text> : null}
    </VStack>
  )
}

/** Arrows (only when there's more than one page) and when the data is from. */
function Footer(props: { kind: string; page: number; pages: number; got: Loaded }) {
  const { kind, page, pages } = props
  return (
    <HStack spacing={8}>
      {pages > 1 && page > 0
        ? <Button title="" systemImage="chevron.left.circle.fill" buttonStyle="plain" foregroundStyle={THEME.text} intent={FamilyHubPage({ kind, delta: -1 })} />
        : null}
      {pages > 1 ? <Text font={10} foregroundStyle={THEME.soft}>{`${page + 1}/${pages}`}</Text> : null}
      {pages > 1 && page < pages - 1
        ? <Button title="" systemImage="chevron.right.circle.fill" buttonStyle="plain" foregroundStyle={THEME.text} intent={FamilyHubPage({ kind, delta: 1 })} />
        : null}
      <Spacer />
      <Text font={9} foregroundStyle={THEME.soft}>{footerText(props.got)}</Text>
    </HStack>
  )
}

function footerText(got: Loaded): string {
  if (got.error === "offline") return "Offline: last saved copy"
  const sent = got.sentAt ? new Date(got.sentAt) : null
  const fmt = (d: Date) => d.toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" })
  if (sent && Date.now() - sent.getTime() > STALE_HOURS * 3600 * 1000) return "As of " + fmt(sent)
  return "Updated " + fmt(new Date())
}

/** Splits lines into pages and returns this page's lines. If a page starts in
 *  the middle of someone's group, their heading is repeated at the top so
 *  every row still shows whose it is. A heading never ends a page on its own:
 *  if it would land on a page's last line, it starts the next page instead. */
function pageOf(lines: Line[], kind: string, perPage: number): { shown: Line[]; page: number; pages: number } {
  const pagesList: Line[][] = []
  let cur: Line[] = [], lastHead: Line | null = null
  for (const ln of lines) {
    if ("head" in ln) lastHead = ln
    const full = cur.length >= perPage || ("head" in ln && cur.length >= perPage - 1 && cur.length > 0)
    if (full) {
      pagesList.push(cur); cur = []
      if (!("head" in ln) && lastHead) cur.push(lastHead)
    }
    cur.push(ln)
  }
  if (cur.length) pagesList.push(cur)
  const pages = Math.max(1, pagesList.length)
  const page = Math.min(listPage(kind), pages - 1)     // clamp: the list may have shrunk since the last tap
  return { shown: pagesList[page] ?? [], page, pages }
}

/** Groups rows by person (in the family's own order); rows for nobody, or a
 *  person no longer on the board, go last under "Anyone". */
function groupByPerson<T>(rows: T[], personOf: (r: T) => string, people: Person[]): Line[] {
  const known = new Map(people.map(p => [p.id, p]))
  const lines: Line[] = []
  for (const p of people) {
    const mine = rows.filter(r => personOf(r) === p.id)
    if (mine.length) { lines.push({ head: p }); mine.forEach(r => lines.push({ row: r })) }
  }
  const rest = rows.filter(r => !known.has(personOf(r)))
  if (rest.length) { lines.push({ head: null }); rest.forEach(r => lines.push({ row: r })) }
  return lines
}

function PersonHead(props: { p: Person | null }) {
  const p = props.p
  return (
    <Text font={{ name: THEME.title.name, size: 12 }} foregroundStyle={p ? safeColor(p.c) : THEME.soft} lineLimit={1}>
      {p ? `${p.e ? p.e + " " : ""}${p.name}` : "Anyone"}
    </Text>
  )
}

function safeColor(c: string): string { return /^#[0-9a-f]{6}$/i.test(String(c)) ? c : THEME.text }

function daysBetween(a: string, b: string): number {
  const [y1, m1, d1] = a.split("-").map(Number), [y2, m2, d2] = b.split("-").map(Number)
  return Math.round((new Date(y2, m2 - 1, d2).getTime() - new Date(y1, m1 - 1, d1).getTime()) / 86400000)   // round absorbs a daylight-saving hour
}

/** "Today", "Tomorrow", "Late", a weekday within a week, else "Dec 21". */
function dueLabel(due: string, today: string): { text: string; late: boolean } | null {
  if (!due || !/^\d{4}-\d{2}-\d{2}$/.test(due)) return null
  if (due < today) return { text: "Late", late: true }
  if (due === today) return { text: "Today", late: false }
  const days = daysBetween(today, due)
  const [y, m, d] = due.split("-").map(Number)
  const date = new Date(y, m - 1, d)
  if (days === 1) return { text: "Tomorrow", late: false }
  if (days < 7) return { text: date.toLocaleDateString(undefined, { weekday: "short" }), late: false }
  return { text: date.toLocaleDateString(undefined, { month: "short", day: "numeric" }), late: false }
}

// ---------------------------------------------------------------------------
// To-dos: each row is a button; tapping ticks it off in Family Hub.
// ---------------------------------------------------------------------------
function Todos(props: { got: Loaded; family: string }) {
  const s = props.got.summary
  const todos: any[] = Array.isArray(s.todos) ? s.todos.filter((t: any) => t && typeof t.id === "string") : []
  const total = Number(s.todoOpen) || todos.length
  const { shown, page, pages } = pageOf(todos.map(t => ({ row: t })), "todos", LINES[props.family] ?? LINES.systemLarge)
  const today = localDate(new Date())
  const small = props.family === "systemSmall"
  return (
    <Frame kind="todos">
      <Header title="To-Do" count={String(total)} />
      {shown.length === 0
        ? <Text font={THEME.item(14)} foregroundStyle={THEME.text}>Nothing to do. Nice.</Text>
        : shown.map((ln: any) => {
            const t = ln.row, due = dueLabel(String(t.due ?? ""), today)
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
      <Footer kind="todos" page={page} pages={pages} got={props.got} />
    </Frame>
  )
}

// ---------------------------------------------------------------------------
// Housekeeping: jobs that are due, grouped by whose job. Tapping marks done.
// Due = days since last done / how often >= 0.85 (never done = due), the
// same rule as the app's Housekeeping screen, worked out for today here so
// it stays right even if nobody has opened the app.
// ---------------------------------------------------------------------------
function Chores(props: { got: Loaded; family: string }) {
  const s = props.got.summary
  const people: Person[] = Array.isArray(s.people) ? s.people : []
  const today = localDate(new Date())
  const all: any[] = Array.isArray(s.chores) ? s.chores.filter((c: any) => c && typeof c.id === "string") : []
  const dueness = (c: any) => (c.l ? Math.max(0, daysBetween(c.l, today)) / Math.max(1, Number(c.f) || 7) : 1.05)
  const due = all.filter(c => dueness(c) >= DUE_AT).sort((a, b) => dueness(b) - dueness(a))
  const doneToday = all.filter(c => c.l === today).length
  const { shown, page, pages } = pageOf(groupByPerson(due, (c: any) => String(c.p ?? ""), people), "chores", LINES[props.family] ?? LINES.systemLarge)
  const small = props.family === "systemSmall"
  return (
    <Frame kind="chores">
      <Header title="Housekeeping" count={String(due.length)} />
      <Text font={10} foregroundStyle={THEME.soft}>{`✓ ${doneToday} done today`}</Text>
      {shown.length === 0
        ? <Text font={THEME.item(14)} foregroundStyle={THEME.text}>All caught up.</Text>
        : shown.map((ln: any) => "head" in ln
            ? <PersonHead p={ln.head} />
            : <HStack spacing={4}>
                <Button title={`${ln.row.a ? ln.row.a + " " : ""}${String(ln.row.n ?? "").trim() || "Job"}`} systemImage="circle" buttonStyle="plain"
                        intent={FamilyHubCheckOffChore({ id: ln.row.id })}
                        font={THEME.item(small ? 12 : 14)} foregroundStyle={THEME.text} lineLimit={1} minScaleFactor={0.75} />
                <Spacer />
                {dueness(ln.row) >= 1.6 ? <Text font={10} foregroundStyle={THEME.late}>Overdue</Text> : null}
              </HStack>)}
      <Spacer />
      <Footer kind="chores" page={page} pages={pages} got={props.got} />
    </Frame>
  )
}

// ---------------------------------------------------------------------------
// Habits: today's daily habits and this week's weekly ones, grouped by person.
// Tapping ticks or unticks (the database decides which, from the board).
// ---------------------------------------------------------------------------
function Habits(props: { got: Loaded; family: string }) {
  const s = props.got.summary
  const people: Person[] = Array.isArray(s.people) ? s.people : []
  const habits: any[] = Array.isArray(s.habits) ? s.habits.filter((h: any) => h && typeof h.id === "string") : []
  const ticks = new Set<string>(Array.isArray(s.habitLog) ? s.habitLog : [])
  const isDone = (h: any) => ticks.has(habitKey(h.id, h.t))
  const done = habits.filter(isDone).length
  const { shown, page, pages } = pageOf(groupByPerson(habits, (h: any) => String(h.p ?? ""), people), "habits", LINES[props.family] ?? LINES.systemLarge)
  const small = props.family === "systemSmall"
  return (
    <Frame kind="habits">
      <Header title="Habits" count={`${done}/${habits.length}`} />
      {shown.length === 0
        ? <Text font={THEME.item(14)} foregroundStyle={THEME.text}>No habits yet.</Text>
        : shown.map((ln: any) => "head" in ln
            ? <PersonHead p={ln.head} />
            : <HStack spacing={4}>
                <Button title={String(ln.row.n ?? "").trim() || "Habit"} systemImage={isDone(ln.row) ? "checkmark.circle.fill" : "circle"} buttonStyle="plain"
                        intent={FamilyHubToggleHabit({ id: ln.row.id, t: String(ln.row.t ?? "daily") })}
                        font={THEME.item(small ? 12 : 14)} foregroundStyle={isDone(ln.row) ? THEME.soft : THEME.text} lineLimit={1} minScaleFactor={0.75} />
                <Spacer />
                {ln.row.t === "weekly" ? <Text font={10} foregroundStyle={THEME.soft}>this week</Text> : null}
              </HStack>)}
      <Spacer />
      <Footer kind="habits" page={page} pages={pages} got={props.got} />
    </Frame>
  )
}

// ---------------------------------------------------------------------------
// Calendar: the next 7 days at a glance. Each day shows its first events
// (time + title in the person's colour) and "+n more". View only: tapping a
// day opens Family Hub.
// ---------------------------------------------------------------------------
function shortTime(t: string): string {
  if (!/^\d{1,2}:\d{2}/.test(t)) return ""
  const [h, m] = t.split(":").map(Number)
  const ampm = h >= 12 ? "p" : "a", h12 = h % 12 || 12
  return m ? `${h12}:${String(m).padStart(2, "0")}${ampm}` : `${h12}${ampm}`
}

/** One event as "6p Dentist" / "All day School party", in the person's colour. */
function EventLine(props: { e: any; size: number }) {
  const e = props.e
  return (
    <Text font={THEME.item(props.size)} foregroundStyle={safeColor(e.c) === THEME.text ? THEME.text : e.c} lineLimit={1}>
      {`${shortTime(String(e.t ?? "")) || "All day"} ${String(e.title ?? "")}`}
    </Text>
  )
}

/** Layout by size, since 7 rows don't fit every widget:
 *    large   7 rows, one per day, up to 2 events each and "+n more"
 *    medium  a 7-day strip (weekday, date, a dot per event, today
 *            highlighted) above the next 2 events, like a week-view widget
 *    small   3 days, one line each */
function Calendar(props: { got: Loaded; family: string }) {
  const s = props.got.summary
  const events: any[] = Array.isArray(s.events) ? s.events : []
  const now = new Date()
  const days = [...Array(7)].map((_, i) => { const d = new Date(now); d.setDate(d.getDate() + i); return d })
  const count = events.filter(e => e && e.d >= localDate(days[0]) && e.d <= localDate(days[6])).length
  const dayEvents = (d: Date) => events.filter(e => e && e.d === localDate(d))

  if (props.family === "systemMedium") {
    const nowKey = localDate(now), nowTime = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`
    // Next events: today's still to come (or all-day), then later days.
    const upcoming = events.filter(e => e && (e.d > nowKey || (e.d === nowKey && (!e.t || String(e.t) >= nowTime)))).slice(0, 2)
    return (
      <Frame kind="calendar">
        <HStack spacing={0}>
          {days.map((d, i) => {
            const mine = dayEvents(d)
            return (
              <Link url={APP_URL}>
                <VStack alignment="center" spacing={1} frame={{ maxWidth: "infinity" }}>
                  <Text font={9} foregroundStyle={THEME.soft}>{d.toLocaleDateString(undefined, { weekday: "short" }).toUpperCase()}</Text>
                  <Text font={{ name: THEME.title.name, size: 14 }} foregroundStyle={i === 0 ? THEME.pill : THEME.text}
                        padding={{ horizontal: 4, vertical: 0 }} background={i === 0 ? THEME.today : "rgba(0,0,0,0)"}>{String(d.getDate())}</Text>
                  <HStack spacing={1}>
                    {mine.length === 0
                      ? <Text font={7} foregroundStyle="rgba(0,0,0,0)">●</Text>
                      : mine.slice(0, 3).map(e => <Text font={7} foregroundStyle={safeColor(e.c) === THEME.text ? THEME.text : e.c}>●</Text>)}
                  </HStack>
                </VStack>
              </Link>
            )
          })}
        </HStack>
        {upcoming.length === 0
          ? <Text font={THEME.item(12)} foregroundStyle={THEME.soft}>Nothing else this week.</Text>
          : upcoming.map(e => (
              <HStack spacing={4}>
                <Text font={10} foregroundStyle={THEME.soft} frame={{ width: 30, alignment: "leading" }}>
                  {e.d === nowKey ? "Today" : new Date(Number(e.d.slice(0, 4)), Number(e.d.slice(5, 7)) - 1, Number(e.d.slice(8, 10))).toLocaleDateString(undefined, { weekday: "short" })}
                </Text>
                <EventLine e={e} size={12} />
              </HStack>
            ))}
        <Spacer />
        <Footer kind="calendar" page={0} pages={1} got={props.got} />
      </Frame>
    )
  }

  const perDay = props.family === "systemLarge" ? 2 : 1
  const shownDays = props.family === "systemSmall" ? days.slice(0, 3) : days
  return (
    <Frame kind="calendar">
      <Header title="This Week" count={String(count)} />
      {shownDays.map((d, i) => {
        const key = localDate(d)
        const mine = events.filter(e => e && e.d === key)
        const label = d.toLocaleDateString(undefined, { weekday: "short" }).toUpperCase() + " " + d.getDate()
        return (
          <Link url={APP_URL}>
            <HStack spacing={6} alignment="top">
              <Text font={{ name: THEME.title.name, size: 11 }} foregroundStyle={i === 0 ? THEME.pill : THEME.text}
                    padding={{ horizontal: 4, vertical: 0 }} background={i === 0 ? THEME.today : "rgba(0,0,0,0)"}
                    frame={{ width: 50, alignment: "leading" }}>{label}</Text>
              {perDay === 1
                // Small: one line per day; extra events become "+n" on the same line.
                ? <HStack spacing={3}>
                    {mine.length === 0 ? <Text font={10} foregroundStyle={THEME.soft}>–</Text> : <EventLine e={mine[0]} size={11} />}
                    {mine.length > 1 ? <Text font={9} foregroundStyle={THEME.soft}>{`+${mine.length - 1}`}</Text> : null}
                  </HStack>
                : <VStack alignment="leading" spacing={0}>
                    {mine.length === 0
                      ? <Text font={10} foregroundStyle={THEME.soft}>–</Text>
                      : mine.slice(0, perDay).map(e => <EventLine e={e} size={11} />)}
                    {mine.length > perDay ? <Text font={9} foregroundStyle={THEME.soft}>{`+${mine.length - perDay} more`}</Text> : null}
                  </VStack>}
              <Spacer />
            </HStack>
          </Link>
        )
      })}
      <Spacer />
      <Footer kind="calendar" page={0} pages={1} got={props.got} />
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
    const family = String(Widget.family)
    const view =
      kind === "chores" ? <Chores got={got} family={family} /> :
      kind === "habits" ? <Habits got={got} family={family} /> :
      kind === "calendar" ? <Calendar got={got} family={family} /> :
      <Todos got={got} family={family} />
    Widget.present(view, { reloadPolicy })
  } catch (err) {
    console.error("[FamilyHub] widget failed: " + String((err as any)?.stack ?? err))
    Widget.present(<Message title="Family Hub widget hit a problem" detail={String((err as any)?.message ?? err)} />, { reloadPolicy })
  } finally {
    // Scripting's docs say to end scripts with Script.exit(); after present() it may never be reached.
    Script.exit()
  }
}
run()
