import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  groupFormats, describeFormat, formatKind, friendlyCodec, mergeContainer,
} from '../src/formats.js';

// Realistic YouTube info.formats (10-minute video), trimmed to the fields
// yt-dlp actually returns: combined, DASH video-only, audio-only, storyboards.
const info = {
  duration: 600,
  formats: [
    { format_id: 'sb0', ext: 'mhtml', format_note: 'storyboard', vcodec: 'none', acodec: 'none', width: 320, height: 180 },
    { format_id: 'sb1', ext: 'mhtml', format_note: 'storyboard', vcodec: 'none', acodec: 'none' },
    { format_id: '18', ext: 'mp4', format_note: '360p', width: 640, height: 360, fps: 30, vcodec: 'avc1.42001E', acodec: 'mp4a.40.2', tbr: 512, filesize: 38_400_000 },
    { format_id: '22', ext: 'mp4', format_note: '720p', width: 1280, height: 720, fps: 30, vcodec: 'avc1.64001F', acodec: 'mp4a.40.2', tbr: 2000 },
    // video-only H.264
    { format_id: '137', ext: 'mp4', format_note: '1080p', width: 1920, height: 1080, fps: 30, vcodec: 'avc1.640028', acodec: 'none', tbr: 4500, filesize_approx: 337_500_000 },
    { format_id: '136', ext: 'mp4', format_note: '720p', width: 1280, height: 720, fps: 30, vcodec: 'avc1.4d401f', acodec: 'none', tbr: 2300 },
    // video-only VP9, incl. 60fps and HDR
    { format_id: '313', ext: 'webm', format_note: '2160p60 HDR', width: 3840, height: 2160, fps: 60, vcodec: 'vp9', acodec: 'none', tbr: 18000, dynamic_range: 'HDR10' },
    { format_id: '308', ext: 'webm', format_note: '1440p60', width: 2560, height: 1440, fps: 60, vcodec: 'vp9', acodec: 'none', tbr: 9000 },
    { format_id: '248', ext: 'webm', format_note: '1080p', width: 1920, height: 1080, fps: 30, vcodec: 'vp9', acodec: 'none', tbr: 2600 },
    // video-only AV1
    { format_id: '401', ext: 'mp4', format_note: '2160p60', width: 3840, height: 2160, fps: 60, vcodec: 'av01.0.12M.08', acodec: 'none', tbr: 12000 },
    { format_id: '399', ext: 'mp4', format_note: '1080p', width: 1920, height: 1080, fps: 30, vcodec: 'av01.0.08M.08', acodec: 'none', tbr: 1800 },
    // audio-only
    { format_id: '251', ext: 'webm', format_note: 'medium', acodec: 'opus', vcodec: 'none', abr: 160, tbr: 160, filesize_approx: 12_000_000 },
    { format_id: '140', ext: 'm4a', format_note: 'medium', acodec: 'mp4a.40.2', vcodec: 'none', abr: 128, tbr: 128 },
    { format_id: '249', ext: 'webm', format_note: 'low', acodec: 'opus', vcodec: 'none', abr: 50, tbr: 50 },
    // no size, no bitrate → size unknown
    { format_id: '999', ext: 'mp4', width: 426, height: 240, vcodec: 'avc1.4d400d', acodec: 'none' },
  ],
};

test('groups every real format, storyboards excluded', () => {
  const groups = groupFormats(info);
  assert.deepEqual(groups.map((g) => g.id), ['combined', 'video', 'audio']);
  assert.deepEqual(groups.map((g) => g.title),
    ['Video + Audio', 'Video — best audio added', 'Audio only']);
  const allIds = groups.flatMap((g) => g.formats.map((f) => f.formatId));
  assert.equal(allIds.length, 13);
  assert.ok(!allIds.includes('sb0') && !allIds.includes('sb1'));
});

test('sorts each group by quality descending', () => {
  const [combined, video, audio] = groupFormats(info);
  assert.deepEqual(combined.formats.map((f) => f.formatId), ['22', '18']);
  // 2160p60 VP9 (18 Mbps) before 2160p60 AV1 (12 Mbps), then 1440p60,
  // then 1080p by bitrate, 720p, 240p last.
  assert.deepEqual(video.formats.map((f) => f.formatId),
    ['313', '401', '308', '137', '248', '399', '136', '999']);
  assert.deepEqual(audio.formats.map((f) => f.formatId), ['251', '140', '249']);
});

