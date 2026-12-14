// Family Hub home screen widgets, for the Scriptable app on iPhone.
//
// WHAT THIS DOES
//   Draws Family Hub widgets on the iPhone home screen. Each widget picks
//   what to show from its Parameter (long-press the widget > Edit Widget):
//     todos      open to-dos, in two columns              (built)
//     calendar   week strip with today's events           (coming next)
//     chores     Housekeeping "to-do / completed" counts  (coming next)
//     habits     Habits "to-do / completed" counts        (coming next)
//   Run it inside Scriptable (tap the script) to set it up: paste the widget
//   code, pick a photo for each widget, and preview.
//
// WHERE THE DATA COMES FROM
//   Family Hub sends a short summary to its Supabase database after each save
//   (widgetSummary() in index.html). This script reads that summary with
//   family_hub_widget_get(widget_key), the only database function the widget
//   key can call. It is read-only: nothing here can change the family's board.
//
// DEPENDS ON
//   - Scriptable (free, App Store) and its built-in APIs: ListWidget, Request,
//     Keychain, FileManager, Photos, Alert, DrawContext, SFSymbol.
//   - The widget SQL (WIDGET_SETUP_SQL in index.html) run once in Supabase.
//   - A widget code from Family Hub > Family sync > Home screen widgets:
//     FHW1- + base64url(JSON {u: project URL, k: public project key, w: widget key}).
//     Kept in the iPhone Keychain, never in this file.
//   - The summary shape v:1 (widgetSummary() in index.html). Change both together.
//
// STORED ON THE PHONE (Scriptable's local Documents folder, not iCloud)
//   FamilyHub/photo-<kind>.jpg   the photo picked for each widget, resized
//   FamilyHub/last-summary.json  last good summary, shown when offline
//
// HOW iOS RUNS WIDGETS (limits that shape this file)
//   - Widgets can't scroll or animate. iOS redraws them on its own schedule;
//     refreshAfterDate below is a request, not a promise.
//   - A widget has roughly 30 MB of memory. Photos are shrunk when picked so
//     the widget never loads a full-size camera image.
//   - Tapping a widget opens Family Hub in Safari (iOS sends links there).

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------
const APP_URL = 'https://markingmyname.github.io/family-hub-ghanayem/';
const KEYCHAIN_CODE = 'familyhub.widgetCode';
const FOLDER = 'FamilyHub';
const KINDS = ['todos', 'calendar', 'chores', 'habits'];
const KIND_LABEL = { todos: 'To-dos', calendar: 'Calendar', chores: 'Housekeeping', habits: 'Habits' };
const REFRESH_MINUTES = 15;          // ask iOS to redraw about this often
const PHOTO_MAX_SIDE = 1000;         // px; keeps widget memory well under the limit
const STALE_HOURS = 6;               // older summaries say "as of ..." in the footer
const REQUEST_TIMEOUT_S = 15;

// The look: coral frame, handwritten-style lettering (fonts built into iOS).
const THEME = {
  frame: new Color('#F0857A'),
  pill: new Color('#E84E5F'),
  text: Color.white(),
  soft: new Color('#FFFFFF', 0.82),
  overdue: new Color('#FFD1D1'),
  shade: [new Color('#000000', 0.10), new Color('#000000', 0.55)],   // over photos, for legibility
  noPhoto: [new Color('#F7A78F'), new Color('#E8607A')],             // when no photo is picked
  // Named fonts are made with new Font(name, size); Scriptable has no Font.custom.
  // If iOS lacks a name, it falls back to the system font rather than failing.
  titleFont: size => new Font('MarkerFelt-Wide', size),
  itemFont: size => new Font('Noteworthy-Bold', size),
  smallFont: size => Font.mediumRoundedSystemFont(size),
};

// How many to-dos fit, per widget size: [columns, rows].
const TODO_GRID = { small: [1, 3], medium: [2, 3], large: [2, 7], extraLarge: [2, 10] };

