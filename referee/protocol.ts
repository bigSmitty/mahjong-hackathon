/**
 * Translation between the engine (numeric tile ids, engine action objects) and the wire protocol
 * (tile codes like "5D", one JSON object per line). See PROTOCOL.md for the message formats.
 */

import { apply, callOptions, exposedJokers, windOf, BLIND_PASSES, PASS_NAMES, PASS_OFFSETS } from '../vendor/engine/src/engine/engine';
import { seatView, eventsFor } from '../vendor/engine/src/engine/view';
import { kindCode, kindFromCode, kindOfTile } from '../vendor/engine/src/engine/tiles';
import { describeTarget, type Card } from '../vendor/engine/src/engine/card';
import type { Action, GameEvent, GameResult, GameState } from '../vendor/engine/src/engine/state';
import type { RuleOptions } from '../vendor/engine/src/engine/rules';

export const PROTOCOL_VERSION = 1;

type Json = Record<string, unknown>;

export function code(id: number): string {
  return kindCode(kindOfTile(id));
}

function codes(ids: readonly number[]): string[] {
  return [...ids].sort((a, b) => kindOfTile(a) - kindOfTile(b) || a - b).map(code);
}

const DIRECTION: Record<number, string> = { 1: 'right', 2: 'across', 3: 'left' };

// ---------------------------------------------------------------------------------------------
// Referee -> bot

export function helloMessage(id: number, name: string, card: Card, rules: RuleOptions, timeLimitMs: number): Json {
  return {
    type: 'hello',
    id,
    protocol: PROTOCOL_VERSION,
    name,
    timeLimitMs,
    rules,
    card: {
      id: card.id,
      name: card.name,
      targets: card.targets.map((t) => ({
        hand: t.handId,
        section: t.section,
        value: t.value,
        concealed: t.concealed,
        jokerlessBonus: t.jokerlessBonus,
        groups: t.groups.map((g) => ({ tile: kindCode(g.kind), n: g.size, jokers: g.jokers })),
      })),
    },
  };
}

/** One engine event with tile ids turned into codes. keepTo keeps the private-recipient field (spectators). */
export function translateEvent(e: GameEvent, keepTo = false): Json {
  const out: Json = {};
  for (const [k, v] of Object.entries(e)) {
    if (k === 'to' && !keepTo) continue;
    if (k === 'tile') {
      if (v !== -1) out.tile = code(v as number);
    } else if (k === 'tiles') out.tiles = codes(v as number[]);
    else if (k === 'kind') out.kind = kindCode(v as number);
    else if (k === 'result') out.result = resultJson(v as GameResult, null);
    else out[k] = v;
  }
  return out;
}

/** Engine events -> wire events (tile ids become codes; other players' draws lose their tile). */
export function eventsForSeat(events: readonly GameEvent[], seat: number): Json[] {
  return eventsFor(events, seat).map((e) => translateEvent(e));
}

/** Everything on the table, all hands face up, for the spectator viewer. */
export function spectatorFrame(state: GameState, actors: number[], events: readonly GameEvent[]): Json {
  const p = state.phase;
  let phase: Json;
  switch (p.name) {
    case 'charleston': phase = { name: 'charleston', pass: p.pass, passName: PASS_NAMES[p.pass] }; break;
    case 'turn': phase = { name: 'turn', seat: p.seat, source: p.source }; break;
    case 'callWindow': phase = { name: 'call', tile: code(p.tile), from: p.discarder }; break;
    default: phase = { name: p.name };
  }
  return {
    phase,
    actors,
    wall: state.wall.length,
    seats: state.players.map((pl) => ({
      hand: codes(pl.hand),
      exposures: pl.exposures.map((e) => ({ tiles: codes(e.tiles), locked: e.locked })),
      dead: pl.dead ? pl.dead.message : null,
    })),
    floor: state.floor.map((f) => [f.seat, code(f.tile)]),
    events: events.map((e) => translateEvent(e, true)),
  };
}

