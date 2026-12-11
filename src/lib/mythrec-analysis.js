/*
 * mythrec-analysis.js — deep read of an AoM: Retold .mythrec for the game detail view:
 *   • the starting map (terrain per tile, water, heights) and every object on it at game start
 *   • every player command with time, what it was (unit / building / tech / god power) and where on the map
 *
 * Runs in the browser after the user opens a rec (the file is ~6 MB). Format knowledge cross-checked
 * against jerkeeler/restoration (MIT).
 */

const DATA_OFFSET = 6;
const SUBSTRUCTURE = new Set(['BG', 'J1', 'PL', 'BP', 'MP', 'GM', 'GD']);

const u16 = (d, o) => d[o] | (d[o + 1] << 8);
const u32 = (d, o) => (d[o] | (d[o + 1] << 8) | (d[o + 2] << 16) | (d[o + 3] << 24)) >>> 0;
const i32 = (d, o) => u32(d, o) | 0;
let F32;
const f32 = (d, o) => { F32.setUint32(0, u32(d, o), true); return F32.getFloat32(0, true); };
const tok = (d, o) => String.fromCharCode(d[o], d[o + 1]);
function str(d, o) { // uint16 char count, 2 pad bytes, UTF-16LE
  const n = u16(d, o); let s = ''; const st = o + 4;
  for (let i = 0; i < n; i++) s += String.fromCharCode(u16(d, st + 2 * i));
  return { value: s, end: st + 2 * n };
}

/** Inflate the whole l33t zlib stream (tolerates the command log that follows it). */
async function inflateAll(raw) {
  const l33t = findBytes(raw, [0x6c, 0x33, 0x33, 0x74], 0, 4096);
  const expected = u32(raw, l33t + 4);
  const ds = new DecompressionStream('deflate');
  const w = ds.writable.getWriter(); const r = ds.readable.getReader();
  const out = new Uint8Array(expected); let got = 0;
  const pump = (async () => {
    const STEP = 1 << 18;
    try { for (let o = l33t + 8; o < raw.length && got < expected; o += STEP) await w.write(raw.subarray(o, o + STEP)); } catch {}
  })();
  try {
    while (got < expected) {
      const { value, done } = await r.read(); if (done) break;
      out.set(value.subarray(0, Math.min(value.length, expected - got)), got); got += value.length;
    }
  } catch {}
  try { await r.cancel(); } catch {} try { await w.abort(); } catch {} await pump.catch(() => {});
  return out.subarray(0, Math.min(got, expected));
}
function findBytes(d, pat, from = 0, max = d.length) {
  outer: for (let i = from; i <= Math.min(max, d.length - pat.length); i++) {
    for (let j = 0; j < pat.length; j++) if (d[i + j] !== pat[j]) continue outer;
    return i;
  }
  return -1;
}

// ── Header node tree ────────────────────────────────────────────────────────
const isTokByte = (c) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57);
function node(d, off, parent) { return { token: tok(d, off), offset: off, size: u32(d, off + 2), parent, children: [] }; }
const endOf = (n) => n.offset + n.size + DATA_OFFSET;
const pathOf = (n) => (n.parent ? pathOf(n.parent) + '/' : '') + n.token;
function findTok(d, off, upper) {
  for (let p = off; p < upper && p < d.length - 1 && p <= off + 50; p++) {
    const a = d[p], b = d[p + 1];
    if (a === 107 && b === 76) continue; // "kL" is not a node
    if (isTokByte(a) && isTokByte(b)) return p;
  }
  return -1;
}
function parseTree(d, parent) {
  let pos = parent.offset + 6; const end = endOf(parent);
  while (pos < end) {
    const at = findTok(d, pos, end); if (at < 0) break;
    const c = node(d, at, parent);
    if (endOf(c) > end || pathOf(c) === 'BG/GM/GD/uI') pos = at + 1;
    else { parent.children.push(c); pos = endOf(c); }
  }
  for (const c of parent.children) if (SUBSTRUCTURE.has(c.token)) parseTree(d, c);
}
function children(n, ...path) {
  if (!path.length) return [n];
  return n.children.filter((c) => c.token === path[0]).flatMap((c) => children(c, ...path.slice(1)));
}

