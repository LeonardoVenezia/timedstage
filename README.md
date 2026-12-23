# timedstage

Timedstage: an independent, from-scratch remote-controlled event countdown timer (rundown + confidence monitor + messages). Not affiliated with any similar product. No assets or branding copied.

## Run
    npm start        # http://localhost:3000, no dependencies, Node >= 18
    npm test         # unit + API + real-browser e2e (e2e needs Chrome and Node >= 22; skipped otherwise)

Create a room on the home page. You get a private control link (with key) and public output/agenda links.

## What works
- Landing page, accounts (`/login`, `/dashboard` with duplicate and delete) and a guided control panel
- Rooms with four keys: control, operator, moderator and read (see "Keys per role")
- Rundown: countdown, count-up, time of day; reorder, edit, delete, sections, CSV import/export
- Notes per talk: internal text for the crew, shown on the control panel and the operator screen under the current talk, and on the agenda with `?notes=1`. Never on the stage screen.
- Start / pause / reset / next / prev / ±1 min, planned start time, scheduled start per talk, linked talks
- **A break that lasts**: a section can say how long it lasts (the lunch: 13:00, one hour), and the afternoon then starts when it ends, at 14:00, instead of at 13:00 sharp. Empty, it only marks a time, exactly as before. The plan shows the break's span (13:00–14:00) in the column, on the agenda and on the printed sheet, and the line above the rundown says what the total counts: "Talk time: 2:45:00 · from 09:00 to 15:00", so a five-hour day no longer reads as a three-hour one. If something is pinned on top of the plan (a lunch at 10:00 while the morning still runs), the panel says so in red with both names and how much overlaps, instead of quietly swallowing the talk.
- **Multi-day events and breaks**: the event has a start time and a date, and any section can pin its own start ("Almuerzo 13:00", "Día 2 09:00 del 23/12"). The talks after it are planned from there, so a lunch break no longer makes every afternoon time wrong, and a congress of three days reads as three days on the agenda and in the plan column. Over/under follows the plan, so it stays right across a gap.
- **Fine time steps**: next to ±1 min, a step menu from 10 minutes down to 1 second, applied with − and +. The control panel keeps it in the "More" menu; the operator screen has it as its own row, because that is the person who reaches for it when a talk runs over.
- **The progress bar is the playhead**: drag it to jump inside the current talk, and it shows where it would land before you let go. Arrow keys nudge 10 seconds, Shift with an arrow 60. The bar works on the control panel and the operator screen, and it never fights the ticking clock while you drag.
- **Timing readout** (control panel and operator screen): time of day, Over/Under against the plan, planned end, estimated finish, and a room progress bar with the time left. Click the over/under to accept a delay: it goes back to zero and the planned times move with it.
- **Printable run of show**: a section that pins its own start (the lunch at 13:00) prints that time, so the sheet at the door says when the break is; the agenda has a Print button and a print stylesheet: white sheet, times, speakers and the crew notes, one rule per talk, a new page per day, and no controls. `?print=1` shows the same sheet on screen (so you know what the paper will say), and `?print=1&notes=1` is the crew copy with the notes.
- **Backup and restore the event**: "Download the event" saves the whole room as a JSON file (the rundown with its sections, start time and date, look, chimes); "Restore from a file" puts it back, in the same room or a new one. The confirmation says exactly what will be replaced (the file's name and how many talks and sections, against the room's), and a file that is not a Timedstage event, is missing something or is too big is refused before anything is touched, so a bad file never leaves a room half-built. A restore can be undone like any other edit, and a refusal the server words in English is shown in the language of the screen. The panel also says, in one line, that rooms live in the server's memory until the hosting question is settled, so nobody trusts it as persistence.
- **Accounts: who you are, your workspace, and where you are signed in** (`/account`): a person has a name, an email and a workspace (the name that groups their events), and every event is filed under the workspace rather than under the browser that made it, so a second person can later be added to the same events without moving anything. The screen also shows the plan (free, and it says plainly that there is no billing yet: nothing is charged), a password change that closes every other session and keeps the one that changed it, and the list of open sessions with the device and when each was last seen, each one closable on its own or all at once. "My events" lists the workspace's events newest first, with how many talks, the date, when it was last edited and whether it is running right now.
- **A first visit in the visitor's language**: the site opens in the language the browser asks for (a Spanish browser gets the Spanish site), the switcher's choice is remembered, and `?lang=` still wins. Before this, everybody got English until they found the switcher.
- **Nothing is late before the show**: a room dated for tomorrow, started tonight to try it out, used to read a red "3 hours late", because the plan anchored on today. Until the event's own start time arrives, over/under reads "—", and the drift only appears once the show is meant to be running.
- **The room's own clock**: a room carries the time zone of the country the event is in, and every time it shows is read in that zone: the stage clock, the countdown to the start, the operator screen, the plan column, the printed agenda, the "Next: ... 09:15" line and what is copied for Google Sheets or downloaded as CSV. A room created in Buenos Aires and opened from Mexico City still says 09:00 where the show starts at 09:00. The panel has a zone selector (the event's zone, the device's, or any zone by name) so a room made in a hurry can be put right, and the default is the zone of the device that created the event, not the one that happens to be reading it. Under the hood it is the same clock with an offset, so over/under and the plan are computed in the room's zone rather than the reader's.
- **Rundown out to a Google Sheet**: "Copiar para Google Sheets" puts the rundown on the clipboard as tab-separated text with the day, the planned start and end, the duration, the talk, the speaker and the notes; paste it in cell A1 of a sheet and it lands in columns. Sections come along with their own start and no duration. The CSV download stays as it was, so a file still round-trips back in. Nothing here talks to Google: there is no account to connect and no credentials to ask anyone for.
- **Rundown from a Google Sheet**: paste the link of a sheet shared with anyone who has it and the panel pulls it in, previews it and imports what you tick. The server only ever fetches `docs.google.com` (and Google's own export host), so the link cannot be used to reach anything else on the machine.
- **Undo**: deleting a talk or a section, moving one, changing a duration or a section's start, adding a talk or a section, and bringing in a whole rundown (one undo takes the batch out) keeps a copy of the rundown as it was, and the panel offers it back ("Deshacer: borraste la charla *Charla central*"). The stack lives in the room, not in the page, so it survives a reload, and it holds the last 20 edits. Renaming the event and turning on chimes are still out, because they destroy nothing.
- **Alerts on the operator screen**: when a message arrives for the stage, the operator screen shows it in a banner, buzzes and beeps, so he does not have to be looking at the phone. A bell in the header turns it off, remembered on that device; it never fires for a message sent from the same browser, and it takes whatever is already on the stage as old news when the screen opens. The browser's notification permission is asked on the tap that turns alerts on, never on load, and on a device that has never answered that question the first tap asks instead of switching the bell off (a bell that goes dark on the first tap of an iPhone reads as broken); where notifications outside the page are unavailable (an iPhone without the page added to the home screen), the page says so and the in-screen alert carries on, and if the phone has already refused the permission, the operator screen says so and where it is changed (Ajustes → Notificaciones), because the browser will never ask again on its own.
- **The operator screen on a phone**: the person calling the show is often standing at the side of the room with a phone, so on a narrow screen the operator view stacks into thumb-sized controls (nothing under 44px, tested), the two buttons that matter are full width, the rows wrap instead of squeezing, nothing scrolls sideways, and the bottom keeps clear of the iPhone home bar. The operator and stage screens also ask the browser to keep the screen awake, so a phone does not lock in the middle of a talk.
- **Rehearsal mode**: run the rundown through before the day without it counting against the plan. While it is on, the stage screen carries an amber REHEARSAL mark, the operator screen says so next to its title, the panel shows a banner with the way out, over/under reads "—" and accepting a delay does nothing. Leaving it puts the clock back to zero and leaves the rundown exactly where it was, so the real show never starts from a rehearsal's leftovers.
- **What comes next, on the stage**: under the clock the stage screen says "Next: Charla central · 09:15", so the room knows what follows and when. It can be turned off in the stage look (or with `?next=0` on the link).
- **Countdown to the start**: before anything is running, the stage screen counts down to the planned start on its own (the number comes down every tick, nobody reloads), with the event name under it. The shape of the number is fixed when the countdown begins, so it never changes width or size in the last seconds, and when the start time passes it steps aside by itself and the normal display takes over. Turned on by default, and it only shows when nothing is running, so it cannot get in the way of a show.
- **Chimes**: sounds the stage screen plays by itself when a talk reaches a threshold (5 minutes left, 1 minute left, time is up), turned on from the panel and off by default so nothing surprises a show that is already running. A chime fires when the remaining time crosses its threshold, so it never replays on a reload, fires once per talk, and comes back if the talk is restarted or seeked back and runs up to it again. A chime at zero replaces the overtime beep instead of doubling it.
- Wrap-up colours (yellow/red), overtime flashing, beeps on the stage screen
- **Screens open right now**: the control panel lists every other screen one by one, with what it is showing, how long it has been open and the name you gave it ("Stage left"), and can name or close any of them. A name belongs to the screen, not to the connection: it survives a reconnect, and two screens open on the same laptop stay two screens (there is a browser test for exactly that). Closing one tells that screen why before the connection ends, so it stops instead of reconnecting all night. The operator screen keeps the shorter line: how many of each are open, never counting itself, so "no other screen is open right now" means exactly that.
- Blackout: one button on the control panel and the operator screen turns the stage screen black for a break or a private moment (it can show the time of day instead). The timer keeps running, so the stage is right when it comes back. A message for the stage, or a question the moderator sends, ends the blackout and shows: nothing sent to the room is ever swallowed, and the panel asks before sending while the stage is dark. When a blackout ends, the control panel and the operator screen say what ended it (this panel, a message, a moderator question, with the text) for twenty seconds, so the stage never lights up for a reason nobody at the desk can explain
- Messages to the stage (colour, flash, quick messages) and audience questions with a moderator screen
- Per-screen passwords (stage, agenda, questions), stored as scrypt hashes, plus "ask for the password again on every device"
- Stage screen look: theme, font, digit size, title; options in the link still override
- Realtime via Server-Sent Events with clocks synced to server time; state in `data.json` (atomic writes, flushed on SIGTERM/SIGINT; set `DATA_FILE`, `PORT`)
- English and Spanish UI

## Not yet
- Paddle billing and plan limits (a proposal, not code)
- Password reset and email verification (both need an email service)
- Multi-day shows, named connections, hiding the logo, per-view layouts, a Companion module (the API works from Companion today)
- Hosting with persistence: the free Render demo forgets rooms when it sleeps (see Known debt)

## API
Full reference with copy-and-run examples: [docs/API.md](docs/API.md) (also served at `/docs/api`). Four keys per room, and every action says which keys may send it.

## License
[PolyForm Noncommercial 1.0.0](LICENSE): free for noncommercial use; commercial use needs the author's permission. Source-available, not OSI open source.

## Docker
    docker build -t timedstage . && docker run -p 3000:3000 -v st-data:/data timedstage
Health check at `/healthz`. Mount `/data` to keep rooms across restarts.

No Docker in the dev sandbox, so `test/dockerfile.test.js` checks the image the cheap way: it walks every local import from `server.js`, lists the files the server reads at runtime (`docs/API.md`, `public/`), and fails if any of them is missing from the `COPY` lines. It then copies exactly the files the Dockerfile lists into an empty directory, starts the server there and fetches the pages, so a missing file breaks the test instead of the deploy. That is how the missing `accounts.js` was caught.

## Testing rule

A test that only asserts `status === 200` measures that the server is alive, not that it works. Every HTTP test here asserts what comes back: the field, the count, the state change, or the exact error body. `test/state-shape.test.js` pins the whole state of each screen (control, operator, moderator, stage, agenda, questions, read key), so a screen that answers 200 with the wrong shape fails there instead of in front of a speaker. Three bugs in this repo were found exactly that way: a revoked key that answered 200 with a public view, a documentation test that passed for the wrong reason, and an operator screen that got the question page's state.

## Languages

The UI is English by default with a Spanish translation. Pick it in the header selector or with `?lang=es`. To add a language, add a block in `public/i18n.js` with the same keys as `en` (a test checks this) and its name in `LANGS`.

## CSV

In the control panel, Schedule, "CSV import / export": download the talks as `title,speaker,time,notes` or add talks from a CSV (time is minutes:seconds, a plain number means minutes; the notes column is optional, so a three-column file still imports). New rooms start with example talks in the chosen language.

## Notes

Each talk can carry a short internal note for the crew ("hold the video", "mic 2 has no spare battery"). Write it in the talk's menu; it is capped at 500 characters and sections have none. The note of the current talk shows above the clock on the control panel and the operator screen, and `?notes=1` on the agenda shows every talk's note under its title. The stage screen never shows notes: that screen is for the audience.

## Sections

"+ Add a section" adds a heading row to group talks (for example Morning / Afternoon). Headings have no time and are skipped by Next/Previous and automatic advance; they show in the agenda.

## Accounts and dashboard (optional)

Anyone can still make a room without an account. With an account (`/login`, create one with email and password) rooms you create are saved under **My events** (`/dashboard`): open, duplicate, delete. Passwords are stored only as scrypt hashes, sessions are random tokens in an HttpOnly cookie (hashed on the server, 30 days), and login is rate limited (5 wrong tries, then 10 minutes). Accounts live in `<DATA_FILE>.users.json` next to the rooms file. Not done yet: password reset by email, email verification, an account-level plan (Pro).

## Sharing a screen

Control panel, "Share screens": each output link has Copy, Open and QR. The QR is drawn in the panel as a white card, so the stage screen can be opened on a phone or tablet by pointing the camera at the laptop instead of typing a URL. The encoder (`public/qrcode.js`, qrcode-generator by Kazuhiko Arase, MIT) is the only third-party code in the repo and it is fetched the first time somebody presses QR, not on page load.

## Audience questions and moderator

Control panel, "Share screens", has two more links. **Audience questions** (`/r/<id>/ask`) is public: anyone can send a question (280 characters, optional name, one per 5 seconds per IP). **Moderator** (`/r/<id>/moderate?key=...`) is private: it lists the questions, "Show on stage" puts one on the stage screen as a message, "Dismiss" hides it. Questions are never part of the public room state (`/api/v1/rooms/<id>`).

## Operator view

`/r/<id>/operator?key=...` is a simplified control page for whoever calls the show: big Pause/Start and Next, previous and ±1 minute, and the talk list with a play button on each. It has its own key (see "Keys per role"), so the person calling the show never needs the control key.

## Stage screen look

Control panel, "Stage screen look": theme (dark, light, green for video mixers), font (sans, mono, serif), digit size and whether to show the talk title. Saved with the room and applied live. Options in the link (`?theme=`, `&size=`, `&title=0`) still override it, which is handy for a video mixer that needs its own look.

## When the connection dies

Every screen keeps a live feed to the server. What happens when that feed breaks:

- **Nothing for 2.5 seconds.** Most drops heal on their own, and the clock keeps running while the browser reconnects. During those seconds the stage screen shows nothing new; only the screens somebody is sitting at get a thin bar at the top.
- **After 2.5 seconds the clock freezes** and the screen says the connection is gone. A frozen clock that looks alive is the worst thing a stage screen can do, so the stage says it out loud: a line of text at 5.5% of the screen width, which is about 90 mm tall on a 2.4 m screen and reads from 3 or 4 metres away. The dimmed number alone was not enough to tell somebody at the back of the room what happened. The bar at the top keeps the full sentence for whoever is at a laptop.
- **When the feed comes back** the screen returns to the live state and the clock jumps to the right time, not to where it froze.
- **If the room itself is gone** (for example the server restarted without its data) the screen says the room no longer exists, instead of counting down a show that is not there anymore.
- **A blackout stays a blackout.** During a blackout the stage screen shows only what the blackout asks for; the link news is on the operator and control screens.

## Bringing in a rundown

Control panel, "Bring in a rundown": paste the cells straight out of Google Sheets or Excel, or choose a CSV file. Nothing is added until you have seen the preview.

- The first row that names at least two columns is read as the header, in any order and in English or Spanish ("Title"/"Título", "Speaker"/"Orador", "Duration"/"Duración", "Notes"/"Notas"). A sheet with no header is read as title, speaker, time, notes, which is the order "Download talks as CSV" writes.
- Times take `10:00`, `1:00:00`, `10 min`, `10m` or a plain number of minutes.
- A rundown written with clock times instead of durations works too: with a "Start" / "Hora" column (or a time column holding `2:00 PM`), each talk lasts until the next one starts, and the first clock time becomes the event start if the room has none. The last row has no next start, so it is listed as skipped and needs its own duration.
- The preview shows the columns it read, one line per talk with a tick box, and what it left out and why: no time, no title, a day separator, or a line that fitted no column. Untick anything you don't want.
- Ticked talks are added to the end of the rundown. An import never deletes what is already there.

## Passwords on screens

Control panel, "Passwords": set a password per screen (stage screen, agenda, audience questions), independently. The usual setup is a password on the stage screen and the agenda left open for attendees.

- Passwords are stored only as scrypt hashes and never go in a link. Wrong tries are limited (10 per 10 minutes per IP and room).
- A device that enters the password gets a cookie for that screen. A device that opened a screen **while it had no password** also gets the cookie, so a stage screen already open when you add a password keeps working, including after a network drop and reconnect. Nothing is cut in the middle of a talk.
- "Ask for the password again on every device" signs everyone out (and asks for confirmation, since it also affects a running stage screen).
- Without a password the agenda is also reduced: it shows the talk list and which talk is current, but not the countdown timing. Control, operator and moderator links keep using the secret key.
- A protected room's public read API (`/api/v1/rooms/<id>`) needs a view cookie or the key.
- Cookies are signed with a secret in `<DATA_FILE>.secret` (created automatically). If that file is lost, protected screens ask for the password again.

## Keys per role

A room has four keys, all in the control panel, section "API and keys", each with Copy and "New key":

| Key | What it can do | Where it goes |
| --- | --- | --- |
| Control | Everything: run the show, edit the agenda, messages, passwords, keys. | Your own control link. |
| Operator | Start, pause, next, previous, ±1 minute, restart. Cannot edit the agenda, send messages, change passwords or read the other keys. | `/r/<id>/operator?key=...` |
| Moderator | Read the audience questions and mark them shown or dismissed. Cannot touch the timer. | `/r/<id>/moderate?key=...` |
| Read | Read the room and the current timer. Nothing else. | `Authorization: Bearer ...` in the API. |

Each key opens only its own screen: the operator key on the control panel gets "This key cannot open this page", the moderator key cannot open the operator screen, and none of them can see the others. "New key" replaces one role's key and the old one stops working, so a freelancer who leaves the crew can be cut off without changing anything else.

The matrix (which key opens which screen, which key may send which action) lives in one file, `roles.js`. The server enforces it, the control panel draws one key row per role from it, and `test/docmatrix.test.js` checks `docs/API.md` table by table against it, so the documentation cannot drift from the code. Adding a role is one line there plus its two texts in `public/i18n.js`. A key that is not this room's gets `401 invalid token`, never a public view.

## Known debt (before showing this live)

- **The demo sleeps after 15 minutes with no incoming requests, and that is the first thing to know about it.** The public demo runs on a free Render service: when it sleeps, the process restarts and every room, agenda, password and key in `data.json` is gone. What keeps it awake and what does not, measured on the live demo on 2026-12-10:
  - **A screen that only listens does not keep it awake.** With only the stage screen open and nothing touched, the connection dropped at exactly 15 minutes 00 seconds, the room was gone, and the screen kept counting down with nothing on it to say it was dead. An open SSE connection is not activity.
  - **The moderator screen does keep it awake.** It asks for questions every 3 seconds, and those requests count. With the stage screen and the moderator screen open and nothing touched for 20 minutes, the room survived, the clock was right, a message sent at minute 20 appeared on the stage screen, and an audience question appeared in the moderator screen in under 3 seconds. The only network event in those 20 minutes was a 4.4 second connection drop at 15:41 that the browser healed by itself.

  So a live demo needs the moderator screen open, or the paid plan. The operator and control panels use the same feed and, reading the code, nothing in them polls; that is a reading, not a measurement, and it is the next thing to test. A persistent disk or a small database is a hosting decision for Leo, not code.
- No password reset and no email verification yet: both need an email service, and there is no spending without Leo's OK.
- Paddle is not connected. The plan limits (free: 1 active event and 3 connections; Pro: unlimited) are a proposal, not code.
- Rooms, accounts and keys are two JSON files next to each other. That is fine for a demo and not for customers.

## API

Full reference with copy-and-run examples: [docs/API.md](docs/API.md) (also served at `/docs/api`). Four keys per room (control, operator, moderator, read), documented with a "who can send what" column for every action. Docker: the image now includes `accounts.js` and `docs/`.
