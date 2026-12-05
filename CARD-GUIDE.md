# Typing in the card

The bots play against whatever card the referee loads. To use the real NMJL card, you type it into a
text file once, one line per printed line, then check it with `npm run card`. Plan on one sitting.

The real card is copyrighted, so your typed copy stays private: everything in `cards/` except the
template and README is git-ignored. Share the file among the four of you, not publicly.

## The workflow

1. **Copy the template.** Copy `cards/TEMPLATE.txt` to `cards/nmjl-2026.txt` and open it in any text
   editor (Notepad, VS Code). Its header is already filled in.
2. **Type one section.** Each printed line becomes one line in the file (format below).
3. **Check it.** Run:
   ```
   npm run card -- cards/nmjl-2026.txt
   ```
   Every mistake is listed at once, with its line number in your file. Fix them and rerun.
4. **Compare.** When there are no mistakes, the report shows each line with an example hand in real
   tiles. Hold it next to the printed card and check each one. For lines with many versions
   (any-like-numbers, consecutive runs), list every version:
   ```
   npm run card -- cards/nmjl-2026.txt --line consecutive-run-2
   ```
5. **Repeat** section by section. At the end, check the line count per section (printed at the bottom of
   the report) against the card. Other apps count roughly 1,060–1,080 concrete hands for the 2026 card.
   Treat the total as a rough sanity check only, since apps count variations differently. The
   line-by-line comparison is the real check.
6. **Play with it:**
   ```
   npx tsx referee/referee.ts --card cards/nmjl-2026.txt --bot "Sir=./bots/cpp/starter_bot" ...
   ```
   The bots receive the card in their `hello` message, so they need no changes.

## The line format

```
section | value | X or C | pattern | or: other layout | opt: options | note: small print
```

| Part | What to type |
|---|---|
| section | The section heading as printed, like `2468` or `Consecutive Run`. Lines with the same section are numbered in order: the first `2468` line gets the id `2468-1`, the second `2468-2`, and so on. |
| value | The points printed on the line. |
| X or C | The letter printed in the right-hand column: `X` = exposures allowed, `C` = concealed. |
| pattern | The tiles, as described below. |
| `or:` | Only if the line has "-or-": the second layout. Repeat `or:` for more. |
| `opt:` | Options from the small print (below). Only when needed. |
| `note:` | Optional: the small print in your own words, shown in the report. |

The spaces around `|` don't matter; line things up however you like. Lines starting with `#` are comments,
which is handy for marking sections:

```
# ---- 2468 ----
```

## Typing the pattern

Type the tile groups exactly as the card spaces them, with a color letter for the ink each group is
printed in: `g` green, `r` red, `b` blue.

| On the card | Type | Notes |
|---|---|---|
| A group of numbers, e.g. four 2s printed in green | `2222g` | The color goes after the last tile and covers the whole group. |
| A pair of flowers | `FF` | Flowers, winds and zeros don't need a color. |
| A run of different numbers in one color, e.g. 1 2 3 | `123g` | A word of different tiles is a set of singles. |
| Dragons | `DDDDg` | `D` plus the color it's printed in. |
| Mixed colors inside one word | `DgDrDb` | A color after each tile. |
| The year, e.g. 2026 | `2026g` | `0` is the Soap (white dragon). |
| Winds | `NEWS`, `NNNN`, `EEE` | No color. |
| Jokers | (nothing) | Jokers are never typed. The engine knows they can fill any group of 3 or more. |

**What the colors mean:** same color = same suit, different colors = different suits. Don't pick suits.
The engine tries every assignment, which is exactly what "any 1 suit" / "any 2 suits" / "any 3 suits"
mean. For example, `FF 2222g 4444r 6666b` covers all six ways of giving the three groups three different
suits.

**Dragons follow their color:** a `D` printed in the same color as some numbers is that suit's dragon
(Bams → Green, Craks → Red, Dots → Soap). A `D` in a color no numbers use is a dragon of a different
suit. If a line's small print says something else, see `dragon=` below.

**Every line must total exactly 14 tiles.** The checker tells you if a line adds up to 13 or 15, which is
the most common typo.