// ── XMB (binary XML lookup tables) ─────────────────────────────────────────
function xmbMap(d, root) {
  const map = {};
  for (const c of children(root, 'GM', 'GD', 'gd')) {
    let off = c.offset + 6 + 1;
    const n = u32(d, off); off += 4;
    for (let i = 0; i < n; i++) {
      let name;
      if (n > 1) { const s1 = str(d, off); name = str(d, s1.end); off = name.end; }
      else name = str(d, off + 20);
      map[name.value] = off;
    }
  }
  for (const mU of children(root, 'GM', 'GD', 'mU')) map.proto = mU.offset + DATA_OFFSET + 14;
  return map;
}
function parseXmb(d, off) {
  if (u16(d, off) !== 12632) throw new Error('bad XMB'); off += 6;
  if (u16(d, off) !== 21080) throw new Error('bad XMB'); off += 2 + 4 + 4;
  const ne = u32(d, off); off += 4; const elements = [];
  for (let i = 0; i < ne; i++) { const s = str(d, off); elements.push(s.value); off = s.end; }
  const na = u32(d, off); off += 4; const attrs = [];
  for (let i = 0; i < na; i++) { const s = str(d, off); attrs.push(s.value); off = s.end; }
  return xmbNode(d, off, elements, attrs);
}
function xmbNode(d, off, el, at) {
  if (u16(d, off) !== 20056) throw new Error('bad XN'); off += 2 + 4;
  const v = str(d, off); off = v.end;
  const name = el[u32(d, off)]; off += 8;
  const na = u32(d, off); off += 4; const a = {};
  for (let i = 0; i < na; i++) { const k = at[u32(d, off)]; off += 4; const s = str(d, off); a[k] = s.value; off = s.end; }
  const nc = u32(d, off); off += 4; const kids = [];
  for (let i = 0; i < nc; i++) { const k = xmbNode(d, off, el, at); kids.push(k); off = k.end; }
  return { name, value: v.value, attrs: a, children: kids, end: off };
}
/** For a proto / tech / power entry, the icon file name if the table has one (e.g. "hoplite_icon"). */
function iconOf(entry) {
  const ic = entry?.children?.find((c) => c.name === 'icon' || c.name === 'Icon');
  const v = ic?.value || entry?.attrs?.icon || '';
  const m = v.replace(/\\/g, '/').split('/').pop();
  return m ? m.replace(/\.(png|dds|tga)$/i, '').toLowerCase() : null;
}
function displayOf(entry) {
  const dn = entry?.children?.find((c) => c.name === 'displaynameid' || c.name === 'DisplayNameID');
  return dn?.value || null;
}

// ── Terrain + starting objects ─────────────────────────────────────────────
function parseTerrain(d, root) {
  const [tn] = children(root, 'J1', 'TN'); if (!tn) return null;
  let p = tn.offset + DATA_OFFSET + 21;
  const groupCount = u32(d, p); p += 4;
  const textures = []; const groupStarts = [];
  for (let g = 0; g < groupCount; g++) {
    groupStarts.push(textures.length);
    const gname = str(d, p); p = gname.end;
    const n = u32(d, p); p += 4;
    for (let i = 0; i < n; i++) { const s = str(d, p); textures.push({ name: s.value, group: gname.value }); p = s.end; }
  }
  groupStarts.push(textures.length);
  const width = u32(d, p), height = u32(d, p + 4), tileSize = f32(d, p + 8); p += 16;
  const grids = {};
  for (const t of ['TT', 'TS', 'PT', 'PS', 'WI', 'WT']) {
    if (tok(d, p) !== t) throw new Error('terrain grid ' + t + ' missing');
    const e = p + DATA_OFFSET + u32(d, p + 2); grids[t] = d.subarray(p + DATA_OFFSET, e); p = e;
  }
  const tiles = width * height;
  const tex = new Uint16Array(tiles);
  for (let i = 0; i < tiles; i++) tex[i] = groupStarts[grids.TT[4 + i]] + u16(grids.TS, 4 + 2 * i);
  const water = grids.WT.slice(4, 4 + tiles);
  const nh = u32(d, p); const heights = new Float32Array(nh);
  for (let i = 0; i < nh; i++) heights[i] = f32(d, p + 4 + 4 * i);
  return { width, height, tileSize, textures, tex, water, heights };
}
function parseEntities(d, root, proto) {
  const [z1] = children(root, 'J1', 'Z1'); if (!z1) return [];
  const out = []; const end = endOf(z1); let p = z1.offset + DATA_OFFSET + 8;
  while (p + 12 <= end) {
    if (!(d[p] === 72 && d[p + 1] === 49 && d[p + 6] === 69 && d[p + 7] === 78)) { p++; continue; }
    const recEnd = p + DATA_OFFSET + u32(d, p + 2); const en = p + 12; const p1 = en + u32(d, p + 8);
    if (recEnd > end || p1 + 10 > recEnd || tok(d, p1) !== 'P1') { p++; continue; }
    const pid = i32(d, p1 + 6);
    out.push({ owner: u32(d, en + 8), name: proto?.children[pid]?.attrs?.name || '', x: f32(d, en + 32), z: f32(d, en + 40) });
    p = recEnd;
  }
  return out;
}

