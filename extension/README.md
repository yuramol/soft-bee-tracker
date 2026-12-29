# Time Tracker by Soft Bee (Chrome extension)

Chrome extension for Soft Bee Tracker. It signs in through the local site, keeps its own session, and shows a tracker button on every page. From the floating button you can start, pause/resume, stop-and-save, or discard a live timer. Only one live timer can run at a time.

The background worker polls the active timer about once a minute and also refetches when the FAB opens or the tab gains focus, so stopping a timer on the site clears it in the extension. Mutations re-check the current DB state before applying.

## Load it locally

1. Run the app at `http://localhost:3000` and the local Supabase stack (`yarn sb:start`).
2. Copy `extension/.env.example` to `extension/.env`.
3. Set `VITE_SUPABASE_ANON_KEY` to the publishable key from `yarn sb:status`. Do not put the secret key here, and do not commit `.env`.
4. From the repo root:

```sh
yarn workspace soft-bee-tracker-extension build
```

5. Open `chrome://extensions`, turn on Developer mode, and choose **Load unpacked**.
6. Select the `extension/dist` folder.
7. Open the extension popup and choose **Log in**. Sign in on the site. The tab should land on `/extension/auth` and say the extension is connected.
8. Open any other page. The button sits at the bottom right. Click it to open the tracker strip.
9. Choose **Start**, pick a project, and optionally add a description. Use **Pause timer** / **Resume timer**, then **Stop and save** to review and save the entry.

### Shared-dev build (Vercel preview)

1. Copy `extension/.env.example` to `extension/.env.dev` (or edit the existing `.env.dev`).
2. Point `VITE_SUPABASE_URL` at shared-dev Supabase `https://rrldpryctmbukzetxtjm.supabase.co` and `VITE_APP_ORIGIN` at `https://soft-bee-tracker-git-dev-yuramols-projects.vercel.app`.
3. Set `VITE_SUPABASE_ANON_KEY` to that project's publishable key (Dashboard → Settings → API Keys). Never the secret key.
4. Build with:

```sh
yarn workspace soft-bee-tracker-extension build:dev
```

5. Load/reload `extension/dist` in Chrome. Log in via the Vercel preview site (`/extension/auth`).

Rebuild and click **Reload** on the extension card after changing `.env` / `.env.dev` or the extension source. `yarn workspace soft-bee-tracker-extension dev` rebuilds while you work; load the same `dist` folder.

## Isolation from websites

The floating button runs inside pages that may be hostile, so it is split in two:

- **Button** (`src/content`): sits in a closed shadow root that ignores events made by scripts. It shows no names or projects.
- **Panel** (`src/panel`): the strip and its dialogs run in an iframe on the extension's own origin. A website can't read it, click in it with a script, or see what is typed there.

Any website can embed the panel page, so it stays empty until the content script confirms a one-time token that only its own iframe receives. Keep account and timer data out of `src/content`.

Content scripts share a process with the website, so the worker trusts them the least. They get two flags (signed out, tracking) and every other request from them is refused. The extension session in `chrome.storage.local` is closed to them, so the button keeps its position and visibility in `chrome.storage.sync`.

The panel's buttons work only while the whole strip or dialog is visible (`use-cover-guard.ts`), so a website can't hide them under something else and collect real clicks. They also wait 250 ms after the panel opens, after the user returns to the tab and after a cover is gone. Opening or closing a dialog starts no wait, but the second click of a double-click is ignored then. For up to 300 ms after a dialog closes, a new cover over the strip can go unnoticed. A cookie banner over the panel has the same effect; the popup always works. Mark a button `data-harmless` if a tricked click on it can't hurt.

A website can still remove, move or cover the button, or draw a fake one.

## Session

The site keeps its refresh token in its own cookies. `/extension/auth` asks the server for a one-time sign-in hash, and the extension exchanges that for a separate session in `chrome.storage.local`. Each side refreshes its own token.

**Log out** in the popup revokes only the extension session, so the website stays signed in. Inside the extension only the popup can log out. The site can also ask for it: signing out on the website signs the extension out too, and `/extension/auth` does the same for a refused agent.

Agent accounts can't use the extension. `/extension/auth` refuses an agent and signs the extension out, and the extension drops an agent session if it ever holds one.

An extension that previously stored the website refresh token deletes that copy on launch without refreshing it. Open `/extension/auth` once to connect again.