const fm = FileManager.local();
const dir = fm.joinPath(fm.documentsDirectory(), FOLDER);

// ---------------------------------------------------------------------------
// Entry point. Everything is inside one try so a failure draws an error
// widget with the reason instead of a blank square.
// ---------------------------------------------------------------------------
try {
  ensureFolder();
  if (config.runsInWidget) {
    const kind = kindFromParameter(args.widgetParameter);
    const widget = await buildWidget(kind, config.widgetFamily || 'large');
    Script.setWidget(widget);
  } else {
    await setupMenu();
  }
} catch (err) {
  console.error('[FamilyHub] unhandled: ' + (err && err.stack || err));
  // Last-resort screen built from the plainest parts only (system font, plain
  // colour), so a bug in the themed drawing can't also break the error screen.
  const w = new ListWidget();
  w.backgroundColor = new Color('#E8607A');
  w.setPadding(14, 14, 14, 14);
  const t = w.addText('Family Hub widget hit a problem');
  t.font = Font.boldSystemFont(14);
  t.textColor = Color.white();
  w.addSpacer(6);
  const d = w.addText(String(err && err.message || err));
  d.font = Font.systemFont(11);
  d.textColor = Color.white();
  w.addSpacer();
  if (config.runsInWidget) Script.setWidget(w); else await w.presentMedium();
}
Script.complete();

// ---------------------------------------------------------------------------
// Widgets
// ---------------------------------------------------------------------------

/** Builds the widget for one kind and size. Fetches first (the slow part,
 *  network), then draws, so a fetch failure can fall back to the cached copy. */
async function buildWidget(kind, size) {
  const code = readCode();
  if (!code) return messageWidget('Finish setting up', 'Open Scriptable and tap the Family Hub script to paste your widget code.');

  const got = await loadSummary(code);
  if (got.error === 'bad-key') return messageWidget('Widget code no longer works', 'Make a new widget code in Family Hub > Family sync > Home screen widgets, then run this script to paste it.');
  if (!got.summary) {
    // Each reason gets its own fix, so the message never sends someone down the wrong path.
    const why = {
      offline: 'No connection, and nothing saved from before. It will try again soon.',
      server: 'Family Hub\'s database didn\'t answer properly. It will try again soon.',
      empty: 'Open Family Hub once so it can send the first summary.',
    };
    return messageWidget('Nothing to show yet', why[got.error] || why.server);
  }

  const w = framedWidget(kind);
  if (kind === 'todos') drawTodos(w.body, got.summary, size);
  else drawComingSoon(w.body, kind);
  drawFooter(w.body, got);
  w.widget.url = APP_URL;
  w.widget.refreshAfterDate = new Date(Date.now() + REFRESH_MINUTES * 60 * 1000);
  return w.widget;
}

/** The frame: coral widget background, photo (or gradient) panel inset with
 *  rounded corners, and a soft shade over photos so white text stays readable.
 *  Returns the widget and the inner stack to draw into. */
function framedWidget(kind) {
  const widget = new ListWidget();
  widget.backgroundColor = THEME.frame;
  widget.setPadding(7, 7, 7, 7);

  const panel = widget.addStack();
  panel.cornerRadius = 18;
  const photo = readPhoto(kind);
  if (photo) panel.backgroundImage = photo;
  else panel.backgroundGradient = gradient(THEME.noPhoto);

  // Shade layer fills the panel: the spacers in the body push it to full size.
  const body = panel.addStack();
  body.layoutVertically();
  body.setPadding(12, 14, 10, 14);
  if (photo) body.backgroundGradient = gradient(THEME.shade);
  return { widget, body };
}

/** To-do widget: header with the open count, then items in columns.
 *  Order comes from the app: dated first (soonest first), then list order. */
