# Timedstage API

Control and read a room from scripts, Bitfocus Companion, vMix or anything that can send HTTP.
Base URL: your server, for example `https://timedstage.onrender.com`. Below it is `$BASE`.
All bodies and answers are JSON. Times are in milliseconds since 1970 unless a name says otherwise.

## The keys of a room

A room has four keys. Find all of them in the control panel, section "API and keys".

| Key | Can do | Send as |
| --- | --- | --- |
| **Control key** (the `key=` in your control link) | Everything: run the show, edit the agenda, messages, passwords, keys. | `Authorization: Bearer <control key>` |
| **Operator key** | Run the show: `start`, `pause`, `reset`, `next`, `prev`, `adjust`. Nothing else. | `Authorization: Bearer <operator key>` |
| **Moderator key** | Read the audience questions and set their status (`questionStatus`). Cannot touch the timer. | `Authorization: Bearer <moderator key>` |
| **Read key** | Read the room and the current timer. Nothing else. | `Authorization: Bearer <read key>` |

Give each person the smallest key that does their job: the operator for whoever calls the show, the moderator for whoever filters the audience questions, the read key for a dashboard. None of them can do what the control key does. A key only opens its own screen:

| `?view=` | Control key | Operator key | Moderator key | Read key |
| --- | --- | --- | --- | --- |
| `control` (panel, with the keys) | yes | no | no | no |
| `operator` (start, next, talk list) | yes | yes | no | no |
| `moderator` (event name and questions) | yes | no | yes | no |
| `output`, `agenda`, `ask` (the public screens) | yes | yes | yes | yes |
| `full` (the raw room state, what the API returns by default) | yes | yes | no | yes |

"New key" in the panel replaces one role's key: whoever had the old one loses access, the others keep working. `rotateRoleKey` does the same from the API.

```bash
BASE=http://localhost:3000
ROOM=your_room_id        # the id in /r/<id>/control
CTL=your_control_key
OP=your_operator_key
MOD=your_moderator_key
READ=your_read_key
```

## Read the room

`GET $BASE/api/v1/rooms/$ROOM`  with the read key, the operator key or the control key.

```bash
curl -s -H "Authorization: Bearer $READ" "$BASE/api/v1/rooms/$ROOM"
```

Answer `200`:

```json
{
  "room": { "id": "ab12cd34", "name": "Gala", "timers": [ { "id": "9f2c1a", "title": "Opening", "speaker": "", "duration": 300, "mode": "countdown", "linked": false, "heading": false } ],
            "run": { "timerId": "9f2c1a", "running": true, "startedAt": 1765300000000, "elapsedBase": 0 },
            "message": { "text": "", "color": "white", "flash": false, "visible": false },
            "startAt": null, "style": {}, "version": 7 },
  "now": 1765300012345,
  "current": { "timerId": "9f2c1a", "title": "Opening", "speaker": "", "running": true, "phase": "normal", "remainingMs": 287655 }
}
```

With the **control key or the operator key** the room also carries `screens`: how many screens are open right now, counted from the live connections, as `{"control":1,"operator":0,"stage":1,"agenda":0,"questions":0,"moderator":0}`. It answers "is the stage screen actually open?" before a show starts. It counts connections, not people, so a tab that lost the connection stops counting; a tab left open on another desk keeps counting. The number includes the connection asking, and the page subtracts its own screen from the list it draws, so a control panel with nothing else open reads `screens.control === 1` and still shows "no other screen is open". The audience screens never receive it.

`current` is the timer on the stage right now, computed by the server. `phase` is `normal`, `yellow`, `red`, `overtime`, `clock` or `idle`. `remainingMs` is negative when over time. `current` is `null` when nothing was started. `duration` is in seconds.

Without a token you get the public stage screen view of a room that has no passwords. A room with passwords answers `401` to that.

## Run the show

`POST $BASE/api/v1/rooms/$ROOM/actions`  with the control key. The body is one action. Answer `200` is `{"ok":true,"room":{...}}`.

