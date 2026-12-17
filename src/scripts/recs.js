// Recorded games: browse, upload (with metadata read from the .mythrec), accounts and admin.
// Backend: Firebase Auth + Realtime Database (everything under /recrepo) + Cloud Storage.
import { initializeApp } from 'firebase/app';
import {
  getAuth, onAuthStateChanged, GoogleAuthProvider, signInWithPopup, createUserWithEmailAndPassword,
  signInWithEmailAndPassword, sendEmailVerification, sendPasswordResetEmail, signOut,
} from 'firebase/auth';
import { getDatabase, ref, onValue, get, update, push, remove, set, query, orderByChild, limitToLast, equalTo } from 'firebase/database';
import { getStorage, ref as sref, uploadBytesResumable, getDownloadURL, deleteObject, updateMetadata } from 'firebase/storage';
import cfg from '../data/firebase.json';
import MAPS from '../data/maps.json';
import { parseMythrec, fmtDuration } from '../lib/mythrec.js';
import { analyseMythrec } from '../lib/mythrec-analysis.js';
import { compactAnalysis, renderAnalysis } from '../lib/rec-analysis-view.js';

const BASE = import.meta.env.BASE_URL.endsWith('/') ? import.meta.env.BASE_URL : import.meta.env.BASE_URL + '/';
const ROOT = 'recrepo';
const configured = !!(cfg.apiKey && cfg.databaseURL);

// ── Firebase (once per page session) ────────────────────────────────────────
let auth, db, storage;
if (configured) {
  const app = initializeApp(cfg, 'recrepo');
  auth = getAuth(app); db = getDatabase(app); storage = getStorage(app);
}

// ── State ───────────────────────────────────────────────────────────────────
const S = {
  user: null, username: null, isAdmin: false, authReady: !configured,
  categories: {}, assigned: {}, recs: [], publicRecs: [], hiddenRecs: [], recsLoaded: !configured,
  assignmentsAll: {},
  parsed: null, file: null, uploading: false, dupe: null,
  filters: { q: '', cat: '', god: '', map: '', format: '', vis: '' },
  authMode: 'signin', msg: null,
};
const unsub = [];