function drawTodos(body, s, size) {
  const todos = Array.isArray(s.todos) ? s.todos : [];
  const total = Number(s.todoOpen) || todos.length;
  const today = localDate(new Date());

  // Header: "To-Do" + count pill, like the Tody widget.
  const head = body.addStack();
  head.centerAlignContent();
  const title = head.addText('To-Do');
  title.font = THEME.titleFont(size === 'small' ? 18 : 22);
  title.textColor = THEME.text;
  head.addSpacer();
  const pill = head.addStack();
  pill.backgroundColor = THEME.pill;
  pill.cornerRadius = 12;
  pill.setPadding(2, 9, 2, 9);
  const n = pill.addText(String(total));
  n.font = Font.heavyRoundedSystemFont(size === 'small' ? 15 : 17);
  n.textColor = THEME.text;
  body.addSpacer(size === 'small' ? 4 : 8);

  if (!todos.length) {
    const none = body.addText('Nothing to do. Nice. 🎉');
    none.font = THEME.itemFont(15);
    none.textColor = THEME.text;
    body.addSpacer();
    return;
  }

  // Columns side by side, filled evenly (5 items -> 3 + 2, not 5 + 0) so a
  // short list still uses the width. Reading order: down the first column,
  // then the next.
  const [cols, rows] = TODO_GRID[size] || TODO_GRID.large;
  const shown = todos.slice(0, cols * rows);
  const perCol = Math.ceil(shown.length / cols);
  const grid = body.addStack();
  grid.layoutHorizontally();
  grid.topAlignContent();
  for (let c = 0; c < cols; c++) {
    const col = grid.addStack();
    col.layoutVertically();
    col.spacing = size === 'small' ? 3 : 6;
    shown.slice(c * perCol, (c + 1) * perCol).forEach(t => drawTodoRow(col, t, today, size));
    if (c < cols - 1) grid.addSpacer(10);
  }
  grid.addSpacer();   // keeps columns left-aligned when the second is short

  body.addSpacer();
  if (total > shown.length) {
    const more = body.addText(`+${total - shown.length} more`);
    more.font = THEME.smallFont(11);
    more.textColor = THEME.soft;
  }
}

/** One to-do: list-coloured circle, title, and a short due label. */
function drawTodoRow(col, t, today, size) {
  const row = col.addStack();
  row.centerAlignContent();
  row.spacing = 5;

  const circle = SFSymbol.named('circle');
  const dot = row.addImage(circle.image);
  dot.imageSize = new Size(13, 13);
  dot.tintColor = safeColor(t.c, THEME.text);

  const label = row.addText(String(t.title || '').trim() || 'Untitled');
  label.font = THEME.itemFont(size === 'small' ? 12 : 14);
  label.textColor = THEME.text;
  label.lineLimit = 1;
  label.minimumScaleFactor = 0.75;

  const due = dueLabel(t.due, today);
  if (due) {
    const d = row.addText(due.text);
    d.font = THEME.smallFont(10);
    d.textColor = due.late ? THEME.overdue : THEME.soft;
  }
  if (t.flag) {
    const f = row.addImage(SFSymbol.named('flag.fill').image);
    f.imageSize = new Size(10, 10);
    f.tintColor = new Color('#FFB347');
  }
}

/** Placeholder for the kinds not built yet, so a widget set to them shows
 *  something sensible rather than an error. */
function drawComingSoon(body, kind) {
  const t = body.addText(KIND_LABEL[kind] || kind);
  t.font = THEME.titleFont(22);
  t.textColor = THEME.text;
  body.addSpacer(6);
  const m = body.addText('Coming in the next update.');
  m.font = THEME.itemFont(14);
  m.textColor = THEME.soft;
  body.addSpacer();
}

/** Footer: when the data is from, so a stale widget is obvious. */
function drawFooter(body, got) {
  const sent = got.sentAt ? new Date(got.sentAt) : null;
  let text;
  if (got.error === 'offline') text = 'Offline: showing the last copy';
  else if (sent && Date.now() - sent.getTime() > STALE_HOURS * 3600 * 1000) text = 'As of ' + shortWhen(sent);
  else text = 'Updated ' + shortWhen(new Date());
  const f = body.addText(text);
  f.font = THEME.smallFont(9);
  f.textColor = THEME.soft;
  f.rightAlignText();
}

