# Recorded games (/recs/) — setup

The page works without a backend: anyone can drop a `.mythrec` in the Upload tab and see what's in it.
To let people store and download recs, connect Firebase once.

## What's read from a .mythrec (no game needed)

`src/lib/mythrec.js` reads it in the browser:

| Field | Where it comes from |
| --- | --- |
| Map, players, teams, gods, player colours, random-god flag | Game settings block (zlib-compressed header after `l33t`) |
| Game build (e.g. 608707) | `AoMRT.exe <build>` string in the header |
| Length | Number of game ticks (u32 at byte 23) ÷ 20 |
| Who resigned and when → winner | Resign commands in the action stream |
| Actions per minute | Player commands in the action stream (auto/bookkeeping commands excluded) |

The winner is only known when someone resigned. If nobody did (disconnect, game left open), the uploader picks it.
God ids 1–23 are hard-coded in `GODS` — if a patch adds a god, add it there.

## 1. Firebase project — DoD Draft (`boxwood-plating-368522`) — done 11 Dec 2026

The project belongs to the Google account stoephoertje27@gmail.com (second account in Chrome, `/u/1/`).
The draft only uses Firestore; the recs use separate products in the same project, so draft data and rules are untouched.

- **Realtime Database:** `https://boxwood-plating-368522-default-rtdb.europe-west1.firebasedatabase.app` (Belgium).
  Rules from `database.rules.json` are published.
- **Storage:** default bucket `boxwood-plating-368522.firebasestorage.app` in US-EAST1 (the no-cost location).
  Rules from `storage.rules` are published, with stoephoertje27@gmail.com as admin.
- **Authentication:** Google (was already on) and Email/Password are enabled. Authorized domains include
  `thedodclan.com`, `www.thedodclan.com` and `kries-dev.github.io`.
- **API key:** the website has its own key, "DoD website (recs)" (Google Cloud → APIs & Services → Credentials).
  It is limited to `https://thedodclan.com/*`, `https://www.thedodclan.com/*`, `https://kries-dev.github.io/*`,
  `https://boxwood-plating-368522.firebaseapp.com/*` (Google sign-in pop-up runs there; without it you get "The requested action is invalid") and
  `http://localhost:4321/*`, and to Identity Toolkit, Token Service, Cloud Storage for Firebase and Firebase Installations.
  The draft's "Browser key (auto created by Firebase)" is untouched: it also carries Gemini usage, and editing it in the
  console would drop that. If the site moves to another domain, add it to the website key, not the draft key.

## Hidden recs

Ticking "Hidden" when uploading (or later in Edit) keeps a rec visible only to admins and its uploader.
- Database: hidden recs live at `recrepo/hidden/{id}` and their analysis at `recrepo/analysisHidden/{id}`.
  Admins can read all of them; anyone else only their own (the page asks for `orderBy uploaderUid = me`).
- File: stays at the same Storage path but gets custom metadata `hidden = true`; the storage rules then only
  let the uploader or an admin download it.
- Hiding/unhiding moves the entry and analysis between the two sections in one write and relabels the file.
- Hidden recs are left out of the duplicate warning.
- A download link someone already fetched while the rec was public keeps working; hiding stops new ones.

## Game analysis (timeline, action map, APM)

When a rec is uploaded, the uploader's browser reads the whole file (`src/lib/mythrec-analysis.js`):
the starting map (terrain, water, heights, objects) and every player command with its time, what it was
and where on the map. `src/lib/rec-analysis-view.js` turns that into a small JSON + a drawn map image,
stored at `recrepo/analysis/{recId}` (~100–200 KB) and shown in the game details for everyone.
Recs uploaded before this existed show an "Add analysis" button to the uploader and admins (pick the same file).

### Icons

The rec names the exact icon for every unit, building, tech and god power. `src/data/icon-catalog.json` lists
all of them (1,479). Copy them from BuildOrders with:

```bash
node scripts/sync-icons.mjs ../BuildOrders   # → public/icons/*.webp, src/data/icons-missing.json
```

Icons still missing are listed in `src/data/icons-missing.json`; add the PNG with that name to
BuildOrders/Icons and run it again. Without an icon the timeline shows a short text label.

## Map images

`scripts/sync-maps.mjs` copies the map list and images from the DoD Draft (`src/data/maps.ts` there) into
`public/maps/*.webp` and `src/data/maps.json`. After you add maps to the draft, run:

```bash
node scripts/sync-maps.mjs ../DoDDraft   # path to your local DoDDraft clone; --force re-downloads all
```

A rec whose map isn't in the list still uploads; it just shows no picture.

## 2. Make yourself admin

1. Open the site, go to Upload, sign in with Google and pick a username.
2. Firebase console → Authentication → Users: copy your **User UID**.
3. Realtime Database: add `recrepo/admins/<your UID>` = `true` (boolean).
4. Reload the page; an **Admin** tab appears. Click **Create "Community"** to open uploads for everyone.

## 3. Tournament categories

Admin tab → **New category**, e.g. "MCL Season II", left **closed** (not open).
Paste the players' emails (Gmail or whatever they register with) and click **Assign**.

- When an assigned player uploads, the category is pre-selected and the form says why.
- Only assigned emails (with a verified address) can post into a closed category. The database rules enforce this, not just the page.
- You can assign emails before people register.
- **Close uploads** when the tournament ends; its recs stay visible.

## Data model (`recrepo/`)

```
admins/{uid}: true                          set by hand in the console
categories/{id}: {name, description, open, active, createdAt}
assignments/{email with . → ,}/{categoryId}: true
users/{uid}: {username, email, createdAt}   username can't change after it's set
usernames/{lowercase}: uid                  keeps usernames unique
recs/{id}: {title, notes, map, format, durationSecs, build, players[], winnerTeam,
            winnerSource, category, uploaderUid, uploaderName, uploadedAt,
            fileName, size, storagePath, signature}
sigs/{sha1}: {recId, uid}                   used to warn about duplicates (the same game uploaded twice)
```

Files: Storage `recrepo/{uid}/{recId}.mythrec` (max 40 MB). Downloads keep the original file name.
