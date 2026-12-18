# TTT and the scribe: transcripts that know who speaks

How a table's talk becomes `transcript.segment` entries with the right speaker on them. Four
pieces:

* **The scribe** (openfantasymap/scribe): a small service that takes the table's audio,
  transcribes it (faster-whisper on its own CPU, or an OpenAI-compatible hosted API, chosen per
  party), works out who spoke, and writes the segments to the party log with an app token.
* **TTT** (`/srv/ofm/ttt/ttrpg_scribe`, Flutter, openfantasymap/ttt): the **central
  microphone**, a phone in the middle of the table (or the master's laptop), streaming to the
  scribe over WebRTC (WHIP) and showing the transcript as it comes back.
* **Listening devices**: each player's own device with their character sheet open (AOTM), and
  the master's: with "Listen for my voice" on, it sends the scribe **only a voice-activity
  envelope, never audio** (§4), so the scribe can tell whose voice each line was.
* **The Discord bridge**: for tables that play online, in part or in full, a bot in the party's
  voice channel that gives the scribe one stream per Discord user (§7).

```mermaid
flowchart LR
  subgraph Room["at the table"]
    T[TTT: central mic] -- "WHIP: audio" --> S
    P1[Ana's sheet: listen] -- "envelope only" --> S
    P2[Bo's sheet: listen] -- "envelope only" --> S
    M[master's laptop: listen] -- "envelope only" --> S
  end
  D[Discord bridge] -- "per-user PCM" --> S
  S[scribe: VAD, STT, who spoke] -- "transcript (data channel)" --> T
  S -- "transcript.segment (app token)" --> L[(party log: Lilienstern)]
  S -- "live view, corrections" --> V[master's view: AOTM, Foundry]
```

This replaces the earlier design, in which AOTM held the party log and served a context token;
the log now lives on a Lilienstern server (SPEC §9.1) and the scribe writes to it with an **app
token** (§2). Nothing changes for a table that uses neither: TTT still works as a plain
transcriber.

## 1. Starting a session

The master's app (AOTM's master view, Foundry's Table tab: phase 2) does three things:

1. **An app token** for the scribe, from the party's sequencer: `POST
   /tabula/parties/{pid}/apps {"app": "scribe", "scope": ["transcript:write", "context:read"],
   "ttl": 43200}` → `{token: "lilapp.<party>.<id>.<secret>", id, expires}` (Lilienstern's
   docs/TABULA.md, "App tokens"). The token appends `transcript.*` entries to this party only,
   in the app's own name, and reads the roster; the master revokes it with `DELETE
   .../apps/{id}`. The scribe never sees the master's own token.
2. **A scribe session**: `POST https://scribe.fantasymaps.org/sessions` with

   ```json
   { "party": { "sequencer": "https://lilienstern.fantasymaps.org", "id": "p-crows", "token": "lilapp.p-crows.a7k…" },
     "stt": "local", "lang": ["it", "en"], "log": true, "masterLabel": "GM" }
   ```

   | field | |
   |---|---|
   | `stt` | `local` (the scribe's own CPU: one table at a time) or `hosted` (the scribe's hosted API); `sttKey` lends the party's own key to the hosted API for this session (kept in memory only) |
   | `lang` | the table's languages: one (`["it"]`), several (detected among them only), or `"auto"` |
   | `log` | `false`: the transcript is shown (TTT, the live view) but **not logged** |
   | `number` | the session number (default: the last `session.start` in the log the token can read) |
   | `keepAudio` | `true` keeps the central audio on the scribe, only if its operator allows it (§8) |
   | `diarization` | `false` turns the voice fallback off (§5) |
   | `hours` | how long the session's links live (default 8, at most 24) |

   The scribe checks the token with the sequencer (`GET /tabula/parties/{pid}`: `you.role` must
   be `app`), takes the speakers from the roster (index 0 the master, then one per seat in seat
   order, labelled with the character's name), and answers `201` with:

   | | |
   |---|---|
   | `session` | the session id |
   | `whip`, `token` | the central microphone's endpoint and its token (§3) |
   | `qr`, `qrText`, `deepLink` | the QR code's payload, as an object and as text, and `ttt://join?c=<base64url of qrText>` |
   | `listen`, `links[]` | the listening WebSocket, and per seat (and the master) `{seat, label, index, ticket, url}` (§4) |
   | `control` | the master's token for the session: status, transcript, corrections, end |
   | `events` | the live view's WebSocket (§6) |
   | `sessionStart` | `{transcript: {whip, listen}}`, for the master's `session.start` |
3. **`session.start`** in the log, addressed to `table`, with `transcript: {whip, listen}` (no
   secrets: §4 says how devices get in). Players' sheets see it and offer "Listen for my voice".

The master ends the session with `DELETE /sessions/{id}` (bearer `control`); the scribe flushes
what it has not logged yet. Sessions also end when their time is up.

## 2. Who may write what

The scribe appends as the app: `from: {role: "app", app: "scribe"}`, no user, seat or holding.
The sequencer (SPEC §7.1) lets an app token with `transcript:write` commit `transcript.segment`
and `transcript.suggest` only, addressed to `master`, `table` or the table's seats, never `*`.
Segments go to **the master and the speaker's seat** (`["master", "seat:s2"]`; the master's own
lines and unknown voices to `["master"]`): other players get stubs (SPEC §8).

## 3. The QR code: TTT joins as the central microphone

```json
{
  "v": "scribe/1",
  "url": "https://scribe.fantasymaps.org/s/Xq3…/whip?t=c.Xq3….-.1797…",
  "whip": "https://scribe.fantasymaps.org/s/Xq3…/whip",
  "token": "c.Xq3….-.1797….Kf9…",
  "session": "Xq3…",
  "speakers": ["GM", "Isra Kell", "Pell Orrin"],
  "seats": [ {"index": 0, "label": "GM", "role": "master"},
             {"index": 1, "label": "Isra Kell", "role": "player", "seat": "s1", "character": "c1"},
             {"index": 2, "label": "Pell Orrin", "role": "player", "seat": "s2", "character": "c2"} ],
  "listen": "wss://scribe.fantasymaps.org/s/Xq3…/listen",
  "party": { "sequencer": "https://lilienstern.fantasymaps.org", "id": "p-crows", "name": "The Crows" },
  "lang": ["it", "en"],
  "expires": "2026-12-18T06:00:00.000Z"
}
```

* **Today's TTT** reads `url` and `speakers` and nothing else: it works unchanged. Because it
  cannot add a header, the central token rides in `url` as `?t=`.
* **A newer TTT** POSTs the SDP offer to `whip` with `Authorization: Bearer <token>` (WHIP), and
  takes its speaker bar from `seats` (seat, character, role).
* The scribe answers `201` with the SDP answer and `Location: /s/{session}/whip/{rid}`; `DELETE`
  on it (same token) hangs up.
* About 700 bytes for a table of four: a QR code of version 15–20 with medium error correction.

**The data channel** `transcripts` carries one message per segment, today's fields first:

```json
{ "id": "seg-Xq3…-12", "speaker": "Pell Orrin", "speakerIndex": 2, "text": "I want to bribe the lamplighter.",
  "timestamp": "2026-12-17T21:40:03.120Z",
  "seat": "s2", "character": "c2", "role": "player",
  "speakerConfidence": 0.86, "attribution": "device", "final": true, "rev": 0,
  "t0": "2026-12-17T21:40:03.120Z", "t1": "2026-12-17T21:40:06.480Z",
  "lang": "en", "confidence": 0.91, "source": "central", "overlap": false }
```

TTT may send on the channel:

| message | |
|---|---|
| `{type: "hello", caps: ["updates"]}` | it understands corrections: the scribe then also sends `{type: "segment.update", …}` (the same fields, `rev` + 1) when a segment's speaker changes. Without it (today's TTT), only first versions are sent, so old apps never show a line twice |
| `{type: "speaker", index, name}` | today's speaker bar: a **hint**, used only when nothing better knows (§5) |
| `{type: "correct", id, seat \| index}` | "that was Isra": a manual correction (§5) |