/** Plain widget for setup steps and errors. */
function messageWidget(title, detail) {
  const w = new ListWidget();
  w.backgroundGradient = gradient(THEME.noPhoto);
  w.setPadding(14, 14, 14, 14);
  const t = w.addText(title);
  t.font = THEME.titleFont(17);
  t.textColor = THEME.text;
  w.addSpacer(6);
  const d = w.addText(detail);
  d.font = Font.systemFont(12);
  d.textColor = THEME.text;
  w.addSpacer();
  w.url = APP_URL;
  w.refreshAfterDate = new Date(Date.now() + REFRESH_MINUTES * 60 * 1000);
  return w;
}

// ---------------------------------------------------------------------------
// Data
// ---------------------------------------------------------------------------

/** Reads the summary from Supabase. On success, caches it. On a network
 *  failure, returns the cached copy marked offline. A rejected key is
 *  reported as 'bad-key' and the cache is NOT used (the family turned it off).
 *  Returns { summary, sentAt, error }. */
async function loadSummary(code) {
  const req = new Request(code.u.replace(/\/+$/, '') + '/rest/v1/rpc/family_hub_widget_get');
  req.method = 'POST';
  req.timeoutInterval = REQUEST_TIMEOUT_S;
  req.headers = { apikey: code.k, 'Content-Type': 'application/json' };
  // Older anon keys are JWTs and go in both headers; newer publishable keys
  // are rejected as a bearer token (same rule as the app's _rpc()).
  if (/^eyJ/.test(code.k)) req.headers.Authorization = 'Bearer ' + code.k;
  req.body = JSON.stringify({ widget_key: code.w });

  let text;
  try {
    text = await req.loadString();
  } catch (err) {
    console.warn('[FamilyHub] network error, using cache: ' + err);
    const cached = readCache();
    return cached ? { summary: cached.summary, sentAt: cached.sentAt, error: 'offline' } : { error: 'offline' };
  }

  const status = req.response && req.response.statusCode;
  if (status >= 400) {
    console.error('[FamilyHub] HTTP ' + status + ': ' + String(text).slice(0, 300));
    if (/widget key not recognised/i.test(text)) { deleteCache(); return { error: 'bad-key' }; }
    const cached = readCache();
    return cached ? { summary: cached.summary, sentAt: cached.sentAt, error: 'offline' } : { error: 'server' };
  }

  let data;
  try { data = JSON.parse(text); }
  catch (err) { console.error('[FamilyHub] reply was not JSON: ' + String(text).slice(0, 200)); return { error: 'server' }; }

  // null = key is fine, but no device has sent a summary yet.
  if (!data || !data.summary) return { error: 'empty' };
  if (data.summary.v !== 1) {
    console.error('[FamilyHub] summary version ' + data.summary.v + ' is newer than this script understands');
    return { error: 'server' };
  }
  writeCache({ summary: data.summary, sentAt: data.updated_at });
  return { summary: data.summary, sentAt: data.updated_at };
}

/** Widget code from the Keychain, parsed and checked. null if missing or bad. */
function readCode() {
  if (!Keychain.contains(KEYCHAIN_CODE)) return null;
  try { return parseCode(Keychain.get(KEYCHAIN_CODE)); }
  catch (err) { console.error('[FamilyHub] stored widget code is unreadable: ' + err.message); return null; }
}

/** FHW1-<base64url JSON> -> {u, k, w}. Throws with a plain reason if wrong.
 *  The checks stop a mistyped paste being sent anywhere: the address must be
 *  an https Supabase project, and the widget key must have the exact shape
 *  the database makes. */
