# Family Hub

A shared family calendar, chore chart, to-do list, habit tracker, rewards board, budget, and meal planner — one installable web app for the whole household.

**Live: https://markingmyname.github.io/family-hub-ghanayem/**

That's the one link everyone opens. It's plain HTML, CSS, and JavaScript in a single file — no build step, no dependencies, no server to run.

---

## Install it on a phone, tablet, or desktop

It isn't in any app store, but it installs and runs full-screen like a native app, using the same web standards Apple and Google use for installable apps.

| Device | How |
| --- | --- |
| iPhone / iPad | Open the link in **Safari** (must be Safari), tap **Share** → **Add to Home Screen** → **Add** |
| Android, Windows, macOS, ChromeOS | Open in Chrome or Edge, then use the **Install** icon in the address bar, or **⋮ → Install app** |

Either way you get a home-screen icon that opens with no address bar and no browser chrome.

---

## What's in this repo

| Path | What it is |
| --- | --- |
| [family-hub-app](family-hub-app) | The app itself — `index.html`, `manifest.json`, `sw.js`, icons. This is what gets published. |
| [.github/workflows/pages.yml](.github/workflows/pages.yml) | Publishes `family-hub-app/` to the `gh-pages` branch, which GitHub Pages serves, on every push to `main`. |
| [.github/workflows/preview.yml](.github/workflows/preview.yml) | Publishes a preview of each pull request that changes the app, and removes it when the pull request closes. |
| [.github/scripts/preview_links.py](.github/scripts/preview_links.py) | Puts each preview's link in the pull request's description, a comment, and a GitHub deployment. |

## Publishing changes

Edit files in `family-hub-app/`, commit, and push to `main`. The workflow redeploys within a minute or two. There is no second copy to keep in sync.

To republish without changing anything: **Actions** tab → **Deploy Family Hub to GitHub Pages** → **Run workflow**.

### Previewing a pull request before you merge

Open a pull request that changes anything in `family-hub-app/`. Within a couple of minutes the preview link shows up in three places:

- a **Preview** link at the top of the pull request's description
- a comment with the same **Preview** link and a QR code — scan the code to open the preview on a phone
- a **View deployment** button on the pull request, and an entry under the repository's **Deployments** page (environment `pr-preview`)

Every new push to the pull request updates the preview. Closing or merging the pull request removes it: the description link comes out, the comment says the preview was removed, and the deployment is marked inactive.

Preview links look like `https://markingmyname.github.io/family-hub-ghanayem/pr-preview/pr-12/`.

> **A preview shares the live app's saved data.** It runs at the same web address as the live app, so on a device that's joined to Family sync, a preview reads and writes the real family board. Use a preview to look, or open it in a private window or a browser that isn't joined.

Pull requests from forks don't get previews.

### Enabling GitHub Pages (one time)

**Settings → Pages → Build and deployment** → Source → **Deploy from a branch** → Branch **`gh-pages`**, folder **`/ (root)`** → **Save**.

The `gh-pages` branch is created and filled by the deploy workflow, so it has to run once first. If the branch isn't in the list yet, run **Deploy Family Hub to GitHub Pages** from the **Actions** tab, then come back.

Don't pick "GitHub Actions" as the source. Pull request previews are published as folders on the `gh-pages` branch, and the "GitHub Actions" source can't serve them.

> **Seeing an old version after a deploy?** The browser caches the app. Hard-refresh (<kbd>Ctrl</kbd>/<kbd>Cmd</kbd>+<kbd>Shift</kbd>+<kbd>R</kbd>), or close and reopen the installed app.

---

## What the app does

**Calendar** — month, week, and day views. Month shows readable event chips rather than dots; day opens with an hour-by-hour "whole day" column followed by per-person columns. Events can be **all-day or given a start and end time**, assigned to **one person, several people, or the whole family**, and set to **repeat** (daily, weekdays, weekly, fortnightly, monthly, yearly) ending after N times or on a date.

**Chores** — one column per person, points awarded on completion.

**To-Dos** — modelled on Apple Reminders: lists in a sidebar, sections within a list, sub-tasks, notes as bullets, due dates, priority, flags, attachments, and Today / Scheduled / Flagged smart views.