```bash
# start (or resume) the current timer; with "id" it starts that talk
curl -s -X POST -H "Authorization: Bearer $CTL" -d '{"type":"start"}' "$BASE/api/v1/rooms/$ROOM/actions"
# pause
curl -s -X POST -H "Authorization: Bearer $CTL" -d '{"type":"pause"}' "$BASE/api/v1/rooms/$ROOM/actions"
# next talk
curl -s -X POST -H "Authorization: Bearer $CTL" -d '{"type":"next"}' "$BASE/api/v1/rooms/$ROOM/actions"
# message on the stage screen (color: white, green, yellow, red)
curl -s -X POST -H "Authorization: Bearer $CTL" -d '{"type":"message","text":"2 minutes left","color":"yellow","flash":false,"visible":true}' "$BASE/api/v1/rooms/$ROOM/actions"
```

| `type` | Other fields | What it does | Who |
| --- | --- | --- | --- |
| `start` | `id` (optional talk id) | Start or resume. | control, operator |
| `pause` | | Pause the running timer. | control, operator |
| `reset` | | Restart the current talk from the beginning, paused. | control, operator |
| `next`, `prev` | | Go to the next or previous talk (section headings are skipped) and run it. | control, operator |
| `adjust` | `seconds` (number, may be negative) | Add or remove time on the current talk. | control, operator |
| `fixDelay` | | Accept the delay: over/under goes back to zero and the planned times move by the same amount. | control, operator |
| `message` | `text`, `color`, `flash`, `visible` | Show a message on the stage screen. A visible message ends a blackout, so nothing sent to the room is swallowed. | control |
| `undo` | | Put the rundown back the way it was before the last edit that throws work away (delete a talk or a section, move, change a duration, change a section's start) or that adds one (add a talk or a section, import a rundown: one undo takes the whole batch out). The stack lives in the room, so it survives a page reload. | control |
| `setTz` | `tz` (IANA name like `America/Mexico_City`, empty for the device's own) | The place the event happens in. Its clock is what every screen shows: the stage, the operator screen, the agenda, the "next" line and the exported files. A room with a zone shows that zone's time even when the panel is opened somewhere else. | control |
| `restore` | `data` (the contents of a downloaded event file) | Put a downloaded event back: the rundown, the start time and date, the look, the chimes. A file that is not a Timedstage event, is from another version, or is missing something is refused before anything is touched. The restore itself can be undone. | control |
| `setRehearsal` | `on` (true or false) | Rehearsal: the rundown runs, the clock runs, but nothing counts against the plan and accepting a delay does nothing. Leaving it puts the clock back to zero and leaves the rundown exactly as it was. | control |
| `setPreShow` | `on` (true or false) | Countdown to the planned event start on the stage screen before anything is running. It disappears by itself when the start time passes. On by default. | control |
| `setChimes` | `chimes`: `[{at, on}]` (up to 6; `at` is seconds before the end, 0 to 3600) | Sounds the stage screen plays by itself at a threshold: 5 minutes left, 1 minute, time is up. Empty list turns them off. | control |
| `hideMessage` | | Hide the message. | control |
| `blackout` | `on` (true or false), `show` (`black` or `clock`) | Put the stage screen in blackout, or take it out. No fields toggles; `show` alone changes what the stage shows while leaving the blackout as it is. The timer keeps running, so the clock is right when the screen comes back. | control, operator |
| `addTimer` | `timer`: `{title, speaker, notes, duration (seconds), mode, linked}` | Add a talk at the end. | control |
| `updateTimer` | `id`, any of `title`, `speaker`, `notes` (up to 500 characters, for the crew), `duration`, `mode` (`countdown`, `countup`, `clock`), `wrapYellow`, `wrapRed`, `linked` | Edit a talk. | control |
| `deleteTimer` | `id` | Delete a talk or section. | control |
| `move` | `id`, `dir` (`-1` up, `1` down) | Move a talk. | control |
| `addHeading` | `title` | Add a section heading. | control |
| `importTimers` | `timers`: `[{title, speaker, notes, duration}]` | Add many talks. | control |
| `rename` | `name` | Rename the event. | control |
| `setStart` | `time` (`"09:00"`, empty to clear), `date` (`"2026-12-22"`, empty to clear) | Planned start of the event, and the day it happens on. Without a date the plan uses today. | control |
| `setSectionStart` | `id` (a section), `time` (`"13:00"`, empty to clear), `date` (optional `"2026-12-22"`), `brk` (optional seconds, `0` to clear) | Give a section its own start: a lunch break, or the morning of day two. With `brk` it also lasts that long, and the next talk starts when it ends unless that talk pins its own time. A section pinned on top of the plan is reported in `plan().warns`. | control |
| `schedule` | `id`, `at` (ms since 1970, `null` clears) | Start a talk at a clock time. | control |
| `setStyle` | any of `theme` (`dark`, `light`, `green`), `font` (`sans`, `mono`, `serif`), `size` (10 to 40), `title` (true or false) | Look of the stage screen. | control |
| `questionStatus` | `id`, `status` (`pending`, `shown`, `dismissed`) | Moderate a question; `shown` puts it on stage. | control, moderator |
| `setViewPassword` | `view` (`output`, `agenda`, `ask`), `password` (4 to 100 characters, empty removes) | Password for a screen. | control |
| `resetViewers` | | Ask for the passwords again on every device. | control |
| `nameConn` | `did` (the device id the screen sends), `name` (up to 40 characters, empty clears) | Give a screen a name the panel shows, like "Stage left". The name follows the device, so it survives a reconnect. | control |
| `closeConn` | `id` (from `conns` in the control state) | Close one screen. It is told why before the connection ends, so it stops instead of reconnecting. | control |
| `rotateReadKey` | | Replace the read key. | control |
| `rotateRoleKey` | `role` (`operator`, `moderator`, `read`) | Replace one role's key. | control |

## Keys per role

```bash
# the operator runs the show
curl -s -X POST -H "Authorization: Bearer $OP" -d '{"type":"start"}' "$BASE/api/v1/rooms/$ROOM/actions"
curl -s -X POST -H "Authorization: Bearer $OP" -d '{"type":"next"}' "$BASE/api/v1/rooms/$ROOM/actions"
# the operator cannot change the agenda
curl -s -i -X POST -H "Authorization: Bearer $OP" -d '{"type":"deleteTimer","id":"9f2c1a"}' "$BASE/api/v1/rooms/$ROOM/actions"
# HTTP/1.1 403 ... {"error":"this key cannot do that (needs the control key)","code":"forbidden"}
# the moderator reads the questions and sends one to the stage
curl -s -H "Authorization: Bearer $MOD" "$BASE/api/rooms/$ROOM/questions"
curl -s -X POST -H "Authorization: Bearer $MOD" -d '{"type":"questionStatus","id":"q1","status":"shown"}' "$BASE/api/v1/rooms/$ROOM/actions"
# a new operator key; the old one stops working
curl -s -X POST -H "Authorization: Bearer $CTL" -d '{"type":"rotateRoleKey","role":"operator"}' "$BASE/api/v1/rooms/$ROOM/actions"
```

## Errors

Every error is JSON with an `error` text.

| Status | When | Example |
| --- | --- | --- |
| `400` | Unknown action, missing or wrong field | `{"error":"unknown action"}` |
| `401` | No token, a wrong token, or a read key used for an action | `{"error":"invalid token","code":"unauthorized"}` or `{"error":"this token is read-only","code":"unauthorized"}` |
| `403` | A role key sending an action its role cannot send, or opening a screen its role cannot open | `{"error":"this key cannot do that (needs the control key)","code":"forbidden"}` or `{"error":"this key cannot open that screen","code":"forbidden"}` |
| `403` | Questions list called with the read key or the operator key | `{"error":"bad key","code":"forbidden"}` |
| `404` | The room does not exist. The link may be right: rooms live in memory and are lost when the server restarts (the demo server restarts by itself after 15 minutes with no visitors), or the room was deleted. The body carries `code: "room_gone"` so a client can tell this apart from a missing key. | `{"error":"room not found","code":"room_gone"}` |

```bash
# a read key cannot start the timer
curl -s -i -X POST -H "Authorization: Bearer $READ" -d '{"type":"start"}' "$BASE/api/v1/rooms/$ROOM/actions"
# HTTP/1.1 401 ... {"error":"this token is read-only","code":"unauthorized"}
# the operator key cannot open the control panel
curl -s -i "$BASE/api/v1/rooms/$ROOM?view=control&key=$OP"
# HTTP/1.1 403 ... {"error":"this key cannot open that screen","code":"forbidden"}
```

## Audience questions

`POST $BASE/api/rooms/$ROOM/ask` needs no key (it is what the public question page uses). Body `{"text":"...","name":"optional"}`. One question per 5 seconds per IP: `429` `{"code":"rate"}`.

```bash
curl -s -X POST -d '{"text":"Will the slides be shared?","name":"Ana"}' "$BASE/api/rooms/$ROOM/ask"
```

`GET $BASE/api/rooms/$ROOM/questions` with the **control key** or the **moderator key** returns `{"name":"...","questions":[{"id","text","name","at","status"}]}`.

```bash
curl -s -H "Authorization: Bearer $CTL" "$BASE/api/rooms/$ROOM/questions"
```

## A rundown that lives in a Google Sheet

`POST $BASE/api/rooms/$ROOM/sheet` with the **control key** and `{"link":"https://docs.google.com/spreadsheets/d/..."}` returns `{"ok":true,"text":"..."}`: the sheet as CSV, ready for the importer the panel already has.

The server only ever fetches `docs.google.com`, and it follows a redirect only to Google's own hosts (`*.googleusercontent.com`, where the export lands). Anything else, including a redirect that leaves Google, is refused with `400 {"error":"bad sheet link"}`, so this endpoint cannot be pointed at the machine the server runs on. A sheet that is not shared as a link answers with an HTML login page, which is refused too.

```bash
curl -s -X POST -H "Authorization: Bearer $CTL" -d '{"link":"https://docs.google.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/edit"}' "$BASE/api/rooms/$ROOM/sheet"
```

## Live updates

`GET $BASE/api/rooms/$ROOM/events?key=<read key>` is a Server-Sent Events stream. Each message is `data: {"room":{...},"now":...}` and arrives on every change. Use the `now` field to correct your clock against the server's.

Open the stream with `&view=control` or `&view=operator` and the frames carry `screens`. A frame also goes out when a screen opens or closes, so the count on the control panel changes without waiting for the next action.

## Blackout

`{"type":"blackout"}` toggles the stage screen: it goes black and the timer, the title and any message are hidden. The run is untouched, so when the blackout ends the stage shows the time the talk really has left. `{"type":"blackout","show":"clock"}` (or `"black"`) chooses what the stage shows while it is dark, and `{"type":"blackout","on":false}` always takes it out.

```bash
curl -s -X POST -H "Authorization: Bearer $CTL" -d '{"type":"blackout","show":"clock"}' "$BASE/api/v1/rooms/$ROOM/actions"
```

The state of every screen carries `blackout: {"on":true,"show":"clock"}` so a screen that reconnects comes back dark instead of showing the timer to the room.

Every state also carries `blackoutNote`: `{"at":1765300000000,"by":"question","text":"Will the slides be shared?"}` when a blackout ended, or `null`. `by` is `button`, `message` or `question`, so a panel can say why the stage lit up when the person watching it did not do it. A new blackout clears the note.

A message wins over the blackout: `message` with `visible: true` and some text, and `questionStatus` with `shown` (the moderator sending an audience question to the stage), both end the blackout and show what was sent. Hiding a message or dismissing a question leaves the blackout as it is. The control panel asks before it sends a message while the stage is dark, so the operator sees the blackout ending; over the API the same rule applies without the question.

## Limits

Bodies up to 100 KB. Up to 200 talks per `importTimers`. Questions up to 280 characters.