function parseCode(raw) {
  const s = String(raw || '').trim();
  if (!s.startsWith('FHW1-')) throw new Error('That isn\'t a Family Hub widget code. It starts with FHW1-.');
  let b64 = s.slice(5).replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4) b64 += '=';
  let obj;
  try { obj = JSON.parse(Data.fromBase64String(b64).toRawString()); }
  catch (err) { throw new Error('The widget code is incomplete. Copy it again from Family Hub.'); }
  if (!obj || typeof obj !== 'object') throw new Error('The widget code is incomplete.');
  if (!/^https:\/\/[a-z0-9-]+\.supabase\.(co|in|net)\/?$/i.test(String(obj.u))) throw new Error('The widget code has an unexpected database address.');
  if (!obj.k || typeof obj.k !== 'string' || obj.k.length < 20) throw new Error('The widget code is missing its project key.');
  if (!/^fhw_[0-9a-f]{64}$/.test(String(obj.w))) throw new Error('The widget code is missing its widget key.');
  return { u: obj.u, k: obj.k, w: obj.w };
}

// ---------------------------------------------------------------------------
// Setup menu (when the script is run inside Scriptable)
// ---------------------------------------------------------------------------
async function setupMenu() {
  for (;;) {
    const hasCode = !!readCode();
    const a = new Alert();
    a.title = 'Family Hub widgets';
    a.message = hasCode ? 'Widget code is saved on this phone.' : 'Start by pasting the widget code from Family Hub.';
    const actions = [];
    const add = (label, fn) => { a.addAction(label); actions.push(fn); };
    add(hasCode ? 'Replace widget code' : 'Paste widget code', pasteCode);
    KINDS.forEach(k => add('Photo for ' + KIND_LABEL[k] + (fm.fileExists(photoPath(k)) ? ' ✓' : ''), () => pickPhoto(k)));
    if (hasCode) add('Preview To-do widget', () => preview('todos'));
    if (hasCode) add('Forget widget code', forgetCode);
    a.addCancelAction('Done');
    const i = await a.presentSheet();
    if (i === -1) return;
    try { await actions[i](); }
    catch (err) {
      console.error('[FamilyHub] setup step failed: ' + (err && err.stack || err));
      await notice('That didn\'t work', String(err && err.message || err));
    }
  }
}

async function pasteCode() {
  const a = new Alert();
  a.title = 'Paste widget code';
  a.message = 'From Family Hub > Family sync > Home screen widgets.';
  a.addTextField('FHW1-…', Pasteboard.pasteString() || '');
  a.addAction('Save');
  a.addCancelAction('Cancel');
  if (await a.present() === -1) return;
  const code = parseCode(a.textFieldValue(0));   // throws with a plain reason if wrong
  // Check it against the database before saving, so a bad paste fails here, not on the home screen.
  const got = await loadSummary(code);
  if (got.error === 'bad-key') throw new Error('Family Hub doesn\'t recognise that code. It may have been replaced; copy the newest one.');
  if (got.error === 'offline') throw new Error('No connection, so the code couldn\'t be checked. Try again when online.');
  Keychain.set(KEYCHAIN_CODE, String(a.textFieldValue(0)).trim());
  console.log('[FamilyHub] widget code saved');
  await notice('Saved', got.summary ? 'Widget code works.' : 'Widget code works. Open Family Hub once so it sends the first summary.');
}

async function forgetCode() {
  const a = new Alert();
  a.title = 'Forget the widget code?';
  a.message = 'Widgets on this phone stop showing Family Hub until a code is pasted again.';
  a.addDestructiveAction('Forget');
  a.addCancelAction('Cancel');
  if (await a.present() === -1) return;
  if (Keychain.contains(KEYCHAIN_CODE)) Keychain.remove(KEYCHAIN_CODE);
  deleteCache();
  console.log('[FamilyHub] widget code removed');
}

/** Picks a photo, shrinks it, saves it as JPEG for that widget kind. */
async function pickPhoto(kind) {
  const img = await Photos.fromLibrary();   // throws if the picker is cancelled
  const small = shrink(img, PHOTO_MAX_SIDE);
  fm.write(photoPath(kind), Data.fromJPEG(small));
  console.log('[FamilyHub] photo saved for ' + kind + ' (' + Math.round(small.size.width) + 'x' + Math.round(small.size.height) + ')');
}

