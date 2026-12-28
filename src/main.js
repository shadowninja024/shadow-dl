import './style.css';
import { createYtDlp, removeLeftovers } from '@project516/yt-dlp-wasm';
import { groupFormats } from './formats.js';

const $ = (id) => document.getElementById(id);
const els = {
  url: $('urlInput'), analyze: $('analyzeBtn'), queueBtn: $('queueBtn'),
  paste: $('pasteBtn'), clear: $('clearBtn'), queueCount: $('queueCount'),
  status: $('statusLine'), engineNote: $('engineNote'),
  result: $('resultCard'), thumb: $('thumbImg'), title: $('metaTitle'), sub: $('metaSub'),
  thumbBtn: $('thumbBtn'), presets: $('presetGrid'),
  qualitiesBox: $('qualitiesBox'), qualityGroups: $('qualityGroups'),
  qualitiesNote: $('qualitiesNote'), downloadLabel: $('downloadLabel'),
  progressBox: $('progressBox'), bar: $('progressBar'), progressText: $('progressText'),
  download: $('downloadBtn'), cancel: $('cancelBtn'),
  doneBox: $('doneBox'), doneFiles: $('doneFiles'),
  queueCard: $('queueCard'), queueList: $('queueList'),
  errorCard: $('errorCard'), errorText: $('errorText'),
  copyError: $('copyErrorBtn'), dismissError: $('dismissErrorBtn'),
  subs: $('subsSelect'), thumbCheck: $('thumbCheck'),
  cookiesInput: $('cookiesInput'), cookiesClear: $('cookiesClearBtn'), cookiesState: $('cookiesState'),
  historyCard: $('historyCard'), historyList: $('historyList'), historyClear: $('historyClearBtn'),
  log: $('logBox'), logFold: $('logFold'), drop: $('dropCard'), install: $('installBtn'),
};

// ---------- state ----------
let engine = null;
let enginePromise = null;
let cookiesText = '';
// Cloudflare relay first (Vercel/AWS IPs are YouTube bot-checked);
// the same-origin Vercel relay stays as fallback.
const RELAYS = ['https://shadow-dl-relay.shadowninja.workers.dev'];
let relayIndex = 0;
const relayUrl = () => RELAYS[relayIndex] ?? `${location.origin}/api/proxy`;
let currentInfo = null;
let currentUrl = '';
let selectedPreset = 'mp4-720';
let selectedFormat = null; // exact quality row; null = use selectedPreset
let busy = false;
let lastErrorDetail = '';
let wakeLock = null;
const objectUrls = [];

