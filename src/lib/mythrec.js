/*
 * mythrec.js — client-side parser for Age of Mythology: Retold .mythrec files.
 * No game needed. Runs in the browser (and Node 18+).
 *
 * File layout (as far as we need it):
 *   [0..]        small uncompressed header. u32 @ 23 = number of command lists (game ticks, 20 per second)
 *   "l33t"       + u32 uncompressed size, then a zlib stream with the game header
 *                (build string, game settings "profile keys", tech tree data …)
 *   after zlib   the uncompressed command stream (every player action, tick by tick)
 *
 * Format knowledge cross-checked against jerkeeler/restoration (MIT), an open-source Go parser.
 */

// Civ (major god) ids as stored in gameplayerNciv. Order matches the civ table inside the rec.
export const GODS = {
  1: 'Zeus', 2: 'Hades', 3: 'Poseidon',
  4: 'Ra', 5: 'Isis', 6: 'Set',
  7: 'Thor', 8: 'Odin', 9: 'Loki',
  10: 'Kronos', 11: 'Oranos', 12: 'Gaia',
  13: 'Freyr',
  14: 'Fuxi', 15: 'Nuwa', 16: 'Shennong',
  17: 'Amaterasu', 18: 'Tsukuyomi', 19: 'Susanoo',
  20: 'Demeter',
  21: 'Huitzilopochtli', 22: 'Tezcatlipoca', 23: 'Quetzalcoatl',
};

export const PANTHEON = {
  Zeus: 'Greek', Hades: 'Greek', Poseidon: 'Greek', Demeter: 'Greek',
  Ra: 'Egyptian', Isis: 'Egyptian', Set: 'Egyptian',
  Thor: 'Norse', Odin: 'Norse', Loki: 'Norse', Freyr: 'Norse',
  Kronos: 'Atlantean', Oranos: 'Atlantean', Gaia: 'Atlantean',
  Fuxi: 'Chinese', Nuwa: 'Chinese', Shennong: 'Chinese',
  Amaterasu: 'Japanese', Tsukuyomi: 'Japanese', Susanoo: 'Japanese',
  Huitzilopochtli: 'Aztec', Tezcatlipoca: 'Aztec', Quetzalcoatl: 'Aztec',
};

const u8 = (d, o) => d[o];
const u16 = (d, o) => d[o] | (d[o + 1] << 8);
const u32 = (d, o) => (d[o] | (d[o + 1] << 8) | (d[o + 2] << 16) | (d[o + 3] << 24)) >>> 0;
const i32 = (d, o) => u32(d, o) | 0;

function indexOf(d, pat, from = 0) {
  outer: for (let i = from; i <= d.length - pat.length; i++) {
    for (let j = 0; j < pat.length; j++) if (d[i + j] !== pat[j]) continue outer;
    return i;
  }
  return -1;
}
const utf16 = (s) => { const a = []; for (const c of s) { const n = c.charCodeAt(0); a.push(n & 255, n >> 8); } return a; };
const readUtf16 = (d, o, n) => { let s = ''; for (let i = 0; i < n; i++) s += String.fromCharCode(u16(d, o + 2 * i)); return s; };

/** Inflate only the first `want` bytes of the zlib stream (the settings sit near the start). */
async function inflateHead(compressed, want) {
  const ds = new DecompressionStream('deflate');
  const writer = ds.writable.getWriter();
  const reader = ds.readable.getReader();
  const chunks = []; let got = 0;
  const pump = (async () => {
    const STEP = 1 << 16;
    try {
      for (let o = 0; o < compressed.length && got < want; o += STEP) await writer.write(compressed.subarray(o, o + STEP));
    } catch { /* aborted or trailing data — fine */ }
  })();
  try {
    while (got < want) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(value); got += value.length;
    }
  } catch { /* trailing bytes after zlib end can raise; we already have what we need */ }
  try { await reader.cancel(); } catch {}
  try { await writer.abort(); } catch {}
  await pump.catch(() => {});
  const out = new Uint8Array(got); let p = 0;
  for (const c of chunks) { out.set(c, p); p += c.length; }
  return out;
}