// ── Commands ───────────────────────────────────────────────────────────────
const CMD_LEN = {
  0: 44, 1: 12, 2: 18, 3: 52, 4: 32, 7: 9, 9: 8, 12: 57, 13: 20, 14: 8, 16: 21, 18: 12, 19: 25,
  23: 18, 25: 14, 26: 13, 34: 8, 35: 12, 37: 13, 38: 12, 39: 12, 41: 45, 44: 16, 45: 20, 48: 16,
  53: 12, 55: 20, 66: 12, 67: 9, 68: 32, 69: 36, 71: 12, 72: 16, 73: 8, 75: 16,
};
const NON_ACTION = new Set([4, 16, 35, 37, 53, 69]);
const onMap = (x, z) => !(x === -1 && z === -1) && Number.isFinite(x) && Number.isFinite(z);

function walkCommands(raw, count, onCmd) {
  const sv = findBytes(raw, [0x73, 0x76]);
  let off = findBytes(raw, [0x19, 0, 0, 0], u32(raw, sv + 2)) - 19;
  for (let tick = 1; tick <= count; tick++) {
    const entry = u32(raw, off); off += 5;
    off += (entry & 1) ? 1 : 4;
    if (entry & 96) {
      let n; if (entry & 32) { n = raw[off]; off += 1; } else { n = u32(raw, off); off += 4; }
      for (let k = 0; k < n; k++) off = readCommand(raw, off, tick, onCmd);
    }
    if (entry & 128) { const n = raw[off]; off += 1 + 4 * n; }
    off += 1 + raw[off];
    const unk = raw[off]; off += 1; if (unk === 0) off += 8;
    off += 4 + 4 * u16(raw, off);
    if (u32(raw, off) !== tick) throw new Error('tick out of sequence at ' + tick);
    off += 5;
  }
}
function readCommand(d, off, tick, onCmd) {
  const type = d[off + 1]; const tenAt = off;
  off += 10 + (type === 14 ? 20 : 8) + 4;
  let player;
  if (type === 19) { player = d[tenAt + 7]; off += 4; } else { off += 4; player = u16(d, off); off += 4; }
  off += 4;
  const nUnits = u16(d, off); off += 4 + 4 * nUnits;
  const nVec = u16(d, off); off += 4;
  const vec = nVec ? { x: f32(d, off), z: f32(d, off + 8) } : null;
  off += 12 * nVec;
  const nPre = 13 + u16(d, off); off += 4 + nPre;
  let len = CMD_LEN[type];
  if (type === 78) len = 16 + u32(d, off + 12) * 4;
  if (len === undefined) throw new Error('unknown command type ' + type);
  onCmd(type, player, tick / 20, off, vec, nUnits);
  return off + len;
}

/**
 * Full analysis. Returns { map, entities, events, perMinute, players: {slot:{...}} }.
 * events: { p, t, kind: 'age'|'power'|'build'|'train'|'tech', name, icon, x?, z?, n? }
 * actions: flat Float32Array per player of [t, x, z] for every located command (heatmap).
 */
