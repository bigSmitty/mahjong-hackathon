# Mahjong Hackathon

A referee for American Mahjong bot matches, plus starter bots in C++ and Python. Each bot is its own program
in any language, talking to the referee over stdin/stdout (one JSON object per line). The rules engine
handles everything: the Charleston, calls, jokers, joker exchanges, dead hands and scoring. You only write
the strategy.

## Setup

Works natively on Windows, macOS and Linux. You need git, Node.js 22+, Python 3 and a C++17 compiler.

**Windows:** in PowerShell (any you already have, skip):

```
winget install --id Git.Git -e
winget install --id OpenJS.NodeJS.LTS -e
winget install --id Python.Python.3.13 -e
winget install --id BrechtSanders.WinLibs.POSIX.UCRT -e
```

The last one is GCC for Windows. Visual Studio's compiler also works if you run setup from a
"Developer PowerShell for VS". **Close and reopen the terminal afterwards** so the new programs are on
your PATH.

**macOS:** `xcode-select --install`, plus Node 22+ (e.g. `brew install node`). **Linux:** git, g++, python3,
and Node 22+.

Then, in this folder, on any OS:

```
node setup.mjs    # fetches the engine, installs the referee's one dependency, builds the C++ bot
npm run demo      # 8 games: the two starter bots + two built-in players
```

`setup.mjs` tells you exactly what's missing if something isn't installed, and it's safe to rerun.

## Running a match

```
npx tsx referee/referee.ts --bot "Sir=./bots/cpp/starter_bot" --bot "Alex=python3 -u bots/python/starter_bot.py" --bot "Sam=node bots/sam/bot.js" --bot "Codex=./bots/codex/bot" --walls 25 --seed finals
```

- Each `--bot` is `NAME=COMMAND`. Paths are relative to this folder, and forward slashes work everywhere.
  No shell is involved: quotes group words, nothing else is special. If your bot needs setup steps, wrap
  them in a script.
- On Windows, `.exe` is added to paths for you (`./bots/cpp/starter_bot` finds `starter_bot.exe`), and
  `python3` or `python` becomes whichever Python 3 actually works (usually `py -3`). The same command
  lines work on every OS.
- Empty seats get the engine's built-in player (`builtin`, or `builtin:1` easy / `builtin:3` hard).
- If a bot can't start, the referee stops right away and says why.
- Each shuffled wall is played 4 times with the bots rotated one seat each time, so every bot plays every
  seat (including East) with the same tiles: `--walls 25` is 100 games. The same `--seed` and bots give the
  same games.
- Output: a line per game, then a table: wins, self-picks, how often you fed someone else's win, points,
  faults (illegal moves / timeouts / crashes), takeovers, and decision time.
- Logs go to `logs/<date-time>/`: `summary.txt`, `results.json`, `games.jsonl` (every game's seed, seats
  and result), `faults.log`, and each bot's stderr. Add `--transcripts` to save every message too.

Other options: `--time-limit MS` (default 5000), `--retries N` (default 1), `--safety on`, `--card FILE`,
`--fast`, `--quiet`. Run with `--help` for details.

## Watching the showdown

Add `--watch` to any match and the viewer opens in your browser: all four hands face up, the discards,
a play-by-play, and live standings.

```
npx tsx referee/referee.ts --bot "Sir=./bots/cpp/starter_bot" --bot "Alex=python3 -u bots/python/starter_bot.py" --walls 5 --watch
```

- With `--watch`, the referee waits 250 ms after every move so people can follow, and holds each result on
  screen for a few seconds. `--pace 600` slows it down; `--pace 0` runs at full speed. Bots' time limits are
  unaffected.
- **Follow live** keeps you on the game being played. Step back through earlier moves or click any finished
  game to replay it. Keys: Space play/pause, ← → step (Shift for 10), Home/End, `[` `]` previous/next game,
  `L` back to live, `H` hide or show the hands.
- Put the browser on the TV: the tiles grow with the screen.
- The viewer stays up after the match until you press Ctrl+C. Every game is saved, so you can browse a
  match later: `npm run viewer -- logs/<run>` (with no folder, it opens the newest one). To save games
  without watching, use `--replays`.
- Other people on your network can watch too, at `http://<your computer's address>:8080/`. Change the
  port with `--port`. Windows may ask whether Node.js can accept connections: allow it on private networks
  if others should watch, or decline to keep the viewer to your own machine.

## Writing your bot

1. Copy a starter: `bots/cpp/starter_bot.cpp` (random legal moves) or `bots/python/starter_bot.py` (a naive
   "keep tiles that fit the most card hands" bot). Both already handle the protocol, retries, errors and
   logging. Replace the strategy.
2. Any other language: read [PROTOCOL.md](PROTOCOL.md). The whole connection is a read-a-line,
   print-a-line loop.
3. Test alone against built-in players: `--bot "Me=./mybot"`. Hard mode: add `--bot "Hard=builtin:3"`.
4. Replay a saved transcript without the referee (see PROTOCOL.md): `./mybot < logs/<run>/Me.in.jsonl`.
   In PowerShell, `<` doesn't work; use `Get-Content logs\<run>\Me.in.jsonl | .\mybot.exe`, or run the
   same `<` command in cmd.exe.

## The card

The default is the engine's invented practice card (12 lines, 113 concrete hands), so everything works
out of the box. The real NMJL card is copyrighted and changes every April, so it isn't included. To play
with it:

1. Buy the 2026 card.
2. Type it into the engine's card notation: see `vendor/engine/docs/CARD-NOTATION.md`, and
   `vendor/engine/src/engine/cards/practice.ts` for a worked example. Save it as `cards/nmjl-2026.txt`
   (the `cards/` folder is git-ignored, so the card stays private).
3. Run with `--card cards/nmjl-2026.txt`. The referee prints the number of concrete hands at startup, a
   quick check that the card was typed in correctly.

Bots get the card in the `hello` message, so they work with any card without changes.

## What's where

```
referee/referee.ts     match loop, seat rotation, faults, results table
referee/protocol.ts    engine <-> JSON translation, legal moves
referee/botproc.ts     starting a bot program and talking to it over pipes
referee/command.ts     turning a --bot command into a program to launch (Windows/macOS/Linux)
referee/spectator.ts   recording every move, the viewer's web server and live updates
referee/viewer.ts      browse a finished match's games (npm run viewer)
viewer/index.html      the viewer page itself (no build step; fonts are served locally)
bots/cpp/              C++ starter (uses third_party/json.hpp, nlohmann/json, MIT)
bots/python/           Python starter (standard library only)
setup.mjs              one-time setup for every OS
scripts/demo.mjs       npm run demo
PROTOCOL.md            the message format: the one document every bot author needs
vendor/engine/         the rules engine (fetched by setup.mjs, not part of this repo)
```

## About the engine

The rules engine is [youngmabel/mahjong-app](https://github.com/youngmabel/mahjong-app), pinned to one
commit in `setup.mjs`. That repo has no license file, so this project fetches it rather than copying it
in. Please don't publish a copy of `vendor/`. If this project ever goes public, ask its author for a
license first.