## The small print → `opt:`

| The card says | Type |
|---|---|
| These numbers only / no note | nothing |
| Any like numbers, any consecutive numbers (the numbers can move up or down together) | `opt: slide` |
| Odd-only or even-only lines that move by 2 (e.g. 1-3-5 → 3-5-7 → 5-7-9) | `opt: slide2` |
| Only certain starting numbers | `opt: lowest=1,3,5` |
| Kong (or pung) of any wind, rather than the printed one | `opt: wind=any` |
| Any dragon, not tied to the suits | `opt: dragon=any` |
| The dragon is the one printed (red = Red, green = Green, blue = Soap) | `opt: dragon=literal` |
| Two groups may be the same suit even though printed in different colors | `opt: free=r` (the color that may repeat) |
| A line with "-or-" | the second layout after `or:` |
| "Any one of these can be the pair" (a floating pair) | each placement as its own `or:` layout |

Combine options with spaces: `opt: slide dragon=matching`. (`dragon=matching` doesn't change anything; it
asks the checker to confirm your dragon colors match the numbers.) The engine's full option list is in
`vendor/engine/docs/CARD-NOTATION.md`.

**Section names to type exactly:** `Singles and Pairs` and `Quints`. Those two sections have no jokerless
bonus, and the engine applies that automatically when the name matches. For any other line where the card
says otherwise, use `opt: bonus=no` or `opt: bonus=yes`.

## Examples

These are invented lines in the style of the practice card, not real card lines. All of them compile,
and you can paste them into a file to experiment:

```
2026              | 30 | X | FF 2026g 2222r 6666b
Any Like Numbers  | 25 | X | FFFF 111g 111r 1111b   | opt: slide
Consecutive Run   | 30 | X | 111g 2222g 333g DDDDg  | opt: slide dragon=matching
13579             | 25 | X | 111g 333g 5555g 7777g  | opt: slide2
Winds-Dragons     | 30 | X | NEWS DDDDr DDDDg FF    | opt: dragon=literal
Winds-Dragons     | 25 | X | NNNN 111g 111r 1111b   | opt: wind=any slide
2468              | 25 | X | FF 2222g 4444g 6666g   | or: FF 2222g 4444r 6666g
Singles and Pairs | 50 | C | FF 11g 22g 33g 44r 55r 66r
369               | 25 | X | DgDrDb 333g 666r 999b FF
Quints            | 40 | X | FFFFF 11111g 2222r
```

What they become:

| Line | Concrete hands | Why |
|---|---|---|
| `2026` | 6 | The three groups in three different suits: 3 × 2 × 1 ways. |
| `Any Like Numbers` | 27 | Any number 1–9, times 3 choices of which suit gets the kong. |
| `13579` | 6 | `slide2` allows 1-3-5-7 and 3-5-7-9, each in any of 3 suits. |
| `Winds-Dragons` (first) | 1 | `dragon=literal`: exactly Red and Green. |
| `2468` | 9 | 3 one-suit versions plus 6 two-suit versions from the `or:` layout. |
| `Singles and Pairs` | 6 | Concealed, and no jokerless bonus (from the section name). |
| `369` | 6 | One of each dragon, each matched to a suit by color. |
| `Quints` | 6 | No jokerless bonus (from the section name). |

Comments go on their own lines. A `#` partway through a line counts as part of the line.

## When the checker complains

| Message | Usual cause |
|---|---|
| `adds up to 13 tiles` | A missing or extra tile in a group, or a group typed as two words. |
| `needs an ink color (g, r or b)` | A number or `D` without its color letter. |
| `Unknown symbol` | A letter that isn't a tile, like `O` instead of `0`, or a stray character. |
| `is a group of 7` | Two groups typed without a space between them. |
| `has no valid version` | The line needs more of some tile than the set has (for example five Soaps as singles), so a color or number is probably off. |
| `Two hands share the id` | Two lines with the same `id:`. Remove the `id:` and let the engine number them. |
| `starts with a color letter` | The color went before the tile: type `2222g`, not `g2222`. |

If a line won't compile or you can't see how to express its small print, ask in the project chat with
that line.