export async function analyseMythrec(input, opts = {}) {
  const raw = input instanceof Uint8Array ? input : new Uint8Array(input);
  F32 = new DataView(new ArrayBuffer(4));
  const d = await inflateAll(raw);
  const root = node(d, 0, null); parseTree(d, root);
  const xm = xmbMap(d, root);
  const tables = {};
  for (const k of ['proto', 'techtree', 'powers']) {
    try { if (xm[k] != null) tables[k] = parseXmb(d, xm[k]); } catch (e) { tables[k] = null; }
  }
  const protoName = (id) => tables.proto?.children[id]?.attrs?.name || null;
  const techEntry = (id) => tables.techtree?.children[id];
  const powerEntry = (id) => tables.powers?.children[id];

  let map = null, entities = [];
  try { map = parseTerrain(d, root); } catch (e) { map = null; }
  try { entities = parseEntities(d, root, tables.proto); } catch (e) { entities = []; }

  const ticks = u32(raw, 23);
  const events = []; const actions = {}; const apm = {};
  walkCommands(raw, ticks, (type, p, t, o, vec) => {
    const minute = Math.floor(t / 60);
    if (!NON_ACTION.has(type)) ((apm[p] ||= [])[minute] = ((apm[p] ||= [])[minute] || 0) + 1);
    let x = null, z = null;
    if (type === 0) { const tx = f32(raw, o + 16), tz = f32(raw, o + 24); if (onMap(tx, tz)) { x = tx; z = tz; } }
    if (type === 3 || type === 12) { const tx = f32(raw, o + 12), tz = f32(raw, o + 20); if (onMap(tx, tz)) { x = tx; z = tz; } }
    if (x === null && vec && onMap(vec.x, vec.z)) { x = vec.x; z = vec.z; }
    if (x !== null && !NON_ACTION.has(type)) (actions[p] ||= []).push(t, x, z);

    if (type === 2 || type === 66) {
      const id = i32(raw, o + 8); const name = protoName(id); if (!name) return;
      events.push({ p, t, kind: 'train', name, icon: iconOf(tables.proto.children[id]), n: type === 2 ? Math.max(1, raw[o + 18] | 0) : 1, auto: type === 66 });
    } else if (type === 3) {
      const id = i32(raw, o + 8); const name = protoName(id); if (!name) return;
      events.push({ p, t, kind: 'build', name, icon: iconOf(tables.proto.children[id]), x, z });
    } else if (type === 1 || type === 72) {
      const e = techEntry(i32(raw, o + 8)); const name = e?.attrs?.name; if (!name) return;
      const age = /^(Classical|Heroic|Mythic|Wonder)Age(.*)$/.exec(name);
      if (age) events.push({ p, t, kind: 'age', name, age: age[1], minor: age[2] || null, icon: iconOf(e) });
      else events.push({ p, t, kind: 'tech', name, icon: iconOf(e) });
    } else if (type === 12) {
      const e = powerEntry(i32(raw, o + 52)); const name = e?.attrs?.name; if (!name) return;
      events.push({ p, t, kind: 'attrs' in e && 'godpower' in e.attrs ? 'power' : 'ability', name, icon: iconOf(e), x, z });
    }
  });

  let catalog;
  if (opts.catalog) {
    catalog = {};
    const add = (kind, e) => { const ic = iconOf(e); if (ic && e?.attrs?.name) catalog[ic] = kind; };
    for (const e of tables.proto?.children || []) add('unit', e);
    for (const e of tables.techtree?.children || []) add('tech', e);
    for (const e of tables.powers?.children || []) add('power', e);
  }
  return { map, entities, events, actions, apm, durationSecs: ticks / 20, catalog, tables: { hasProto: !!tables.proto, hasTech: !!tables.techtree, hasPowers: !!tables.powers } };
}

export const prettyName = (s) => String(s || '')
  .replace(/^(Classical|Heroic|Mythic)Age/, '')
  .replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').replace(/_/g, ' ').trim();