## 4. Listening devices: the envelope and the clock

A seat's device runs `reference/listen.js` (`ListenClient`; AOTM's sheet page in phase 2; the
scribe also serves a stand-alone page at the link's `url`). It needs the microphone, and sends:

**The envelope**: 10 frames a second, each `[vad, db, flux]`:

| | |
|---|---|
| `vad` | 0..1, how likely the frame is voice: level above the device's own adaptive noise floor (a sigmoid around 8 dB), times the share of energy in 100–4000 Hz, damped for hiss (high zero-crossing rate) |
| `db` | the frame's RMS level, dBFS, −100..0, one decimal |
| `flux` | 0..1, spectral flux: how much the spectrum moved since the last frame |

No samples, spectra or words: three numbers ten times a second (≈ 1.5 kB/s of JSON). The
microphone is opened without automatic gain or noise suppression, which would flatten the levels
the scribe compares.

**The socket**: `wss://…/s/{session}/listen`.

| device → scribe | |
|---|---|
| `{t: "hello", v: 1, ticket}` | with a listen link's ticket (one seat, signed by the scribe), or |
| `{t: "hello", v: 1, token, seat?}` | with the user's own sign-in token: the scribe asks the sequencer (`GET /tabula/parties/{pid}` with that token) and takes `you.role` master → `master`, else `you.seats` (`seat` picks one) |
| `{t: "ping", id, c0}` | clock sync: `c0` the device's time (ms) |
| `{t: "env", t0, hz: 10, f: [[vad, db, flux], …]}` | frames, `t0` the first one's start **in the scribe's clock**, at most 100 a message (`listen.js` sends twice a second) |
| `{t: "bye"}` | |