// ── Helpers ─────────────────────────────────────────────────────────────────
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const godSlug = (g) => String(g || '').toLowerCase().replace(/[^a-z]/g, '');
// Map art comes from the DoD Draft map list (scripts/sync-maps.mjs). Match on letters+digits only,
// so "tundra", "rm_tundra", "Blue Lagoon" and "blue_lagoon" all find their map.
const mapNorm = (s) => String(s || '').toLowerCase().replace(/^rm_/, '').replace(/[^a-z0-9]/g, '');
const MAP_INDEX = new Map(); for (const m of MAPS) { MAP_INDEX.set(mapNorm(m.id), m); MAP_INDEX.set(mapNorm(m.name), m); }
const findMap = (key, name) => MAP_INDEX.get(mapNorm(key)) || MAP_INDEX.get(mapNorm(name)) || null;
const mapImgHtml = (key, name, big = false) => {
  const m = findMap(key, name);
  return m?.image ? `<img class="rr-mapimg${big ? ' big' : ''}" src="${BASE}${m.image.replace(/^\//, '')}" alt="${esc(m.name)} map" width="${big ? 132 : 72}" height="${big ? 132 : 72}" loading="lazy" />` : '';
};
const godImg = (g) => `${BASE}gods/${godSlug(g)}/portrait.webp`;
const emailKey = (e) => String(e || '').trim().toLowerCase().replaceAll('.', ',');
const keyEmail = (k) => k.replaceAll(',', '.');
const fmtDate = (ts) => new Date(ts).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
// AoM player colours (slot colour ids 1–12)
const COLORS = ['#888', '#2f6fdc', '#d63a2f', '#3aa64a', '#e3c832', '#3cc8d2', '#9a4fd0', '#9a9a9a', '#e8862a', '#e46fb0', '#7a4a1f', '#1f3f8f', '#5f8f2f'];
const isAssignedCat = (id) => S.assigned[id] && S.categories[id]?.active;
const usableCats = () => Object.entries(S.categories)
  .filter(([id, c]) => c.active && (c.open || isAssignedCat(id) || S.isAdmin))
  .sort(([ia, a], [ib, b]) => (isAssignedCat(ib) - isAssignedCat(ia)) || (b.createdAt || 0) - (a.createdAt || 0));
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);
async function sha1(s) {
  const buf = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function teamsOf(players) {
  const t = {}; for (const p of players || []) (t[p.team] ||= []).push(p);
  return Object.entries(t).sort(([a], [b]) => a - b);
}
function authError(e) {
  const c = e?.code || '';
  if (c.includes('invalid-credential') || c.includes('wrong-password') || c.includes('user-not-found')) return 'Email or password is wrong.';
  if (c.includes('email-already-in-use')) return 'That email already has an account — sign in instead.';
  if (c.includes('weak-password')) return 'Use at least 6 characters for the password.';
  if (c.includes('invalid-email')) return 'That email address doesn’t look right.';
  if (c.includes('popup-closed')) return 'The Google window was closed before signing in.';
  if (c.includes('PERMISSION_DENIED') || c.includes('permission-denied') || c.includes('unauthorized')) return 'Not allowed — check that your email is verified and the category is assigned to you.';
  return e?.message || String(e);
}

// Public recs live at recrepo/recs, hidden ones (admins + uploader only) at recrepo/hidden.
const recNode = (r) => (r.hidden ? 'hidden' : 'recs');
const anaNode = (r) => (r.hidden ? 'analysisHidden' : 'analysis');
function mergeRecs() {
  S.recs = [...S.publicRecs, ...S.hiddenRecs].sort((a, b) => (b.uploadedAt || 0) - (a.uploadedAt || 0));
}

// ── Data subscriptions ──────────────────────────────────────────────────────
function subscribePublic() {
  if (!configured) return;
  unsub.push(onValue(ref(db, `${ROOT}/categories`), (s) => { S.categories = s.val() || {}; renderAll(); }));
  unsub.push(onValue(query(ref(db, `${ROOT}/recs`), orderByChild('uploadedAt'), limitToLast(1000)), (s) => {
    const list = []; s.forEach((c) => { list.push({ id: c.key, ...c.val() }); });
    S.publicRecs = list; mergeRecs(); S.recsLoaded = true; renderBrowse(); openFromUrl();
  }));
}
let userUnsubs = [];
function subscribeUser(u) {
  userUnsubs.forEach((f) => f()); userUnsubs = [];
  S.username = null; S.isAdmin = false; S.assigned = {}; S.assignmentsAll = {};
  S.hiddenRecs = []; mergeRecs();
  if (!u) { S.authReady = true; renderAll(); return; }
  let hiddenUnsub = null;
  const watchHidden = (admin) => {
    if (hiddenUnsub) hiddenUnsub();
    const q = admin ? ref(db, `${ROOT}/hidden`) : query(ref(db, `${ROOT}/hidden`), orderByChild('uploaderUid'), equalTo(u.uid));
    hiddenUnsub = onValue(q, (s) => {
      const list = []; s.forEach((c) => { list.push({ id: c.key, ...c.val(), hidden: true }); });
      S.hiddenRecs = list; mergeRecs(); renderBrowse(); openFromUrl();
    }, () => { S.hiddenRecs = []; mergeRecs(); renderBrowse(); });
  };
  userUnsubs.push(() => hiddenUnsub && hiddenUnsub());
  let pending = 2;
  const done = () => { if (--pending <= 0) { S.authReady = true; } renderAll(); };
  userUnsubs.push(onValue(ref(db, `${ROOT}/users/${u.uid}/username`), (s) => { S.username = s.val(); done(); }, done));
  userUnsubs.push(onValue(ref(db, `${ROOT}/admins/${u.uid}`), (s) => {
    S.isAdmin = s.val() === true; done(); watchHidden(S.isAdmin);
    if (S.isAdmin) userUnsubs.push(onValue(ref(db, `${ROOT}/assignments`), (a) => { S.assignmentsAll = a.val() || {}; renderAdmin(); }));
  }, done));
  if (u.emailVerified && u.email) {
    userUnsubs.push(onValue(ref(db, `${ROOT}/assignments/${emailKey(u.email)}`), (s) => { S.assigned = s.val() || {}; renderUpload(); }, () => {}));
  }
}

// ── Rendering: account bar ──────────────────────────────────────────────────
function renderAccount() {
  const el = $('#rr-account'); if (!el) return;
  if (!configured) { el.innerHTML = ''; return; }
  if (!S.user) { el.innerHTML = `<button class="btn sm" data-act="goto-upload">Sign in</button>`; return; }
  el.innerHTML = `<span class="rr-who"><span class="tiny">Signed in as</span> <b>${esc(S.username || S.user.email)}</b>${S.isAdmin ? ' <span class="chip rr-admin-chip">Admin</span>' : ''}</span>
    <button class="btn sm" data-act="signout">Sign out</button>`;
  const at = $('#tab-admin'); if (at) at.hidden = !S.isAdmin;
}

// ── Rendering: browse ───────────────────────────────────────────────────────
function filterOptions() {
  const gods = new Set(), maps = new Set(), formats = new Set();
  for (const r of S.recs) { (r.players || []).forEach((p) => gods.add(p.god)); maps.add(r.map); formats.add(r.format); }
  return { gods: [...gods].sort(), maps: [...maps].sort(), formats: [...formats].sort() };
}
function renderFilters() {
  const el = $('#rr-filters'); if (!el) return;
  const o = filterOptions(); const f = S.filters;
  const opt = (v, cur, label = v) => `<option value="${esc(v)}"${v === cur ? ' selected' : ''}>${esc(label)}</option>`;
  const cats = Object.entries(S.categories).sort(([, a], [, b]) => (b.createdAt || 0) - (a.createdAt || 0));
  el.innerHTML = `
    <label class="field rr-q"><span>Search</span><input type="search" data-f="q" value="${esc(f.q)}" placeholder="Player, map or title" /></label>
    <label class="field"><span>Category</span><select data-f="cat"><option value="">All categories</option>${cats.map(([id, c]) => opt(id, f.cat, c.name)).join('')}</select></label>
    <label class="field"><span>God</span><select data-f="god"><option value="">All gods</option>${o.gods.map((g) => opt(g, f.god)).join('')}</select></label>
    <label class="field"><span>Map</span><select data-f="map"><option value="">All maps</option>${o.maps.map((m) => opt(m, f.map)).join('')}</select></label>
    <label class="field"><span>Format</span><select data-f="format"><option value="">All</option>${o.formats.map((m) => opt(m, f.format)).join('')}</select></label>
    ${S.hiddenRecs.length ? `<label class="field"><span>Visibility</span><select data-f="vis"><option value="">All</option>${opt('public', f.vis, 'Public only')}${opt('hidden', f.vis, 'Hidden only')}</select></label>` : ''}`;
}
function matches(r) {
  const f = S.filters;
  if (f.cat && r.category !== f.cat) return false;
  if (f.vis === 'hidden' && !r.hidden) return false;
  if (f.vis === 'public' && r.hidden) return false;
  if (f.map && r.map !== f.map) return false;
  if (f.format && r.format !== f.format) return false;
  if (f.god && !(r.players || []).some((p) => p.god === f.god)) return false;
  if (f.q) {
    const q = f.q.toLowerCase();
    const hay = [r.title, r.map, r.uploaderName, ...(r.players || []).map((p) => p.name)].join(' ').toLowerCase();
    if (!hay.includes(q)) return false;
  }
  return true;
}
function playerHtml(p, big = false) {
  return `<span class="rr-p${big ? ' big' : ''}">
    <img src="${godImg(p.god)}" alt="" width="${big ? 56 : 40}" height="${big ? 56 : 40}" loading="lazy" />
    <span class="rr-p-txt"><span class="rr-p-name"><i style="background:${COLORS[p.color] || '#888'}"></i>${esc(p.name)}</span><span class="rr-p-god">${esc(p.god)}</span></span>
  </span>`;
}
function teamsHtml(r, big = false) {
  return teamsOf(r.players).map(([t, ps]) => {
    const won = r.winnerTeam != null && Number(t) === Number(r.winnerTeam);
    return `<div class="rr-team${won ? ' won' : ''}">${won ? '<span class="rr-w" title="Winner">W</span>' : ''}${ps.map((p) => playerHtml(p, big)).join('')}</div>`;
  }).join('<span class="rr-vs">vs</span>');
}
function renderBrowse() {
  renderFilters();
  const el = $('#rr-list'); const count = $('#rr-count'); if (!el) return;
  if (!configured) {
    el.innerHTML = `<div class="rr-empty"><p class="h3">The repository isn’t connected yet</p><p class="muted">Fill in <code>databaseURL</code> in <code>src/data/firebase.json</code> (see <code>firebase/RECS-SETUP.md</code>). Until then, you can still open a rec in the Upload tab to read its details.</p></div>`;
    if (count) count.textContent = ''; return;
  }
  if (!S.recsLoaded) { el.innerHTML = `<div class="rr-empty muted">Loading recorded games…</div>`; return; }
  const list = S.recs.filter(matches);
  if (count) count.textContent = `${list.length} ${list.length === 1 ? 'game' : 'games'}`;
  if (!list.length) {
    el.innerHTML = `<div class="rr-empty"><p class="h3">${S.recs.length ? 'No games match these filters' : 'No recorded games yet'}</p><p class="muted">${S.recs.length ? 'Try clearing a filter.' : 'Be the first to upload one.'}</p></div>`;
    return;
  }
  el.innerHTML = list.map((r) => {
    const cat = S.categories[r.category];
    return `<article class="rr-row${r.hidden ? ' is-hidden' : ''}" data-open="${esc(r.id)}" tabindex="0" aria-label="${esc(r.title || r.map)}">
      <div class="rr-meta-row">
        ${mapImgHtml(r.mapKey, r.map)}
        <div class="rr-meta">
          <span class="rr-map">${esc(r.map)}</span>
          <span class="tiny">${esc(r.format)} · ${fmtDuration(r.durationSecs)}</span>
          ${cat ? `<span class="chip${cat.open ? '' : ' rr-tourney'}">${cat.open ? '' : '<span class="dot"></span>'}${esc(cat.name)}</span>` : ''}
          ${r.hidden ? '<span class="chip rr-hidden-chip" title="Only admins and the uploader can see this rec">Hidden</span>' : ''}
        </div>
      </div>
      <div class="rr-teams">${teamsHtml(r)}</div>
      <div class="rr-side">
        <span class="tiny">${fmtDate(r.uploadedAt)}<br>by ${esc(r.uploaderName)}</span>
        <button class="btn sm primary" data-dl="${esc(r.id)}">Download</button>
      </div>
    </article>`;
  }).join('');
}

// ── Detail dialog ───────────────────────────────────────────────────────────
function openRec(id) {
  const r = S.recs.find((x) => x.id === id); const dlg = $('#rr-dialog'); if (!r || !dlg) return;
  const cat = S.categories[r.category];
  const canEdit = S.user && (S.isAdmin || S.user.uid === r.uploaderUid);
  const catOpts = canEdit ? usableCats().concat(S.categories[r.category] && !usableCats().some(([i]) => i === r.category) ? [[r.category, S.categories[r.category]]] : []) : [];
  const winOpts = teamsOf(r.players).map(([t, ps]) => `<option value="${t}"${Number(r.winnerTeam) === Number(t) ? ' selected' : ''}>${esc(ps.map((p) => p.name).join(' + '))}</option>`).join('');
  $('#rr-dialog-body').innerHTML = `
    <div class="rr-title-row">${mapImgHtml(r.mapKey, r.map, true)}<div class="stack" style="--gap:14px">
      <p class="eyebrow">${cat ? esc(cat.name) : 'Recorded game'}${r.hidden ? ' · <span class="rr-hidden-txt">Hidden</span>' : ''}</p>
      <h2 class="h2">${esc(r.title || r.map)}</h2></div></div>
    <dl class="facts rr-facts">
      <div class="fact"><dt>Map</dt><dd>${esc(r.map)}</dd></div>
      <div class="fact"><dt>Format</dt><dd>${esc(r.format)}</dd></div>
      <div class="fact"><dt>Length</dt><dd>${fmtDuration(r.durationSecs)}</dd></div>
      <div class="fact"><dt>Game build</dt><dd>${esc(r.build || '—')}</dd></div>
    </dl>
    <div class="rr-detail-teams">${teamsOf(r.players).map(([t, ps]) => {
      const won = r.winnerTeam != null && Number(t) === Number(r.winnerTeam);
      return `<div class="rr-dteam${won ? ' won' : ''}"><p class="rr-dteam-h">${won ? 'Winner' : r.winnerTeam != null ? 'Defeated' : 'Team ' + (t > 99 ? '' : t)}</p>
        ${ps.map((p) => `<div class="rr-dplayer">${playerHtml(p, true)}<span class="tiny">${p.apm ? p.apm + ' APM' : ''}${p.resigned ? ` · resigned ${fmtDuration(p.resignTime || 0)}` : ''}</span></div>`).join('')}</div>`;
    }).join('<span class="rr-vs big">vs</span>')}</div>
    ${r.notes ? `<div class="prose rr-notes"><p>${esc(r.notes).replace(/\n/g, '<br>')}</p></div>` : ''}
    <section class="ra" id="rr-analysis" data-id="${esc(r.id)}"><p class="tiny">Loading game analysis…</p></section>
    <p class="tiny">Uploaded ${fmtDate(r.uploadedAt)} by ${esc(r.uploaderName)}${r.winnerSource === 'manual' ? ' · winner set by uploader' : r.winnerSource === 'resign' ? ' · winner read from the rec' : ''}</p>
    <div class="btns">
      <button class="btn primary" data-dl="${esc(r.id)}">Download .mythrec</button>
      <button class="btn" data-act="copy-link" data-id="${esc(r.id)}">Copy link</button>
    </div>
    ${canEdit ? `<details class="rr-edit"><summary>Edit${S.isAdmin && S.user.uid !== r.uploaderUid ? ' (admin)' : ''}</summary>
      <form class="stack rr-edit-form" data-id="${esc(r.id)}" style="--gap:16px">
        <label class="field">Title<input name="title" maxlength="120" value="${esc(r.title || '')}" /></label>
        <label class="field">Category<select name="category">${catOpts.map(([id, c]) => `<option value="${esc(id)}"${id === r.category ? ' selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
        <label class="field">Winner<select name="winner"><option value="">Unknown</option>${winOpts}</select></label>
        <label class="field">Notes<textarea name="notes" rows="3" maxlength="2000">${esc(r.notes || '')}</textarea></label>
        <label class="check"><input type="checkbox" name="hidden"${r.hidden ? ' checked' : ''} /> Hidden — only admins and the uploader can see this rec</label>
        <div class="btns"><button class="btn primary sm" type="submit">Save changes</button><button class="btn sm rr-danger" type="button" data-act="delete" data-id="${esc(r.id)}">Delete rec</button></div>
        <p class="rr-msg small" aria-live="polite"></p>
      </form></details>` : ''}`;
  if (!dlg.open) dlg.showModal();
  const u = new URL(location.href); u.searchParams.set('rec', id); history.replaceState(history.state, '', u);
  loadAnalysis(r, canEdit);
}
const analysisCache = {};
async function loadAnalysis(r, canEdit) {
  const box = $('#rr-analysis'); if (!box || !configured) return;
  try {
    let a = analysisCache[r.id];
    if (a === undefined) { const s = await withTimeout(get(ref(db, `${ROOT}/${anaNode(r)}/${r.id}`)), 10000); a = analysisCache[r.id] = s.val(); }
    if ($('#rr-analysis')?.dataset.id !== r.id) return;
    if (a?.json) { box.innerHTML = '<h3 class="h3">Game analysis</h3><div class="ra-body"></div>'; renderAnalysis(box.querySelector('.ra-body'), a); return; }
    box.innerHTML = canEdit
      ? `<div class="ra-missing"><p class="small">This rec was uploaded before game analysis existed. Pick the same .mythrec to add the timeline and action map.</p>
         <label class="btn sm">Add analysis<input type="file" accept=".mythrec" hidden data-add-analysis="${esc(r.id)}" /></label><p class="rr-msg small"></p></div>`
      : '';
  } catch (e) { box.innerHTML = `<p class="tiny">Couldn’t load the analysis (${esc(authError(e))}).</p>`; }
}
async function addAnalysis(id, file, input) {
  const r = S.recs.find((x) => x.id === id); const msg = input.closest('.ra-missing')?.querySelector('.rr-msg');
  try {
    if (msg) { msg.classList.add('ok'); msg.textContent = 'Reading the rec…'; }
    const buf = await file.arrayBuffer();
    const parsed = await parseMythrec(buf);
    const sig = await sha1(parsed.signature);
    if (r.signature && sig !== r.signature) throw new Error('That file is a different game than this rec.');
    const compact = compactAnalysis(await analyseMythrec(buf), parsed.players);
    await update(ref(db), { [`${ROOT}/${anaNode(r)}/${id}`]: { json: compact.json, map: compact.map || '' } });
    analysisCache[id] = compact; loadAnalysis(r, true);
  } catch (e) { if (msg) { msg.classList.remove('ok'); msg.textContent = authError(e); } }
}
let openedFromUrl = false;
function openFromUrl() {
  if (openedFromUrl) return;
  const id = new URL(location.href).searchParams.get('rec');
  if (id && S.recs.some((r) => r.id === id)) { openedFromUrl = true; openRec(id); }
}
async function download(id, btn) {
  const r = S.recs.find((x) => x.id === id); if (!r) return;
  const old = btn?.textContent; if (btn) btn.textContent = 'Preparing…';
  try {
    const url = await getDownloadURL(sref(storage, r.storagePath));
    const a = document.createElement('a'); a.href = url; a.rel = 'noopener'; document.body.appendChild(a); a.click(); a.remove();
  } catch (e) { alert('Could not get the file: ' + authError(e)); }
  if (btn) btn.textContent = old;
}

// ── Rendering: upload ───────────────────────────────────────────────────────
function authPanel() {
  const m = S.authMode;
  return `<div class="rr-auth card">
    <h3 class="h3">${m === 'register' ? 'Create an account' : m === 'reset' ? 'Reset your password' : 'Sign in to publish'}</h3>
    <p class="muted small">Anyone can open a rec here; publishing it to the repository needs an account.</p>
    ${m !== 'reset' ? `<button class="btn light" data-act="google">${googleIcon()} Continue with Google</button><p class="rr-or tiny">or with email</p>` : ''}
    <form class="stack rr-auth-form" style="--gap:14px">
      <label class="field">Email<input name="email" type="email" autocomplete="email" required /></label>
      ${m !== 'reset' ? `<label class="field">Password<input name="password" type="password" autocomplete="${m === 'register' ? 'new-password' : 'current-password'}" minlength="6" required /></label>` : ''}
      <button class="btn primary" type="submit">${m === 'register' ? 'Create account' : m === 'reset' ? 'Send reset link' : 'Sign in'}</button>
    </form>
    <p class="small rr-auth-links">
      ${m !== 'signin' ? '<button class="rr-link" data-mode="signin">I have an account</button>' : '<button class="rr-link" data-mode="register">Create an account</button>'}
      ${m !== 'reset' ? '<button class="rr-link" data-mode="reset">Forgot password?</button>' : ''}
    </p>
    ${S.msg ? `<p class="rr-msg small ${S.msg.ok ? 'ok' : ''}">${esc(S.msg.text)}</p>` : ''}
  </div>`;
}
const googleIcon = () => `<svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3 0 5.8 1.1 7.9 3l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3 0 5.8 1.1 7.9 3l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>`;

function gatePanel() {
  if (!configured) return `<div class="card rr-auth"><h3 class="h3">Publishing isn’t switched on yet</h3><p class="muted small">This page has no backend configured, so recs can be read but not stored.</p></div>`;
  if (!S.authReady) return `<div class="card rr-auth muted">Checking your account…</div>`;
  if (!S.user) return authPanel();
  if (!S.user.emailVerified) return `<div class="card rr-auth"><h3 class="h3">Verify your email</h3>
    <p class="muted small">We sent a link to <b>${esc(S.user.email)}</b>. Click it, then come back here.</p>
    <div class="btns"><button class="btn primary sm" data-act="verified">I’ve verified it</button><button class="btn sm" data-act="resend">Send the link again</button></div>
    ${S.msg ? `<p class="rr-msg small ${S.msg.ok ? 'ok' : ''}">${esc(S.msg.text)}</p>` : ''}</div>`;
  if (!S.username) return `<div class="card rr-auth"><h3 class="h3">Choose a username</h3>
    <p class="muted small">Shown next to every rec you upload. 3–20 characters: letters, numbers, _ or -. It can’t be changed later.</p>
    <form class="stack rr-user-form" style="--gap:14px"><label class="field">Username<input name="username" required minlength="3" maxlength="20" pattern="[A-Za-z0-9_\\-]{3,20}" autocomplete="nickname" /></label>
    <button class="btn primary" type="submit">Save username</button></form>
    ${S.msg ? `<p class="rr-msg small">${esc(S.msg.text)}</p>` : ''}</div>`;
  return null;
}

function renderUpload() {
  const el = $('#rr-upload'); if (!el) return;
  const p = S.parsed;
  const drop = `<label class="rr-drop${p ? ' compact' : ''}" for="rr-file">
      <input id="rr-file" type="file" accept=".mythrec" hidden />
      <span class="rr-drop-ico" aria-hidden="true">↥</span>
      <span><b>${p ? 'Choose a different rec' : 'Drop a .mythrec here'}</b><br><span class="muted small">${p ? esc(S.file?.name || '') : 'or click to browse — map, players, gods and the result are read straight from the file'}</span></span>
    </label>`;
  if (!p) { el.innerHTML = `<div class="rr-up-grid"><div>${drop}${S.parseError ? `<p class="rr-msg small">${esc(S.parseError)}</p>` : ''}</div>${gatePanel() || readyPanel()}</div>`; return; }

  const gate = gatePanel();
  const cats = configured ? usableCats() : [];
  const autoCat = cats.find(([id]) => isAssignedCat(id));
  const defaultTitle = teamsOf(p.players).map(([, ps]) => ps.map((x) => x.name).join(' + ')).join(' vs ') + ' — ' + p.map;
  const winOpts = teamsOf(p.players).map(([t, ps]) => `<option value="${t}"${Number(p.winnerTeam) === Number(t) ? ' selected' : ''}>${esc(ps.map((x) => x.name).join(' + '))}</option>`).join('');

  el.innerHTML = `<div class="rr-up-grid">
    <div class="stack" style="--gap:20px">
      ${drop}
      <div class="card rr-preview">
        <div class="rr-title-row">${mapImgHtml(p.mapKey, p.map, true)}<p class="eyebrow">Read from the file</p></div>
        <dl class="facts rr-facts">
          <div class="fact"><dt>Map</dt><dd>${esc(p.map)}</dd></div>
          <div class="fact"><dt>Format</dt><dd>${esc(p.format)}</dd></div>
          <div class="fact"><dt>Length</dt><dd>${fmtDuration(p.durationSecs)}</dd></div>
          <div class="fact"><dt>Build</dt><dd>${esc(p.build || '—')}</dd></div>
        </dl>
        <div class="rr-detail-teams">${teamsOf(p.players).map(([t, ps]) => {
          const won = p.winnerTeam != null && Number(t) === Number(p.winnerTeam);
          return `<div class="rr-dteam${won ? ' won' : ''}"><p class="rr-dteam-h">${won ? 'Winner' : p.winnerTeam != null ? 'Defeated' : 'Team'}</p>${ps.map((x) => `<div class="rr-dplayer">${playerHtml(x, true)}<span class="tiny">${x.apm ? x.apm + ' APM' : ''}${x.resigned ? ` · resigned ${fmtDuration(x.resignTime || 0)}` : ''}</span></div>`).join('')}</div>`;
        }).join('<span class="rr-vs big">vs</span>')}</div>
        ${p.warnings.length ? `<p class="rr-msg small">${esc(p.warnings.join(' '))}</p>` : ''}
      </div>
    </div>
    ${gate || `<form class="card stack rr-publish" style="--gap:16px">
      <h3 class="h3">Publish</h3>
      ${S.dupe ? `<p class="rr-msg small">This game looks like it’s already in the repository — <a href="?rec=${esc(S.dupe)}" data-open-link="${esc(S.dupe)}">view it</a>. You can still upload your copy.</p>` : ''}
      <label class="field">Title<input name="title" maxlength="120" value="${esc(defaultTitle)}" /></label>
      <label class="field">Category
        ${cats.length ? `<select name="category">${cats.map(([id, c]) => `<option value="${esc(id)}"${autoCat && autoCat[0] === id ? ' selected' : ''}>${esc(c.name)}${isAssignedCat(id) && !c.open ? ' (your tournament)' : ''}</option>`).join('')}</select>`
          : `<span class="muted small">No categories are open yet. An admin needs to create one.</span>`}
        ${autoCat ? `<span class="tiny">Filed under <b>${esc(autoCat[1].name)}</b> because your account is registered for it.</span>` : ''}
      </label>
      <label class="field">Winner<select name="winner"><option value="">Unknown</option>${winOpts}</select>
        <span class="tiny">${p.winnerSource === 'resign' ? 'Detected from the resign in the rec. Change it if that’s wrong.' : 'Couldn’t tell from the rec (nobody resigned). Pick one if you know.'}</span></label>
      <label class="field">Notes <span class="tiny">(optional)</span><textarea name="notes" rows="3" maxlength="2000" placeholder="Round, match, casting link…"></textarea></label>
      <label class="check"><input type="checkbox" name="hidden" /> Hidden — only admins and you can see this rec</label>
      <button class="btn primary" type="submit"${cats.length && !S.uploading ? '' : ' disabled'}>${S.uploading ? 'Uploading…' : 'Upload rec'}</button>
      <div class="rr-progress" hidden><span></span></div>
      <p class="rr-msg small" aria-live="polite">${S.msg ? esc(S.msg.text) : ''}</p>
    </form>`}
  </div>
  <div class="card ra rr-up-analysis" id="rr-up-analysis"><p class="tiny">Building timeline and action map…</p></div>`;
  readyPanelAfter();
}
function readyPanelAfter() {
  const box = $('#rr-up-analysis'); if (box && S.analysis) renderAnalysis(box, S.analysis);
}
function readyPanel() {
  const cats = usableCats().filter(([id]) => isAssignedCat(id));
  return `<div class="card rr-auth"><h3 class="h3">Ready to upload</h3>
    <p class="muted small">Pick a rec on the left. Title, players, gods, map, length and winner fill in by themselves.</p>
    ${cats.length ? `<p class="small">Your recs go to <b>${esc(cats[0][1].name)}</b> by default.</p>` : ''}</div>`;
}

// ── Rendering: admin ────────────────────────────────────────────────────────
function renderAdmin() {
  const el = $('#rr-admin'); if (!el) return;
  if (!S.isAdmin) { el.innerHTML = ''; return; }
  const counts = {}; for (const r of S.recs) counts[r.category] = (counts[r.category] || 0) + 1;
  const byCat = {};
  for (const [ek, cats] of Object.entries(S.assignmentsAll)) for (const c of Object.keys(cats || {})) (byCat[c] ||= []).push(keyEmail(ek));
  const cats = Object.entries(S.categories).sort(([, a], [, b]) => (b.createdAt || 0) - (a.createdAt || 0));
  el.innerHTML = `<div class="rr-admin-grid">
    <form class="card stack rr-cat-new" style="--gap:14px">
      <h3 class="h3">New category</h3>
      <label class="field">Name<input name="name" maxlength="60" required placeholder="MCL Season II" /></label>
      <label class="field">Description <span class="tiny">(optional)</span><input name="description" maxlength="200" /></label>
      <label class="check"><input type="checkbox" name="open" /> Open — anyone signed in can post here</label>
      <p class="tiny">Leave it closed for a tournament: only the emails you assign can post, and their uploads land here automatically.</p>
      <button class="btn primary sm" type="submit">Create category</button>
    </form>
    <div class="stack" style="--gap:16px">
      ${cats.length ? cats.map(([id, c]) => `<div class="card rr-cat" data-cat="${esc(id)}">
        <div class="rr-cat-head">
          <div><p class="card-title">${esc(c.name)}</p><p class="tiny">${counts[id] || 0} recs · ${c.open ? 'Open to everyone' : `${(byCat[id] || []).length} assigned`}${c.active ? '' : ' · Closed for uploads'}</p></div>
          <div class="btns">
            <button class="btn sm" data-act="cat-toggle" data-k="open">${c.open ? 'Make invite-only' : 'Open to everyone'}</button>
            <button class="btn sm" data-act="cat-toggle" data-k="active">${c.active ? 'Close uploads' : 'Reopen uploads'}</button>
          </div>
        </div>
        ${c.open ? '' : `<form class="rr-assign" data-cat="${esc(id)}">
          <label class="field">Assign players by email <span class="tiny">(one per line or comma-separated; Gmail or any email they register with)</span>
          <textarea name="emails" rows="2" placeholder="player@gmail.com"></textarea></label>
          <button class="btn sm primary" type="submit">Assign</button>
        </form>
        <ul class="rr-emails">${(byCat[id] || []).sort().map((e) => `<li>${esc(e)} <button class="rr-x" data-act="unassign" data-email="${esc(e)}" aria-label="Remove ${esc(e)}">×</button></li>`).join('') || '<li class="tiny">Nobody assigned yet.</li>'}</ul>`}
      </div>`).join('') : `<div class="card"><p class="h3">No categories yet</p><p class="muted small">Start with an open “Community” category so everyone can share recs.</p>
        <button class="btn primary sm" data-act="cat-default">Create “Community”</button></div>`}
    </div>
  </div>`;
}

function renderAll() { renderAccount(); renderBrowse(); renderUpload(); renderAdmin(); }

// ── Actions ─────────────────────────────────────────────────────────────────
async function handleFile(file) {
  if (!file) return;
  S.parseError = null; S.dupe = null; S.msg = null;
  if (!/\.mythrec$/i.test(file.name)) { S.parseError = 'That isn’t a .mythrec file.'; S.parsed = null; renderUpload(); return; }
  try {
    S.parsed = await parseMythrec(await file.arrayBuffer()); S.file = file;
    const known = findMap(S.parsed.mapKey, S.parsed.map); if (known) S.parsed.map = known.name;
    S.analysis = null;
    analyseMythrec(await file.arrayBuffer()).then((an) => {
      if (S.file !== file) return;
      S.analysis = compactAnalysis(an, S.parsed.players);
      const box = $('#rr-up-analysis'); if (box) renderAnalysis(box, S.analysis);
    }).catch((e) => { const box = $('#rr-up-analysis'); if (box) box.innerHTML = `<p class="tiny">Couldn’t build the analysis for this rec (${esc(e.message)}).</p>`; });
    if (configured) {
      const sig = await sha1(S.parsed.signature); S.parsed.sigKey = sig;
      try { const s = await withTimeout(get(ref(db, `${ROOT}/sigs/${sig}/recId`)), 4000); if (s.exists() && S.recs.some((r) => r.id === s.val())) S.dupe = s.val(); } catch {}
    }
  } catch (e) { S.parsed = null; S.parseError = 'Couldn’t read this rec: ' + e.message; }
  renderUpload();
}

async function publish(form) {
  const p = S.parsed; if (!p || S.uploading) return;
  const fd = new FormData(form);
  const category = fd.get('category'); const winner = fd.get('winner'); const hidden = fd.get('hidden') === 'on';
  const winnerTeam = winner === '' ? null : Number(winner);
  S.uploading = true; S.msg = null; renderUpload();
  const bar = $('.rr-progress'); const msg = $('.rr-publish .rr-msg');
  const recRef = push(ref(db, `${ROOT}/${hidden ? 'hidden' : 'recs'}`)); const id = recRef.key;
  const path = `${ROOT}/${S.user.uid}/${id}.mythrec`;
  const fileName = S.file.name.replace(/["\\]/g, '');
  try {
    bar.hidden = false;
    const task = uploadBytesResumable(sref(storage, path), S.file, {
      contentType: 'application/octet-stream', contentDisposition: `attachment; filename="${fileName}"`,
      customMetadata: { hidden: hidden ? 'true' : 'false' },
    });
    await new Promise((res, rej) => task.on('state_changed', (s) => { bar.firstElementChild.style.width = (100 * s.bytesTransferred / s.totalBytes).toFixed(1) + '%'; }, rej, res));
    const rec = {
      title: String(fd.get('title') || '').trim().slice(0, 120) || `${p.format} on ${p.map}`,
      notes: String(fd.get('notes') || '').trim().slice(0, 2000),
      map: p.map, mapKey: p.mapKey, format: p.format, durationSecs: Math.round(p.durationSecs), build: p.build || '',
      players: p.players.map((x) => ({ slot: x.slot, name: x.name, god: x.god, godId: x.godId, team: x.team, color: x.color ?? 0, apm: x.apm || 0, resigned: !!x.resigned, resignTime: x.resignTime || 0 })),
      winnerTeam, winnerSource: winnerTeam == null ? 'unknown' : (winnerTeam === p.winnerTeam && p.winnerSource === 'resign' ? 'resign' : 'manual'),
      category, uploaderUid: S.user.uid, uploaderName: S.username, uploadedAt: Date.now(),
      fileName, size: S.file.size, storagePath: path, signature: p.sigKey || '',
    };
    const upd = { [`${ROOT}/${hidden ? 'hidden' : 'recs'}/${id}`]: rec };
    if (S.analysis?.json) upd[`${ROOT}/${hidden ? 'analysisHidden' : 'analysis'}/${id}`] = { json: S.analysis.json, map: S.analysis.map || '' };
    if (p.sigKey && !S.dupe && !hidden) upd[`${ROOT}/sigs/${p.sigKey}`] = { recId: id, uid: S.user.uid };
    try { await update(ref(db), upd); }
    catch (e) { await deleteObject(sref(storage, path)).catch(() => {}); throw e; }
    S.parsed = null; S.file = null; S.uploading = false; S.msg = null;
    renderUpload();
    $('#tab-browse')?.click();
    setTimeout(() => openRec(id), 300);
  } catch (e) {
    S.uploading = false; renderUpload();
    const m = $('.rr-publish .rr-msg'); if (m) m.textContent = 'Upload failed: ' + authError(e);
  }
}

async function saveEdit(form) {
  const id = form.dataset.id; const r = S.recs.find((x) => x.id === id); if (!r) return;
  const fd = new FormData(form); const msg = form.querySelector('.rr-msg');
  const w = fd.get('winner'); const winnerTeam = w === '' ? null : Number(w);
  const hidden = fd.get('hidden') === 'on';
  const changes = {
    title: String(fd.get('title') || '').trim().slice(0, 120), notes: String(fd.get('notes') || '').trim().slice(0, 2000),
    category: fd.get('category'), winnerTeam,
    winnerSource: winnerTeam === r.winnerTeam ? (r.winnerSource || 'manual') : (winnerTeam == null ? 'unknown' : 'manual'),
  };
  try {
    if (hidden === !!r.hidden) {
      await update(ref(db, `${ROOT}/${recNode(r)}/${id}`), changes);
    } else {
      // Move between public and hidden: entry, analysis and duplicate marker in one write; label the file.
      const { id: _id, hidden: _h, ...stored } = r;
      const to = { ...r, hidden };
      const ana = (await get(ref(db, `${ROOT}/${anaNode(r)}/${id}`))).val();
      const upd = {
        [`${ROOT}/${recNode(to)}/${id}`]: { ...stored, ...changes },
        [`${ROOT}/${recNode(r)}/${id}`]: null,
      };
      if (ana) { upd[`${ROOT}/${anaNode(to)}/${id}`] = ana; upd[`${ROOT}/${anaNode(r)}/${id}`] = null; }
      if (r.signature) upd[`${ROOT}/sigs/${r.signature}`] = hidden ? null : { recId: id, uid: r.uploaderUid };
      if (hidden) await updateMetadata(sref(storage, r.storagePath), { customMetadata: { hidden: 'true' } });
      await update(ref(db), upd);
      if (!hidden) await updateMetadata(sref(storage, r.storagePath), { customMetadata: { hidden: 'false' } }).catch(() => {});
      delete analysisCache[id];
    }
    msg.textContent = 'Saved.'; msg.classList.add('ok');
    setTimeout(() => openRec(id), 400);
  } catch (e) { msg.textContent = authError(e); }
}

async function deleteRec(id) {
  const r = S.recs.find((x) => x.id === id); if (!r) return;
  if (!confirm(`Delete “${r.title || r.map}”? This removes the file too.`)) return;
  try {
    const upd = { [`${ROOT}/${recNode(r)}/${id}`]: null, [`${ROOT}/${anaNode(r)}/${id}`]: null };
    if (r.signature && !r.hidden) upd[`${ROOT}/sigs/${r.signature}`] = null;
    await update(ref(db), upd);
    await deleteObject(sref(storage, r.storagePath)).catch(() => {});
    $('#rr-dialog')?.close();
  } catch (e) { alert(authError(e)); }
}

// ── Events (delegated, bound once per page load) ────────────────────────────
function bind(root) {
  root.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-act],[data-dl],[data-open],[data-mode],[data-open-link]');
    if (!t) return;
    if (t.dataset.dl) { e.stopPropagation(); return download(t.dataset.dl, t); }
    if (t.dataset.openLink) { e.preventDefault(); return openRec(t.dataset.openLink); }
    if (t.dataset.open) return openRec(t.dataset.open);
    if (t.dataset.mode) { S.authMode = t.dataset.mode; S.msg = null; return renderUpload(); }
    const act = t.dataset.act;
    try {
      if (act === 'goto-upload') $('#tab-upload')?.click();
      if (act === 'signout') await signOut(auth);
      if (act === 'google') { S.msg = null; await signInWithPopup(auth, new GoogleAuthProvider()); }
      if (act === 'resend') { await sendEmailVerification(S.user); S.msg = { ok: true, text: 'Sent. Check your inbox (and spam).' }; renderUpload(); }
      if (act === 'verified') {
        await S.user.reload(); await S.user.getIdToken(true);
        S.user = auth.currentUser;
        if (!S.user.emailVerified) S.msg = { text: 'Not verified yet — open the link in the email first.' };
        else { S.msg = null; subscribeUser(S.user); }
        renderAll();
      }
      if (act === 'copy-link') {
        const u = new URL(location.href); u.hash = ''; u.searchParams.set('rec', t.dataset.id);
        await navigator.clipboard.writeText(u.href); t.textContent = 'Link copied';
      }
      if (act === 'delete') await deleteRec(t.dataset.id);
      if (act === 'cat-default') await set(push(ref(db, `${ROOT}/categories`)), { name: 'Community', description: 'Recs shared by anyone', open: true, active: true, createdAt: Date.now() });
      if (act === 'cat-toggle') {
        const id = t.closest('[data-cat]').dataset.cat; const k = t.dataset.k;
        await update(ref(db, `${ROOT}/categories/${id}`), { [k]: !S.categories[id][k] });
      }
      if (act === 'unassign') {
        const id = t.closest('[data-cat]').dataset.cat;
        await remove(ref(db, `${ROOT}/assignments/${emailKey(t.dataset.email)}/${id}`));
      }
    } catch (err) { S.msg = { text: authError(err) }; renderUpload(); if (act?.startsWith('cat') || act === 'unassign') alert(authError(err)); }
  });
  root.addEventListener('keydown', (e) => { const row = e.target.closest?.('[data-open]'); if (row && e.key === 'Enter') openRec(row.dataset.open); });
  root.addEventListener('input', (e) => {
    const f = e.target.dataset?.f; if (!f) return;
    S.filters[f] = e.target.value;
    if (f === 'q') { const pos = e.target.selectionStart; renderBrowse(); const i = $('[data-f="q"]'); i.focus(); i.setSelectionRange(pos, pos); }
    else renderBrowse();
  });
  root.addEventListener('change', (e) => {
    if (e.target.id === 'rr-file') handleFile(e.target.files[0]);
    if (e.target.dataset?.addAnalysis && e.target.files[0]) addAnalysis(e.target.dataset.addAnalysis, e.target.files[0], e.target);
  });
  root.addEventListener('dragover', (e) => { const d = e.target.closest?.('.rr-drop'); if (d) { e.preventDefault(); d.classList.add('over'); } });
  root.addEventListener('dragleave', (e) => { e.target.closest?.('.rr-drop')?.classList.remove('over'); });
  root.addEventListener('drop', (e) => { const d = e.target.closest?.('.rr-drop'); if (d) { e.preventDefault(); d.classList.remove('over'); handleFile(e.dataTransfer.files[0]); } });
  root.addEventListener('submit', async (e) => {
    const f = e.target; e.preventDefault();
    try {
      if (f.classList.contains('rr-auth-form')) {
        const em = f.email.value.trim(); const pw = f.password?.value;
        S.msg = null;
        if (S.authMode === 'register') { const c = await createUserWithEmailAndPassword(auth, em, pw); await sendEmailVerification(c.user); }
        else if (S.authMode === 'reset') { await sendPasswordResetEmail(auth, em); S.msg = { ok: true, text: 'If that email has an account, a reset link is on its way.' }; renderUpload(); }
        else await signInWithEmailAndPassword(auth, em, pw);
      }
      if (f.classList.contains('rr-user-form')) {
        const name = f.username.value.trim(); const key = name.toLowerCase();
        if (!/^[a-z0-9_-]{3,20}$/.test(key)) throw new Error('Use 3–20 letters, numbers, _ or -.');
        const taken = await get(ref(db, `${ROOT}/usernames/${key}`));
        if (taken.exists()) throw new Error('That username is taken.');
        await update(ref(db), {
          [`${ROOT}/usernames/${key}`]: S.user.uid,
          [`${ROOT}/users/${S.user.uid}`]: { username: name, email: S.user.email, createdAt: Date.now() },
        });
        S.msg = null;
      }
      if (f.classList.contains('rr-publish')) await publish(f);
      if (f.classList.contains('rr-edit-form')) await saveEdit(f);
      if (f.classList.contains('rr-cat-new')) {
        await set(push(ref(db, `${ROOT}/categories`)), {
          name: f.name.value.trim(), description: f.description.value.trim(), open: f.open.checked, active: true, createdAt: Date.now(),
        });
        f.reset();
      }
      if (f.classList.contains('rr-assign')) {
        const id = f.dataset.cat;
        const emails = f.emails.value.split(/[\s,;]+/).map((x) => x.trim().toLowerCase()).filter((x) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x));
        if (!emails.length) throw new Error('No valid email addresses found.');
        const upd = {}; for (const em of emails) upd[`${ROOT}/assignments/${emailKey(em)}/${id}`] = true;
        await update(ref(db), upd); f.reset();
      }
    } catch (err) {
      S.msg = { text: authError(err) };
      if (f.classList.contains('rr-assign') || f.classList.contains('rr-cat-new')) alert(authError(err)); else renderUpload();
    }
  });
}

// ── Boot ────────────────────────────────────────────────────────────────────
let started = false;
function boot() {
  const root = $('#rr-root'); if (!root || root.dataset.ready) return;
  root.dataset.ready = '1';
  bind(root);
  const dlg = $('#rr-dialog');
  dlg?.addEventListener('close', () => { const u = new URL(location.href); u.searchParams.delete('rec'); history.replaceState(history.state, '', u); });
  dlg?.addEventListener('click', (e) => { if (e.target === dlg || e.target.closest('[data-act="close"]')) dlg.close(); });
  if (configured && !started) {
    started = true;
    subscribePublic();
    onAuthStateChanged(auth, (u) => { S.user = u; S.authReady = false; S.msg = null; subscribeUser(u); });
  }
  renderAll();
  openFromUrl();
}
document.addEventListener('astro:page-load', boot);