**Habits** — a month grid of daily and weekly habits with a productivity chart and streaks.

**Rewards** — every chore, to-do, and habit appears automatically under the person it belongs to, with its point value, alongside the rewards those points buy.

**Budget** and **Meals** — per-person balances, and a weekly meal plan with recipes, pantry, and grocery list.

**Recipes** — three ways to add one: type it, add it from a photo (take one with the camera or pick one from your library), or paste a recipe page's address. Every recipe has a name, ingredients with an amount for each, instructions, and an optional *recipe memory* — why you have it. "From this week's meals" on the Groceries tab adds each ingredient with its amount as the quantity.

- **Photos are kept on the recipe card.** Each one is shrunk to about 100 KB, but the whole board shares a few megabytes, so photo recipes run out of room at around 30–40. The app refuses a photo that won't fit rather than failing to save.
- **"Read the text" turns a recipe photo into text.** It runs [Tesseract](https://github.com/naptha/tesseract.js) OCR on the device itself — the photo never leaves it, and there's no key or cost. It fills in the name, ingredient rows, and steps for you to check. It reads print (cookbooks, screenshots, printed cards) well and handwriting poorly. The first use downloads about 7 MB from `cdn.jsdelivr.net`; browsers keep it after that. The library file is pinned to an exact version and checksum, so a changed copy on the CDN is refused rather than run.
- **Website import runs in a small Supabase function.** A browser can't download another site's page itself, so [`recipe-import`](supabase/functions/recipe-import/index.ts) does it. It reads, in order, the recipe data most recipe sites publish, then the page's own text ([`page-text.ts`](supabase/functions/recipe-import/page-text.ts): an Ingredients section, one recipe per sub-heading), then recipe pictures (read on the phone). It has no API keys or secrets. Sites that block automated downloads get a message suggesting a photo or a screenshot instead.
  - **Deploying it.** The [Deploy Supabase functions](.github/workflows/functions.yml) workflow redeploys it whenever a change to `supabase/functions/` reaches `main`. It needs one repository secret, set once: create a token in the Supabase dashboard under **Account → Access Tokens**, then add it in GitHub under **Settings → Secrets and variables → Actions → New repository secret**, named `SUPABASE_ACCESS_TOKEN`. Without the secret, the workflow skips the deploy with a warning. To deploy by hand instead: `npx supabase functions deploy recipe-import --project-ref seehonmftkpbxemzehmc` from the repo root (sign in first with `npx supabase login`).

Finished chores, to-dos, and habits move into a collapsible **Completed** drawer at the foot of each page.

### Settings worth knowing

- **Family sync** — put the same board on every device in the house (see [Where your data lives](#where-your-data-lives))
- **Time format** — 12-hour (default) or 24-hour
- **Second time zone** — show every event in a second zone as well, with a live clock strip
- **Sleep mode** — how long before the screensaver takes over, from 5 minutes to an hour, or only on demand
- **Parental PIN** — required to delete things
- **Family calendar name** — the label for the catch-all calendar

---

## Calendar sync

### Google Calendar — two-way, no backend

**🔄 Sync** on the Calendar tab refreshes immediately. To set it up the first time: **Settings → Open calendar sync → Connect Google**. Google's in-browser sign-in handles security; you approve access.

- **Pull** — reads your Google events into Family Hub
- **Write-back** — adding, editing, or deleting an event here does the same in your real Google calendar
- **Repeating events** are written as one real recurring event, not a pile of copies. Editing or deleting one asks whether you mean *this event* or *the whole series*.

It uses the `calendar.events` scope — the least-privilege option that still allows editing. It cannot touch calendar sharing or account settings.

**One-time setup (~5 minutes):**

1. **Google Cloud Console** → create or select a project
2. **APIs & Services → Library** → enable the **Google Calendar API**
3. **OAuth consent screen** → set it up (External is fine); add yourself as a **Test user** while it's in testing
4. **Credentials → Create credentials → OAuth client ID** → **Web application**
5. Under **Authorized JavaScript origins**, add the origin you host at — for this repo, `https://markingmyname.github.io` (origin only, no path, no trailing slash)
6. Copy the **Client ID** (ends in `.apps.googleusercontent.com`) into the Sync panel → **Connect Google**

> **You never need a client secret.** This is a browser-only app, so every file it serves is public — a secret pasted here would be published, not protected. The sign-in flow used here needs only the Client ID. If the console offers a secret, skip it.

**Choosing which calendar:** the Sync panel's calendar box takes either `primary` (the signed-in person's own calendar) or a shared calendar ID ending in `@group.calendar.google.com`. Find it in Google Calendar → hover the calendar → **⋮ → Settings and sharing → Integrate calendar → Calendar ID**. The app ships pointed at the shared family calendar so everyone lands on the same events. For write-back, each person needs **"Make changes to events"** on that calendar.

**Session note:** browsers don't get long-lived Google refresh tokens, so after about an hour the app needs to sign in again. It does this silently where it can.

### Outlook — two-way, no backend

Microsoft's MSAL.js signs you in from the browser, so the app talks to Microsoft Graph directly.

1. Azure portal → **Microsoft Entra ID → App registrations → New registration**
2. Name it, and under **Supported account types** pick "Accounts in any organizational directory and personal Microsoft accounts" so Outlook.com works
3. **Redirect URI** → platform **Single-page application (SPA)** → the exact page URL (e.g. `https://markingmyname.github.io/family-hub-ghanayem/index.html`). It must match exactly.
4. Register, and copy the **Application (client) ID**
5. **API permissions → Microsoft Graph → Delegated** → add `Calendars.ReadWrite` and `User.Read`
6. In the app: **Sync → Outlook live sync** → paste the Client ID → **Connect Outlook**

Because this uses a popup and a registered redirect URI, it only works on the hosted https URL — not from a local file.

### Import and export (any calendar app)

Google, Outlook, Yahoo, and Cozi all read and write `.ics`, which is the bridge for anything without live sync:

- **Import** — load an `.ics` in the Sync panel; re-importing skips duplicates
- **Export** — download an `.ics` of the whole family or one person

**Yahoo** has no modern API (CalDAV only), so live sync would need a proxy. **Cozi** has no developer API at all — no app can edit a Cozi calendar. Import/export is the ceiling for both.

---

## Where your data lives

Family Hub saves to **each browser's local storage** first. That's what makes it instant and what lets it work with no connection at all.

On its own, though, local storage only covers *that* device. To put the same board on every phone, tablet, and computer, connect a small cloud database — **Settings → Family sync**. It's free, takes about five minutes, and you do it once for the whole house.

### Setting up family sync

This copy already carries the household's project details, so there are two steps:

1. **Run the setup SQL** — once for the whole house, not once per device. The panel's **Copy SQL** and **Open SQL editor** buttons put you in the right place. Paste, press Run.
2. **Press Connect.**

To add the next device, press **Copy setup link**, open that link on the phone or tablet, and tap **Join** — no retyping anything.

Running your own copy? Make a free project at [supabase.com](https://supabase.com/dashboard/projects), then replace the URL and key in the panel — paste them together in either order and the box sorts them out.

### How it's locked down

The key in this page is the **publishable** one, and it is genuinely public — anyone can read it out of the page source. So the key isn't the lock.

The table is sealed off from it entirely: no policies, no privileges. Every read and write goes through a `security definer` function that demands the **family ID**, and no query will list those IDs. That ID is random, never appears in this repo, and travels only in the setup links you send your own devices.

A **secret** or **service role** key is refused outright if anyone tries to paste one in.

### What syncing does and doesn't do

- **Everything shared syncs** — calendar, cleaning jobs, to-dos, habits, points, rewards, meals, people, settings.
- **What each screen is looking at stays put.** The day you're on, the list you've opened, the person whose habits you're viewing — those are yours. Otherwise every screen in the house would jump to wherever someone else just tapped.
- **Last change wins.** The whole board is saved as one document, so if two people edit in the same few seconds, the later save is the one kept. Rare in a household, and the alternative is a lot of machinery for a fridge-door app.
- **Offline still works.** Edits save locally and go up when the connection returns; the ☁️ in the header shows what's happening.
- **Free projects pause after a week of inactivity.** Normal use resets that clock. If it does pause, unpause it in the Supabase dashboard and everything is still there.

Prefer to run it on Azure? Azure Database for PostgreSQL can't be reached from a browser directly — Postgres speaks its own protocol over TCP, not HTTP — so it needs an API tier in front of it, such as an Azure Function using a managed identity. That's a good setup, just not a five-minute one.

**Storage limits matter for attachments.** Browser storage is a few megabytes in total. To-do image attachments are downscaled to 1000px and re-encoded as JPEG; other files are capped at 600 KB. That's fine for reference photos, not for a photo library.

---

## Apple Reminders → Family Hub

You can have things you dictate to Siri, or jot into Reminders, land on the family board — groceries into the grocery list, and a personal Reminders list into its own to-do list.

**It goes one way: Reminders into Family Hub.** Apple publishes no web API for Reminders — [EventKit](https://developer.apple.com/documentation/eventkit) is an on-device framework for native apps, and [app-specific passwords](https://support.apple.com/en-us/102654) cover Mail, Calendar, and Contacts but not Reminders. So the bridge is a **Shortcut** on your phone: it reads Reminders locally, where that's allowed, and posts each one to the family board.

Nothing is read back out, nothing is edited, and nothing is deleted. Adding the same thing twice does nothing, so the Shortcut is safe to run on a schedule.

### Before you start

Run the setup SQL again from **Settings → Family sync → Copy SQL**. It's the same script with one function added, and re-running it is safe.

You'll need three things from that same panel: the **project URL**, the **publishable key**, and your **family code**.

### Building the Shortcut

In the Shortcuts app, make a new shortcut and add:

1. **Find Reminders** — set the filter to *List is Groceries* and *Is Completed is false*.
2. **Repeat with Each** — pass it the reminders you just found.
3. Inside the repeat, **Get Contents of URL**:
   - **URL** — `<your project URL>/rest/v1/rpc/family_hub_add`
   - **Method** — POST
   - **Headers** — `apikey` set to the publishable key, and `Content-Type` set to `application/json`
   - **Request Body** — JSON, with three text fields: `fid` (your family code), `kind` (`grocery`), and `item_name` (tap the *Repeat Item* variable and change it to **Name**)
4. **Mark as Completed** — pass it the *Repeat Item*.

That last step is what makes this pleasant. The reminder hands itself over: you say it to Siri, it appears on the family board, and it's ticked off in Reminders. Leave that step out and the item stays in both places — which means anything you tick off in Family Hub comes back on the next run, because as far as Reminders is concerned it's still outstanding.

To run it without lifting a finger: **Automation → New → Time of Day**, pick a time, and turn off *Ask Before Running*.

### The same thing for to-dos

Duplicate the shortcut and change two things: the list in **Find Reminders**, and `kind` from `grocery` to `todo`. Then add a fourth body field, `list_name`.

Your Reminders lists are named after people, but the board calls those people Mom and Dad — so `list_name` is where you translate:

| Reminders list | `list_name` | Lands as |
|---|---|---|
| Katie | `Mom` | Mom's to-dos, in her colour |
| Mark | `Dad` | Dad's to-dos, in his colour |

The to-do list is created on the board the first time it runs, and because the name matches somebody in the family, every item is assigned to them automatically.

If you'd rather the board show the list under its Reminders name, keep `list_name` as *Katie* and add a fifth field, `assign_to`, set to `Mom`. The list keeps her name; the items still belong to Mom.

Two more optional fields: `note` (map it to the reminder's *Notes*) and `due`, which has to be formatted `YYYY-MM-DD`.

---

## Security and reliability

**Security**

- A Content Security Policy restricts where code can load from and where data can be sent
- All user-entered text is HTML-escaped before display
- Access tokens live only in the browser session and vanish when the tab closes; the Client IDs are not secrets
- The sync database is reachable only through functions that require the family ID — the publishable key on its own opens nothing, and admin-level keys are rejected
- The Reminders bridge can only add items. It can't read the board back, edit anything, or delete anything
- Uploaded images are validated and re-encoded before saving

**Error handling**

- Every file read, image load, save, and sync call surfaces a plain-English message rather than failing silently
- If saved data ever becomes unreadable, the app **backs it up instead of overwriting it**, then starts fresh
- Sync errors are translated into specific guidance (popup blocked, redirect URI mismatch, missing permission, expired session)