| scribe → device | |
|---|---|
| `{t: "welcome", seat, label, session, hz, server}` | |
| `{t: "pong", id, c0, s1, s2}` | `s1` received, `s2` sent, the scribe's ms |
| `{t: "status", receiving, frames, heard, central}` | every 2 s: frames arriving, lines given to this seat in the last minute, a central microphone streaming |
| `{t: "heard", segment, text, confidence, attribution}` | a line was given to this seat ("you are heard") |
| `{t: "error", code, why}` then close (4401, 4404) | |
| `{t: "end"}` | the session ended |

**The clock.** The device sends five pings at start and one every 10 s; for each pong (arriving
at `c3`), `offset = ((s1 − c0) + (s2 − c3)) / 2` and `delay = (c3 − c0) − (s2 − s1)`; it uses
the offset of the least-delayed of the last 16 exchanges (NTP's way), and stamps frames
`t0 = device time + offset`. Frames wait on the device until there is an offset; a gap in the
audio (a sleeping tab) restarts the frame clock at the next chunk. The scribe drops frames
stamped more than two minutes from its own time. The central microphone's audio is stamped by
its RTP clock from its first packet's arrival, less a typical 120 ms of network and jitter
buffer.

**Listen links** are `https://scribe…/l/{session}#t=<ticket>`: the ticket stays in the fragment
(never sent to a server or a referrer). Tickets are `l.<session>.<seat>.<exp>.<mac>`
(HMAC-SHA256, the scribe's secret): they name one seat of one session and expire with it.

## 5. Who spoke: attribution and its confidence

The scribe cuts each source's audio into segments (WebRTC's VAD over 20 ms frames, 450 ms of
silence ends one, 15 s at most), transcribes each, then decides its speaker, in this order:

1. **A Discord user's own stream** (§7): that user's seat. `attribution: "discord"`,
   confidence 1.
2. **The devices.** For the segment's window (±200 ms), each seat whose device covered at least
   half of it gets an **activity** per frame: `vad × max(0, db − floor)`, its decibels above its
   own noise floor (the 10th percentile of its last minute), so a hot microphone or a noisy
   corner wins nothing by itself. In each frame the most active seat **wins** if it is active
   enough (4 dB) and 3 dB ahead of the next; the segment goes to the seat that won most (weighted
   by the margins). A speaker is loudest at their own device: a loud player far away reaches the
   others' devices too, but less than their own, and a quiet player is still loudest at theirs.
   * **confidence** = share of the won frames × (1 − e^(−mean margin / 6 dB)) × how much of the
     window was active. Used when ≥ 0.5 (`attribution: "device"`).
   * **overlap**: inside the speaker's own span (their first to last won frame: the window's
     edges hold the neighbours' lines), a second seat won a fair share of the frames, or two
     devices were level and both strongly active in a fifth of them: `overlap: true`.
   * **a voice with no device**: each seat learns its own speaking level; a win 12 dB below it
     is likely someone without a device sitting nearby, and its confidence is cut to a third.
3. **The voice** (the fallback, for seats without a device): each segment's speaker embedding
   (WeSpeaker's ResNet34, ONNX on the CPU; or MFCC statistics) is compared with each known
   speaker's centroid, **seeded by the segments the devices attributed with confidence**, by
   Discord streams and by corrections. Close enough, it is that seat
   (`attribution: "diarization"`), unless the seat's own device was listening and heard
   nothing. Otherwise it opens or joins an anonymous voice (`voice-1`…, shown as "Voice 1"),
   which takes a seat's name as soon as one of its lines is corrected; and when exactly one
   seat of the table has had no listening device in the session, a voice none of the devices'
   seats has is taken to be that seat's (confidence 0.4) until someone corrects it.
4. A device win with lower confidence (≥ 0.2), then TTT's speaker bar (`"hint"`), then an
   anonymous voice; else nobody (`"none"`, not logged).

**Corrections** (`attribution: "manual"`, confidence 1): TTT's tap, the master's live view or
`POST /s/{id}/correct {segment, seat}`. The segment changes, its voice joins the seat's
centroid (weight 3), and the other lines of the same anonymous voice follow.

**In the log**, `speaker.attribution` and `speaker.confidence` say how the speaker was found;
`confidence` (body) is the recogniser's in the text; `overlap` and `source` (`central`,
`discord-user`, `discord-room`) are there too. A segment is logged a few seconds after it is
final (4 s), so a quick correction is logged instead of the first guess; a later correction is a
**new entry with the same `segment`** (its id `…-r1`, `-r2`…): **readers take the latest entry
per `segment`**.

## 6. The master's live view

`wss://…/s/{session}/events`, hello `{t: "hello", token: <control>}`: a welcome with the
speakers and the last 200 segments, then every segment and update as on the data channel; the
view corrects with `{t: "correct", segment, seat}`. `GET /sessions/{id}` (status: sources,
devices and whether they are live, counts, log errors) and `GET /sessions/{id}/transcript` take
the control token as bearer.

## 7. Discord: online and mixed tables

Discord gives a bot **one audio stream per user**: online players need no attribution at all.
The bridge (`discord-bridge/` in the scribe's repository: Node, discord.js 14 and
@discordjs/voice 0.19, which implements DAVE, the end-to-end encryption Discord requires of
voice, for receiving too) joins the voice channel, decodes each chosen user's Opus to 16 kHz mono
PCM and sends it to the scribe's ingest (`wss://…/s/{session}/ingest`, the bridge's own key): one
stream per user, `kind: discord-user` with the user's seat, or `discord-room`.