test('labels: quality, fps, codecs, resolution, HDR note', () => {
  const [, video, audio] = groupFormats(info);
  const hdr = video.formats[0];
  assert.equal(hdr.label, '2160p60');
  assert.equal(hdr.resolution, '3840×2160');
  assert.equal(hdr.codecLabel, 'VP9');
  assert.equal(hdr.bitrateLabel, '18.0 Mbps');
  assert.ok(hdr.notes.includes('HDR10'));
  assert.equal(video.formats.find((f) => f.formatId === '137').label, '1080p');
  assert.equal(audio.formats[0].label, '160 kbps');
  assert.equal(audio.formats[0].codecLabel, 'Opus');
  assert.equal(audio.formats[1].codecLabel, 'AAC');
});

test('size fallbacks: exact, approx, bitrate estimate, unknown', () => {
  const [combined, video, audio] = groupFormats(info);
  const exact = combined.formats.find((f) => f.formatId === '18');
  assert.equal(exact.sizeBytes, 38_400_000);
  assert.equal(exact.sizeApprox, false);
  assert.ok(!exact.sizeLabel.startsWith('~'));
  const approx = video.formats.find((f) => f.formatId === '137');
  assert.equal(approx.sizeApprox, true);
  assert.ok(approx.sizeLabel.startsWith('~'));
  // 128 kbps × 600 s = 9.6 MB estimated
  const estimated = audio.formats.find((f) => f.formatId === '140');
  assert.equal(estimated.sizeBytes, 128 * 1000 / 8 * 600);
  assert.equal(estimated.sizeApprox, true);
  const unknown = video.formats.find((f) => f.formatId === '999');
  assert.equal(unknown.sizeBytes, null);
  assert.equal(unknown.sizeLabel, 'size unknown');
});

test('download mapping per kind', () => {
  const [combined, video, audio] = groupFormats(info);
  // combined + audio download exactly that format, no merge
  assert.equal(combined.formats[0].downloadFormat, '22');
  assert.equal(combined.formats[0].mergeOutputFormat, null);
  assert.equal(audio.formats[0].downloadFormat, '251');
  assert.equal(audio.formats[0].mergeOutputFormat, null);
  // video-only adds best audio; H.264/MP4 merges to MP4, VP9/WebM and AV1 to MKV
  const h264 = video.formats.find((f) => f.formatId === '137');
  assert.equal(h264.downloadFormat, '137+bestaudio');
  assert.equal(h264.mergeOutputFormat, 'mp4');
  assert.equal(h264.mergeLabel, 'merges to MP4');
  const vp9 = video.formats.find((f) => f.formatId === '248');
  assert.equal(vp9.downloadFormat, '248+bestaudio');
  assert.equal(vp9.mergeOutputFormat, 'mkv');
  const av1 = video.formats.find((f) => f.formatId === '399');
  assert.equal(av1.mergeOutputFormat, 'mkv');
  assert.match(h264.selectionLabel, /1080p.*MP4.*H\.264.*best audio \(MP4\)/);
});

test('kind + codec helpers, missing formats degrade gracefully', () => {
  assert.equal(formatKind({ format_id: 'x', ext: 'mhtml', vcodec: 'none', acodec: 'none' }), null);
  assert.equal(formatKind({ format_id: 'x', vcodec: 'avc1', acodec: 'mp4a' }), 'combined');
  assert.equal(formatKind({ vcodec: 'avc1', acodec: 'none' }), null); // no format_id
  assert.equal(friendlyCodec('avc1.640028'), 'H.264');
  assert.equal(friendlyCodec('vp09.00.51.08'), 'VP9');
  assert.equal(friendlyCodec('av01.0.12M.08'), 'AV1');
  assert.equal(friendlyCodec('mp4a.40.2'), 'AAC');
  assert.equal(mergeContainer({ ext: 'mp4', vcodec: 'hev1.1.6' }), 'mp4');
  assert.equal(mergeContainer({ ext: 'webm', vcodec: 'vp9' }), 'mkv');
  assert.deepEqual(groupFormats({}), []);
  assert.deepEqual(groupFormats({ formats: [] }), []);
  assert.deepEqual(groupFormats(null), []);
  assert.equal(describeFormat({ format_id: 'sb', ext: 'mhtml' }, 60), null);
});