/** Profile keys: [u32 len][utf16 key][u32 type][value] repeated. */
function parseProfileKeys(h) {
  const start = indexOf(h, utf16('gamename')) - 4;
  if (start < 0) throw new Error('Game settings not found — is this a .mythrec?');
  const keys = {}; let p = start;
  while (p < h.length - 8) {
    const n = u32(h, p); if (n === 0 || n > 96) break; p += 4;
    const key = readUtf16(h, p, n); p += 2 * n;
    const t = u32(h, p); p += 4;
    let v;
    if (t === 1 || t === 2 || t === 3) { v = i32(h, p); p += 4; }
    else if (t === 4) { v = (u16(h, p) << 16) >> 16; p += 2; }
    else if (t === 6) { v = !!h[p]; p += 1; }
    else if (t === 10) { const l = u32(h, p); p += 4; v = readUtf16(h, p, l); p += 2 * l; }
    else break;
    keys[key] = v;
  }
  return keys;
}

// Byte length of each command's payload (after the generic part). null = variable/handled specially.
const CMD_LEN = {
  0: 44, 1: 12, 2: 18, 3: 52, 4: 32, 7: 9, 9: 8, 12: 57, 13: 20, 14: 8, 16: 21, 18: 12, 19: 25,
  23: 18, 25: 14, 26: 13, 34: 8, 35: 12, 37: 13, 38: 12, 39: 12, 41: 45, 44: 16, 45: 20, 48: 16,
  53: 12, 55: 20, 66: 12, 67: 9, 68: 32, 69: 36, 71: 12, 72: 16, 73: 8, 75: 16,
};

// Automatic / bookkeeping commands that are not player actions (same split restoration uses for EAPM).
const NON_ACTION = new Set([4, 16, 35, 37, 53, 69]);

function parseCommand(d, off, tick, out) {
  const type = d[off + 1];
  const tenAt = off;
  off += 10 + (type === 14 ? 20 : 8);
  if (u32(d, off) !== 3) throw new Error('bad cmd marker');
  off += 4;
  let player;
  if (type === 19) { player = d[tenAt + 7]; off += 4; }
  else { off += 4; player = u16(d, off); if (player > 12) throw new Error('bad player'); off += 4; }
  off += 4;
  const nUnits = u16(d, off); off += 4 + 4 * nUnits;
  const nVec = u16(d, off); off += 4 + 12 * nVec;
  const nPre = 13 + u16(d, off); off += 4 + nPre;
  let len = CMD_LEN[type];
  if (type === 78) len = 16 + u32(d, off + 12) * 4;
  if (len === undefined) throw new Error('unknown command type ' + type);
  if (type === 16) out.resigns.push({ player, time: tick / 20 });
  if (!NON_ACTION.has(type)) out.counts[player] = (out.counts[player] || 0) + 1;
  return off + len;
}

/** Walk the full command stream. Gives resigns + per-player action counts. */
function parseCommands(raw, count) {
  const sv = indexOf(raw, [0x73, 0x76]);
  const headerEnd = u32(raw, sv + 2);
  let off = indexOf(raw, [0x19, 0, 0, 0], headerEnd);
  if (off < 0) throw new Error('command footer not found');
  off += -19;
  const out = { resigns: [], counts: {}, lastTick: 0 };
  for (let i = 1; i <= count; i++) {
    const entry = u32(raw, off); off += 5;
    if ((entry & 225) !== entry) throw new Error('bad entry type');
    off += (entry & 1) ? 1 : 4;
    if (entry & 96) {
      let n;
      if (entry & 32) { n = raw[off]; off += 1; } else { n = u32(raw, off); off += 4; }
      for (let k = 0; k < n; k++) off = parseCommand(raw, off, i, out);
    }
    if (entry & 128) { const n = raw[off]; off += 1 + 4 * n; }
    const extra = raw[off]; off += 1 + extra;
    const unk = raw[off]; off += 1;
    if (unk === 0) off += 8; else if (unk !== 1) throw new Error('bad footer');
    const quarter = u16(raw, off); off += 4 + 4 * quarter;
    const idx = u32(raw, off); off += 4;
    if (idx !== i) throw new Error(`tick out of sequence at ${i}`);
    if (raw[off] !== 0) throw new Error('bad tick end'); off += 1;
    out.lastTick = idx;
  }
  return out;
}