**Identity.** The mapping Discord user ↔ seat is kept **by the bridge**, per Discord server and
party, and never written to the log: Discord ids are personal data and the log is append-only
and hash-chained (nothing can be erased from it). The scribe sees seats, not Discord users.

* `/tabula setup token:<app token>` (the master, privately): links the Discord server to the
  party. The master makes a long-lived app token for it (`ttl` up to 30 days; renew it monthly).
* `/tabula link code:<code>` (a player, privately): the code comes from the player's sheet,
  which asks the scribe for it with the player's own token (`POST /links/discord {sequencer,
  party}` → their seat's code; with the app token, every seat's). Codes are signed by the scribe
  (`d.<sequencer host>~<party>.<seat>.<exp>.<mac>`, 30 days); the bridge checks them with the
  scribe (`POST /links/verify`) and that they are for its party.
* `/tabula assign user:<@> seat:<s2>` (the master): the same without a code.
* `/tabula room user:<@>` (the master): this Discord user is a **room microphone** (a laptop
  in a room where several people sit): its stream is a `discord-room` source, attributed as the
  central microphone is (devices, voice, corrections).
* `/tabula whoami`, `/tabula unlink`, `/tabula optout [on:false]` (anyone), `/tabula post
  mode:lines|off` (the master: also post each line in the channel, where everyone in it reads
  every line), `/tabula start` and `/tabula stop` (the master, from the voice channel).

**Consent and privacy** (Discord's developer policy):

* a message in the voice channel's chat (and where the command was typed) when transcription
  starts and when it stops, saying who is transcribed, where the text goes and how to opt out;
* **only users linked to a seat, and room microphones, are listened to at all**: the bridge does
  not subscribe to anyone else's audio, nor to anyone who opted out; opting out mid-session stops
  the stream at once;
* no audio is stored, by the bridge or the scribe; the text goes to the party log as for any
  table (to the master and the speaker's seat), and to the channel only if the master asked;
* the bot asks for the Guilds and Guild Voice States intents only (no message content), and the
  View Channel, Connect and Send Messages permissions (it never speaks).

**Mixed tables**: some players around a table, some on Discord. The room has its central
microphone (TTT, or a laptop in the voice channel marked as a room microphone) and its players'
listening devices; online players are their own streams. All sources feed **one session
timeline**, ordered by time; overlapping talk across sources is kept as it happened. A fully
online table is Discord only: no QR code, no devices.

## 8. Privacy

* **Player devices never send audio**: the envelope is three numbers ten times a second (§4).
  The page says so, and can be closed or stopped at any time.
* **The central audio is not stored.** The scribe keeps each segment in memory until it is
  transcribed, then drops it; with the hosted API, the segment goes to that provider (the party
  chose it, and the provider's terms apply). It is kept only if the scribe's operator allows it
  (`SCRIBE_ALLOW_KEEP_AUDIO=1`) **and** the table asked for it (`keepAudio: true`), as a WAV on
  the scribe's volume.
* **Discord audio** likewise: decoded, sent to the scribe, transcribed, dropped.
* **Text** goes to the party log addressed to the master and the speaker's seat, or nowhere
  (`log: false`). Voice embeddings live in the session's memory and end with it.
* Tokens: the app token stays with the scribe (in memory) and the bridge (its data file, mode
  600); listen tickets are in URL fragments; nothing secret is in `session.start`.

## 9. When things fail

| | what happens |
|---|---|
| a device drops off or never connects | its seat is not covered: others still are, and its player's lines go to the voice fallback; the device reconnects with backoff (1 s → 30 s) and keeps up to a minute of frames meanwhile |
| a device's clock is far off | frames wait for the first pong; frames more than 2 minutes from the scribe's time are dropped |
| a player without a device sits next to one with | that device wins with a low confidence (§5), and the voice decides |
| two people talk at once | the segment goes to the one who held it, `overlap: true` |
| nobody can be told | `attribution: "none"`: shown as "Unknown" in TTT, not logged; a correction logs it |
| the log refuses (4xx) or cannot be reached | refusals are dropped and counted (`logErrors`, `logLastError` in the status); otherwise retried with backoff, and flushed when the session ends |
| the STT provider fails | the segment is skipped and counted (`stt_errors`); hosted calls are retried on 5xx and 429 |
| the scribe is busy | `503` at `POST /sessions`: one table at a time on the local CPU; hosted sessions have their own limit |
| WebRTC cannot connect | TTT shows its error; the scribe's media ports (UDP) must be reachable (its DEPLOY.md) |
| the app token is revoked or expires | the next appends are refused (counted as log errors); the session goes on showing text |
| the scribe restarts | sessions end (they live in memory); links signed before still verify if `SCRIBE_SECRET` is set, but name sessions that no longer exist |

## 10. Changes in the apps (phase 2)

**TTT** (Flutter):

| File | Change |
|---|---|
| `lib/models/session_config.dart` | read `whip`, `token`, `seats`, `listen`, `party`, `lang` (and the deep link `ttt://join?c=`); keep `url` and `speakers` |
| `lib/models/speaker.dart` (new) | `{label, index, seat, character, role}` |
| `lib/services/signaling_client.dart` | POST to `whip` with `Authorization: Bearer <token>` when there is one; keep the `Location` and `DELETE` it on stop |
| `lib/services/transcription_service.dart` | send `{type: "hello", caps: ["updates"]}`; replace entries on `segment.update` (by `id`); `{type: "correct", id, seat}` on a long-press |
| `lib/models/transcript_entry.dart` | `seat`, `character`, `speakerConfidence`, `attribution`, `overlap`, `rev` |
| `lib/widgets/transcript_list.dart` | show uncertain speakers (confidence < 0.5, "Unknown", "Voice N") so the master can tap them right |
| `lib/screens/qr_scanner_screen.dart` | accept the deep link |

**AOTM** (master view, sheet): the master view makes the app token and the session (§1), shows
the QR code and appends `session.start`; it lists `links[]` for players without the sheet open
and opens `events` for a live transcript with corrections. The sheet page, on a live
`session.start` with `transcript.listen`, shows "Listen for my voice" and runs `ListenClient`
with the player's own token (`{token, seat}`), shows the state and the "heard" lines, and offers
the Discord link code (`POST /links/discord`). The master's own device does the same as
`master`. Lilienstern needs no new origin: the scribe calls it server to server.

**Foundry** (Tabula for Foundry VTT, the Table tab): the same as AOTM's master view (app token,
session, QR, links, live view); the module's players' clients may run `ListenClient` with their
Tabula token like a sheet.

**The Discord bot**: a Discord application (DEPLOY.md in the scribe's repository), and the
master's `/tabula setup` with an app token made with a long `ttl`.
