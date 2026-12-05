#!/usr/bin/env python3
"""
Python starter bot for the Mahjong Hackathon.

The referee starts this program once per match and keeps it running. It sends one JSON object per line
on stdin; we answer every line with exactly one JSON object per line on stdout, echoing its "id".
stdout is the wire: debug prints go to stderr (use log()), which the referee saves to logs/<run>/.

Strategy here is deliberately naive, so replace it:
  - distance(): how many tiles a hand is from each card target (jokers fill groups of 3+ only)
  - Charleston / courtesy: pass the tiles that hurt our closest targets least
  - Turn: declare Mah Jongg if legal, take any joker exchange, else discard to keep the best options
  - Calls: only for Mah Jongg (never exposes), so exposures are ignored throughout

Run against the referee:  npx tsx referee/referee.ts --bot "Py=python3 -u bots/python/starter_bot.py"
                          (on Windows the referee turns python3 into whichever Python works, e.g. py -3)
Replay a transcript:      python3 bots/python/starter_bot.py < logs/<run>/Py.in.jsonl
                          (Windows PowerShell:  Get-Content logs\\<run>\\Py.in.jsonl | py -3 bots\\python\\starter_bot.py)
"""

import json
import sys
import traceback
from collections import Counter

NAME = "PyStarter"


def log(*args):
    print(*args, file=sys.stderr, flush=True)


class Bot:
    def __init__(self):
        self.targets = []  # (hand id, plain Counter, flex Counter) for every concrete hand on the card
        self.game = None

    # ---------------------------------------------------------------- messages

    def hello(self, msg):
        for t in msg["card"]["targets"]:
            plain, flex = Counter(), Counter()
            for g in t["groups"]:
                (flex if g["jokers"] else plain)[g["tile"]] += g["n"]
            self.targets.append((t["hand"], plain, flex))
        log(f"hello: {msg['card']['name']}, {len(self.targets)} targets, {msg['timeLimitMs']} ms per move")
        return {"name": NAME}

    def decide(self, msg):
        if msg["game"] != self.game:
            self.game = msg["game"]  # a new game started: reset any per-game memory here
        return getattr(self, "on_" + msg["phase"])(msg)

    def game_over(self, msg):
        r = msg["result"]
        if r["type"] == "mahjong":
            log(f"game {msg['game']}: {msg['names'][r['winner']]} won with {r['hand']} ({r['value']} pts)")
        else:
            log(f"game {msg['game']}: {r['type']}")

    # ---------------------------------------------------------------- phases

    def on_charleston(self, msg):
        if msg["legal"]["mahjong"]:
            return {"action": "mahjong"}
        return {"action": "charleston", "tiles": self.least_useful(msg["you"]["hand"], 3), "blind": 0}

    def on_vote(self, msg):
        return {"action": "vote", "continue": True}

    def on_courtesyOffer(self, msg):
        return {"action": "courtesyOffer", "count": 0}

    def on_courtesy(self, msg):
        return {"action": "courtesy", "tiles": self.least_useful(msg["you"]["hand"], msg["legal"]["count"])}

    def on_turn(self, msg):
        legal = msg["legal"]
        if legal["mahjong"]:
            return {"action": "mahjong"}
        if legal["jokerExchange"]:
            ex = legal["jokerExchange"][0]
            return {"action": "jokerExchange", "tile": ex["tile"], "owner": ex["owner"], "exposure": ex["exposure"]}
        hand = msg["you"]["hand"]
        best = max(legal["discard"], key=lambda t: self.potential(without(hand, [t])))
        return {"action": "discard", "tile": best}

    def on_call(self, msg):
        return {"action": "mahjong"} if msg["legal"]["mahjong"] else {"action": "pass"}

    # ---------------------------------------------------------------- fallback for retries and errors

    def safe_move(self, msg):
        phase, legal, hand = msg["phase"], msg["legal"], msg["you"]["hand"]
        plain = [t for t in hand if t != "J"]
        if phase == "charleston":
            return {"action": "charleston", "tiles": plain[:3], "blind": 0}
        if phase == "vote":
            return {"action": "vote", "continue": False}
        if phase == "courtesyOffer":
            return {"action": "courtesyOffer", "count": 0}
        if phase == "courtesy":
            return {"action": "courtesy", "tiles": plain[: legal["count"]]}
        if phase == "turn":
            return {"action": "discard", "tile": next((t for t in legal["discard"] if t != "J"), legal["discard"][0])}
        return {"action": "pass"}

    # ---------------------------------------------------------------- hand evaluation (naive)

    def potential(self, hand):
        """Higher is better: each target counts 1/4 per tile it still needs."""
        counts = Counter(t for t in hand if t != "J")
        jokers = hand.count("J")
        return sum(0.25 ** distance(counts, jokers, plain, flex) for _, plain, flex in self.targets)

    def least_useful(self, hand, n):
        """Pick n non-joker tiles whose removal costs the least potential, one at a time."""
        hand, out = list(hand), []
        for _ in range(n):
            choices = sorted({t for t in hand if t != "J"})
            t = max(choices, key=lambda c: self.potential(without(hand, [c])))
            out.append(t)
            hand = without(hand, [t])
        return out


def distance(counts, jokers, plain, flex):
    """Tiles still needed for one target. Singles and pairs need real tiles; groups of 3+ can use jokers."""
    need_plain = need_flex = 0
    for tile in plain.keys() | flex.keys():
        have = counts.get(tile, 0)
        need_plain += max(0, plain[tile] - have)
        need_flex += max(0, flex[tile] - max(0, have - plain[tile]))
    return need_plain + max(0, need_flex - jokers)


def without(hand, tiles):
    hand = list(hand)
    for t in tiles:
        hand.remove(t)
    return hand


def main():
    # Windows would otherwise use the console code page and write "\r\n"; the referee sends UTF-8 with "\n".
    sys.stdin.reconfigure(encoding="utf-8")
    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
    bot = Bot()
    last_decide = None
    for line in sys.stdin:  # blocks until the referee sends the next line; ends when the match is over
        if not line.strip():
            continue
        msg = json.loads(line)
        kind = msg["type"]
        reply = {}
        try:
            if kind == "hello":
                reply = bot.hello(msg)
            elif kind == "decide":
                last_decide = msg
                reply = bot.decide(msg)
            elif kind == "retry":
                log(f"retry ({msg['code']}): {msg['reason']}")
                reply = bot.safe_move(last_decide)
            elif kind == "gameOver":
                bot.game_over(msg)
        except Exception:
            log(traceback.format_exc())
            if kind in ("decide", "retry"):
                reply = bot.safe_move(last_decide)
        reply["id"] = msg["id"]
        print(json.dumps(reply, separators=(",", ":")), flush=True)  # flush, or the referee waits forever


if __name__ == "__main__":
    main()