export function decideMessage(state: GameState, seat: number, id: number, game: number, names: readonly string[], events: Json[]): Json {
  const v = seatView(state, seat);
  const p = state.phase;
  const msg: Json = { type: 'decide', id, game };
  switch (p.name) {
    case 'charleston':
      Object.assign(msg, { phase: 'charleston', pass: p.pass, passName: PASS_NAMES[p.pass], direction: DIRECTION[PASS_OFFSETS[p.pass] as number] });
      break;
    case 'vote':
      msg.phase = 'vote';
      break;
    case 'courtesyOffer':
      msg.phase = 'courtesyOffer';
      break;
    case 'courtesyPass':
      msg.phase = 'courtesy';
      break;
    case 'turn':
      Object.assign(msg, { phase: 'turn', source: p.source });
      break;
    case 'callWindow':
      Object.assign(msg, { phase: 'call', tile: code(p.tile), from: p.discarder });
      break;
    case 'ended':
      throw new Error('internal: decide requested after the game ended');
  }
  const me = v.players[seat]!;
  msg.you = {
    seat,
    wind: windOf(state, seat),
    hand: codes(v.hand),
    exposures: me.exposures.map((e) => ({ tiles: codes(e.tiles), kind: kindCode(e.kind), locked: e.locked, from: e.from })),
  };
  msg.table = {
    dealer: v.dealer,
    wall: v.wallCount,
    floor: v.floor.map((f) => ({ seat: f.seat, tile: code(f.tile) })),
    players: v.players.map((pl) => ({
      seat: pl.seat,
      name: names[pl.seat],
      wind: pl.wind,
      hidden: pl.hiddenCount,
      dead: pl.dead,
      exposures: pl.exposures.map((e) => ({ tiles: codes(e.tiles), kind: kindCode(e.kind), locked: e.locked, from: e.from })),
    })),
  };
  msg.events = events;
  msg.legal = legalMoves(state, seat);
  return msg;
}

export function resultJson(r: GameResult, card: Card | null): Json {
  if (r.type !== 'mahjong') return { type: r.type, payments: r.payments };
  const target = card?.targets[r.targetIndex];
  return {
    type: 'mahjong',
    winner: r.winner,
    how: r.how,
    selfPick: r.selfPick,
    from: r.from,
    hand: r.handId,
    description: target ? describeTarget(target) : undefined,
    value: r.value,
    jokerless: r.jokerless,
    payments: r.payments,
  };
}

// ---------------------------------------------------------------------------------------------
// Legal moves

function legal(state: GameState, seat: number, action: Action): boolean {
  return apply(state, seat, action).ok;
}

function firstOfKind(ids: readonly number[], kind: number): number | undefined {
  return ids.find((id) => kindOfTile(id) === kind);
}

export function legalMoves(state: GameState, seat: number): Json {
  const p = state.phase;
  const hand = state.players[seat]!.hand;
  switch (p.name) {
    case 'charleston':
      return {
        count: 3,
        blindMax: BLIND_PASSES.includes(p.pass) ? 3 : 0,
        mahjong: p.pass === 0 && seat === state.dealer && legal(state, seat, { type: 'declareMahjong' }),
      };
    case 'vote':
      return { continue: [true, false] };
    case 'courtesyOffer':
      return { max: 3 };
    case 'courtesyPass':
      return { count: p.agreed[seat] };
    case 'turn': {
      const discard = [...new Set(hand.map(kindOfTile))].sort((a, b) => a - b).map(kindCode);
      const jokerExchange: Json[] = [];
      for (const j of exposedJokers(state)) {
        const tile = firstOfKind(hand, j.kind);
        if (tile === undefined) continue;
        if (legal(state, seat, { type: 'jokerExchange', tile, owner: j.seat, exposure: j.exposureIndex }))
          jokerExchange.push({ tile: kindCode(j.kind), owner: j.seat, exposure: j.exposureIndex });
      }
      const amend = state.players[seat]!.exposures.flatMap((e, i) => (e.locked ? [] : [i]));
      return { discard, mahjong: legal(state, seat, { type: 'declareMahjong' }), jokerExchange, amend };
    }
    case 'callWindow': {
      const opts = callOptions(state, seat);
      const k = kindCode(kindOfTile(p.tile));
      return {
        mahjong: opts.mahjong,
        expose: opts.exposures.map((o) => [...Array(1 + o.naturals).fill(k), ...Array(o.jokers).fill('J')]),
      };
    }
    case 'ended':
      return {};
  }
}

// ---------------------------------------------------------------------------------------------
// Bot -> referee

export type Converted = { action: Action } | { error: string };

/** Pick physical tiles for a list of codes from a pool of tile ids (each id used once). */
function pick(pool: readonly number[], wanted: unknown): number[] | string {
  if (!Array.isArray(wanted)) return '"tiles" must be an array of tile codes like ["5D","N"].';
  const left = [...pool];
  const out: number[] = [];
  for (const c of wanted) {
    if (typeof c !== 'string') return `Tile codes must be strings, got ${JSON.stringify(c)}.`;
    let kind: number;
    try {
      kind = kindFromCode(c);
    } catch {
      return `Unknown tile code "${c}". Codes are 1B-9B, 1C-9C, 1D-9D, N, E, W, S, RD, GD, WD, F, J.`;
    }
    const i = left.findIndex((id) => kindOfTile(id) === kind);
    if (i < 0) return `You don't have enough ${c} for that.`;
    out.push(left[i]!);
    left.splice(i, 1);
  }
  return out;
}

