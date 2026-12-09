# Review Center — static site + real content store (Cloudflare Pages)

The site is Ahmed's own HTML/CSS/JS (Arabic RTL, navy/ivory), with one change: the
publications and journal issues are no longer hardcoded. They are read at runtime from
`content/index.json` in a GitHub repository, and PDFs/covers are stored as files in
`media/`. The admin panel inside the page writes to that repository.

Nothing at runtime needs a Cloudflare binding (no R2, no KV). The only server-side piece
is an optional Pages Function that holds the write token so the browser never sees it.

## Files

```
index.html                 the site (his design, unchanged look and motion)
app.js                     site logic + admin panel logic
config.js                  owner/repo/branch/api for the content store
content/index.json         the content index: { version, site:{...}, items:[...] }
media/                     uploaded PDFs and cover images land here (empty at first)
functions/api/[[path]].js  optional admin API: /state /login /logout /site /item /delete /upload
_headers                   cache policy: no-store for index.html, app.js, config.js
favicon.ico                multi-size tab icon (16/32/48)
favicon-16.png             tab icon, tighter crop of the R for legibility at 16px
favicon-32.png             tab icon
favicon-48.png             tab icon
apple-touch-icon.png       180x180, white background for the iOS mask
mark.png                   the square R + globe mark used in the site header (256px)
og-image.png               1200x630 link preview
DEPLOY.md                  this file
```

## Branding assets

The header shows `mark.png` next to the centre name, and the footer and intro keep the full
lockup that is embedded in `app.js` (`var LOGO`). The icons and the preview image were cut
from that same lockup, so replacing the logo means regenerating `mark.png`, the four
favicon files, `apple-touch-icon.png` and `og-image.png` together.

`og:image`, `og:url` and the Twitter card point at the absolute URL
`https://review-center-4iy.pages.dev/`. If the project is renamed or a custom domain is
added, update those five lines in the `<head>` of `index.html` or the preview card will
point at the old host.

The admin drawer has a sign-out control under the tabs, visible in all three tabs. It calls
`RC.logout()`, which clears the cookie (server mode) or the stored token (token mode) and then
asks `/api/state` who it is. The sign-out only counts when the server answers `admin:false`; on
a failed request it retries once, and if the session still survives it shows the error in the
outbar instead of pretending to be signed out. On success the page is reloaded into a fresh
document, so no in-memory admin state (or back/forward-cached copy of the page) can reopen the
panel without the password.

`_headers` marks `index.html`, `app.js` and `config.js` as `no-store`: a phone that kept an
older `app.js` would otherwise show a panel built before the sign-out control existed, and no
amount of tapping would get out of it.

`content/index.json` ships with two placeholder items so the page is not empty on first
look. They are meant to be deleted from the panel.

## How it works

- Visitors: `index.html` loads `app.js`, which reads `content/index.json` from
  `https://raw.githubusercontent.com/<owner>/<repo>/<branch>/content/index.json`
  (cache-busted), falling back to jsDelivr and then to the local `content/index.json`.
  Media URLs point at `raw.githubusercontent.com` with a jsDelivr fallback.
- Admin, server mode (recommended): if `/api/state` answers `configured: true`, the gear
  opens a password prompt. `POST /api/login` checks `env.ADMIN_PASSWORD` and sets an
  HttpOnly, Secure cookie (180 days) holding an HMAC of the password. Every write then
  goes through the Function, which commits to GitHub with `env.GITHUB_TOKEN`. The token
  never reaches the browser.
- Admin, token mode (fallback): if the Function is missing or not configured, the same
  drawer asks for a GitHub token instead of a password. The token is kept in that
  browser's localStorage and the page writes to the GitHub Contents API directly.
- Either way the page reloads the index after every save, so what he saves is what
  visitors see, within seconds.

## Deploy steps

1. Create a **public** GitHub repository (suggested: `ahmedsameh1600/review-center`,
   branch `main`). It must be public: the visitor listing is read from
   raw.githubusercontent.com.
2. Push the contents of this folder to the repo root (keep `functions/` and `content/`).
   Check `config.js` matches the repo you used:
   `owner: 'ahmedsameh1600'`, `repo: 'review-center'`, `branch: 'main'`.
3. Cloudflare Pages → Create project → connect that GitHub repo.
   Framework preset: **None**. Build command: **empty**. Build output directory: **/**
   (the repo root is already static). Deploy.
4. Create a fine-grained GitHub token: repository access limited to that one repo,
   permission **Contents: Read and write**. Nothing else.
5. Pages project → Settings → Variables and Secrets (Production, and Preview if you
   want the preview URL to work too):
   - `ADMIN_PASSWORD` = a password Ahmed chooses (tell it to him over a channel he
     controls, or let him set it himself and tell you nothing)
   - `GITHUB_TOKEN` = the fine-grained token from step 4 (mark as **secret**)
   - `GITHUB_OWNER` = `ahmedsameh1600`
   - `GITHUB_REPO` = `review-center`
   - `GITHUB_BRANCH` = `main`
6. Redeploy (env changes need a new deployment to reach the Function).

If step 5 is skipped the site still works and still shows content; only the admin falls
back to the one-time token paste described below.

## Verify after deploy

1. `https://<project>.pages.dev/api/state` → `{"admin":false,"configured":true,...}`
   (`configured:false` means an env var is missing or the deployment predates it).
2. Open the site, tap the gear (bottom right), enter the password → the admin drawer opens
   with three tabs.
3. Add one test publication with a small PDF and a cover image → it appears in the list
   immediately and in `content/index.json` in the repo, with the two files under `media/`.
4. Open the same URL in a private window (not signed in): the test item is visible, the
   PDF opens, the cover shows.
5. Delete the test item from the panel → it disappears from the list and from the index.

## Limits worth knowing

- raw.githubusercontent caches for a few minutes. A brand new item may take up to ~5
  minutes to appear in a fresh browser; the admin's own view updates immediately.
- The Pages deployment rebuilds on each commit; that does not affect the listing (read
  from raw) but it is what makes `/media/<file>` available on the site's own domain.
- Uploads are capped at 12 MB per file by the Function. For bigger files, raise
  `MAX_UPLOAD` in `functions/api/[[path]].js`, or use token mode.
- The cookie is per browser and lasts 180 days; `POST /api/logout` clears it.
- No secret is ever in the repository: the password hash is computed from the env var at
  request time, and the GitHub token only exists in Pages environment variables.

## Rollback

The site is static. Reverting `content/index.json` (or any commit) in the repo restores
the previous content; deleting the Pages project removes the site.
