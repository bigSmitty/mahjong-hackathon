# Bot Protocol, version 1

How a bot talks to the referee. Any language works: if it can read a line from stdin and print a line to
stdout, it can play.

For every message and field explained with annotated real examples, see
[JSON-REFERENCE.md](JSON-REFERENCE.md).

## The basics

- **The referee starts your program once per match** and keeps it running across all games. When the match
  ends, the referee closes your stdin. Your read loop hits end-of-file, and you exit.
- **Transport:** your stdin and stdout. **Framing:** one JSON object per line (no pretty-printing; JSON
  escapes newlines inside strings, so a compact object is always one line). The referee sends UTF-8 lines
  ending in `\n`. Your replies may end in `\n` or `\r\n` (Windows text mode), and both are fine.
- **Every line you receive gets exactly one line back**, carrying the same `"id"`. Nothing else goes on
  stdout.
- **stdout is the wire; stderr is your log.** The referee saves stderr to `logs/<run>/<name>.stderr.log`.
  Stray non-JSON lines on stdout are ignored but reported.
- **Flush after every reply.** When stdout is a pipe, C, C++ and Python buffer output and your reply can sit
  unsent: use `std::endl`/`std::flush` in C++, `print(..., flush=True)` or `python -u` in Python,
  `fflush(stdout)` in C.
