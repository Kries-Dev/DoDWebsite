// Game analysis for a recorded game: map drawn from the rec, action heatmap, and a per-minute timeline.
// compactAnalysis() runs once (at upload, in the uploader's browser) and produces a small JSON + map image
// that is stored next to the rec. renderAnalysis() draws it for everyone else.
import ICONS_PRESENT from '../data/icons-present.json';
import { prettyName } from './mythrec-analysis.js';

const BASE = import.meta.env.BASE_URL.endsWith('/') ? import.meta.env.BASE_URL : import.meta.env.BASE_URL + '/';
const HAVE_ICON = new Set(ICONS_PRESENT);
const COLORS = ['#888', '#2f6fdc', '#d63a2f', '#3aa64a', '#e3c832', '#3cc8d2', '#9a4fd0', '#9a9a9a', '#e8862a', '#e46fb0', '#7a4a1f', '#1f3f8f', '#5f8f2f'];
const KIND = { age: 0, power: 1, build: 2, train: 3, tech: 4, ability: 5 };
const KIND_NAME = Object.keys(KIND);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const mmss = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;

// ── Terrain colours (by texture name; falls back on the texture group) ────
function terrainColor(tex, groupName) {
  const n = tex.toLowerCase();
  const mix = (a, b, w) => a.map((v, i) => v * (1 - w) + b[i] * w);
  const C = {
    grass: [92, 128, 64], dgrass: [62, 96, 48], forest: [50, 82, 42], snow: [222, 228, 232], sand: [196, 172, 120],
    desert: [204, 178, 124], dirt: [134, 108, 76], road: [150, 128, 98], rock: [120, 116, 110], cliff: [86, 82, 78],
    shore: [190, 172, 128], ice: [184, 214, 230], mud: [104, 88, 66], water: [52, 98, 150],
  };
  if (groupName === 'NonPassableLand') return n.includes('snow') ? C.rock : C.cliff;
  if (groupName === 'Ice') return C.ice;
  if (groupName === 'Water' || groupName === 'Underwater') return C.water;
  if (groupName === 'Shoreline' || n.includes('shore') || n.includes('beach')) return C.shore;
  let c = n.includes('forest') ? C.forest : n.includes('dirt') ? C.dirt : n.includes('road') || n.includes('path') ? C.road
    : n.includes('sand') ? C.sand : n.includes('desert') ? C.desert : n.includes('rock') || n.includes('cliff') ? C.rock
    : n.includes('mud') || n.includes('marsh') ? C.mud : n.includes('dark') ? C.dgrass : C.grass;
  if (n.includes('snow')) c = n.includes('grass') || n.includes('road') ? mix(c, C.snow, 0.55) : C.snow;
  if (n.includes('rocks')) c = mix(c, C.rock, 0.3);
  return c;
}

