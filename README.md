# ShadowDL

A public, ytmp3-style video/audio downloader that runs **yt-dlp in the visitor's
browser** — extraction, downloading and MP3/MP4 conversion happen on the user's
device via [@project516/yt-dlp-wasm](https://github.com/Project516/yt-dlp-wasm)
(Pyodide + ffmpeg.wasm). Hosted on Vercel; the only server piece is a small
CORS relay function. No accounts, no PIN, no file storage.

**Live version: v1.6.1** (badge + changelog are on the site itself).

## Features

- Paste a link → analyze → metadata card (thumbnail, title, uploader, duration)
- Quick presets: Best MP4, 1080p/720p/480p/360p MP4, video-only, MP3
  320/256/192/128 kbps (with an honest note that source audio caps real
  quality), original audio
- **All qualities**: every real format the site offers, grouped as
  Video + Audio / Video — best audio added / Audio only, each row showing
  quality, resolution, container, codec, bitrate, size and format id.
  Tapping a row downloads exactly that format (video-only rows merge with
  best audio into MP4 or MKV depending on codec). Queue/playlist downloads
  keep using the Quick presets
- Estimated file sizes per preset, live progress (% / speed / ETA), cancel
- Multi-link queue (one link per line, sequential, per-item status)
- Paste-from-clipboard, drag-and-drop links, playlist support (downloads all items)
- Subtitles: download as file or embed into MP4; MP3 cover art + metadata tags
- Thumbnail download; Web Share for finished files; screen wake-lock while working
- Optional `cookies.txt` import for sign-in-only content — kept in tab memory
  only, never stored
- Local download history (browser only), plain-language errors + technical log
- Installable PWA with Android share target ("Share → ShadowDL")
- OPFS storage for large files with automatic in-memory fallback

## Architecture

```
Browser (visitor's device)                 Vercel
┌───────────────────────────────┐          ┌──────────────────────────┐
│ Vite static site              │          │ Static hosting (dist/)   │
│ yt-dlp-wasm (Pyodide worker)  │ ───────▶ │ /api/proxy  CORS relay   │
│ ffmpeg.wasm (merge / MP3)     │  relay   │ (streams bytes, no store)│
│ OPFS / memory file storage    │          └──────────────────────────┘
└───────────────────────────────┘
        │  Pyodide + ffmpeg core load from jsDelivr CDN (package defaults)
```

Browsers cannot read most sites cross-origin (CORS), so yt-dlp-wasm sends its
requests through `/api/proxy`, which implements the yt-dlp-wasm cors-proxy
protocol (`X-Ytdlp-Headers` in; `X-Ytdlp-Status` / `X-Ytdlp-Reason` /
`X-Ytdlp-Response-Headers` out; redirects passed through as data). The relay
only forwards bytes — it never runs yt-dlp or ffmpeg and stores nothing.

The 15 MB engine snapshot (`snapshot.bin`) is copied into the build output by
a small Vite plugin (the package's exports map doesn't expose `dist/*`, so it
can't be `?url`-imported) and passed as `snapshotURL`. Vite also emits the
package's own fallback copy under `dist/assets/`; only the explicit
`/ytdlp/snapshot.bin` is fetched, so the duplicate costs deploy size only.

No COOP/COEP headers are set: JSPI and OPFS don't need cross-origin isolation,
and COEP would break cross-origin thumbnails and the jsDelivr engine loads.

## Proxy security (public site, no PIN)

`/api/proxy` is same-origin only (Origin/Referer host must match), allows only
http/https, refuses private/loopback/link-local/metadata targets by hostname
**and** resolved IP, caps request bodies at 10 MB, strips hop-by-hop headers,
rate-limits per IP (best effort, in-memory), and never caches responses.

⚠️ **A public relay can still be abused** by anyone who loads the site (the
same-origin check stops other websites, not determined users), and every
relayed byte counts against the Vercel account's bandwidth (~100 GB/month on
the Hobby plan). If abuse becomes a problem, add a PIN later:

1. Set `SHADOWDL_PROXY_KEY` in Vercel → Project → Settings → Environment
   Variables (the relay then requires that value in the `X-Ytdlp-Key` header).
2. Add a PIN field to the site and pass it as `corsProxyKey` to `createYtDlp()`.

## Local development

```bash
npm install
npm run dev     # Vite dev server; /ytdlp/snapshot.bin is served from node_modules
npm test        # proxy handler + format grouping/labelling tests
npm run build   # production build into dist/ (includes ytdlp/snapshot.bin)
```

Note: `/api/proxy` is a Vercel Function, so plain `vite dev` cannot run it —
use `vercel dev` for the full flow locally, or test on a Vercel preview deploy.

## Deploy to Vercel

1. Push this repo to GitHub (`shadowninja024/shadow-dl`, public).
2. Vercel dashboard → **Add New → Project** → import `shadow-dl`.
3. Framework preset **Vite** is auto-detected (`vercel.json` already sets
   build command, output directory, and the proxy function's 300 s limit).
4. **No environment variables are needed.** Deploy.

Every later push to `main` auto-deploys. Bump the version badge in
`index.html`, add a dated changelog entry there, and update `package.json`
version in the same push.

## Limits & known issues

- **First load ~20 MB** (Pyodide + snapshot; ffmpeg core ~10 MB more on first
  conversion), cached afterwards by the browser/service worker.
- **Browser requirement:** JavaScript Promise Integration (JSPI) — current
  Chrome/Brave (137+), Firefox (153+) or Safari (27+). Older browsers get a
  clear error message.
- **Phone memory/storage:** long or 4K downloads can fail on low-end devices;
  OPFS helps but a merge still needs roughly 2× the result size free.
- **YouTube bot checks:** requests leave from Vercel's datacenter IPs, so
  YouTube may sometimes answer "sign in to confirm you're not a bot".
  Retrying, another quality, or loading cookies can help; there is no
  guaranteed fix on a serverless relay.
- **DRM content cannot be downloaded.** Some yt-dlp features don't exist in
  the browser build (impersonation, websockets, `--cookies-from-browser`).
- Trim/clip (start–end) is not included: yt-dlp's `download_ranges` option is
  a Python callback and can't be passed through the JSON options API.
- Only download content you own or have the rights to save.

## License

AGPL-3.0-or-later (see `LICENSE`). ShadowDL is built on
[yt-dlp-wasm](https://github.com/Project516/yt-dlp-wasm) (AGPL-3.0) and
[yt-dlp](https://github.com/yt-dlp/yt-dlp) (Unlicense). Source:
https://github.com/shadowninja024/shadow-dl
