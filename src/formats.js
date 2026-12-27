// Pure helpers for turning yt-dlp's info.formats into a tappable
// "All qualities" list. No DOM here — unit-tested in test/formats.test.js.

const hasVideo = (f) => Boolean(f?.vcodec) && f.vcodec !== 'none';
const hasAudio = (f) => Boolean(f?.acodec) && f.acodec !== 'none';

export function isStoryboard(format) {
  if (!format) return true;
  if (format.ext === 'mhtml') return true;
  if (/storyboard/i.test(format.format_note ?? '')) return true;
  return !hasVideo(format) && !hasAudio(format);
}

/** 'combined' | 'video' (video-only) | 'audio' (audio-only) | null (unusable) */
export function formatKind(format) {
  if (!format?.format_id || isStoryboard(format)) return null;
  if (hasVideo(format) && hasAudio(format)) return 'combined';
  if (hasVideo(format)) return 'video';
  if (hasAudio(format)) return 'audio';
  return null;
}

export function friendlyCodec(codec) {
  if (!codec || codec === 'none') return '';
  const c = String(codec).toLowerCase();
  if (c.startsWith('avc1') || c.startsWith('avc')) return 'H.264';
  if (c.startsWith('vp09') || c.startsWith('vp9')) return 'VP9';
  if (c.startsWith('vp08') || c.startsWith('vp8')) return 'VP8';
  if (c.startsWith('av01')) return 'AV1';
  if (c.startsWith('hev1') || c.startsWith('hvc1') || c.startsWith('hevc')) return 'HEVC';
  if (c.startsWith('mp4a')) return 'AAC';
  if (c.startsWith('opus')) return 'Opus';
  if (c.startsWith('vorbis')) return 'Vorbis';
  if (c.startsWith('mp3') || c.startsWith('.mp3')) return 'MP3';
  if (c.startsWith('flac')) return 'FLAC';
  if (c.startsWith('alac')) return 'ALAC';
  if (c.startsWith('ac-3') || c.startsWith('ac3')) return 'AC-3';
  if (c.startsWith('ec-3') || c.startsWith('eac3')) return 'E-AC-3';
  return String(codec).split('.')[0].toUpperCase();
}

export function fmtBytes(n) {
  if (!n || !Number.isFinite(n)) return '';
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i += 1; }
  return `${n >= 100 ? Math.round(n) : n.toFixed(1)} ${units[i]}`;
}

function bitrateKbps(format, kind) {
  const value = kind === 'audio'
    ? (format.abr ?? format.tbr)
    : (format.tbr ?? format.vbr);
  return Number.isFinite(value) && value > 0 ? value : null;
}

/** { bytes, approx } or null when nothing lets us estimate. */
export function formatSize(format, duration) {
  if (Number.isFinite(format.filesize) && format.filesize > 0) {
    return { bytes: format.filesize, approx: false };
  }
  if (Number.isFinite(format.filesize_approx) && format.filesize_approx > 0) {
    return { bytes: format.filesize_approx, approx: true };
  }
  const kind = formatKind(format);
  const kbps = bitrateKbps(format, kind);
  if (kbps && Number.isFinite(duration) && duration > 0) {
    return { bytes: (kbps * 1000 / 8) * duration, approx: true };
  }
  return null;
}

function qualityLabel(format, kind) {
  if (kind === 'audio') {
    const kbps = bitrateKbps(format, kind);
    return kbps ? `${Math.round(kbps)} kbps` : 'Audio';
  }
  if (format.height) {
    const fps = format.fps && format.fps > 30 ? Math.round(format.fps) : '';
    return `${format.height}p${fps}`;
  }
  if (format.width && format.height) return `${format.width}×${format.height}`;
  return format.format_note || format.resolution || 'Video';
}

/** Container a video-only format merges into once best audio is added. */
export function mergeContainer(format) {
  const ext = String(format.ext ?? '').toLowerCase();
  const codec = friendlyCodec(format.vcodec);
  const mp4Compatible = (ext === 'mp4' || ext === 'm4v')
    && (codec === 'H.264' || codec === 'HEVC');
  return mp4Compatible ? 'mp4' : 'mkv';
}