/** Draw the starting map (terrain, hill shading, water, objects) to a canvas. Returns a data URL. */
function drawMap(an, players) {
  const M = an.map; const S = 5; // px per tile in the final image
  const W = M.width * S, H = M.height * S;
  const small = document.createElement('canvas'); small.width = M.width; small.height = M.height;
  const sg = small.getContext('2d'); const img = sg.createImageData(M.width, M.height);
  const hv = (x, y) => M.heights[Math.min(M.height, y) * (M.width + 1) + Math.min(M.width, x)] || 0;
  const colorCache = new Map();
  for (let ty = 0; ty < M.height; ty++) for (let tx = 0; tx < M.width; tx++) {
    const i = ty * M.width + tx; const t = M.tex[i];
    let c = colorCache.get(t); if (!c) { const tt = M.textures[t]; c = terrainColor(tt.name, tt.group); colorCache.set(t, c); }
    if (M.water[i] !== 255) c = [46, 92, 146];
    const slope = (hv(tx + 1, ty) - hv(tx, ty + 1)) * 0.22; // light from top-left
    const shade = Math.max(0.65, Math.min(1.3, 1 + slope));
    const o = ((M.height - 1 - ty) * M.width + tx) * 4;
    img.data[o] = c[0] * shade; img.data[o + 1] = c[1] * shade; img.data[o + 2] = c[2] * shade; img.data[o + 3] = 255;
  }
  sg.putImageData(img, 0, 0);
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const g = cv.getContext('2d');
  g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
  g.filter = 'blur(1.2px)'; g.drawImage(small, 0, 0, W, H); g.filter = 'none';
  const toPx = (x, z) => [x / M.tileSize * S, H - z / M.tileSize * S];
  const colorOf = Object.fromEntries(players.map((p) => [p.slot, COLORS[p.color] || '#fff']));
  for (const e of an.entities) {
    const [x, y] = toPx(e.x, e.z); const n = e.name;
    if (/^Tree/.test(n)) { g.fillStyle = 'rgba(24,48,22,.85)'; g.fillRect(x - 1.5, y - 1.5, 3, 3); }
    else if (/^MineGold/.test(n)) { g.fillStyle = '#f2c94c'; g.beginPath(); g.arc(x, y, 4, 0, 7); g.fill(); }
    else if (/Berry/.test(n)) { g.fillStyle = '#d9468f'; g.fillRect(x - 2, y - 2, 4, 4); }
    else if (n === 'Settlement') { g.strokeStyle = '#fff'; g.lineWidth = 2; g.beginPath(); g.arc(x, y, 7, 0, 7); g.stroke(); }
    else if (n === 'Relic') { g.fillStyle = '#e7d7a6'; g.fillRect(x - 2.5, y - 2.5, 5, 5); }
  }
  for (const e of an.entities) {
    if (e.owner < 1 || !colorOf[e.owner]) continue;
    const [x, y] = toPx(e.x, e.z);
    g.fillStyle = colorOf[e.owner]; g.strokeStyle = '#000'; g.lineWidth = 1.5;
    const r = e.name === 'TownCenter' ? 9 : 3.5;
    g.fillRect(x - r, y - r, 2 * r, 2 * r); g.strokeRect(x - r, y - r, 2 * r, 2 * r);
  }
  return cv.toDataURL('image/webp', 0.82);
}

const b64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** Shrink a full analysis to what the page needs: { v, world, events, actions, apm } + map image. */
export function compactAnalysis(an, players) {
  const world = an.map ? an.map.width * an.map.tileSize : 0;
  const slots = new Set(players.map((p) => p.slot));
  const events = an.events.filter((e) => slots.has(e.p)).map((e) => [e.p, Math.round(e.t * 10) / 10, KIND[e.kind], e.name, e.icon || '', e.n || 1, e.minor || '']);
  const actions = {};
  for (const [p, arr] of Object.entries(an.actions)) {
    if (!slots.has(+p)) continue;
    const u = new Uint16Array(arr.length);
    for (let i = 0; i < arr.length; i += 3) {
      u[i] = Math.min(65535, Math.round(arr[i]));
      u[i + 1] = Math.max(0, Math.min(65535, Math.round(arr[i + 1] / world * 65535)));
      u[i + 2] = Math.max(0, Math.min(65535, Math.round(arr[i + 2] / world * 65535)));
    }
    actions[p] = b64(new Uint8Array(u.buffer));
  }
  const apm = {};
  for (const [p, arr] of Object.entries(an.apm)) if (slots.has(+p)) apm[p] = Array.from(arr, (v) => v || 0);
  return {
    json: JSON.stringify({ v: 1, duration: Math.round(an.durationSecs), players: players.map((p) => ({ slot: p.slot, name: p.name, color: p.color ?? 0, team: p.team, god: p.god })), events, actions, apm }),
    map: an.map ? drawMap(an, players) : '',
  };
}

// ── Rendering ──────────────────────────────────────────────────────────────
function iconHtml(icon, name, size = 32) {
  const label = esc(prettyName(name));
  if (icon && HAVE_ICON.has(icon)) return `<img class="ra-ic" src="${BASE}icons/${icon}.webp" width="${size}" height="${size}" alt="${label}" loading="lazy" />`;
  return `<span class="ra-ic ra-ic-txt" style="width:${size}px;height:${size}px">${esc(label.slice(0, 3))}</span>`;
}

