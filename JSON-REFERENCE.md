# JSON reference

Every message that passes between the referee and your bot, field by field, plus the files the referee
writes when a match ends.

You won't find this in the rules engine's docs. The engine is a TypeScript library with its own internal
objects. This JSON format is ours: the referee translates the engine's state into these messages, and your
replies back into engine moves.

All examples below are real messages captured from games and pretty-printed. **On the wire, each message
is a single line with no comments.** The `//` comments are added here for explanation.

**Contents:** [The conversation](#the-conversation) · [Tile codes](#tile-codes) · [hello](#1-hello) ·
[decide](#2-decide) · [Phases and replies](#3-phases-and-your-replies) · [retry](#4-retry) ·
[gameOver](#5-gameover) · [Events](#6-events) · [Reply cheat sheet](#7-reply-cheat-sheet) ·
[Files the referee writes](#8-files-the-referee-writes)

---

## The conversation

```
referee → bot   hello         once, when your program starts       bot → {"id":0,"name":"Sir's bot"}
referee → bot   decide        every time your seat must act        bot → {"id":57,"action":"discard","tile":"3C"}
referee → bot   retry         only after an illegal reply          bot → a corrected reply, same id
referee → bot   gameOver      end of each game                     bot → {"id":303}
                ...next game: decide messages with "game": 2...
referee closes your stdin     end of the match                     bot exits
```

Three rules cover every reply:

1. **One line in, one line out.** Every message gets exactly one reply line.
2. **Copy the `id`.** Each reply carries the `"id"` of the message it answers. Your bot never makes up an
   id: it copies the number from the message it just read (`reply["id"] = msg["id"]`). Ids count up from 0
   across the match; a `retry` reuses the id of the `decide` it's about.
3. **Field order doesn't matter, and the referee ignores fields it doesn't need.** `{"action":"pass","id":38}`
   is fine.

Every message has a `"type"`: `hello`, `decide`, `retry` or `gameOver`. Look at it first.

## Tile codes

Every tile, everywhere, is one of these strings:

| Code | Tile | Code | Tile |
|---|---|---|---|
| `1B` … `9B` | Bams 1–9 | `N` `E` `W` `S` | North, East, West, South winds |
| `1C` … `9C` | Craks 1–9 | `RD` | Red dragon (goes with Craks) |
| `1D` … `9D` | Dots 1–9 | `GD` | Green dragon (goes with Bams) |
| `F` | Flower | `WD` | White dragon, "Soap" (goes with Dots; also the 0 in year hands) |
| `J` | Joker | | |

A list of tiles is just an array of codes, like `["5D","5D","J"]`. Hands come sorted in this order: Bams,
Craks, Dots, winds, dragons, flowers, jokers. Duplicates appear as many times as you hold them.

**Seats** are numbers `0`–`3`. Seat `0` is always East (the dealer) in this referee, and play goes to the
right: seat `s + 1` (mod 4) sits on your right. Your seat changes from game to game, because bots rotate.

---

## 1. `hello`

Sent once, before the first game. It carries the card your bot plays against.

```jsonc
{
  "type": "hello",
  "id": 0,
  "protocol": 1,            // format version; only 1 exists so far
  "name": "Sir",            // your name in this match (from the referee's --bot NAME=...)
  "timeLimitMs": 5000,      // time allowed per reply (hello gets 4x this)
  "rules": {                // rule options for the match: see the table below
    "safety": false, "exposureLock": "discardOrExchange", "jokerExchangeWin": "selfPick",
    "threeDeadDeal": "passRight", "lastDiscard": "normal", "autoDeclareDead": true
  },
  "card": {
    "id": "practice",
    "name": "Practice Card (invented hands)",
    "targets": [            // every concrete winning hand: 113 on the practice card, ~1000 on a real one
      {
        "hand": "P-CONC-1", // which line of the card this comes from
        "section": "2468",  // the card's section
        "value": 35,        // points
        "concealed": true,  // true = no exposures allowed (you may still take a discard for Mah Jongg)
        "jokerlessBonus": true, // true = points double if you win with no jokers
        "groups": [         // the 14 tiles, as groups
          { "tile": "F",  "n": 2, "jokers": false },  // a pair of Flowers
          { "tile": "2B", "n": 4, "jokers": true },   // a kong of 2 Bams; jokers may stand in
          { "tile": "4B", "n": 4, "jokers": true },
          { "tile": "6B", "n": 4, "jokers": true }
        ]
      }
      // ... one entry per concrete hand
    ]
  }
}
```

Your reply: `{"id":0,"name":"Sir's bot"}`. The name is only shown in logs.

### Reading the card

- **A card line becomes several targets.** "Any one suit" or "any 3 consecutive numbers" lines are expanded
  into every concrete version, each with its own suits and numbers already filled in. Several targets can
  share the same `hand` id. You never have to work out the color-coding of the printed card.
- **`n`** is the group size: 1 single, 2 pair, 3 pung, 4 kong, 5 quint, 6 sextet. The `n` values always add
  up to 14.
- **`jokers`** says whether jokers may fill that group. It's true for groups of 3 or more and never for
  singles or pairs.
- **The same tile can appear in more than one group.** The year hand "2026", for example, has two separate
  single 2 Craks:
  `{"tile":"2C","n":1},{"tile":"WD","n":1},{"tile":"2C","n":1},{"tile":"6C","n":1}`. To know how many of a
  tile a target needs, add up `n` for that tile across its groups.

A common way to measure how close you are to a target (this is what the Python starter does):

```
for each tile code in the target:
    plain = total n of its groups with jokers:false   (needs real tiles)
    flex  = total n of its groups with jokers:true    (real tiles or jokers)
    have  = how many of that tile you hold
    missing_plain += max(0, plain - have)
    missing_flex  += max(0, flex - max(0, have - plain))
tiles away = missing_plain + max(0, missing_flex - jokers you hold)
```

### Rule options (`rules`)

| Field | Values | Meaning |
|---|---|---|
| `safety` | `false` (default) / `true` | `false`: you may make an exposure that fits no hand, and your hand goes dead, as at a real table. `true`: such exposures are refused and left out of `legal`. |
| `exposureLock` | `discardOrExchange` / `discard` | When an exposure can no longer be changed with `amend`: once its owner discards or makes a joker exchange (`discardOrExchange`), or only once they discard. |
| `jokerExchangeWin` | `selfPick` / `asTile` | A Mah Jongg completed by a joker exchange pays as a self-pick, or by how the last tile arrived. |
| `threeDeadDeal` | `passRight` / `sameDealer` | What happens to the deal after three dead hands. It doesn't affect you here, since every game is dealt fresh. |
| `lastDiscard` | `normal` / `mahjongOnly` | Whether the game's last discard can be called for an exposure, or only for Mah Jongg. |
| `autoDeclareDead` | `true` | The referee declares dead hands itself, so you never have to. |

---

## 2. `decide`

Sent whenever your seat has to act. Every `decide` includes your whole view of the table, so a bot with no
memory works fine. Here's a real one: seat 3's turn, where the bot could swap its 5 Dot for a joker in
Alex's exposure.

```jsonc
{
  "type": "decide",
  "id": 177,                  // copy this into your reply
  "game": 1,                  // game number in the match: when it changes, a new game has started
  "phase": "turn",            // what you're deciding: charleston, vote, courtesyOffer, courtesy, turn, call
  "source": "draw",           // (turn only) how this turn started: "deal", "draw" or "claim"

  "you": {
    "seat": 3,                // your seat this game
    "wind": "North",
    "hand": ["2D","3D","3D","3D","4D","5D","6D","6D","6D","7D","8D","9D","WD","J"],  // your hidden tiles
    "exposures": []           // your exposed groups (same shape as in table.players)
  },

  "table": {
    "dealer": 0,              // always 0 (East) in this referee
    "wall": 66,               // tiles left to draw
    "floor": [                // discards still lying on the table, oldest first
      { "seat": 0, "tile": "7D" },
      { "seat": 1, "tile": "E" },
      { "seat": 2, "tile": "S" }
      // ... (claimed discards are removed from the floor)
    ],
    "players": [              // all four seats, including you, indexed by seat
      { "seat": 0, "name": "Sir",  "wind": "East",  "hidden": 13, "dead": false, "exposures": [] },
      { "seat": 1, "name": "Alex", "wind": "South", "hidden": 10, "dead": false,
        "exposures": [
          { "tiles": ["5D","5D","J"],  // what's on the table
            "kind": "5D",               // what the group is made of; its jokers stand for this tile
            "locked": true,             // true once its owner can no longer change it
            "from": 0 }                 // seat whose discard was claimed to make it
        ] },
      { "seat": 2, "name": "Sam",   "wind": "West",  "hidden": 13, "dead": false, "exposures": [] },
      { "seat": 3, "name": "Codex", "wind": "North", "hidden": 14, "dead": false, "exposures": [] }
    ]
  },

  "events": [                 // what happened since your previous message: see section 6
    { "type": "draw", "seat": 3, "tile": "8D", "wallLeft": 66 }
  ],

  "legal": {                  // what you may do right now (its shape depends on the phase: section 3)
    "discard": ["2D","3D","4D","5D","6D","7D","8D","9D","WD","J"],   // each kind you hold, once
    "mahjong": false,
    "jokerExchange": [ { "tile": "5D", "owner": 1, "exposure": 0 } ], // give a 5D, take the joker from seat 1's exposure 0
    "amend": []
  }
}
```

### Fields you'll use most

| Field | What it tells you |
|---|---|
| `you.hand` | Your hidden tiles. 13 normally, 14 on your turn before you discard, fewer once you have exposures. |
| `you.exposures` | Your exposed groups. Hidden tiles plus exposed tiles make 14 on your turn. |
| `table.players[s].hidden` | How many hidden tiles seat `s` holds. You can't see what they are. |
| `table.players[s].exposures` | Everyone's exposed groups. Jokers in them can be swapped (see `jokerExchange`). |
| `table.players[s].dead` | `true` if that hand is dead: it no longer plays, but still pays. |
| `table.floor` | Every discard that's still out, oldest first. With exposures, it tells you which tiles are gone. |
| `table.wall` | Tiles left to draw. If it runs out and the last discard doesn't win anyone the game, it's a wall game. |
| `events` | The moves since your last message. Bots that keep memory (for example, what each player discarded) build it from these. |
| `legal` | Exactly what's allowed now. If a move isn't in `legal`, the referee will refuse it. |

---

## 3. Phases and your replies

The `phase` field tells you which decision this is. The extra fields, `legal`, and the replies differ per
phase.

### `charleston`

Passing 3 tiles: right, across, left, then (if everyone agrees) left, across, right.

```jsonc
{ "type": "decide", "id": 9, "game": 1,
  "phase": "charleston",
  "pass": 2,                   // 0-5: which pass
  "passName": "first left",    // first right, first across, first left, second left, second across, last right
  "direction": "left",         // where your tiles go: right, across or left
  "legal": {
    "count": 3,                // always 3 tiles in total
    "blindMax": 3,             // how many may be passed blind: 3 on "first left" and "last right", else 0
    "mahjong": false           // only ever true for East on pass 0, if dealt a complete hand
  },
  "you": { ... }, "table": { ... }, "events": [ ... ] }
```

Reply with exactly `3 - blind` tiles from your hand (never jokers), plus `blind`:

```json
{"id":9,"action":"charleston","tiles":["1C","6C","9B"],"blind":0}
{"id":9,"action":"charleston","tiles":["1C"],"blind":2}
```

The second reply passes your 1 Crak plus 2 of the tiles about to arrive from the right, unseen. `blind` can
be left out when it's 0. On pass 0, East with a complete hand may instead reply `{"id":…,"action":"mahjong"}`,
with that message's id.

### `vote`

After the first three passes: should there be a second Charleston?

```jsonc
{ "type": "decide", "id": 13, "game": 1, "phase": "vote", "legal": { "continue": [true, false] }, ... }
```

```json
{"id":13,"action":"vote","continue":true}
```

Any one `false` skips it. The `secondCharleston` event tells you the outcome.

### `courtesyOffer`

How many tiles (0–3) you'd trade with the player across the table. You each get the lower of your two
offers.

```jsonc
{ "type": "decide", "id": 29, "game": 1, "phase": "courtesyOffer", "legal": { "max": 3 }, ... }
```

```json
{"id":29,"action":"courtesyOffer","count":2}
```

### `courtesy`

Only sent if the agreed count is above 0. `legal.count` is how many tiles you must give.

```jsonc
{ "type": "decide", "id": 33, "game": 1, "phase": "courtesy", "legal": { "count": 3 },
  "events": [ { "type": "courtesyAgreed", "seats": [0,2], "count": 3 }, ... ], ... }
```

```json
{"id":33,"action":"courtesy","tiles":["3B","7D","GD"]}
```

No jokers.

### `turn`

Your turn. `source` says how it started:

| `source` | Meaning | Tiles you hold |
|---|---|---|
| `deal` | East's very first turn (no draw) | 14 |
| `draw` | You just drew from the wall (the tile is in the latest `draw` event) | 14 in total |
| `claim` | You just called a discard and exposed it | 14 in total; you must discard (or declare Mah Jongg) |

This example combines all four kinds of option in one message, to show them together. A real message
usually has only one or two.

```jsonc
{ "type": "decide", "id": 177, "game": 1,
  "phase": "turn",
  "source": "claim",
  "you": { "exposures": [ { "tiles": ["3C","3C","J"], "kind": "3C", "locked": false, "from": 1 } ], ... },
  "legal": {
    "discard": ["3B","5B","7B","5D","J"],  // each kind of tile you could discard (jokers can be discarded)
    "mahjong": true,                        // your 14 tiles make a hand on the card: declare it!
    "jokerExchange": [                      // jokers you can take right now
      { "tile": "5D", "owner": 1, "exposure": 0 }
    ],
    "amend": [0]                            // your own exposures you may still change (right after a claim)
  }, ... }
```

Replies (each would be one possible answer to this message, so each carries its `"id":177`):

```json
{"id":177,"action":"discard","tile":"3B"}
{"id":177,"action":"mahjong"}
{"id":177,"action":"jokerExchange","tile":"5D","owner":1,"exposure":0}
{"id":177,"action":"amend","exposure":0,"tiles":["3C","3C","3C","J"]}
```

- **`jokerExchange`:** you give your `tile` and take a joker from `exposure` (index) of seat `owner`. You
  can swap with your own exposures too. Afterwards it's still your turn, and you get a new `decide` with
  the joker in your hand.
- **`amend`:** right after a claim, you may rebuild that new exposure, e.g. turn a pung into a kong or swap
  your own jokers in or out. `tiles` is the whole new exposure, and it must still include the tile you
  claimed. Afterwards you get a new `decide`. Most bots never need this.

### `call`

Someone else just discarded. You get this on most discards, and usually the only sensible reply is `pass`.

```jsonc
{ "type": "decide", "id": 301, "game": 1,
  "phase": "call",
  "tile": "3B",        // the tile that was discarded
  "from": 1,           // the seat that discarded it
  "legal": {
    "mahjong": true,   // taking this tile completes a hand
    "expose": [        // every exposure you could make with it (the whole group, discard included)
      ["3B","J","J"],
      ["3B","J","J","J"]
    ]
  }, ... }
```

Replies (each would be one possible answer to this message, so each carries its `"id":301`):

```json
{"id":301,"action":"pass"}
{"id":301,"action":"call","tiles":["3B","J","J"]}
{"id":301,"action":"mahjong"}
```

- **`call`:** `tiles` is the whole exposure, including the discarded tile. Copy one of the options from
  `legal.expose`. If your call wins (see below), your next message is a `turn` with `"source":"claim"`,
  and you must discard.
- **Who gets it:** everyone decides at the same moment without seeing the others' answers. Mah Jongg beats
  an exposure. Between two of the same kind, the seat next in turn after the discarder wins. If you lose
  out, you'll just see someone else's `claim` event.
- **Discarded jokers** can't be called, so no `call` message is sent for them.

---

## 4. `retry`

Sent when your reply couldn't be used: an illegal move, an unknown tile code, or a missing field. It has
the **same id** as the `decide` it's about.

```json
{"type":"retry","id":37,"code":"illegal","reason":"Unknown tile code \"7Q\". Codes are 1B-9B, 1C-9C, 1D-9D, N, E, W, S, RD, GD, WD, F, J."}
```

Reply to the earlier `decide` again with a corrected move, so keep the last `decide` around. You get one
retry by default. After that, the referee's built-in player moves for you, and your log shows it.

| Field | Meaning |
|---|---|
| `reason` | Plain English: what was wrong. Log it to stderr. |
| `code` | A short name for the problem: `illegal` for format problems, or the engine's own code for rule problems (for example a joker in a Charleston pass). |

More example reasons: `In this phase "action" must be one of: "discard", "mahjong", "jokerExchange",
"amend". Got "call".` and `You don't have enough 7D for that.`

---

## 5. `gameOver`

Sent to every bot when a game ends. Reply with just the id: `{"id":303}`.

```jsonc
{
  "type": "gameOver",
  "id": 303,
  "game": 1,
  "seat": 0,                                    // the seat you had this game
  "names": ["Sir","Alex","Sam","Codex"],        // who sat where, by seat
  "result": {
    "type": "mahjong",                          // "mahjong", "wall" (nobody won) or "threeDead"
    "winner": 3,                                // seat
    "how": "discard",                           // see below
    "selfPick": false,
    "from": 1,                                  // seat whose discard won it (null on a self-pick)
    "hand": "P-369-1",                          // the card line
    "description": "pung of 3 Dots; pung of 6 Dots; kong of 9 Dots; kong of 3 Bams",
    "value": 25,
    "jokerless": false,
    "payments": [-25, -50, -25, 100]            // points won (+) or paid (-) by each seat
  },
  "events": [                                   // the game's last moves you hadn't seen yet
    { "type": "claim", "seat": 3, "tile": "3B", "from": 1, "purpose": "mahjong" },
    { "type": "gameEnd", "result": { ... } }
  ]
}
```

| `how` | Meaning |
|---|---|
| `discard` | Won on someone's discard. The discarder pays double the hand's value, the others pay single. |
| `selfDraw` | Won on a tile drawn from the wall. Everyone pays double. |
| `jokerExchange` | Completed by taking a joker. Pays as a self-pick under the default rules. |
| `eastFirst` / `heavenly` | Won on East's first turn / dealt a complete hand. |

A jokerless win on a target with `jokerlessBonus` doubles everything again. A wall game or three dead hands
look like this:

```json
{"type":"wall","payments":[0,0,0,0]}
```

---

## 6. Events

The `events` array in `decide` and `gameOver` lists what happened since your last message, oldest first.
You only see what your seat could see at a real table: other players' draws have no `tile`, and
`tilesReceived` events are only ever your own.

| `type` | Example | Meaning |
|---|---|---|
| `deal` | `{"type":"deal","dealer":0}` | A new game was dealt. |
| `charlestonPassed` | `{"type":"charlestonPassed","pass":2,"blind":[0,0,1,0],"iou":false}` | A Charleston pass finished. `blind[s]` is how many tiles seat `s` passed blind. `iou` is true in the rare case where everyone passed blind and the pass had to be settled as an IOU. |
| `tilesReceived` | `{"type":"tilesReceived","seat":0,"tiles":["1C","4C","7C"],"pass":0}` | Tiles that just arrived in your hand. `pass` is the Charleston pass number, or `"courtesy"`. |
| `secondCharleston` | `{"type":"secondCharleston","played":false,"stoppedBy":[1]}` | The vote's outcome, and who voted no. |
| `courtesyAgreed` | `{"type":"courtesyAgreed","seats":[0,2],"count":3}` | How many tiles a pair across the table will trade. |
| `playStarts` | `{"type":"playStarts","dealer":0}` | The Charleston is over; East discards first. |
| `draw` | `{"type":"draw","seat":1,"tile":"6C","wallLeft":98}` | A player drew from the wall. `tile` is only present when it's you. |
| `discard` | `{"type":"discard","seat":0,"tile":"7D"}` | A player discarded. |
| `claim` | `{"type":"claim","seat":2,"tile":"3C","from":1,"purpose":"exposure"}` | A discard was taken. `purpose` is `exposure` or `mahjong`. |
| `expose` | `{"type":"expose","seat":2,"exposure":0,"kind":"3C","size":3,"jokers":1}` | Someone put a group on the table: index, tile, size, and how many jokers are in it. |
| `amendExposure` | `{"type":"amendExposure","seat":2,"exposure":0,"size":4,"jokers":1}` | Someone changed an exposure right after claiming. |
| `jokerExchange` | `{"type":"jokerExchange","seat":3,"owner":1,"exposure":0,"kind":"5D"}` | Seat 3 swapped a 5 Dot for a joker in seat 1's exposure 0. |
| `dead` | `{"type":"dead","seat":2,"code":"exposuresFitNoHand","message":"…"}` | A hand was declared dead. `code` is `exposuresFitNoHand` or `noHandPossible`. |
| `gameEnd` | `{"type":"gameEnd","result":{…}}` | The game ended (same `result` as in `gameOver`). |

---

## 7. Reply cheat sheet

| Phase | Possible replies |
|---|---|
| (`hello`) | `{"id":0,"name":"My bot"}` |
| `charleston` | `{"id":N,"action":"charleston","tiles":["1C","6C","9B"],"blind":0}` · `{"id":N,"action":"mahjong"}` (East, pass 0) |
| `vote` | `{"id":N,"action":"vote","continue":true}` |
| `courtesyOffer` | `{"id":N,"action":"courtesyOffer","count":0}` |
| `courtesy` | `{"id":N,"action":"courtesy","tiles":["3B","7D"]}` |
| `turn` | `{"id":N,"action":"discard","tile":"3C"}` · `{"id":N,"action":"mahjong"}` · `{"id":N,"action":"jokerExchange","tile":"5D","owner":1,"exposure":0}` · `{"id":N,"action":"amend","exposure":0,"tiles":[…]}` |
| `call` | `{"id":N,"action":"pass"}` · `{"id":N,"action":"call","tiles":["7D","J","J"]}` · `{"id":N,"action":"mahjong"}` |
| (`retry`) | Your corrected reply to the last `decide`, same id |
| (`gameOver`) | `{"id":N}` |

The safest move in every phase, for when your bot is unsure or something broke:

| Phase | Always legal |
|---|---|
| `charleston` | the first 3 non-joker tiles of `you.hand`, `"blind":0` |
| `vote` | `"continue":false` |
| `courtesyOffer` | `"count":0` |
| `courtesy` | the first `legal.count` non-joker tiles of `you.hand` |
| `turn` | `discard` any code from `legal.discard` |
| `call` | `pass` |

---

## 8. Files the referee writes

Each match writes to `logs/<date>_<time>/` (or `--logs DIR`):

| File | Format | What's in it |
|---|---|---|
| `summary.txt` | text | The results table printed at the end. |
| `results.json` | JSON | The options the match ran with (`options`), the card id, and one entry per bot in `bots`: `name`, `command`, `games`, `wins`, `selfPicks`, `fedWins` (discards that won someone else's game), `points`, `decisions`, `totalMs`, `maxMs`, `illegal`, `timeouts`, `crashes`, `takeovers`. |
| `games.jsonl` | one JSON object per line | One line per game: `{"game":1,"seed":"hackathon-w0","seats":["Py","Steady-A","Steady-B","Steady-C"],"result":{…}}`. `result` is the same as in `gameOver`, and the same `seed` with the same bots replays the same game. |
| `faults.log` | text | One line per illegal move, timeout or crash, including the bot's exact reply. Only exists if something went wrong. |
| `<name>.stderr.log` | text | Everything your bot printed to stderr. |
| `<name>.in.jsonl` / `<name>.out.jsonl` | one message per line | With `--transcripts`: exactly what your bot read and wrote. `./mybot < logs/<run>/<name>.in.jsonl` replays it. |
| `replays/` | gzipped JSON | With `--watch` or `--replays`: every move of every game with all hands face up, for the viewer (`npm run viewer`). `index.json` lists the games; `game-0001.json.gz` holds one game's moves. |

Each move in a replay file (`frameList`) looks like this, if you want to analyze games yourself:

```jsonc
{
  "i": 41,                                         // move number in the game
  "phase": { "name": "call", "tile": "7D", "from": 0 },
  "actors": [1, 2, 3],                             // seats being asked to decide next
  "wall": 98,
  "seats": [                                       // every hand, face up, by seat
    { "hand": ["6B","7B","8B"], "exposures": [ { "tiles": ["3C","3C","J"], "locked": false } ], "dead": null }
    // ... 4 seats
  ],
  "floor": [[0, "7D"], [1, "E"]],                  // [seat, tile] pairs, oldest first
  "events": [ { "type": "discard", "seat": 0, "tile": "7D" } ]  // all events, nothing hidden
}
```