async function preview(kind) {
  const sizes = ['small', 'medium', 'large'];
  const a = new Alert();
  a.title = 'Preview size';
  sizes.forEach(s => a.addAction(s));
  a.addCancelAction('Cancel');
  const i = await a.presentSheet();
  if (i === -1) return;
  const w = await buildWidget(kind, sizes[i]);
  if (sizes[i] === 'small') await w.presentSmall();
  else if (sizes[i] === 'medium') await w.presentMedium();
  else await w.presentLarge();
}

async function notice(title, message) {
  const a = new Alert();
  a.title = title; a.message = message;
  a.addAction('OK');
  await a.present();
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function kindFromParameter(p) {
  const k = String(p || '').trim().toLowerCase();
  return KINDS.includes(k) ? k : 'todos';
}

function ensureFolder() { if (!fm.fileExists(dir)) fm.createDirectory(dir, true); }
function photoPath(kind) { return fm.joinPath(dir, 'photo-' + kind + '.jpg'); }
function cachePath() { return fm.joinPath(dir, 'last-summary.json'); }

function readPhoto(kind) {
  const p = photoPath(kind);
  if (!fm.fileExists(p)) return null;
  try { return fm.readImage(p); }
  catch (err) { console.warn('[FamilyHub] photo unreadable for ' + kind + ': ' + err); return null; }
}

function readCache() {
  try { return fm.fileExists(cachePath()) ? JSON.parse(fm.readString(cachePath())) : null; }
  catch (err) { console.warn('[FamilyHub] cache unreadable: ' + err); return null; }
}
function writeCache(obj) {
  try { fm.writeString(cachePath(), JSON.stringify(obj)); }
  catch (err) { console.warn('[FamilyHub] cache not written: ' + err); }
}
function deleteCache() { try { if (fm.fileExists(cachePath())) fm.remove(cachePath()); } catch (err) { console.warn('[FamilyHub] cache not removed: ' + err); } }

/** Scales an image down so its longer side is at most max px. */
function shrink(img, max) {
  const { width, height } = img.size;
  const scale = Math.min(1, max / Math.max(width, height));
  if (scale === 1) return img;
  const ctx = new DrawContext();
  ctx.size = new Size(Math.round(width * scale), Math.round(height * scale));
  ctx.opaque = true;
  ctx.respectScreenScale = false;
  ctx.drawImageInRect(img, new Rect(0, 0, ctx.size.width, ctx.size.height));
  return ctx.getImage();
}

function gradient(colors) {
  const g = new LinearGradient();
  g.colors = colors;
  g.locations = colors.map((_, i) => i / (colors.length - 1));
  return g;
}

/** #rrggbb from the summary, or the fallback. The app already checks this;
 *  checked again because this is where the colour is used. */
function safeColor(hex, fallback) {
  return /^#[0-9a-f]{6}$/i.test(String(hex || '')) ? new Color(hex) : fallback;
}

/** YYYY-MM-DD in the phone's own time zone (same format the app uses). */
function localDate(d) {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

/** "Today", "Tomorrow", "Late", a weekday within a week, else "Dec 21". */
function dueLabel(due, today) {
  if (!due || !/^\d{4}-\d{2}-\d{2}$/.test(due)) return null;
  if (due < today) return { text: 'Late', late: true };
  if (due === today) return { text: 'Today', late: false };
  const [y, m, d] = due.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  const t = new Date(); t.setHours(0, 0, 0, 0);
  const days = Math.round((date.getTime() - t.getTime()) / 86400000);   // round: absorbs a daylight-saving hour
  if (days === 1) return { text: 'Tomorrow', late: false };
  if (days < 7) return { text: date.toLocaleDateString(undefined, { weekday: 'short' }), late: false };
  return { text: date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }), late: false };
}

function shortWhen(d) {
  return d.toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });
}