export function renderAnalysis(el, stored) {
  const data = JSON.parse(stored.json);
  const players = data.players;
  const ev = data.events.map(([p, t, k, name, icon, n, minor]) => ({ p, t, kind: KIND_NAME[k], name, icon, n, minor }));
  const ps = players.slice().sort((a, b) => a.team - b.team || a.slot - b.slot);
  const minutes = Math.max(1, Math.ceil(data.duration / 60));

  el.innerHTML = `
    <div class="ra-ages">${ps.map((p) => {
      const ages = ev.filter((e) => e.p === p.slot && e.kind === 'age');
      const picks = ['Classical', 'Heroic', 'Mythic'].map((k) => {
        const a = ages.filter((x) => x.name.startsWith(k)).pop();
        return a ? `<span class="ra-age" title="${esc(prettyName(a.name))} at ${mmss(a.t)}">${iconHtml(a.icon, a.name, 22)}<b>${esc(prettyName(a.minor || a.name))}</b><span class="tiny">${mmss(a.t)}</span></span>` : '';
      }).join('');
      return `<div class="ra-agerow"><span class="ra-pname"><i style="background:${COLORS[p.color] || '#888'}"></i>${esc(p.name)}</span>${picks || '<span class="tiny">No age-ups</span>'}</div>`;
    }).join('')}</div>
    <div class="ra-tabs" role="tablist">
      <button class="ra-tab on" data-ra="timeline">Timeline</button>
      <button class="ra-tab" data-ra="map"${stored.map ? '' : ' disabled'}>Action map</button>
      <button class="ra-tab" data-ra="apm">APM</button>
    </div>
    <div class="ra-pane" data-pane="timeline">${timelineHtml(ev, ps, minutes)}</div>
    <div class="ra-pane" data-pane="map" hidden>${stored.map ? mapHtml(ps, minutes) : ''}</div>
    <div class="ra-pane" data-pane="apm" hidden>${apmHtml(data.apm, ps, minutes)}</div>
    <p class="tiny ra-note">Read from the player commands in the rec: these are orders when they were given (a queued unit can still be cancelled), not what the game confirmed.</p>`;

  el.querySelectorAll('.ra-tab').forEach((b) => b.addEventListener('click', () => {
    el.querySelectorAll('.ra-tab').forEach((x) => x.classList.toggle('on', x === b));
    el.querySelectorAll('.ra-pane').forEach((x) => { x.hidden = x.dataset.pane !== b.dataset.ra; });
    if (b.dataset.ra === 'map') startMap(el, stored, data, ps, minutes);
  }));
}

function timelineHtml(ev, ps, minutes) {
  const ROWS = [['age', 'Ages & powers', (e) => e.kind === 'age' || e.kind === 'power'], ['build', 'Buildings', (e) => e.kind === 'build'],
    ['train', 'Units', (e) => e.kind === 'train'], ['tech', 'Techs', (e) => e.kind === 'tech']];
  const head = `<div class="ra-tl-row ra-tl-head"><div class="ra-tl-label"></div>${Array.from({ length: minutes }, (_, m) => `<div class="ra-tl-min">${m}′</div>`).join('')}</div>`;
  const body = ps.map((p) => {
    const mine = ev.filter((e) => e.p === p.slot);
    return `<div class="ra-tl-player" style="--pc:${COLORS[p.color] || '#888'}"><div class="ra-tl-pname"><i></i>${esc(p.name)} <span class="tiny">${esc(p.god)}</span></div>
      ${ROWS.map(([key, label, f]) => {
        const rowEv = mine.filter(f);
        if (!rowEv.length) return '';
        const cells = Array.from({ length: minutes }, (_, m) => {
          const inMin = rowEv.filter((e) => Math.floor(e.t / 60) === m);
          const grouped = new Map();
          for (const e of inMin) { const g = grouped.get(e.name) || { e, n: 0, times: [] }; g.n += e.n || 1; g.times.push(mmss(e.t)); grouped.set(e.name, g); }
          return `<div class="ra-tl-cell">${[...grouped.values()].map(({ e, n, times }) =>
            `<span class="ra-tl-item ra-k-${e.kind}" title="${esc(prettyName(e.kind === 'age' ? e.name : e.name))} — ${times.slice(0, 6).join(', ')}${times.length > 6 ? '…' : ''}">${iconHtml(e.icon, e.name, 28)}${n > 1 ? `<b>${n}</b>` : ''}</span>`).join('')}</div>`;
        }).join('');
        return `<div class="ra-tl-row"><div class="ra-tl-label">${label}</div>${cells}</div>`;
      }).join('')}</div>`;
  }).join('');
  return `<div class="ra-tl" style="--mins:${minutes}">${head}${body}</div>`;
}

