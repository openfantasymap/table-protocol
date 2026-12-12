# TTT: transcripts that know the table

Design notes for TTT (`/srv/ofm/ttt/ttrpg_scribe`, Flutter, openfantasymap/ttt). Today TTT scans a
QR code holding a WHIP URL (or `{url, speakers}`), streams the microphone over WebRTC to a GM
backend that transcribes, and shows the segments the backend sends back over the data channel;
the user taps the speaker bar to say who speaks. With Tabula the speakers become the table's seats
and characters, and the segments reach the party log.

## 1. The QR code and the link

The master's app (AOTM's party page, or the master's client) makes a context token
(`POST /api/parties/{pid}/tokens {role: "app", scope: ["context:read", "transcript:write"], ttl}`)
and shows a QR code with the JSON TTT already understands, plus `context`:

```json
{
  "url": "https://gm.example/whip/7f3a",
  "context": "https://aotm.example/api/table/context?token=Q2x…",
  "speakers": ["GM", "Isra Kell", "Pell Orrin"]
}
```

* `url` is still the WHIP endpoint; `speakers` stays as a fallback for backends and apps that do
  not know Tabula.
* The same link works as a deep link: `ttt://join?c=<base64url of the JSON>` (and an https
  universal link on the GM site), for sharing in a chat.
* The token is short-lived (a session, 6–12 hours) and revocable by the master.

## 2. Speakers from the context

On join, TTT fetches `context` (`GET`, the token in the query or as a bearer) and builds its
speakers:

| index | label | seat | character | role |
|---|---|---|---|---|
| 0 | "GM" (or the master's name) | — | — | master |
| 1… | the character's name (`seats[i].character.name`, else the projection's name, else the user) | `seats[i].seat` | `seats[i].character.id` | player |

Colours stay per index. If the context has a live room (`session.room`), TTT MAY join it
(Lilienstern realtime rooms speak plain WebSocket JSON) to see who is present and to claim
`transcriber`; it is not required.

## 3. Segments into the log

Each segment becomes a `transcript.segment` entry (SPEC §6):

```json
{ "session": 1, "segment": "seg-0042", "speaker": { "label": "Pell Orrin", "index": 2, "seat": "s2", "character": "c2", "role": "player" },
  "text": "I want to lie low for a bit and bribe the watch.", "t0": "2026-12-12T20:41:00Z", "t1": "2026-12-12T20:41:06Z", "lang": "en", "confidence": 0.91 }
```

**Who writes it.** The transcription backend behind the WHIP URL already produces the segments;
it is the RECOMMENDED writer:

1. TTT sends the token as `Authorization: Bearer` on the WHIP `POST` (the SDP offer);
2. the backend appends each segment to `POST /api/table/log?token=…` (in batches of a few
   seconds), addressed `to: ["master", "seat:<speaker's seat>"]`;
3. it keeps sending each segment to TTT over the data channel as now.

When the backend does not know Tabula, TTT itself MAY append the segments it receives.

**Speaker hints.** TTT's `{type: "speaker", index, name}` data-channel message gains `seat` and
`character`, so the backend labels segments without the context.

## 4. Suggestions

A suggester (in the backend: keyword rules like the reference `suggestDowntime`, or a language
model with the context and the model's activity catalogue) MAY turn segments into
`transcript.suggest` entries: a drafted `downtime.declare` for a seat, or a drafted
`resource.transfer`, `event.raise` or `time.advance` for the master. Suggestions never act by
themselves: the seat or the master confirms by sending the drafted message with the suggestion in
`causes` (a player's declaration is still a proposal the master accepts). Players confirm in their
own app (the character sheet, the VTT); TTT MAY show a small "suggested" chip on the segment.

## 5. Changes in the app

| File | Change |
|---|---|
| `lib/models/session_config.dart` | parse `context` (and the deep link); keep `url`, `speakers` |
| `lib/services/table_context_service.dart` (new) | fetch the context with the token; map seats to speakers; refresh on demand |
| `lib/models/speaker.dart` (new) | `{label, index, seat, character, role}` instead of a bare string |
| `lib/widgets/speaker_bar.dart` | show characters' names; mark the master |
| `lib/services/signaling_client.dart` | `Authorization: Bearer <token>` on the WHIP POST when there is one |
| `lib/services/transcription_service.dart` | speaker hints with seat and character; optionally append segments itself |
| `lib/models/transcript_entry.dart` | `seat`, `character` (from the data channel) |
| `lib/screens/qr_scanner_screen.dart` | accept the deep link as well as the QR |
| `pubspec.yaml` | nothing new (`http` is there; `web_socket_channel` only if TTT joins the room) |

Everything stays backward compatible: a QR without `context` works as today.

## 6. Privacy

Segments are addressed to the master and the speaker's seat; other players get stubs. A table can
choose not to log segments at all (the backend keeps them local) and still use suggestions. Audio
never reaches AOTM.