function int(v: unknown, fallback?: number): number | null {
  if (v === undefined && fallback !== undefined) return fallback;
  return typeof v === 'number' && Number.isInteger(v) ? v : null;
}

const ALLOWED: Record<string, string[]> = {
  charleston: ['charleston', 'mahjong'],
  vote: ['vote'],
  courtesyOffer: ['courtesyOffer'],
  courtesyPass: ['courtesy'],
  turn: ['discard', 'mahjong', 'jokerExchange', 'amend'],
  callWindow: ['pass', 'call', 'mahjong'],
};

export function toAction(state: GameState, seat: number, reply: Json): Converted {
  const p = state.phase;
  const hand = state.players[seat]!.hand;
  const a = reply.action;
  const allowed = ALLOWED[p.name] ?? [];
  if (typeof a !== 'string' || !allowed.includes(a))
    return { error: `In this phase "action" must be one of: ${allowed.map((x) => `"${x}"`).join(', ')}. Got ${JSON.stringify(a)}.` };

  if (p.name === 'charleston') {
    if (a === 'mahjong') return { action: { type: 'declareMahjong' } };
    const blind = int(reply.blind, 0);
    if (blind === null) return { error: '"blind" must be a whole number 0-3.' };
    const tiles = pick(hand, reply.tiles);
    return typeof tiles === 'string' ? { error: tiles } : { action: { type: 'charlestonPass', tiles, blind } };
  }
  if (p.name === 'vote') {
    if (typeof reply.continue !== 'boolean') return { error: '"continue" must be true or false.' };
    return { action: { type: 'charlestonVote', continue: reply.continue } };
  }
  if (p.name === 'courtesyOffer') {
    const count = int(reply.count);
    return count === null ? { error: '"count" must be a whole number 0-3.' } : { action: { type: 'courtesyOffer', count } };
  }
  if (p.name === 'courtesyPass') {
    const tiles = pick(hand, reply.tiles);
    return typeof tiles === 'string' ? { error: tiles } : { action: { type: 'courtesyPass', tiles } };
  }
  if (p.name === 'turn') {
    if (a === 'mahjong') return { action: { type: 'declareMahjong' } };
    if (a === 'discard') {
      const t = pick(hand, [reply.tile]);
      return typeof t === 'string' ? { error: t } : { action: { type: 'discard', tile: t[0]! } };
    }
    if (a === 'jokerExchange') {
      const owner = int(reply.owner);
      const exposure = int(reply.exposure);
      if (owner === null || exposure === null) return { error: 'jokerExchange needs "tile", "owner" (seat) and "exposure" (index).' };
      const t = pick(hand, [reply.tile]);
      return typeof t === 'string' ? { error: t } : { action: { type: 'jokerExchange', tile: t[0]!, owner, exposure } };
    }
    // amend: the full new exposure, including the tile you claimed
    const index = int(reply.exposure);
    const exp = index === null ? undefined : state.players[seat]!.exposures[index];
    if (!exp || index === null) return { error: 'amend needs "exposure" (index of your exposure) and "tiles" (the whole new exposure).' };
    if (!Array.isArray(reply.tiles)) return { error: '"tiles" must be an array of tile codes.' };
    const rest = [...(reply.tiles as unknown[])];
    const ci = rest.indexOf(kindCode(exp.kind));
    if (ci < 0) return { error: 'The tile you claimed has to stay in the exposure.' };
    rest.splice(ci, 1);
    const others = pick([...exp.tiles.filter((t) => t !== exp.claimedTile), ...hand], rest);
    return typeof others === 'string' ? { error: others } : { action: { type: 'amendExposure', exposure: index, tiles: [exp.claimedTile, ...others] } };
  }
  if (p.name === 'callWindow') {
    if (a === 'pass') return { action: { type: 'pass' } };
    if (a === 'mahjong') return { action: { type: 'claimMahjong' } };
    // call: the whole exposure, including the discarded tile
    if (!Array.isArray(reply.tiles)) return { error: '"tiles" must be the whole exposure, e.g. ["6B","6B","J"].' };
    const rest = [...(reply.tiles as unknown[])];
    const ci = rest.indexOf(code(p.tile));
    if (ci < 0) return { error: `The exposure must include the discarded ${code(p.tile)}.` };
    rest.splice(ci, 1);
    const fromHand = pick(hand, rest);
    return typeof fromHand === 'string' ? { error: fromHand } : { action: { type: 'claimExposure', tiles: fromHand } };
  }
  return { error: 'The game is over.' };
}