- **Time limit:** `timeLimitMs` per message (default 5000; the hello gets 4x). A late reply is thrown away.
- **The referee checks every move.** Illegal moves get a `retry`; see [Faults](#faults).

## Seats and tiles

Seats are `0` to `3`. Play goes to the right: seat `s + 1` (mod 4) is on your right. In this referee **seat 0
is always East, the dealer**, who starts with 14 tiles. Bots rotate seats between games, so check `you.seat`
in every message.

Tiles are short strings:

| Tiles | Codes |
|---|---|
| Bams, Craks, Dots | `1B`-`9B`, `1C`-`9C`, `1D`-`9D` |
| Winds | `N` `E` `W` `S` |
| Dragons: Red (goes with Craks), Green (Bams), Soap/White (Dots; also the 0 in year hands) | `RD` `GD` `WD` |
| Flower, Joker | `F`, `J` |

Identical tiles are interchangeable, so you always name the kind of tile and the referee picks which
physical one moves. Hands are sent sorted: Bams, Craks, Dots, winds, dragons, flowers, jokers.

## Messages from the referee

| `type` | When | You reply |
|---|---|---|
| `hello` | Once, when your program starts | `{"id":…, "name":"…"}` |
| `decide` | Whenever your seat has to act | `{"id":…, "action":…, …}` |
| `retry` | Your last move was illegal | A corrected move for that same `decide` |
| `gameOver` | End of each game | `{"id":…}` |
| *(stdin closes)* | End of the match | Nothing; exit |

### `hello`

```json
{"type":"hello","id":0,"protocol":1,"name":"Py","timeLimitMs":5000,
 "rules":{"safety":false,"exposureLock":"discardOrExchange","jokerExchangeWin":"selfPick",
          "threeDeadDeal":"passRight","lastDiscard":"normal","autoDeclareDead":true},
 "card":{"id":"practice","name":"Practice Card (invented hands)",
         "targets":[{"hand":"P-EVEN-1","section":"2468","value":25,"concealed":false,"jokerlessBonus":true,
                     "groups":[{"tile":"F","n":2,"jokers":false},{"tile":"2B","n":2,"jokers":false},
                               {"tile":"4B","n":3,"jokers":true},{"tile":"6B","n":3,"jokers":true},
                               {"tile":"8B","n":4,"jokers":true}]}, …]}}
```

`card.targets` is every concrete hand on the card, already expanded. One card line like "any one suit"
becomes one target per suit, so there are several targets per `hand` id. Each target is 14 tiles of
`groups`:

- `n` is the group size (1 single, 2 pair, 3 pung, 4 kong, 5 quint, 6 sextet).
- `jokers` says whether jokers may fill it. That's groups of 3 or more, never singles or pairs, and never
  Singles and Pairs hands.
- `concealed: true` means the hand can't have exposures. It may still take a discard for Mah Jongg.
- `value` is points; `jokerlessBonus` means the value doubles with no jokers.

The `name` you reply with is only shown in logs. The referee uses the name from its command line.

### `decide`

Every `decide` carries your full view of the table, so a bot with no memory works. Bots with memory also
get `events`: what happened since your previous message.

```json
{"type":"decide","id":6,"game":1,"phase":"turn","source":"deal",
 "you":{"seat":0,"wind":"East","exposures":[],
        "hand":["1B","9B","2C","3C","3C","4C","5C","N","S","RD","RD","RD","F","J"]},
 "table":{"dealer":0,"wall":99,"floor":[],
          "players":[{"seat":0,"name":"Py","wind":"East","hidden":14,"dead":false,"exposures":[]},
                     {"seat":1,"name":"Cpp","wind":"South","hidden":13,"dead":false,"exposures":[]},
                     {"seat":2,"name":"Steady-A","wind":"West","hidden":13,"dead":false,"exposures":[]},
                     {"seat":3,"name":"Steady-B","wind":"North","hidden":13,"dead":false,"exposures":[]}]},
 "events":[{"type":"courtesyAgreed","seats":[0,2],"count":0},{"type":"courtesyAgreed","seats":[1,3],"count":0},
           {"type":"playStarts","dealer":0}],
 "legal":{"discard":["1B","9B","2C","3C","4C","5C","N","S","RD","F","J"],"mahjong":false,
          "jokerExchange":[],"amend":[]}}
```

Fields in every `decide`:

| Field | Meaning |
|---|---|
| `game` | Game number in the match. When it changes, a new game has started: reset per-game memory. |
| `phase` | What you're deciding (table below). |
| `you` | Your seat, wind, hidden `hand` and `exposures`. |
| `table.players` | All four seats (including you): `name`, `wind`, `hidden` tile count, `dead`, `exposures`. |
| `table.floor` | Discards still on the table, oldest first: `{"seat","tile"}`. Claimed discards are removed. |
| `table.wall` | Tiles left to draw. |
| `events` | What happened since your last message (list below). |
| `legal` | What you may do now (per phase, below). |

An exposure looks like `{"tiles":["5D","5D","J"],"kind":"5D","locked":true,"from":3}`. `kind` is what the
group is made of (its jokers stand for that tile), and `from` is the seat whose discard was claimed.

### Phases, legal moves and replies

| `phase` | Extra fields | `legal` | Reply |
|---|---|---|---|
| `charleston` | `pass` 0-5, `passName`, `direction` (`right`/`across`/`left`) | `count` (always 3), `blindMax` (3 on the first left and last right, else 0), `mahjong` | `{"action":"charleston","tiles":[…],"blind":b}`: pass `3 - b` tiles from your hand plus `b` of the tiles coming to you, unseen. No jokers. East may instead reply `{"action":"mahjong"}` on pass 0 if dealt a complete hand. |
| `vote` | | `continue: [true,false]` | `{"action":"vote","continue":true}`. Any single `false` skips the second Charleston. |
| `courtesyOffer` | | `max` (3) | `{"action":"courtesyOffer","count":n}`, 0-3 tiles to trade with the player across. The lower of your two offers is used. |
| `courtesy` | | `count` (agreed number) | `{"action":"courtesy","tiles":[…]}`, exactly `count` tiles, no jokers. |
| `turn` | `source`: `deal` (East's first turn, 14 tiles, no draw), `draw`, or `claim` (you just exposed a discard) | `discard` (tile codes), `mahjong`, `jokerExchange` (list of `{"tile","owner","exposure"}`), `amend` (indexes of your exposures you may still change) | `{"action":"discard","tile":"3C"}`, `{"action":"mahjong"}`, `{"action":"jokerExchange","tile":"5D","owner":2,"exposure":0}`, or `{"action":"amend","exposure":0,"tiles":["6B","6B","6B","J"]}`. After a joker exchange or amend it's still your turn, and you get another `decide`. |
| `call` | `tile` (the discard), `from` (who threw it) | `mahjong`, `expose` (list of possible whole exposures) | `{"action":"pass"}`, `{"action":"mahjong"}`, or `{"action":"call","tiles":["6B","6B","J"]}`: the whole exposure, including the discarded tile. |

Notes:
- Jokers can be discarded. A discarded joker can't be claimed, so no call window opens.
- `amend` is for after a claim, before you discard: turn the new pung into a kong, swap jokers in or out,
  and so on. `tiles` is the whole new exposure and must still include the tile you claimed.
- Several seats answer `charleston`, `vote`, `courtesy…` and `call` at the same moment. Everyone decides from
  the same position, and nobody sees anyone else's answer first. In a call, Mah Jongg beats an exposure;
  otherwise the seat next in turn after the discarder wins it.
- Dead hands are declared by the referee automatically (`autoDeclareDead`). A dead seat stops drawing,
  discarding and calling, but still pays.
- With `safety: false` (the default, as at a real table) an exposure that fits no hand on the card is
  allowed, and your hand goes dead. With `--safety on` such exposures are refused and left out of `legal`.

### Events

Every event has a `type`. Tiles are codes.

| `type` | Fields |
|---|---|
| `deal` | `dealer` |
| `charlestonPassed` | `pass`, `blind` (each seat's blind count), `iou` |
| `tilesReceived` | `seat` (you), `tiles`, `pass` (number or `"courtesy"`). Only your own. |
| `secondCharleston` | `played`, `stoppedBy` (seats) |
| `courtesyAgreed` | `seats` (a pair across), `count` |
| `playStarts` | `dealer` |
| `draw` | `seat`, `wallLeft`, and `tile` only when it's your draw |
| `discard` | `seat`, `tile` |
| `claim` | `seat`, `tile`, `from`, `purpose` (`exposure` or `mahjong`) |
| `expose` | `seat`, `exposure` (index), `kind`, `size`, `jokers` |
| `amendExposure` | `seat`, `exposure`, `size`, `jokers` |
| `jokerExchange` | `seat`, `owner`, `exposure`, `kind` |
| `dead` | `seat`, `code`, `message` |
| `gameEnd` | `result` (as in `gameOver`) |

### `gameOver`

```json
{"type":"gameOver","id":59,"game":1,"seat":0,"names":["Py","Cpp","Steady-A","Steady-B"],
 "result":{"type":"mahjong","winner":3,"how":"selfDraw","selfPick":true,"from":null,"hand":"P-LIKE-1",
           "description":"kong of Flowers; pung of 8 Bams; pung of 8 Dots; kong of 8 Craks",
           "value":25,"jokerless":false,"payments":[-50,-50,-50,150]},
 "events":[…]}
```

`result.type` is `mahjong`, `wall` (wall game, nobody wins) or `threeDead`. `payments` is points won or paid
by each seat. On a discard win the discarder pays double and the others pay single. On a self-pick everyone
pays double. If the hand's target has `jokerlessBonus` and no jokers were used, everything doubles again.
`how` is `discard`, `selfDraw`, `eastFirst`, `heavenly` or `jokerExchange`.

### `retry`

```json
{"type":"retry","id":6,"code":"illegal","reason":"You don't have enough 7D for that."}
```

Same `id` as the `decide` it's about. Reply with a corrected move for that `decide`, so keep the last one
around. `reason` is plain English, and `code` is a short machine-readable name.

## Faults

| Problem | What happens |
|---|---|
| Illegal move or bad reply | `retry` with the reason (1 retry by default, `--retries N`), then the referee's built-in player moves for you. |
| Timeout | The built-in player moves for you. Your late reply is thrown away. |
| Crash | The built-in player finishes that game, and your program restarts next game (with a fresh `hello`), up to 3 times per match. |
| Non-JSON line on stdout | Ignored, counted, and reported at the end. |

Moves the built-in player makes for you count toward your results. The results table shows them as
**Takeovers**.

## Testing tips

- **Play alone:** `--bot "Me=./mybot"` fills the other three seats with the built-in player.
- **Watch the pipes:** `--step` opens the viewer paused before every decision. Press "Next bot move" to
  jump to your bot's next answer, and open "Pipes" to see the exact JSON it received and sent, plus its
  stderr.
- **Same seed, same games:** `--seed` fixes every wall, so a game you watched go wrong can be replayed
  live after you fix the bot.
- **Transcripts:** `--transcripts` saves exactly what your bot read to `logs/<run>/<name>.in.jsonl`.
  `./mybot < that-file` replays it without the referee. That's open-loop: each `decide` still shows the
  position from the original game, whatever you answer. It's good for debugging single decisions and
  comparing two versions of a bot, but it isn't a new game.