/**
 * Parse a .mythrec. Input: ArrayBuffer / Uint8Array.
 * Returns { map, players[], teams, durationSecs, winnerTeam, winnerSource, build, warnings[] }
 */
export async function parseMythrec(input) {
  const raw = input instanceof Uint8Array ? input : new Uint8Array(input);
  const warnings = [];
  const l33t = indexOf(raw, [0x6c, 0x33, 0x33, 0x74], 0);
  if (l33t < 0 || l33t > 4096) throw new Error('Not a .mythrec file (no l33t header)');
  const head = await inflateHead(raw.subarray(l33t + 8), 256 * 1024);
  const keys = parseProfileKeys(head);

  // Build string e.g. "AoMRT.exe 608707 //stream/Athens/stable"
  let build = null;
  const bIdx = indexOf(head.subarray(0, 4096), utf16('AoMRT.exe '));
  if (bIdx >= 0) { const s = readUtf16(head, bIdx, 60); const m = s.match(/AoMRT\.exe (\d+)/); if (m) build = m[1]; }

  const tickCount = u32(raw, 23);
  let durationSecs = tickCount / 20;

  const players = [];
  const n = keys.gamenumplayers || 12;
  for (let i = 1; i <= 12; i++) {
    const name = keys[`gameplayer${i}name`];
    if (!name) continue;
    const godId = keys[`gameplayer${i}civ`];
    const god = GODS[godId] || `Unknown god (${godId})`;
    players.push({
      slot: i,
      name,
      // teamid is 0-based; -1 (no team, e.g. FFA) gets a team of its own
      team: (keys[`gameplayer${i}teamid`] ?? -1) >= 0 ? keys[`gameplayer${i}teamid`] + 1 : 100 + i,
      godId, god, pantheon: PANTHEON[god] || null,
      color: keys[`gameplayer${i}color`],
      randomGod: !!keys[`gameplayer${i}civwasrandom`],
      isAI: keys[`gameplayer${i}type`] === 1,
      resigned: false, actions: 0,
    });
    if (players.length >= n) break;
  }

  // Command stream: resigns → winner, actions → APM. Fail soft: header data is still useful.
  let winnerTeam = null, winnerSource = null;
  try {
    const cmds = parseCommands(raw, tickCount);
    for (const r of cmds.resigns) { const p = players.find((x) => x.slot === r.player); if (p) { p.resigned = true; p.resignTime = r.time; } }
    for (const p of players) {
      p.actions = cmds.counts[p.slot] || 0;
      p.apm = durationSecs > 0 ? Math.round(p.actions / (durationSecs / 60)) : 0;
    }
    const teams = [...new Set(players.map((p) => p.team))];
    const lost = teams.filter((t) => players.some((p) => p.team === t && p.resigned));
    const notLost = teams.filter((t) => !lost.includes(t));
    if (teams.length >= 2 && notLost.length === 1) { winnerTeam = notLost[0]; winnerSource = 'resign'; }
  } catch (e) {
    warnings.push('Could not read the action stream (' + e.message + '); winner must be set by hand.');
  }

  const teams = {};
  for (const p of players) (teams[p.team] ||= []).push(p);

  return {
    map: prettyMap(keys.gamemapname || keys.gamefilename || ''),
    mapKey: keys.gamemapname || '',
    players, teams,
    format: Object.values(teams).map((t) => t.length).join('v'),
    durationSecs,
    winnerTeam, winnerSource,
    build,
    freeForAll: !!keys.gamefreeforall,
    // Same game recorded by different players gives the same signature (used to warn about duplicates).
    signature: [keys.gamerandomseed, keys.gamemapname, build, ...players.map((p) => p.name.toLowerCase()).sort()].join('|'),
    settings: {
      mapSize: keys.gamemapsize, gameSpeed: keys.gamespeed, startingAge: keys.gamestartingage,
      teamLock: keys.gameteamlock, cheats: keys.gameallowcheats, seed: keys.gamerandomseed,
    },
    warnings,
  };
}

export function prettyMap(s) {
  return s.replace(/^rm_/, '').replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

export function fmtDuration(secs) {
  const s = Math.round(secs); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(r).padStart(2, '0');
}