function apmHtml(apm, ps, minutes) {
  const W = 760, H = 180, P = 28;
  let max = 10; for (const p of ps) for (const v of apm[p.slot] || []) max = Math.max(max, v);
  const x = (m) => P + (m + 0.5) / minutes * (W - P - 8), y = (v) => H - 20 - v / max * (H - 36);
  const lines = ps.map((p) => {
    const arr = apm[p.slot] || [];
    const pts = Array.from({ length: minutes }, (_, m) => `${x(m).toFixed(1)},${y(arr[m] || 0).toFixed(1)}`).join(' ');
    return `<polyline points="${pts}" fill="none" stroke="${COLORS[p.color] || '#888'}" stroke-width="2.5" stroke-linejoin="round" />`;
  }).join('');
  const grid = [0, 0.5, 1].map((f) => `<line x1="${P}" x2="${W - 8}" y1="${y(max * f)}" y2="${y(max * f)}" class="ra-grid"/><text x="${P - 6}" y="${y(max * f) + 4}" text-anchor="end" class="ra-axis">${Math.round(max * f)}</text>`).join('');
  const xs = Array.from({ length: minutes }, (_, m) => m).filter((m) => m % 5 === 0).map((m) => `<text x="${x(m)}" y="${H - 4}" text-anchor="middle" class="ra-axis">${m}′</text>`).join('');
  return `<div class="ra-legend">${ps.map((p) => `<span><i style="background:${COLORS[p.color] || '#888'}"></i>${esc(p.name)}</span>`).join('')}</div>
    <svg class="ra-apm" viewBox="0 0 ${W} ${H}" role="img" aria-label="Actions per minute">${grid}${xs}${lines}</svg>
    <p class="tiny">Player actions per game minute (automatic commands like gather points and control groups not counted).</p>`;
}

function mapHtml(ps, minutes) {
  return `<div class="ra-map-wrap">
    <div class="ra-map"><canvas width="640" height="640" aria-label="Action map"></canvas></div>
    <div class="ra-map-ctrl stack" style="--gap:14px">
      <div class="ra-players">${ps.map((p) => `<label class="ra-pt"><input type="checkbox" checked data-p="${p.slot}"/><i style="background:${COLORS[p.color] || '#888'}"></i>${esc(p.name)}</label>`).join('')}</div>
      <label class="field small">Show<select data-ra-mode><option value="heat">Heatmap</option><option value="dots">Every command</option></select></label>
      <label class="field small">Window<select data-ra-win><option value="all">Whole game</option><option value="60">1 minute</option><option value="180" selected>3 minutes</option><option value="300">5 minutes</option></select></label>
      <div class="ra-time"><button class="btn sm" data-ra-play aria-label="Play">▶</button><input type="range" min="0" max="${minutes * 60}" value="${minutes * 60}" step="5" data-ra-t aria-label="Game time" /></div>
      <p class="ra-tlabel">${mmss(minutes * 60)}</p>
      <p class="tiny">Each dot is a command placed on the map: moves, attacks, gathering, buildings, god powers. Hot areas show where a player focused.</p>
    </div></div>`;
}