function formatNotes(format) {
  const notes = [];
  const range = format.dynamic_range;
  if (range && !/^sdr$/i.test(range)) notes.push(range.toUpperCase());
  const note = format.format_note ?? '';
  if (/hdr/i.test(note) && !notes.some((n) => /hdr/i.test(n))) notes.push('HDR');
  if (/dash/i.test(note)) notes.push('DASH');
  if (/premium/i.test(note)) notes.push('Premium');
  if (/live/i.test(note) || format.is_live) notes.push('Live');
  if (/m3u8|hls/i.test(format.protocol ?? '')) notes.push('HLS');
  if (format.has_drm) notes.push('DRM');
  return [...new Set(notes)];
}

/**
 * One display row + everything needed to download exactly this format.
 * downloadFormat / mergeOutputFormat feed straight into yt-dlp options.
 */
export function describeFormat(format, duration) {
  const kind = formatKind(format);
  if (!kind) return null;
  const label = qualityLabel(format, kind);
  const ext = String(format.ext ?? '').toUpperCase();
  const codecs = [friendlyCodec(format.vcodec), friendlyCodec(format.acodec)]
    .filter(Boolean);
  const kbps = bitrateKbps(format, kind);
  const bitrateLabel = kbps
    ? (kbps >= 1000 ? `${(kbps / 1000).toFixed(1)} Mbps` : `${Math.round(kbps)} kbps`)
    : '';
  const size = formatSize(format, duration);
  const sizeLabel = size ? `${size.approx ? '~' : ''}${fmtBytes(size.bytes)}` : 'size unknown';
  const resolution = format.width && format.height
    ? `${format.width}×${format.height}` : '';
  const notes = formatNotes(format);
  const merge = kind === 'video' ? mergeContainer(format) : null;

  const selectionLabel = kind === 'video'
    ? `${label} · ${ext} · ${codecs.join(' + ')} + best audio (${merge.toUpperCase()})`
    : [label, ext, codecs.join(' + ')].filter(Boolean).join(' · ');

  return {
    formatId: String(format.format_id),
    kind,
    label,
    resolution,
    ext,
    codecs,
    codecLabel: codecs.join(' + '),
    bitrateKbps: kbps,
    bitrateLabel,
    sizeBytes: size?.bytes ?? null,
    sizeApprox: size?.approx ?? false,
    sizeLabel,
    notes,
    mergeContainer: merge,
    mergeLabel: kind === 'video' ? `merges to ${merge.toUpperCase()}` : '',
    downloadFormat: kind === 'video' ? `${format.format_id}+bestaudio` : String(format.format_id),
    mergeOutputFormat: merge,
    selectionLabel,
    raw: format,
  };
}

function sortRows(rows) {
  const rank = (row) => [
    row.raw.height ?? 0,
    row.raw.fps ?? 0,
    row.bitrateKbps ?? 0,
    row.sizeBytes ?? 0,
  ];
  return rows.sort((a, b) => {
    const ra = rank(a);
    const rb = rank(b);
    for (let i = 0; i < ra.length; i += 1) {
      if (rb[i] !== ra[i]) return rb[i] - ra[i];
    }
    return a.formatId.localeCompare(b.formatId, undefined, { numeric: true });
  });
}

export const QUALITY_GROUPS = [
  { id: 'combined', title: 'Video + Audio' },
  { id: 'video', title: 'Video — best audio added' },
  { id: 'audio', title: 'Audio only' },
];

/**
 * Group every real format in info.formats for display.
 * Returns [] when the extractor gave no usable formats (presets still work).
 */
export function groupFormats(info) {
  const formats = Array.isArray(info?.formats) ? info.formats : [];
  const rows = formats
    .map((format) => describeFormat(format, info?.duration))
    .filter(Boolean);
  return QUALITY_GROUPS
    .map((group) => ({
      ...group,
      formats: sortRows(rows.filter((row) => row.kind === group.id)),
    }))
    .filter((group) => group.formats.length > 0);
}