// ---------- helpers ----------
const fmtBytes = (n) => {
  if (!n || !Number.isFinite(n)) return '';
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i += 1; }
  return `${n >= 100 ? Math.round(n) : n.toFixed(1)} ${units[i]}`;
};
const fmtDuration = (s) => {
  if (!s && s !== 0) return '';
  s = Math.round(s);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
    : `${m}:${String(sec).padStart(2, '0')}`;
};
const fmtEta = (s) => (s == null || !Number.isFinite(s) ? '' : ` · ${fmtDuration(s)} left`);
function setStatus(text) { els.status.textContent = text ?? ''; if (text) logLine(`> ${text}`); }
let logLines = 0;
function logLine(line) {
  if (els.logFold) { els.logFold.hidden = false; startMatrix(); }
  const t = new Date().toTimeString().slice(0, 8);
  els.log.textContent += `[${t}] ${line}\n`;
  if (++logLines > 300) { els.log.textContent = els.log.textContent.split('\n').slice(-300).join('\n'); logLines = 300; }
  els.log.scrollTop = els.log.scrollHeight;
}
// Matrix rain behind the live log
let matrixTimer = null;
function startMatrix() {
  const canvas = document.getElementById('matrixCanvas');
  if (!canvas || matrixTimer || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const ctx = canvas.getContext('2d');
  const chars = 'アイウエオカキクケコサシスセソ0123456789ABCDEF<>/\\{}[]#$%&*+=';
  let cols = [];
  const resize = () => {
    canvas.width = canvas.clientWidth; canvas.height = canvas.clientHeight;
    cols = Array.from({ length: Math.ceil(canvas.width / 14) }, () => Math.random() * -40);
  };
  resize(); addEventListener('resize', resize);
  matrixTimer = setInterval(() => {
    if (els.logFold.hidden || els.logFold.classList.contains('collapsed') || document.hidden) return;
    ctx.fillStyle = 'rgba(2,6,4,0.16)'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#00ff8c'; ctx.font = '13px monospace';
    cols.forEach((y, i) => {
      ctx.fillText(chars[Math.random() * chars.length | 0], i * 14, y * 14);
      cols[i] = y * 14 > canvas.height && Math.random() > 0.976 ? 0 : y + 1;
    });
  }, 66);
}
document.getElementById('logToggleBtn')?.addEventListener('click', (e) => {
  const collapsed = els.logFold.classList.toggle('collapsed');
  e.currentTarget.textContent = collapsed ? '+' : '–';
  e.currentTarget.setAttribute('aria-expanded', String(!collapsed));
});
function extractUrls(text) {
  return [...new Set((text.match(/https?:\/\/[^\s<>"']+/gi) ?? [])
    .map((u) => u.replace(/[)\].,;]+$/, '')))];
}
function plainError(error) {
  const msg = String(error?.message ?? error ?? 'Unknown error');
  const rules = [
    [/sign in to confirm|not a bot|captcha/i, 'The site is asking this relay to prove it is not a bot. Try again later, or load cookies.txt from your own logged-in browser under Advanced.'],
    [/private video|members[- ]only|login required|sign in/i, 'This content needs a logged-in account. Load cookies.txt under Advanced and try again.'],
    [/age[- ]restricted|confirm your age/i, 'This content is age-restricted and needs logged-in cookies (Advanced section).'],
    [/video unavailable|removed|deleted|does not exist|404/i, 'That link is unavailable — it may be removed, private, or region-blocked.'],
    [/unsupported url|no suitable extractor/i, 'yt-dlp does not support that link. Check the URL, or try the direct video page link.'],
    [/drm/i, 'This content is DRM-protected and cannot be downloaded.'],
    [/jsPI|JavaScript Promise Integration/i, 'Your browser is too old for the downloader engine. Update Chrome/Brave, Firefox or Safari and retry.'],
    [/quota|storage|no space|disk full/i, 'Your device ran out of browser storage for this file. Free up space or pick a lower quality.'],
    [/memory|out of memory|allocation/i, 'Your device ran out of memory. Pick a lower quality or a shorter video.'],
    [/403|forbidden/i, 'The site refused the download (403). Try another quality, retry later, or load cookies.txt under Advanced.'],
    [/429|rate.?limit|too many requests/i, 'Too many requests right now. Wait a minute and try again.'],
    [/network|fetch|timed? ?out|connection/i, 'Network problem while talking to the site. Check your connection and retry.'],
    [/requested format is not available/i, 'That format is not available for this link. Pick another format above.'],
    [/unable to obtain file audio codec|no audio/i, 'This video appears to have no audio track, so there is nothing to convert to MP3. Try an MP4 format.'],
  ];
  for (const [re, text] of rules) if (re.test(msg)) return text;
  return 'The download failed. The technical log below has the exact reason — copy it if you need help.';
}
function showError(error) {
  lastErrorDetail = [error?.message, error?.traceback].filter(Boolean).join('\n') || String(error);
  els.errorText.textContent = plainError(error);
  els.errorCard.hidden = false;
  els.errorCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}
els.dismissError.onclick = () => { els.errorCard.hidden = true; };
els.copyError.onclick = async () => {
  await navigator.clipboard.writeText(lastErrorDetail).catch(() => {});
  els.copyError.textContent = 'Copied';
  setTimeout(() => { els.copyError.textContent = 'Copy error details'; }, 1500);
};

// ---------- engine ----------
async function getEngine() {
  if (engine) return engine;
  if (!enginePromise) {
    setStatus('Loading downloader engine… (first time ~20 MB, then cached)');
    enginePromise = createYtDlp({
      corsProxy: relayUrl(),
      storage: 'opfs',
      snapshotURL: '/ytdlp/snapshot.bin',
      cookies: cookiesText || undefined,
      onLog: (line) => logLine(line),
    }).then((instance) => {
      engine = instance;
      els.engineNote.textContent = 'Engine ready — extraction and conversion happen on your device.';
      return instance;
    }).catch((error) => { enginePromise = null; throw error; });
  }
  return enginePromise;
}
function resetEngine() {
  try { engine?.terminate(); } catch { /* already closed */ }
  engine = null;
  enginePromise = null;
}
async function holdWakeLock() {
  try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* unsupported */ }
}
function releaseWakeLock() { wakeLock?.release().catch(() => {}); wakeLock = null; }
document.addEventListener('visibilitychange', () => {
  if (busy && document.visibilityState === 'visible' && !wakeLock) holdWakeLock();
});

// ---------- presets ----------
function formatSize(info, heightCap, audioOnly) {
  const formats = info?.formats ?? [];
  const sizeOf = (f) => f.filesize ?? f.filesize_approx
    ?? (f.tbr && info.duration ? (f.tbr * 1000 / 8) * info.duration : null);
  const best = (list) => list.map(sizeOf).filter(Boolean).sort((a, b) => b - a)[0] ?? null;
  const audio = best(formats.filter((f) => f.acodec && f.acodec !== 'none'
    && (!f.vcodec || f.vcodec === 'none')));
  if (audioOnly) return audio;
  const video = best(formats.filter((f) => f.vcodec && f.vcodec !== 'none'
    && (!heightCap || (f.height ?? 0) <= heightCap)));
  const combined = best(formats.filter((f) => f.vcodec && f.vcodec !== 'none'
    && f.acodec && f.acodec !== 'none' && (!heightCap || (f.height ?? 0) <= heightCap)));
  if (video && audio) return video + audio;
  return combined ?? video;
}
const PRESETS = [
  { id: 'mp4-best', name: 'Best MP4', sub: 'Highest quality', kind: 'video', height: null,
    format: 'bv*[ext=mp4]+ba[ext=m4a]/bv*+ba/b[ext=mp4]/b' },
  { id: 'mp4-1080', name: 'MP4 1080p', sub: 'Full HD', kind: 'video', height: 1080,
    format: 'bv*[height<=1080][ext=mp4]+ba[ext=m4a]/bv*[height<=1080]+ba/b[height<=1080]/b' },
  { id: 'mp4-720', name: 'MP4 720p', sub: 'HD, phone-friendly', kind: 'video', height: 720,
    format: 'bv*[height<=720][ext=mp4]+ba[ext=m4a]/bv*[height<=720]+ba/b[height<=720]/b' },
  { id: 'mp4-480', name: 'MP4 480p', sub: 'Smaller file', kind: 'video', height: 480,
    format: 'bv*[height<=480][ext=mp4]+ba[ext=m4a]/bv*[height<=480]+ba/b[height<=480]/b' },
  { id: 'mp4-360', name: 'MP4 360p', sub: 'Smallest video', kind: 'video', height: 360,
    format: 'bv*[height<=360][ext=mp4]+ba[ext=m4a]/bv*[height<=360]+ba/b[height<=360]/b' },
  { id: 'video-only', name: 'Video only', sub: 'No audio track', kind: 'video', height: null, videoOnly: true,
    format: 'bv*[ext=mp4]/bv*/b' },
  { id: 'mp3-320', name: 'MP3 320k', sub: 'Audio', kind: 'mp3', bitrate: 320 },
  { id: 'mp3-256', name: 'MP3 256k', sub: 'Audio', kind: 'mp3', bitrate: 256 },
  { id: 'mp3-192', name: 'MP3 192k', sub: 'Audio', kind: 'mp3', bitrate: 192 },
  { id: 'mp3-128', name: 'MP3 128k', sub: 'Audio, small', kind: 'mp3', bitrate: 128 },
  { id: 'audio-orig', name: 'Original audio', sub: 'Best source, no re-encode', kind: 'audio' },
];
function presetOptions(preset) {
  const options = {
    concurrent_fragment_downloads: 4,
    outtmpl: '%(title).120B [%(id)s].%(ext)s',
    restrictfilenames: false,
    windowsfilenames: true,
    retries: 5,
    fragment_retries: 5,
  };
  const postprocessors = [];
  if (preset.kind === 'video') {
    options.format = preset.format;
    options.merge_output_format = 'mp4';
  } else if (preset.kind === 'mp3') {
    options.format = 'ba/b';
    postprocessors.push({
      key: 'FFmpegExtractAudio', preferredcodec: 'mp3',
      preferredquality: String(preset.bitrate),
    });
    if (els.thumbCheck.checked) {
      options.writethumbnail = true;
      postprocessors.push({ key: 'FFmpegMetadata' }, { key: 'EmbedThumbnail' });
    }
  } else {
    options.format = 'ba[ext=m4a]/ba/b';
  }
  const subs = els.subs.value;
  if (subs !== 'none' && preset.kind === 'video') {
    options.writesubtitles = true;
    options.writeautomaticsub = true;
    options.subtitleslangs = ['en.*', 'en'];
    options.subtitlesformat = 'srt/best';
    if (subs === 'embed') postprocessors.push({ key: 'FFmpegEmbedSubtitle' });
  }
  if (postprocessors.length) options.postprocessors = postprocessors;
  return options;
}
function exactFormatOptions(row) {
  const options = {
    concurrent_fragment_downloads: 4,
    outtmpl: '%(title).120B [%(id)s].%(ext)s',
    restrictfilenames: false,
    windowsfilenames: true,
    retries: 5,
    fragment_retries: 5,
    format: row.downloadFormat,
  };
  if (row.mergeOutputFormat) options.merge_output_format = row.mergeOutputFormat;
  const postprocessors = [];
  const subs = els.subs.value;
  if (subs !== 'none' && row.kind !== 'audio') {
    options.writesubtitles = true;
    options.writeautomaticsub = true;
    options.subtitleslangs = ['en.*', 'en'];
    options.subtitlesformat = 'srt/best';
    if (subs === 'embed') postprocessors.push({ key: 'FFmpegEmbedSubtitle' });
  }
  if (postprocessors.length) options.postprocessors = postprocessors;
  return options;
}
function currentSelectionLabel() {
  return selectedFormat
    ? selectedFormat.selectionLabel
    : PRESETS.find((preset) => preset.id === selectedPreset).name;
}
function updateDownloadLabel() {
  els.downloadLabel.textContent = `Download ${currentSelectionLabel()}`;
}
function refreshSelectionUI() {
  for (const el of els.presets.children) {
    el.setAttribute('aria-checked', String(!selectedFormat && el.dataset.presetId === selectedPreset));
  }
  for (const el of els.qualityGroups?.querySelectorAll('.quality-row') ?? []) {
    el.setAttribute('aria-checked', String(
      selectedFormat !== null && el.dataset.formatId === selectedFormat.formatId
      && el.dataset.kind === selectedFormat.kind));
  }
  updateDownloadLabel();
}
let showAllFormats = false;
function compactGroups(groups) {
  // One row per quality (1440p, 1080p, ...) — best codec/container wins.
  // The full raw list is behind "Show all formats".
  return groups.map((group) => {
    const byLabel = new Map();
    for (const row of group.formats) {
      const score = (row.ext === 'MP4' ? 4 : 0) + (/H\.264/.test(row.codecLabel ?? '') ? 3 : 0)
        + (/HLS/.test(row.detail ?? row.mergeLabel ?? '') ? -2 : 0);
      const prev = byLabel.get(row.label);
      if (!prev || score > prev._score) byLabel.set(row.label, { ...row, _score: score });
    }
    let formats = [...byLabel.values()];
    if (group.title.startsWith('Audio')) formats = formats.slice(0, 4);
    return { ...group, formats };
  }).filter((g) => g.formats.length);
}
function renderQualities(info, isPlaylist) {
  if (!els.qualitiesBox) return; // All-qualities list removed in v1.6.1 — presets only
  const allGroups = isPlaylist ? [] : groupFormats(info);
  const total = allGroups.reduce((n, g) => n + g.formats.length, 0);
  const groups = showAllFormats ? allGroups : compactGroups(allGroups);
  els.qualityGroups.innerHTML = '';
  els.qualitiesBox.hidden = !groups.length;
  els.qualitiesNote.hidden = groups.length > 0;
  els.qualitiesNote.textContent = isPlaylist
    ? 'Playlist and queue downloads use the Quick presets above. Analyze a single video to see all its qualities.'
    : 'This site did not list individual qualities — the Quick presets above still work.';
  for (const group of groups) {
    const section = document.createElement('div');
    section.className = 'quality-group';
    const heading = document.createElement('h4');
    heading.textContent = group.title;
    section.append(heading);
    for (const row of group.formats) {
      const btn = document.createElement('button');
      btn.className = 'quality-row';
      btn.setAttribute('role', 'radio');
      btn.dataset.formatId = row.formatId;
      btn.dataset.kind = row.kind;
      const main = document.createElement('span');
      main.className = 'q-main';
      const label = document.createElement('span');
      label.className = 'q-label';
      label.textContent = row.label;
      const detail = document.createElement('span');
      detail.className = 'q-detail';
      detail.textContent = [
        row.resolution, row.ext, row.codecLabel, row.bitrateLabel,
        row.mergeLabel, ...row.notes, `id ${row.formatId}`,
      ].filter(Boolean).join(' · ');
      main.append(label, detail);
      const size = document.createElement('span');
      size.className = 'q-size';
      size.textContent = row.sizeLabel;
      btn.append(main, size);
      btn.onclick = () => { selectedFormat = row; refreshSelectionUI(); };
      section.append(btn);
    }
    els.qualityGroups.append(section);
  }
  if (total > groups.reduce((n, g) => n + g.formats.length, 0) || showAllFormats) {
    const toggle = document.createElement('button');
    toggle.className = 'ghost-btn small';
    toggle.textContent = showAllFormats ? 'Show fewer qualities' : `Show all ${total} formats`;
    toggle.onclick = () => { showAllFormats = !showAllFormats; renderQualities(info, isPlaylist); refreshSelectionUI(); };
    els.qualityGroups.append(toggle);
  }
}
function renderPresets(info) {
  els.presets.innerHTML = '';
  for (const preset of PRESETS) {
    let size = null;
    if (preset.kind === 'mp3' && info?.duration) size = preset.bitrate * 1000 / 8 * info.duration;
    else if (preset.kind === 'audio') size = formatSize(info, null, true);
    else size = formatSize(info, preset.height, preset.videoOnly);
    const btn = document.createElement('button');
    btn.className = 'preset';
    btn.dataset.presetId = preset.id;
    btn.setAttribute('role', 'radio');
    btn.setAttribute('aria-checked', String(!selectedFormat && preset.id === selectedPreset));
    btn.innerHTML = `<span class="p-name"></span><span class="p-sub"></span>`;
    btn.querySelector('.p-name').textContent = preset.name;
    btn.querySelector('.p-sub').textContent = size ? `${preset.sub} · ~${fmtBytes(size)}` : preset.sub;
    btn.onclick = () => {
      selectedPreset = preset.id;
      selectedFormat = null;
      refreshSelectionUI();
      onUrlChange();
    };
    els.presets.append(btn);
  }
}

// ---------- history ----------
const HISTORY_KEY = 'shadowdl-history-v1';
const loadHistory = () => { try { return JSON.parse(localStorage.getItem(HISTORY_KEY)) ?? []; } catch { return []; } };
function saveHistory(entry) {
  const items = [entry, ...loadHistory()].slice(0, 30);
  localStorage.setItem(HISTORY_KEY, JSON.stringify(items));
  renderHistory();
}
function renderHistory() {
  const items = loadHistory();
  els.historyCard.hidden = !items.length;
  els.historyList.innerHTML = '';
  for (const item of items) {
    const li = document.createElement('li');
    const title = document.createElement('span');
    title.className = 'q-title';
    title.textContent = item.title;
    const meta = document.createElement('span');
    meta.className = 'hint';
    meta.textContent = `${item.preset} · ${new Date(item.date).toLocaleDateString()}`;
    const again = document.createElement('button');
    again.className = 'ghost-btn small';
    again.textContent = 'Re-analyze';
    again.onclick = () => { els.url.value = item.url; onUrlChange(); els.analyze.click(); window.scrollTo({ top: 0, behavior: 'smooth' }); };
    li.append(title, meta, again);
    els.historyList.append(li);
  }
}
els.historyClear.onclick = () => { localStorage.removeItem(HISTORY_KEY); renderHistory(); };

// ---------- core flow ----------
function setBusy(value) {
  busy = value;
  els.analyze.disabled = value;
  els.download.disabled = value;
  els.queueBtn.disabled = value;
  els.cancel.hidden = !value;
}
function showProgress(event) {
  els.progressBox.hidden = false;
  if (event.type === 'postprocessor') {
    els.bar.classList.add('indeterminate');
    els.progressText.textContent = `Converting on your device (${event.postprocessor})… keep this tab open.`;
    return;
  }
  const { downloadedBytes, totalBytes, speed, eta, status } = event;
  if (totalBytes) {
    const pct = Math.min(100, downloadedBytes / totalBytes * 100);
    els.bar.classList.remove('indeterminate');
    els.bar.style.width = `${pct}%`;
    els.progressText.textContent = `${pct.toFixed(1)}% · ${fmtBytes(downloadedBytes)} of ${fmtBytes(totalBytes)}`
      + (speed ? ` · ${fmtBytes(speed)}/s` : '') + fmtEta(eta);
  } else {
    els.bar.classList.add('indeterminate');
    els.progressText.textContent = status === 'finished'
      ? 'Download finished, preparing file…'
      : `Downloading… ${fmtBytes(downloadedBytes)}${speed ? ` · ${fmtBytes(speed)}/s` : ''}`;
  }
}
function presentFiles(files) {
  els.doneBox.hidden = false;
  els.doneFiles.innerHTML = '';
  for (const file of files) {
    const blob = file.file ?? new Blob([file.data], { type: file.mimeType });
    const url = URL.createObjectURL(blob);
    objectUrls.push(url);
    const row = document.createElement('div');
    row.className = 'done-file';
    const name = document.createElement('span');
    name.className = 'fname';
    name.textContent = `${file.name} (${fmtBytes(blob.size)})`;
    const save = document.createElement('a');
    save.className = 'save-btn';
    save.href = url;
    save.download = file.name;
    save.textContent = 'Save file';
    row.append(name, save);
    if (navigator.canShare?.({ files: [new File([blob], file.name, { type: file.mimeType })] })) {
      const share = document.createElement('button');
      share.className = 'ghost-btn';
      share.textContent = 'Share';
      share.onclick = () => navigator.share({
        files: [new File([blob], file.name, { type: file.mimeType })],
        title: file.name,
      }).catch(() => {});
      row.append(share);
    }
    els.doneFiles.append(row);
  }
}
async function analyze(url) {
  const ytdlp = await getEngine();
  setStatus('Analyzing link…');
  try {
    const t0 = performance.now();
    const info = await ytdlp.extractInfo(url, { skip_download: true, noplaylist: true, playlistend: 50, socket_timeout: 20, retries: 1, extractor_retries: 1 });
    logLine(`Analyzed in ${((performance.now() - t0) / 1000).toFixed(1)}s — ${(info.formats ?? []).length} formats`);
    return info;
  } catch (error) {
    // YouTube bot-checks some relay IPs/clients. Retry as other official
    // YouTube clients before giving up (cookies remain the last resort).
    if (!/sign in to confirm|not a bot/i.test(String(error?.message ?? error))) throw error;
    let lastError = error;
    for (const client of ['android_vr', 'tv']) {
      setStatus(`YouTube is bot-checking this connection — retrying as ${client}…`);
      try {
        return await ytdlp.extractInfo(url, {
          skip_download: true, noplaylist: true, playlistend: 50, socket_timeout: 20, retries: 1, extractor_retries: 1,
          extractor_args: { youtube: { player_client: [client] } },
        });
      } catch (retryError) { lastError = retryError; }
    }
    throw lastError;
  }
}

// Fast path: native yt-dlp on Vercel returns qualities in seconds.
// Falls back to the in-browser engine if the server path fails.
async function analyzeFast(url) {
  const t0 = performance.now();
  const res = await fetch('/api/analyze', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url }),
    signal: AbortSignal.timeout(20000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.formats?.length) throw new Error(data.error || `Fast analyze failed (${res.status})`);
  logLine(`Fast analyze in ${((performance.now() - t0) / 1000).toFixed(1)}s — ${data.formats.length} formats`);
  return data;
}
async function analyzeWithRelayFallback(url) {
  try {
    return await analyze(url);
  } catch (error) {
    const msg = String(error?.message ?? error);
    if (relayIndex < RELAYS.length && /CORS proxy|fetch failed|Failed to fetch|Origin not allowed/i.test(msg)) {
      relayIndex += 1;
      resetEngine();
      setStatus('Relay unreachable — switching to backup relay…');
      return analyze(url);
    }
    throw error;
  }
}
function showInfo(info, url) {
  currentInfo = info;
  currentUrl = url;
  const isPlaylist = info._type === 'playlist' || Array.isArray(info.entries);
  const first = isPlaylist ? info.entries?.[0] : info;
  els.title.textContent = info.title ?? first?.title ?? 'Untitled';
  const bits = [
    info.uploader ?? info.channel ?? first?.uploader,
    info.duration ? fmtDuration(info.duration) : '',
    isPlaylist ? `${info.entries?.length ?? '?'} items — download gets all of them` : '',
    info.extractor_key ?? info.extractor,
  ].filter(Boolean);
  els.sub.textContent = bits.join(' · ');
  const thumb = info.thumbnail ?? first?.thumbnail ?? info.thumbnails?.at(-1)?.url;
  els.thumb.src = thumb ?? '';
  els.thumb.hidden = !thumb;
  els.thumbBtn.hidden = !thumb;
  els.thumbBtn.onclick = () => downloadThumbnail(thumb, info.title);
  selectedFormat = null;
  renderPresets(isPlaylist ? first : info);
  renderQualities(info, isPlaylist);
  refreshSelectionUI();
  els.doneBox.hidden = true;
  els.progressBox.hidden = true;
  els.result.hidden = false;
  els.result.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}
