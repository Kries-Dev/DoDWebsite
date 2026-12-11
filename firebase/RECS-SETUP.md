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

## 1. Firebase project

Use the existing bracket project or a new one. Everything is stored under one key, `recrepo/`, so it won't touch bracket data.

1. **Upgrade to the Blaze plan.** Cloud Storage for Firebase needs Blaze since Feb 2026. At this size it stays inside the free allowance; set a budget alert (e.g. €5) in Google Cloud Billing to be safe.
2. **Authentication → Sign-in method:** turn on **Email/Password** and **Google**.
   Under **Settings → Authorized domains**, add `thedodclan.com` and `kries-dev.github.io`.
3. **Realtime Database:** paste the `recrepo` block from `database.rules.json` into your existing rules, inside `"rules": { … }` next to your bracket rules, and publish.
4. **Storage:** create the default bucket, then paste `storage.rules`. **Replace `REPLACE_WITH_YOUR_ADMIN_EMAIL@gmail.com`** with your admin email(s).
5. **Project settings → Your apps → Web app:** copy the config into `src/data/firebase.json`.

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