function startMap(el, stored, data, ps, minutes) {
  const cv = el.querySelector('.ra-map canvas'); if (!cv || cv.dataset.ready) return; cv.dataset.ready = '1';
  const g = cv.getContext('2d'); const bg = new Image(); bg.src = stored.map;
  const pts = {}; for (const p of ps) {
    const s = data.actions[p.slot]; if (!s) continue;
    const u8 = unb64(s); pts[p.slot] = new Uint16Array(u8.buffer, u8.byteOffset, u8.byteLength / 2);
  }
  const on = new Set(ps.map((p) => p.slot));
  const tInput = el.querySelector('[data-ra-t]'), tLabel = el.querySelector('.ra-tlabel');
  const modeSel = el.querySelector('[data-ra-mode]'), winSel = el.querySelector('[data-ra-win]');
  const heat = document.createElement('canvas'); heat.width = heat.height = 640; const hg = heat.getContext('2d');

  function draw() {
    const T = +tInput.value; const win = winSel.value === 'all' ? Infinity : +winSel.value; const from = T - win;
    tLabel.textContent = winSel.value === 'all' ? `0:00–${mmss(T)}` : `${mmss(Math.max(0, from))}–${mmss(T)}`;
    g.globalCompositeOperation = 'source-over'; g.globalAlpha = 1;
    g.drawImage(bg, 0, 0, 640, 640);
    g.fillStyle = modeSel.value === 'dots' ? 'rgba(0,0,0,.38)' : 'rgba(0,0,0,.55)'; g.fillRect(0, 0, 640, 640);
    for (const p of ps) {
      if (!on.has(p.slot) || !pts[p.slot]) continue;
      const a = pts[p.slot]; const col = COLORS[p.color] || '#fff';
      if (modeSel.value === 'dots') {
        g.fillStyle = col;
        for (let i = 0; i < a.length; i += 3) {
          const t = a[i]; if (t > T || t < from) continue;
          const age = Math.min(1, (T - t) / Math.max(30, Math.min(win, 600)));
          g.globalAlpha = 0.9 - age * 0.6;
          g.beginPath(); g.arc(a[i + 1] / 65535 * 640, 640 - a[i + 2] / 65535 * 640, 3.2, 0, 7); g.fill();
        }
        g.globalAlpha = 1;
      } else {
        hg.clearRect(0, 0, 640, 640);
        for (let i = 0; i < a.length; i += 3) {
          const t = a[i]; if (t > T || t < from) continue;
          const x = a[i + 1] / 65535 * 640, y = 640 - a[i + 2] / 65535 * 640;
          const gr = hg.createRadialGradient(x, y, 0, x, y, 24);
          gr.addColorStop(0, 'rgba(255,255,255,.34)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
          hg.fillStyle = gr; hg.fillRect(x - 24, y - 24, 48, 48);
        }
        hg.globalCompositeOperation = 'source-in'; hg.fillStyle = col; hg.fillRect(0, 0, 640, 640); hg.globalCompositeOperation = 'source-over';
        g.globalCompositeOperation = 'screen'; g.drawImage(heat, 0, 0); g.globalCompositeOperation = 'source-over';
      }
    }
  }
  bg.onload = draw;
  tInput.addEventListener('input', draw); modeSel.addEventListener('change', draw); winSel.addEventListener('change', draw);
  el.querySelectorAll('[data-p]').forEach((c) => c.addEventListener('change', () => { c.checked ? on.add(+c.dataset.p) : on.delete(+c.dataset.p); draw(); }));
  let timer = null; const play = el.querySelector('[data-ra-play]');
  play.addEventListener('click', () => {
    if (timer) { clearInterval(timer); timer = null; play.textContent = '▶'; return; }
    if (+tInput.value >= +tInput.max) tInput.value = 0;
    play.textContent = '❚❚';
    timer = setInterval(() => {
      tInput.value = Math.min(+tInput.max, +tInput.value + 10); draw();
      if (+tInput.value >= +tInput.max) { clearInterval(timer); timer = null; play.textContent = '▶'; }
    }, 60);
  });
}