async function downloadThumbnail(thumbUrl, title) {
  try {
    setStatus('Fetching thumbnail…');
    const res = await fetch(`/api/proxy?url=${encodeURIComponent(thumbUrl)}`, {
      headers: { 'X-Ytdlp-Headers': '{}' },
    });
    if (!res.ok) throw new Error(`Thumbnail fetch failed (${res.status})`);
    const blob = await res.blob();
    const ext = (blob.type.split('/')[1] ?? 'jpg').replace('jpeg', 'jpg');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${(title ?? 'thumbnail').slice(0, 80)}.${ext}`;
    a.click();
    setStatus('Thumbnail saved.');
  } catch (error) { showError(error); setStatus(''); }
}
async function runDownload(info, url, options, onEvent) {
  const ytdlp = await getEngine();
  await holdWakeLock();
  try {
    return await ytdlp.download(info ?? url, options, {
      onProgress: onEvent ?? showProgress,
    });
  } finally { releaseWakeLock(); }
}

els.analyze.onclick = async () => {
  const urls = extractUrls(els.url.value);
  if (!urls.length) { showError(new Error('Paste a valid http(s) link first.')); return; }
  els.errorCard.hidden = true;
  setBusy(true);
  try {
    let info;
    try {
      setStatus('Analyzing link…');
      info = await analyzeFast(urls[0]);
      // Server path is instant but YouTube caps it at 360p (PO Token);
      // browser engine fetches the full HD list in the background.
      analyzeWithRelayFallback(urls[0]).then((full) => {
        if ((full.formats?.length ?? 0) > (info.formats?.length ?? 0) && currentUrl === urls[0]) {
          showInfo(full, urls[0]);
          setStatus('Full quality list loaded — pick any quality, then hit Download.');
          logLine(`Full list: ${full.formats.length} formats`);
        }
      }).catch(() => {});
    } catch (fastError) { logLine(`Fast analyze unavailable (${fastError.message}) — using browser engine`); info = await analyzeWithRelayFallback(urls[0]); }
    showInfo(info, urls[0]);
    setStatus(urls.length > 1
      ? `Showing first link. ${urls.length} links queued — use the queue button to download all.`
      : 'Pick a preset or an exact quality below, then hit Download.');
  } catch (error) { showError(error); setStatus(''); }
  finally { setBusy(false); }
};

els.download.onclick = async () => {
  if (!currentInfo) return;
  const preset = PRESETS.find((p) => p.id === selectedPreset);
  const estSize = selectedFormat?.sizeBytes
    ?? (preset.kind === 'mp3' && currentInfo.duration
      ? preset.bitrate * 1000 / 8 * currentInfo.duration
      : formatSize(currentInfo, preset.height, preset.kind === 'audio'));
  if (estSize > 1_000_000_000
      && !confirm(`Heavy file: about ${fmtBytes(estSize)}.

It downloads and merges in this tab — please stay on this tab (don't switch apps) until it finishes, or the browser may stop it.

Continue?`)) return;
  const label = currentSelectionLabel();
  const options = selectedFormat ? exactFormatOptions(selectedFormat) : presetOptions(preset);
  els.errorCard.hidden = true;
  els.doneBox.hidden = true;
  const f = selectedFormat;
  if (f?.url && (f.acodec !== 'none' && f.acodec)) {
    // Ready file (video+audio or audio-only): download starts immediately.
    const name = `${(currentInfo.title ?? 'shadowdl').replace(/[\\/:*?"<>|]/g, '_').slice(0, 100)}.${f.ext ?? 'mp4'}`;
    const a = document.createElement('a');
    a.href = `${RELAYS[0]}?url=${encodeURIComponent(f.url)}&dl=${encodeURIComponent(name)}`;
    a.download = name; document.body.append(a); a.click(); a.remove();
    setStatus(`Downloading ${label} — check your downloads.`);
    logLine(`Instant download started: ${name}`);
    saveHistory({ title: currentInfo.title ?? currentUrl, url: currentUrl, preset: label, date: Date.now() });
    return;
  }
  setBusy(true);
  setStatus(`Downloading ${label}…`);
  try {
    const files = await runDownload(currentInfo, currentUrl, options);
    presentFiles(files);
    els.bar.classList.remove('indeterminate');
    els.bar.style.width = '100%';
    els.progressText.textContent = 'Done. Tap Save file to keep it.';
    setStatus('Download complete.');
    saveHistory({
      title: currentInfo.title ?? currentUrl, url: currentUrl,
      preset: label, date: Date.now(),
    });
  } catch (error) {
    if (!busy) return; // cancelled
    showError(error); setStatus('');
  } finally { setBusy(false); }
};

els.cancel.onclick = () => {
  setBusy(false);
  resetEngine(); // terminate() stops the worker; next use reloads the engine
  els.progressText.textContent = 'Cancelled.';
  setStatus('Cancelled. The engine will reload on your next download.');
};

// ---------- queue ----------
function onUrlChange() {
  const urls = extractUrls(els.url.value);
  els.queueCount.hidden = urls.length < 2;
  els.queueCount.textContent = urls.length > 1 ? `${urls.length} links queued` : '';
  els.queueBtn.hidden = urls.length < 2;
  if (urls.length > 1) {
    els.queueBtn.querySelector('span').textContent =
      `Download all ${urls.length} links (${PRESETS.find((p) => p.id === selectedPreset).name})`;
  }
}
els.url.addEventListener('input', onUrlChange);
els.queueBtn.onclick = async () => {
  const urls = extractUrls(els.url.value);
  const preset = PRESETS.find((p) => p.id === selectedPreset);
  els.errorCard.hidden = true;
  els.queueCard.hidden = false;
  els.queueList.innerHTML = '';
  const rows = urls.map((url) => {
    const li = document.createElement('li');
    li.innerHTML = '<span class="q-title"></span><span class="q-state">Waiting</span>';
    li.querySelector('.q-title').textContent = url;
    els.queueList.append(li);
    return li;
  });
  setBusy(true);
  const allFiles = [];
  for (let i = 0; i < urls.length; i += 1) {
    const state = rows[i].querySelector('.q-state');
    const titleEl = rows[i].querySelector('.q-title');
    try {
      state.textContent = 'Analyzing…'; state.className = 'q-state run';
      const info = await analyzeWithRelayFallback(urls[i]);
      titleEl.textContent = info.title ?? urls[i];
      state.textContent = 'Downloading…';
      const files = await runDownload(info, urls[i], presetOptions(preset), (event) => {
        if (event.type === 'download' && event.totalBytes) {
          state.textContent = `${Math.min(100, event.downloadedBytes / event.totalBytes * 100).toFixed(0)}%`;
        } else if (event.type === 'postprocessor') state.textContent = 'Converting…';
      });
      allFiles.push(...files);
      state.textContent = 'Done'; state.className = 'q-state ok';
      saveHistory({ title: info.title ?? urls[i], url: urls[i], preset: preset.name, date: Date.now() });
    } catch (error) {
      state.textContent = 'Failed'; state.className = 'q-state err';
      logLine(`Queue item failed (${urls[i]}): ${error.message}`);
      if (!busy) break; // cancelled
    }
  }
  setBusy(false);
  if (allFiles.length) {
    els.result.hidden = false;
    presentFiles(allFiles);
    setStatus(`Queue finished — ${allFiles.length} file(s) ready to save.`);
  }
};

// ---------- input helpers ----------
els.paste.onclick = async () => {
  try {
    const text = await navigator.clipboard.readText();
    if (text) { els.url.value = text.trim(); onUrlChange(); els.analyze.click(); }
  } catch {
    setStatus('Clipboard access was blocked — long-press the box and tap Paste.');
    els.url.focus();
  }
};
els.clear.onclick = () => { els.url.value = ''; onUrlChange(); els.url.focus(); };
for (const eventName of ['dragover', 'dragenter']) {
  els.drop.addEventListener(eventName, (e) => { e.preventDefault(); els.drop.classList.add('dragging'); });
}
for (const eventName of ['dragleave', 'drop']) {
  els.drop.addEventListener(eventName, (e) => { e.preventDefault(); els.drop.classList.remove('dragging'); });
}
els.drop.addEventListener('drop', (e) => {
  const text = e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain');
  if (text) { els.url.value = text.trim(); onUrlChange(); }
});

// ---------- cookies ----------
els.cookiesInput.onchange = async () => {
  const file = els.cookiesInput.files?.[0];
  if (!file) return;
  cookiesText = await file.text();
  resetEngine();
  els.cookiesState.textContent = `Cookies loaded (${fmtBytes(file.size)}) — memory only, gone when the tab closes.`;
  els.cookiesClear.hidden = false;
  setStatus('Cookies loaded. Analyze your link again.');
};
els.cookiesClear.onclick = () => {
  cookiesText = '';
  els.cookiesInput.value = '';
  resetEngine();
  els.cookiesState.textContent = 'No cookies loaded';
  els.cookiesClear.hidden = true;
};

// ---------- PWA / share target / init ----------
let installPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installPrompt = e;
  els.install.hidden = false;
});
els.install.onclick = async () => { await installPrompt?.prompt(); els.install.hidden = true; };
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}
removeLeftovers().catch(() => {});
renderHistory();
{
  const params = new URLSearchParams(location.search);
  const shared = extractUrls([params.get('url'), params.get('text'), params.get('title')]
    .filter(Boolean).join(' '));
  if (shared.length) {
    els.url.value = shared.join('\n');
    onUrlChange();
    setStatus('Link received — tap Analyze.');
  }
}
window.addEventListener('beforeunload', () => objectUrls.forEach((u) => URL.revokeObjectURL(u)));

// Preload engine in background so Analyze starts instantly
if ('requestIdleCallback' in window) requestIdleCallback(() => getEngine().catch(() => {}), { timeout: 3000 });
else setTimeout(() => getEngine().catch(() => {}), 800);
