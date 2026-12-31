'use strict';

/**
 * plugins/04-tools.js
 * Commands: sticker, poll, readmore, base64, kalkulator, pick, removebg
 */

const { rapikanError } = require('../../engine/pesanError');
const { db } = require('../../engine/store');
const mess           = require('../../config/mess');
const { genThumbnail, jpegkan } = require('../../engine/thumbnail');
const { addStickerExif, videoKeStickerWebp } = require('../../engine/sticker');
const { uploadInfo, upload, urlGambar, apiGet, url: apiUrl, auth: apiAuth } = require('../../engine/api');
const { normalVideo } = require('../../engine/normalVideo');
const sekaliLihat = require('../../engine/sekaliLihat');
const { ambilTikTokCadangan, adaMediaTikTok } = require('../../engine/tiktok');

// ─── Helper: retry buat endpoint API yang sering 5xx sesaat ──────────────────
// yt-dlp di server API kadang kena limit/batasan usia dari YouTube, jadi request
// yang sama bisa sukses dicoba ulang. Hanya 5xx yang di-retry; 4xx (link salah)
// dan error jaringan dilempar langsung biar pesan errornya tetap jelas.
async function getDgnRetry(getter, attempts = 3) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try { return await getter(); }
    catch (e) {
      const st = e?.response?.status;
      if (!(st >= 500 && st <= 599)) throw e;
      lastErr = e;
      if (i < attempts - 1) await new Promise(r => setTimeout(r, 1000 * (i + 1)));
    }
  }
  throw lastErr;
}

// ─── Helper: mime type → ekstensi file ───────────────────────────────────────
function mimeToExt(mime) {
  const map = {
    'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png',
    'image/gif': 'gif', 'image/webp': 'webp', 'image/bmp': 'bmp',
    'video/mp4': 'mp4', 'video/3gpp': '3gp', 'video/mpeg': 'mpeg',
    'audio/mpeg': 'mp3', 'audio/mp4': 'mp4', 'audio/ogg': 'ogg',
    'audio/wav': 'wav', 'audio/aac': 'aac', 'audio/opus': 'opus',
    'application/pdf': 'pdf', 'application/zip': 'zip',
    'image/vnd.mozilla.apng': 'apng',
  };
  return map[mime] || 'bin';
}

// ─── Helper: nama file aman buat diupload ────────────────────────────────────
// `content.fileName` dari proto WA bisa ter-encode URL (mis.
// "soal_0020_nasib%20buruk.png") atau ada karakter aneh. Dinormalisasi biar
// nama yang dikirim ke host upload bersih (huruf/angka/titik/dash/underscore),
// dan ekstensinya selalu disamain sama mime asli.
function namaFileAman(nama, mime, fallbackExt) {
  const ext  = fallbackExt || mimeToExt(mime);
  let bersih = '';
  try { bersih = decodeURIComponent(String(nama || '')); } catch { bersih = String(nama || ''); }
  bersih = bersih.split(/[\\/]/).pop()                 // buang path
                 .replace(/[^A-Za-z0-9._-]/g, '_')     // sisain karakter aman
                 .replace(/^_+|_+$/g, '');
  const base = bersih.replace(/\.[A-Za-z0-9]{1,5}$/, '').slice(0, 60);
  return `${base || `file_${Date.now()}`}.${ext}`;
}

// In-memory session store: `${botId}:${sender}` -> conversationId
const gptSessions     = new Map();
const geminiSessions  = new Map();
const deepaiSessions  = new Map();

// ─── Helper: ambil media (direct/caption ATAU reply) → { msgType, buffer, mime } ──
// Kirim gambar/video dengan caption ".cmd" → msg.message = media (direct).
// Reply media → media ada di extendedTextMessage.contextInfo.quotedMessage.
/** Naikkan resolusi lokal (2x lanczos + sharpen). Cadangan saat API upscale mati. */
async function upscaleLokal(buf) {
  const sharp = require('sharp');
  const meta = await sharp(buf, { failOn: 'none' }).metadata();
  const w = Math.max(1, Math.round((meta.width || 1) * 2));
  const h = Math.max(1, Math.round((meta.height || 1) * 2));
  const batas = 4096;
  const skala = Math.min(1, batas / Math.max(w, h));
  return sharp(buf, { failOn: 'none' })
    .resize({ width: Math.round(w * skala), height: Math.round(h * skala), kernel: 'lanczos3', fit: 'fill' })
    .sharpen({ sigma: 1 })
    .jpeg({ quality: 92 })
    .toBuffer();
}

async function extractMedia(ctx, allowed = ['imageMessage', 'videoMessage', 'stickerMessage', 'audioMessage', 'documentMessage']) {
  const { client, msg } = ctx;
  const rawMsg  = msg.message || {};
  const msgType = Object.keys(rawMsg)[0] || '';
  const quoted  = rawMsg?.extendedTextMessage?.contextInfo?.quotedMessage;
  const quotedType = quoted ? Object.keys(quoted)[0] : null;

  const isDirect = allowed.includes(msgType);
  const isQuoted = allowed.includes(quotedType);
  if (!isDirect && !isQuoted) return null;

  const content = isDirect ? rawMsg[msgType] : quoted[quotedType];
  const fixed   = Object.assign({}, content);
  for (const f of ['mediaKey', 'fileSha256', 'fileEncSha256']) {
    if (typeof fixed[f] === 'string') fixed[f] = Buffer.from(fixed[f], 'base64');
  }
  const sourceType = isDirect ? msgType : quotedType;
  const buffer     = Buffer.from(await client.message.downloadBytes({ [sourceType]: fixed }));
  const mime       = content.mimetype || 'application/octet-stream';
  return { msgType: sourceType, buffer, mime, isDirect, isQuoted };
}

// ─── Helper: pilih N video terbaik dari hasil pencarian TikTok ───────────────
// Skor = berapa banyak kata kunci (>2 huruf) yang muncul di judul; seri →
// durasi terpendek; masih seri → peringkat API yang lebih atas.
// heuristik kata-per-kata; upgrade ke fuzzy/embedding kalau hasil
// teratas sering melenceng. Endpoint tidak mengirim playCount, jadi popularitas
// belum bisa dipakai sebagai patokan.
const keyWords = (q) => String(q || '').toLowerCase().split(/\s+/).filter(w => w.length > 2);
const keyMatch = (title, q) => {
  const w = keyWords(q);
  return w.length > 0 && String(title || '').toLowerCase().includes(w[0]);
};

function pickTopVideos(list, q, n = 3) {
  const words = keyWords(q);
  const scored = list.map((v, i) => {
    const title = String(v.title || '').toLowerCase();
    const hit   = words.filter(w => title.includes(w)).length;
    return { v, matcher: words.length ? hit / words.length : 0.5, dur: parseInt(v.duration, 10) || 999, i };
  });
  scored.sort((a, b) => b.matcher - a.matcher || a.dur - b.dur || a.i - b.i);
  return scored.slice(0, n).map(s => s.v);
}

// Cookies YouTube (opsional): dipakai kalau file-nya ada, supaya YouTube tidak
// minta verifikasi "Sign in to confirm you're not a bot" dari IP VPS datacenter.
// Format: Netscape cookies.txt hasil export dari browser yang sudah login YouTube.
const COOKIE_YT = require('path').resolve(__dirname, '../../data/cookies/youtube.txt');
function ytArgs(argv) {
  try {
    const fs = require('fs');
    if (fs.existsSync(COOKIE_YT) && fs.statSync(COOKIE_YT).size > 100) {
      return ['--cookies', COOKIE_YT, ...argv];
    }
  } catch {}
  return argv;
}

// Jalanin yt-dlp. missing=true kalau binary nggak ada (mis. di Windows lokal).
// Dipakai bareng oleh `.play` dan `.ttsearch`.
function runYtDlp(argv, timeoutMs = 180000) {
  const { spawn } = require('child_process');
  return new Promise(resolve => {
    let out = '', err = '', done = false, ch;
    try { ch = spawn('yt-dlp', ['--force-ipv4', ...ytArgs(argv)]); } catch (e) { return resolve({ ok: false, out: '', err: String(e.message), missing: true }); }
    const timer = setTimeout(() => { try { ch.kill('SIGKILL'); } catch {} finish({ ok: false, out, err: err + ' [timeout]' }); }, timeoutMs);
    const finish = r => { if (!done) { done = true; clearTimeout(timer); resolve(r); } };
    ch.stdout.on('data', d => { out += d; });
    ch.stderr.on('data', d => { err += d; });
    ch.on('error', e => finish({ ok: false, out, err: String(e.message), missing: e.code === 'ENOENT' }));
    ch.on('close', code => finish({ ok: code === 0, out, err }));
  });
}

// In-flight deduplication: anti-stampede jika ratusan request unduh lagu sama bersamaan
const inflightAudioDownloads = new Map();

// ─── Bantu .rvo: baca media dari quote / pesan aslinya ───────────────────────
const TIPE_MEDIA_RVO = ['imageMessage', 'videoMessage', 'audioMessage', 'documentMessage', 'stickerMessage'];
const BUNGKUS_MEDIA = ['viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension',
  'ephemeralMessage', 'documentWithCaptionMessage'];

/** Buka bungkus view-once/ephemeral berlapis pada konten pesan. */
// ─── Helper: kirim media satu pin Pinterest (gambar + video) ─────────────────
async function kirimMediaPinterest({ client, jid, url, mess, T }) {
  const axios = require('axios');
  const { data } = await axios.get(`${process.env.BASE_API}api/download/pinterest`, {
    params: { url }, headers: { 'X-API-Key': process.env.KEY_API }, timeout: 30000,
  });
  const d = (data?.result ?? data?.results) ?? data?.result;
  if (!d) throw new Error(T('tools.err.api_kosong'));
  const videos = (Array.isArray(d.videos) ? d.videos : [])
    .map(v => v.url || v)
    .filter(u => typeof u === 'string' && /\.mp4(\?|$)/i.test(u));
  const images = (Array.isArray(d.images) ? d.images : [])
    .map(i => i.url || i.download_url || i)
    .filter(u => typeof u === 'string' && u);
  // API Pinterest mengembalikan variants ukuran untuk SATU gambar yang sama
  // (original/1200x/736x/...), bukan beberapa gambar berbeda. Ambil hanya
  // kualitas terbaik agar satu pin tidak terkirim berulang kali.
  const gambarTerbaik = images.find(u => /\/originals\//i.test(u)) || images[0];
  if (!videos.length && !images.length) throw new Error(T('tools.err.media_pin_kosong'));
  const judul = String(d.title || '').split('|')[0].trim().slice(0, 80) || 'Pinterest';
  const caption = T('tools.pin.caption_satu', { judul });
  for (const vu of videos.slice(0, 1)) {
    const res = await axios.get(vu, { responseType: 'arraybuffer', timeout: 60000 });
    const buf = Buffer.from(res.data);
    const thumb = await genThumbnail(buf, 'video/mp4');
    await client.message.send(jid, { type: 'video', media: buf, mimetype: 'video/mp4', caption, ...(thumb ? { jpegThumbnail: thumb } : {}) });
  }
  for (const iu of (videos.length ? [] : (gambarTerbaik ? [gambarTerbaik] : []))) {
    const res = await axios.get(iu, { responseType: 'arraybuffer', timeout: 30000 });
    const { buf, ct } = await jpegkan(Buffer.from(res.data), res.headers['content-type']);
    const thumb = await genThumbnail(buf, ct);
    await client.message.send(jid, { type: 'image', media: buf, mimetype: ct, caption, ...(thumb ? { jpegThumbnail: thumb } : {}) });
  }
  return { judul, video: videos.length > 0, gambar: videos.length ? 0 : (gambarTerbaik ? 1 : 0) };
}

const PIN_PER_BATCH = 2;

/** Ambil `n` item acak (tanpa duplikat) dari array. */
function pilihAcak(arr, n) {
  const salinan = arr.slice();
  for (let i = salinan.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [salinan[i], salinan[j]] = [salinan[j], salinan[i]];
  }
  return salinan.slice(0, Math.min(n, salinan.length));
}

/** Kirim foto hasil pin: satu album (maks 10) dengan satu caption. */
async function kirimFotoPin({ client, jid, q, list, mulai, sampai }) {
  const axios = require('axios');
  const siap = [];
  for (let i = mulai; i < sampai; i++) {
    const item = list[i];
    const imgUrl = item?.gambar || item?.image || item?.thumbnail || item?.url;
    if (!imgUrl || typeof imgUrl !== 'string') continue;
    try {
      const imgRes = await axios.get(imgUrl, { responseType: 'arraybuffer', timeout: 15000 });
      // Banyak hasil Pinterest berformat .webp — konversi dulu supaya WA tidak menolak.
      const { buf: imgBuf, ct } = await jpegkan(Buffer.from(imgRes.data), imgRes.headers['content-type']);
      const thumb = await genThumbnail(imgBuf, ct);
      siap.push({ buf: imgBuf, ct, thumb });
    } catch { /* satu foto gagal: lanjut ke berikutnya */ }
  }
  if (!siap.length) return 0;

  const caption = `Hasil ditemukan: ${q}`;
  if (siap.length === 1) {
    const it = siap[0];
    await client.message.send(jid, {
      type: 'image', media: it.buf, mimetype: it.ct, caption,
      ...(it.thumb ? { jpegThumbnail: it.thumb } : {}),
    });
    return 1;
  }

  // Album WhatsApp: kirim placeholder albumMessage (type collection), lalu
  // tiap gambar diikat ke placeholder lewat messageAssociation MEDIA_ALBUM.
  let terkirim = 0;
  try {
    const album = await client.message.send(jid, {
      albumMessage: { expectedImageCount: siap.length, expectedVideoCount: 0 },
    }, { additionalAttributes: { type: 'collection' } });
    const parentKey = { remoteJid: jid, fromMe: true, id: album.id };
    for (let k = 0; k < siap.length; k++) {
      const it = siap[k];
      await client.message.send(jid, {
        type: 'image', media: it.buf, mimetype: it.ct,
        ...(k === 0 ? { caption } : {}),
        ...(it.thumb ? { jpegThumbnail: it.thumb } : {}),
        messageContextInfo: {
          messageAssociation: { associationType: 1, parentMessageKey: parentKey },
        },
      });
      terkirim = k + 1;
    }
    return terkirim;
  } catch (e) {
    console.warn('[Pin] album gagal, kirim satu-satu:', e.message);
  }
  // Cadangan: gambar yang belum terkirim dikirim terpisah.
  for (let k = terkirim; k < siap.length; k++) {
    const it = siap[k];
    try {
      await client.message.send(jid, {
        type: 'image', media: it.buf, mimetype: it.ct,
        ...(k === terkirim && terkirim === 0 ? { caption } : {}),
        ...(it.thumb ? { jpegThumbnail: it.thumb } : {}),
      });
    } catch { /* lanjut */ }
  }
  return siap.length;
}

function bukaBungkus(c) {
  let isi = c;
  for (let i = 0; i < 5 && isi; i++) {
    const k = Object.keys(isi).find((x) => BUNGKUS_MEDIA.includes(x));
    if (!k || !isi[k]?.message) break;
    isi = isi[k].message;
  }
  return isi;
}

/** contextInfo dari tipe node apa pun (perintah bisa diketik sebagai teks/gambar/...). */
function contextInfoPesan(m) {
  return m?.extendedTextMessage?.contextInfo
    || m?.imageMessage?.contextInfo
    || m?.videoMessage?.contextInfo
    || m?.audioMessage?.contextInfo
    || m?.documentMessage?.contextInfo
    || null;
}

/**
 * Field biner dari WA kadang bukan Uint8Array: string base64, `{ type:'Buffer',
 * data:[...] }`, atau objek bernomor `{ 0:12, 1:34 }`. zapo menolak semuanya
 * ("message has no downloadable media"), jadi diseragamkan jadi Buffer dulu.
 */
function keBufferPesan(v) {
  if (!v) return null;
  if (Buffer.isBuffer(v)) return v;
  if (v instanceof Uint8Array) return Buffer.from(v);
  if (typeof v === 'string') {
    const b = Buffer.from(v, 'base64');
    return b.length ? b : null;
  }
  if (Array.isArray(v)) return v.length ? Buffer.from(v) : null;
  if (typeof v === 'object') {
    if (Array.isArray(v.data)) return Buffer.from(v.data);
    const angka = Object.keys(v).filter((k) => /^\d+$/.test(k)).sort((a, b) => a - b);
    if (angka.length) return Buffer.from(angka.map((k) => v[k] & 0xff));
  }
  return null;
}

/**
 * Media siap diunduh? Butuh `directPath` berupa string berisi + `mediaKey` yang
 * bisa jadi Uint8Array. Field yang tidak ada sering muncul sebagai objek kosong
 * `{}` (hasil decode proto), dan `{}` itu truthy — makanya tipe dicek, bukan
 * cuma keberadaannya.
 */
function siapUnduh(node) {
  if (!node || typeof node.directPath !== 'string' || !node.directPath) return false;
  const mk = keBufferPesan(node.mediaKey);
  return Boolean(mk && mk.length);
}

module.exports = async function toolsHandler(ctx) {
  // ctx.t terikat ke bahasa user; fallback aman untuk jalur lama tanpa i18n.
  const T     = typeof ctx.t === 'function' ? ctx.t : (k) => k;
  // Stiker bersuara dicatat ref audionya sebelum apa pun — salinan quote dari
  // WhatsApp membuang `audioMessage`, jadi `.wm` reply bergantung pada cache ini.
  try {
    const sak = require('../../engine/stikerAudioCache');
    const st  = sak.dariKonten(ctx.msg?.message);
    if (st) sak.simpan(st, st.audioMessage);
  } catch {}

  if (!ctx.isCmd) {
    return false;
  }

  // ─── Helper: cari di Spotify → unduh audio langsung (jalur utama .play) ────
  // api/search/spotify kasih metadata, api/download/spotify kasih audio base64.
  // Jauh lebih cepat dari yt-dlp (≈6 detik vs ≈20 detik buat 1 lagu).
  // Downloader Spotify di BE punya kuota harian; kalau habis, ambil metadata
  // tetap kepakai buat caption + cover sementara audionya dari yt-dlp.
  async function cariSpotify(kueri) {
    const axios = require('axios');
    const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();

    let list = [];
    for (let coba = 0; coba < 2 && !list.length; coba++) {
      try {
        const res = await axios.get(`${process.env.BASE_API}api/search/spotify`, {
          params: { q: kueri },
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 25000,
          validateStatus: () => true,
        });
        const d = (res.data?.result ?? res.data?.results);
        list = Array.isArray(d) ? d : (d?.tracks || []);
      } catch { /* coba sekali lagi */ }
    }
    if (!list.length) return null;

    // pilih yang judul+artisnya paling cocok, bukan asal item pertama
    const tokens = norm(kueri).split(' ').filter(t => t.length > 1);
    const skor = (s) => {
      const teks = norm(`${s.name || ''} ${s.artist || ''}`);
      return tokens.reduce((n, tk) => n + (teks.includes(tk) ? 1 : 0), 0);
    };
    const top = [...list].sort((a, b) => skor(b) - skor(a))[0];
    const tid = top.tid || String(top.url || top.link || '').split('/track/')[1] || '';
    const trackUrl = top.url || top.link || (tid ? `https://open.spotify.com/track/${tid}` : '');
    let cover = top.cover || top.image || top.thumbnail || top.thumbnail_url || top.artwork || '';

    // Field cover search terkadang kosong. oEmbed resmi Spotify tetap memberi
    // thumbnail_url tanpa mengganti sumber lagu ke platform lain.
    if (!cover && trackUrl) {
      try {
        const oembed = await axios.get('https://open.spotify.com/oembed', {
          params: { url: trackUrl }, timeout: 15000, validateStatus: () => true,
        });
        if (oembed.status === 200) cover = oembed.data?.thumbnail_url || '';
      } catch { /* cover opsional; audio tetap diproses */ }
    }

    return {
      title: top.name || kueri,
      artist: top.artist || '',
      album: top.album || '',
      cover,
      dur: top.duration || '',
      tid,
      url: trackUrl,
    };
  }

  async function ambilAudioSpotify(kueri) {
    const axios = require('axios');
    const base = process.env.BASE_API;
    const key = process.env.KEY_API;

    const meta = await cariSpotify(kueri);
    if (!meta) return { ok: false, alasan: T('tools.play.spotify_tidak_ada') };
    if (!meta.tid) return { ok: false, alasan: T('tools.play.spotify_link_invalid'), meta };

    // unduh audionya (base64 di dalam JSON)
    let hasil = null;
    let errorDownloadSpotify = null;
    for (let coba = 0; coba < 1 && !hasil; coba++) {
      try {
        const res = await axios.get(`${base}api/download/spotify`, {
          params: { url: `https://open.spotify.com/track/${meta.tid}` },
          headers: { 'X-API-Key': key },
          timeout: 120000,
          maxContentLength: 64 * 1024 * 1024,
          maxBodyLength: 64 * 1024 * 1024,
        });
        const d = res.data?.result;
        if (d?.downloadUrl) {
          hasil = d;
        } else if (res.status !== 200 || res.data?.success === false) {
          // Beberapa HTTP client/mock mengembalikan 500 sebagai response normal.
          errorDownloadSpotify = { response: res };
          if (res.data?.error?.code === 'tsd_daily_limit_reached') break;
        }
      } catch (e) {
        errorDownloadSpotify = e;
        // kuota harian downloader habis → percuma diulang
        if (e?.response?.data?.error?.code === 'tsd_daily_limit_reached') break;
      }
    }
    if (!hasil) {
      const kode = errorDownloadSpotify?.response?.data?.error?.code;
      const pesan = errorDownloadSpotify?.response?.data?.message;
      const alasan = kode === 'tsd_daily_limit_reached'
        ? 'Kuota harian download Spotify API habis. Coba lagi besok atau gunakan .play.'
        : (pesan || T('tools.play.spotify_down'));
      return { ok: false, alasan, meta, kodeError: kode || null };
    }

    const url = String(hasil.downloadUrl);
    const koma = url.indexOf(',');
    const mimeHeader = koma > 0 ? url.slice(5, koma).split(';')[0].trim() : '';
    const mime = hasil.contentType || mimeHeader || 'audio/mp4';
    const buf = Buffer.from(koma > 0 ? url.slice(koma + 1) : url, 'base64');
    if (!buf.length) return { ok: false, alasan: T('tools.play.spotify_kosong'), meta };

    return { ok: true, buf, mime, ...meta };
  }

  // ─── Helper: cari + unduh audio lagu (yt-dlp local → ffmpeg mp3) ───────────
  // Dipakai bareng `.play`, `.spotify` (tombol), dan `.spotifydl` (fallback
  // waktu spotidown.app mati). Balikin { ok, buf, mime, title, artist, dur }
  // atau { ok:false, alasan } — pemanggil yang ngurus pesan ke user.
  async function ambilAudioLagu(kueri) {
    const fs = require('fs');
    const os = require('os');
    const path = require('path');
    const { spawn } = require('child_process');

    const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();

    // 1) Prioritaskan yt-dlp lokal: pada VPS ini search ±3 detik, sedangkan
    // API yts dapat memakan ±12 detik. API hanya fallback jika lokal gagal.
    let pick = null;
    let kandidat = [];
    const normTokens = norm(kueri).split(' ').filter(t => t.length > 1);
    const srch = await runYtDlp(['--flat-playlist', '--no-warnings', '-J', `ytsearch10:${kueri}`], 30000);
    if (srch.ok) {
      let list = [];
      try { list = JSON.parse(srch.out)?.entries || []; } catch {}
      const scored = list
        .filter(e => e && e.id && !e.is_live && Number.isFinite(e.duration))
        .filter(e => e.duration >= 30 && e.duration <= 600)
        .map(e => {
          const t = norm(e.title);
          const hit = normTokens.filter(tk => t.includes(tk)).length;
          const off = /official|lyric|audio|music video|topic/.test(t) ? 1 : 0;
          return { ...e, _ratio: normTokens.length ? hit / normTokens.length : 0, _off: off };
        })
        .sort((a, b) => (b._ratio - a._ratio) || (b._off - a._off) || (a.duration - b.duration));
      kandidat = scored;
      pick = kandidat[0]
        || list.find(e => e && e.id && Number.isFinite(e.duration) && e.duration <= 3600)
        || null;
      if (pick && !kandidat.some(e => e.id === pick.id)) kandidat = [pick];
    }

    if (!pick) {
      try {
        const axios = require('axios');
        const res = await axios.get(`${process.env.BASE_API}api/search/yts`, {
          params: { q: kueri }, headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 15000, validateStatus: () => true,
        });
        const items = res.status === 200 && Array.isArray((res.data?.result ?? res.data?.results)?.items)
          ? (res.data.result ?? res.data.results).items : [];
        const keDetik = (value) => {
          const parts = String(value || '').split(':').map(Number);
          return parts.length && parts.every(Number.isFinite)
            ? parts.reduce((total, n) => total * 60 + n, 0) : NaN;
        };
        kandidat = items.map((e, index) => ({
          id: e.videoId || e.id,
          title: e.judul || e.title,
          uploader: e.channel || e.uploader,
          url: e.url,
          duration: keDetik(e.durasi || e.duration),
          duration_string: e.durasi || e.duration_str,
          is_live: e.isLive ?? e.is_live,
          _index: index,
        })).filter(e => e.id && !e.is_live && e.duration >= 30 && e.duration <= 600)
          .map(e => {
            const title = norm(e.title);
            const hit = normTokens.filter(token => title.includes(token)).length;
            return { ...e, _ratio: normTokens.length ? hit / normTokens.length : 0 };
          })
          .sort((a, b) => (b._ratio - a._ratio) || (a._index - b._index));
        pick = kandidat[0] || null;
      } catch (e) {
        console.error('[PLAY] pencarian API yts gagal:', e.message);
      }
    }

    const CACHE_DIR = path.resolve(__dirname, '../../data/audio_cache');
    if (!fs.existsSync(CACHE_DIR)) fs.mkdirSync(CACHE_DIR, { recursive: true });

    // Cek cache lokal berdasarkan YouTube ID — hemat bandwidth & respon instan
    if (pick?.id) {
      const cacheOgg   = path.join(CACHE_DIR, `${pick.id}.ogg`);
      const cacheAudio = fs.existsSync(cacheOgg) ? cacheOgg : path.join(CACHE_DIR, `${pick.id}.mp3`);
      const cacheMime  = cacheAudio.endsWith('.ogg') ? 'audio/ogg; codecs=opus' : 'audio/mpeg';
      const cacheMeta  = path.join(CACHE_DIR, `${pick.id}.json`);
      if (fs.existsSync(cacheAudio) && fs.existsSync(cacheMeta)) {
        try {
          const meta = JSON.parse(fs.readFileSync(cacheMeta, 'utf8'));
          return {
            ok: true,
            buf: fs.readFileSync(cacheAudio),
            mime: cacheMime,
            title: meta.title || pick.title,
            artist: meta.artist || pick.uploader,
            dur: meta.dur || '',
            cached: true,
          };
        } catch {}
      }

      // Single-flight in-flight deduplication: tunggu request yang sedang jalan untuk ID yang sama
      if (inflightAudioDownloads.has(pick.id)) {
        return await inflightAudioDownloads.get(pick.id);
      }
    }

    if (!pick) {
      // API pencarian dan yt-dlp sama-sama gagal → coba peta hasil yt-search
      // ke jalur unduh API yang sama. Jangan kembali ke ytmp3 yang diblokir.
      const search = require('yt-search');
      const look = await search(kueri);
      const conv = (look.videos || []).filter(v => v.seconds >= 30 && v.seconds <= 600)[0] || look.videos?.[0];
      if (!conv) return { ok: false, alasan: T('tools.play.lagu_tidak_ada') };
      return await unduhAudioViaApi({
        id: conv.videoId,
        url: conv.url,
        title: conv.title,
        uploader: conv.author?.name || conv.channel,
        duration: conv.seconds,
        duration_string: conv.timestamp,
      });
    }

    async function ubahKeMp3(rawBuf) {
      const bersih = f => { try { fs.unlinkSync(f); } catch {} };
      // 1) Sumber sudah MP3 → kirim apa adanya, tanpa encode.
      if (rawBuf.length > 3 && (rawBuf.slice(0, 3).toString('ascii') === 'ID3'
          || (rawBuf[0] === 0xFF && (rawBuf[1] & 0xE0) === 0xE0))) {
        return { finalBuf: rawBuf, mime: 'audio/mpeg' };
      }
      const tmpIn = path.join(os.tmpdir(), `play_in_${Date.now()}`);
      fs.writeFileSync(tmpIn, rawBuf);
      // 2) WebM/Opus (khas ytmp3) → remux ke OGG dengan copy, ±0,6 dtk
      //    dibanding encode MP3 yang makan ±12 dtk.
      if (rawBuf.length > 4 && rawBuf[0] === 0x1A && rawBuf[1] === 0x45 && rawBuf[2] === 0xDF && rawBuf[3] === 0xA3) {
        const tmpOgg = path.join(os.tmpdir(), `play_out_${Date.now()}.ogg`);
        try {
          await new Promise((resolve, reject) => {
            const ff = spawn('ffmpeg', ['-y', '-i', tmpIn, '-vn', '-c:a', 'copy', '-f', 'ogg', tmpOgg]);
            ff.on('error', reject);
            ff.on('close', code => code !== 0 ? reject(new Error(`ffmpeg exit ${code}`)) : resolve());
          });
          const oggBuf = fs.readFileSync(tmpOgg);
          if (oggBuf.length > 1000) {
            bersih(tmpIn); bersih(tmpOgg);
            return { finalBuf: oggBuf, mime: 'audio/ogg; codecs=opus' };
          }
        } catch { /* lanjut encode mp3 */ }
        bersih(tmpOgg);
      }
      // 3) Format lain (M4A/AAC) → Opus 64k mono. Benchmark VPS: ±5 detik
      // dan setengah ukuran MP3 128k (±9,6 detik), sekaligus format VN WA.
      const tmpOut = path.join(os.tmpdir(), `play_out_${Date.now()}.ogg`);
      let finalBuf = rawBuf, ffOk = false;
      try {
        await new Promise((resolve, reject) => {
          const ff = spawn('ffmpeg', ['-y', '-i', tmpIn, '-vn', '-map_metadata', '-1',
            '-c:a', 'libopus', '-b:a', '64k', '-ar', '48000', '-ac', '1', tmpOut]);
          ff.on('error', reject);
          ff.on('close', code => code !== 0 ? reject(new Error(`ffmpeg exit ${code}`)) : resolve());
        });
        const opusBuf = fs.readFileSync(tmpOut);
        if (opusBuf.length < 1000) throw new Error('Hasil Opus kosong');
        finalBuf = opusBuf;
        ffOk = true;
      } catch (eOpus) {
        // Fallback kompatibilitas: kalau encoder Opus tidak tersedia, coba MP3.
        const tmpMp3 = path.join(os.tmpdir(), `play_out_${Date.now()}.mp3`);
        try {
          await new Promise((resolve, reject) => {
            const ff = spawn('ffmpeg', ['-y', '-i', tmpIn, '-vn', '-codec:a', 'libmp3lame', '-b:a', '128k', tmpMp3]);
            ff.on('error', reject);
            ff.on('close', code => code !== 0 ? reject(new Error(`ffmpeg exit ${code}`)) : resolve());
          });
          finalBuf = fs.readFileSync(tmpMp3);
          ffOk = true;
          bersih(tmpMp3);
          bersih(tmpIn);
          bersih(tmpOut);
          return { finalBuf, mime: 'audio/mpeg' };
        } catch { /* kirim sumber apa adanya di bawah */ }
        bersih(tmpMp3);
      }
      bersih(tmpIn);
      bersih(tmpOut);
      return { finalBuf, mime: ffOk ? 'audio/ogg; codecs=opus' : 'audio/mp4' };
    }

    // yt-dlp bisa diblokir YouTube walau pencarian berhasil. Endpoint youtube
    // menyediakan MP4 yang sudah bersuara; ytfile mem-proxy unduhannya supaya
    // URL googlevideo yang terikat IP tidak ditolak saat diambil bot.
    async function unduhAudioViaApi(target) {
      const axios = require('axios');
      const url = target.url || `https://www.youtube.com/watch?v=${target.id}`;
      const cfg = {
        headers: { 'X-API-Key': process.env.KEY_API },
        timeout: 90000,
        validateStatus: () => true,
      };
      let d = null;

      // Jalur utama: ytmp3 pakai id. /download/youtube sering balas 500
      // "Video memerlukan login or memiliki batasan usia." untuk video yang
      // sebenarnya bebas, sedangkan ytmp3 untuk id yang sama tetap kasih
      // daftar audio (webm/opus) yang bisa diambil lewat ytfile.
      if (target.id) {
        const r = await axios.get(`${process.env.BASE_API}api/download/ytmp3`, { ...cfg, params: { id: target.id } });
        if (r.status === 200 && r.data?.success !== false) d = (r.data?.result ?? r.data?.results) || null;
      }

      // Cadangan: metadata lengkap dari endpoint youtube.
      if (!d) {
        const meta = await axios.get(`${process.env.BASE_API}api/download/youtube`, { ...cfg, params: { url } });
        if (meta.status !== 200 || meta.data?.success === false) {
          const error = new Error(meta.data?.message || T('tools.play.meta_gagal'));
          error.response = meta;
          throw error;
        }
        d = (meta.data?.result ?? meta.data?.results) ?? meta.data?.result;
      }

      const videos = Array.isArray(d?.videos) ? d.videos : [];
      const video = videos.find(v => v.has_audio && /360|480/.test(String(v.quality || '')))
        || videos.find(v => v.has_audio);
      const audios = Array.isArray(d?.audios) ? d.audios : [];
      const audio = audios.find(a => /128|131/.test(String(a.bitrate || a.quality || '')))
        || audios[0]
        || d?.audio;
      const rawUrl = audio?.url || video?.url || video?.download_url;
      if (!rawUrl) throw new Error(T('tools.play.tanpa_media_suara'));

      const file = await axios.get(`${process.env.BASE_API}api/download/ytfile?url=${encodeURIComponent(rawUrl)}`, {
        responseType: 'arraybuffer',
        timeout: 120000,
        maxContentLength: 100 * 1024 * 1024,
        maxBodyLength: 100 * 1024 * 1024,
        headers: { 'X-API-Key': process.env.KEY_API },
        validateStatus: () => true,
      });
      if (file.status !== 200) throw new Error(T('tools.play.file_audio_gagal'));
      const rawBuf = Buffer.from(file.data);
      if (rawBuf.length < 1000) throw new Error(T('tools.play.file_audio_kosong'));

      const { finalBuf, mime } = await ubahKeMp3(rawBuf);
      return {
        ok: true,
        buf: finalBuf,
        mime: mime || 'audio/mp4',
        title: d?.title || target.title,
        artist: d?.channel || target.uploader,
        dur: d?.duration_str || target.duration_string || '',
      };
    }

    async function unduhKandidatViaApi() {
      let errorTerakhir = null;
      const daftar = kandidat.length ? kandidat.slice(0, 3) : [pick].filter(Boolean);
      for (const target of daftar) {
        try {
          return await unduhAudioViaApi(target);
        } catch (e) {
          errorTerakhir = e;
          console.error(`[PLAY] API gagal untuk ${target?.id || kueri}: ${e.message}`);
        }
      }
      throw errorTerakhir || new Error(T('tools.play.tanpa_kandidat'));
    }

    const doDownload = async () => {
      // Tanpa cookies, yt-dlp dari IP VPS kena bot-check YouTube dan buang
      // puluhan detik sebelum jatuh ke API. Langsung ke API kalau begitu.
      const cookieYt = path.resolve(__dirname, '../../data/cookies/youtube.txt');
      if (!fs.existsSync(cookieYt)) return await unduhKandidatViaApi();

      try {
        // 2) Unduh audio lokal (URL-nya terikat IP server ini)
        const tmpl = path.join(os.tmpdir(), `play_${Date.now()}.%(ext)s`);
        const dl = await runYtDlp(['-f', 'bestaudio[ext=m4a]/bestaudio', '--no-playlist', '--no-warnings',
                                   '--no-simulate', '--print', 'after_move:filepath',
                                   '-o', tmpl, pick.id], 240000);
        const filePath = (dl.out || '').trim().split('\n').pop().trim();
        if (!dl.ok || !filePath || !fs.existsSync(filePath)) throw new Error(T('tools.play.unduh_gagal'));
        const rawBuf = fs.readFileSync(filePath);
        try { fs.unlinkSync(filePath); } catch {}

        // 3) Siapkan audio yang playable di WA (MP3 apa adanya / OGG remux)
        const { finalBuf, mime } = await ubahKeMp3(rawBuf);

        const fmtDur = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
        const durStr = pick.duration_string || (pick.duration ? fmtDur(pick.duration) : '');

        // Simpan ke cache disk lokal untuk pemanggilan berulang
        if (pick?.id && finalBuf) {
          try {
            const extCache = /ogg|opus/.test(mime || '') ? 'ogg' : 'mp3';
            fs.writeFileSync(path.join(CACHE_DIR, `${pick.id}.${extCache}`), finalBuf);
            fs.writeFileSync(path.join(CACHE_DIR, `${pick.id}.json`), JSON.stringify({
              title: pick.title, artist: pick.uploader, dur: durStr, ts: Date.now()
            }));
            // Auto-clean: buang cache > 24 jam atau jika melebihi 50 lagu terbaru
            const items = fs.readdirSync(CACHE_DIR).map(f => ({ p: path.join(CACHE_DIR, f), t: fs.statSync(path.join(CACHE_DIR, f)).mtimeMs }));
            const now = Date.now();
            items.forEach(it => { if (now - it.t > 86400000) { try { fs.unlinkSync(it.p); } catch {} } });
            if (items.length > 100) {
              items.sort((a, b) => a.t - b.t).slice(0, items.length - 100).forEach(it => { try { fs.unlinkSync(it.p); } catch {} });
            }
          } catch {}
        }

        return {
          ok: true, buf: finalBuf, mime: mime || 'audio/mp4',
          title: pick.title, artist: pick.uploader, dur: durStr,
        };
      } catch (eYt) {
        // yt-dlp lokal diblokir/rate-limit → endpoint youtube + ytfile.
        console.error(`[PLAY] yt-dlp gagal untuk ${pick?.id || kueri}: ${eYt.message}`);
        return await unduhKandidatViaApi();
      }
    };

    if (pick?.id) {
      const p = doDownload();
      inflightAudioDownloads.set(pick.id, p);
      try {
        return await p;
      } finally {
        inflightAudioDownloads.delete(pick.id);
      }
    }

    return await doDownload();
  }


  const { command, args, reply, react, sock, client, jid, sender, msg, botData, isGroup } = ctx;
  const p = botData.prefix;

  switch (command) {

    // ── sticker ────────────────────────────────────────────────────────────
    case 'sticker':
    case 's': {
      const rawMsg     = msg.message || {};
      const msgType    = Object.keys(rawMsg)[0] || '';
      const quoted     = rawMsg?.extendedTextMessage?.contextInfo?.quotedMessage;
      const quotedType = quoted ? Object.keys(quoted)[0] : null;

      const mediaTypes    = ['imageMessage', 'videoMessage', 'stickerMessage'];
      const isDirectMedia = mediaTypes.includes(msgType);
      const isQuotedMedia = quotedType && mediaTypes.includes(quotedType);

      if (!isDirectMedia && !isQuotedMedia) {
        await reply(T('tools.sticker.butuh_media', { p }));
        return true;
      }

      try {
        const sharp     = require('sharp');
        const fs        = require('fs');
        const path      = require('path');
        const os        = require('os');

        let buffer, mime;

        if (isDirectMedia) {
          const content = rawMsg[msgType];
          const fixed   = Object.assign({}, content);
          for (const f of ['mediaKey','fileSha256','fileEncSha256']) {
            if (typeof fixed[f] === 'string') fixed[f] = Buffer.from(fixed[f], 'base64');
          }
          buffer = await client.message.downloadBytes({ [msgType]: fixed });
          mime   = content.mimetype || 'image/jpeg';
        } else {
          const content = quoted[quotedType];
          const fixed   = Object.assign({}, content);
          for (const f of ['mediaKey','fileSha256','fileEncSha256']) {
            if (typeof fixed[f] === 'string') fixed[f] = Buffer.from(fixed[f], 'base64');
          }
          buffer = await client.message.downloadBytes({ [quotedType]: fixed });
          mime   = content.mimetype || 'image/jpeg';
        }

        const isVideo = /video/.test(mime) || mime === 'image/gif';

        if (isVideo) {
          const tmpDir = os.tmpdir();
          const inExt  = mime === 'image/gif' ? 'gif' : 'mp4';
          const tmpIn  = path.join(tmpDir, `sticker_in_${Date.now()}.${inExt}`);
          const tmpOut = path.join(tmpDir, `sticker_out_${Date.now()}.webp`);
          fs.writeFileSync(tmpIn, buffer);

          // Durasi 10 detik; resolusi/fps/quality turun otomatis kalau kegedean.
          const { buf: webpBuffer } = await videoKeStickerWebp(tmpIn, tmpOut);

          try { fs.unlinkSync(tmpIn); } catch {}
          try { fs.unlinkSync(tmpOut); } catch {}

          if (!webpBuffer || webpBuffer.length > 500 * 1024) {
            await reply(T('tools.sticker.terlalu_besar', { kb: Math.round(webpBuffer.length/1024) }));
            return true;
          }

          const finalBuf = await addStickerExif(webpBuffer, mess.packname, mess.author);
          await client.message.send(jid, { type: 'sticker', media: finalBuf, mimetype: 'image/webp' });
        } else {
          const webpBuffer = await sharp(Buffer.from(buffer))
            .resize(512, 512, { fit: 'contain', background: { r: 255, g: 255, b: 255, alpha: 0 } })
            .webp({ quality: 90, lossless: false })
            .toBuffer();
          const finalBuf = await addStickerExif(webpBuffer, mess.packname, mess.author);
          await client.message.send(jid, { type: 'sticker', media: finalBuf, mimetype: 'image/webp' });
        }
      } catch (e) {
        await reply(T('tools.sticker.gagal', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── wm ────────────────────────────────────────────────────────────────
    case 'wm': {
      const rawMsg     = msg.message || {};
      const msgType    = Object.keys(rawMsg)[0] || '';
      const quoted     = rawMsg?.extendedTextMessage?.contextInfo?.quotedMessage;
      const quotedType = quoted ? Object.keys(quoted)[0] : null;

      const ciKutip = rawMsg?.extendedTextMessage?.contextInfo || {};
      // Salinan quote dari WhatsApp nggak selalu bawa `audioMessage` (terbukti:
      // qStAudio=false padahal stikernya bersuara). Pesan aslinya diambil dari
      // cache engine lewat stanzaId, cara yang sama dipakai `.rvo`.
      let asliKutip = null;
      try { asliKutip = ctx.sock?.message?.lookupQuote?.(ciKutip.remoteJid || jid, ciKutip.stanzaId) || null; } catch {}

      // Sound sticker (hasil `.sa`) datang sebagai wadah `audioStickerMessage`
      // > message.stickerMessage yang membawa `audioMessage`. Tipe ini tidak ada
      // di daftar media biasa, jadi dibuka dulu; tanpa itu `.wm` di stiker
      // bersuara cuma balas "Penggunaan: ..." (laporan 2026-12-14).
      const bukaStikerAudio = (m) => {
        const bungkus = m?.audioStickerMessage;
        const dalam   = bungkus ? (bungkus.message || bungkus) : m;
        const st      = dalam?.stickerMessage;
        return st && st.audioMessage ? st : null;
      };
      const stikerAudioLangsung = bukaStikerAudio(rawMsg);
      // Salinan quote membuang `audioMessage`, pesan asli di cache engine sering
      // sudah lewat (cache cuma 300 entri & hilang tiap restart), jadi sumber
      // ketiga: cache audio yang kita catat sendiri (engine/stikerAudioCache).
      let stikerAudioDariCache = null;
      try {
        const sak     = require('../../engine/stikerAudioCache');
        const stKutip = sak.dariKonten(asliKutip) || quoted?.stickerMessage || null;
        const ref     = stKutip ? sak.ambil(stKutip) : null;
        if (ref) stikerAudioDariCache = { ...stKutip, audioMessage: ref };
      } catch {}
      const stikerAudioKutipan  = bukaStikerAudio(quoted) || bukaStikerAudio(asliKutip) || stikerAudioDariCache;


      // Sementara: rekam bentuk asli pesan yang di-reply biar ketahuan kenapa
      // stiker bersuara tidak terdeteksi.
      try {
        const qSub = quoted ? Object.keys(quoted[quotedType] || {}).slice(0, 25) : null;
        const aAs  = asliKutip?.audioStickerMessage;
        const aSt  = aAs ? (aAs.message || aAs)?.stickerMessage : asliKutip?.stickerMessage;
        require('fs').appendFileSync('/tmp/wm_dump.log', JSON.stringify({
          t: new Date().toISOString(),
          mTop: Object.keys(rawMsg).slice(0, 5),
          qTop: quoted ? Object.keys(quoted).slice(0, 5) : null,
          qSub,
          qAs: !!(quoted && quoted.audioStickerMessage),
          qSt: !!(quoted && quoted.stickerMessage),
          qStAudio: !!(quoted && quoted.stickerMessage && quoted.stickerMessage.audioMessage),
          mStAudio: !!(rawMsg.stickerMessage && rawMsg.stickerMessage.audioMessage),
          adaAsli: !!asliKutip,
          asliTop: asliKutip ? Object.keys(asliKutip).slice(0, 6) : null,
          asliStKeys: aSt ? Object.keys(aSt).slice(0, 25) : null,
          asliAudio: !!aSt?.audioMessage,
          deteksi: !!stikerAudioKutipan,
          dariCache: !!stikerAudioDariCache,
        }) + '\n');
      } catch {}


      const stickerTypes = ['imageMessage', 'videoMessage', 'stickerMessage'];
      const isDirectMedia = stickerTypes.includes(msgType) || !!stikerAudioLangsung;
      const isQuotedMedia = (quotedType && stickerTypes.includes(quotedType)) || !!stikerAudioKutipan;

      if (!isDirectMedia && !isQuotedMedia) {
        await reply(T('tools.wm.pakai', { p }));
        return true;
      }

      // Parse packname & author dari args
      const wmInput   = args.join(' ').trim();
      const [wmPack, wmAuthor] = wmInput.split('|').map(s => s.trim());
      const packname  = wmPack   || process.env.STICKER_PACK_NAME || 'BotGenk';
      const author    = wmAuthor || process.env.STICKER_AUTHOR    || 'botgenk.biz.id';

      try {
        const sharp  = require('sharp');
        const fs     = require('fs');
        const path   = require('path');
        const { spawn } = require('child_process');
        const os     = require('os');

        let buffer, mime;
        // Sumber bisa stiker bersuara: medianya ada di `stickerMessage` di dalam
        // wadah `audioStickerMessage`, jadi objek itu yang diunduh/dibaca.
        const stikerAudio = stikerAudioLangsung || stikerAudioKutipan || null;
        const tipeSumber  = stikerAudio ? 'stickerMessage' : (isDirectMedia ? msgType : quotedType);
        const isiSumber   = stikerAudio || (isDirectMedia ? rawMsg[msgType] : quoted[quotedType]);

        {
          const content = isiSumber;
          const fixed   = Object.assign({}, content);
          for (const f of ['mediaKey','fileSha256','fileEncSha256']) {
            if (typeof fixed[f] === 'string') fixed[f] = Buffer.from(fixed[f], 'base64');
          }
          buffer = Buffer.from(await client.message.downloadBytes({ [tipeSumber]: fixed }));
          mime   = content.mimetype || 'image/webp';
        }

        const activeType = isDirectMedia ? msgType : quotedType;
        // Stiker gerak bukan cuma video/GIF: sticker WebP animasi juga. Ditandai
        // chunk `ANIM` di header RIFF. Tanpa cek ini dia jatuh ke jalur sharp →
        // cuma frame pertama yang dipakai, hasilnya stiker diam (laporan 2026-12-14).
        const kepalaWebp  = buffer.subarray(12, 128).toString('latin1');
        const isAnimWebp  = mime === 'image/webp' && kepalaWebp.includes('ANIM');
        const isAnimated  = activeType === 'videoMessage' || mime === 'image/gif' || isAnimWebp;
        let webpBuffer;

        if (isAnimWebp) {
          // Frame-nya sudah benar 512×512: cukup ganti EXIF-nya. Re-encode cuma
          // nurunin kualitas dan berisiko motong frame.
          webpBuffer = buffer;
        } else if (isAnimated) {
          // Video/GIF → animated WebP lewat helper bersama. Filter di sini WAJIB
          // canvas 512×512 + pad + format=yuva420p; kalau nggak, WhatsApp
          // nge-flatten jadi stiker diam (lihat catatan di engine/sticker.js).
          const tmpDir = os.tmpdir();
          const inExt  = mime === 'image/gif' ? 'gif' : 'mp4';
          const tmpIn  = path.join(tmpDir, `wm_in_${Date.now()}.${inExt}`);
          const tmpOut = path.join(tmpDir, `wm_out_${Date.now()}.webp`);
          fs.writeFileSync(tmpIn, buffer);
          const { buf } = await videoKeStickerWebp(tmpIn, tmpOut);
          try { fs.unlinkSync(tmpIn); } catch {}
          try { fs.unlinkSync(tmpOut); } catch {}
          webpBuffer = buf;
        } else {
          // Gambar/stiker → WebP via sharp
          webpBuffer = await sharp(buffer)
            .resize(512, 512, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
            .webp({ quality: 80 })
            .toBuffer();
        }

        // Inject EXIF metadata baru
        const withExif = await addStickerExif(webpBuffer, packname, author);

        if (stikerAudio) {
          // Stiker bersuara: audionya harus ikut, kalau tidak hasilnya diam total.
          // Bentuk pesannya sama dengan `.sa`: `audioStickerMessage` > stickerMessage
          // + audioMessage. Audionya diunduh ulang lalu diunggah lagi supaya semua
          // kunci medianya milik kita (bukan numpang referensi pengirim asal).
          const { proto } = require('zapo-js');
          const { randomBytes } = require('node:crypto');

          const asalAudio = Object.assign({}, stikerAudio.audioMessage);
          for (const f of ['mediaKey','fileSha256','fileEncSha256']) {
            if (typeof asalAudio[f] === 'string') asalAudio[f] = Buffer.from(asalAudio[f], 'base64');
          }
          const mimetypeAudio = asalAudio.mimetype || 'audio/ogg; codecs=opus';
          const audioBuf = Buffer.from(await client.message.downloadBytes({ audioMessage: asalAudio }));

          const [upAudio, upStiker] = await Promise.all([
            client.message.prepareMedia(audioBuf, { type: 'audio', mimetype: mimetypeAudio }),
            client.message.prepareMedia(withExif, { type: 'sticker', mimetype: 'image/webp' }),
          ]);
          const a = upAudio?.audioMessage;
          const s = upStiker?.stickerMessage;
          if (!a?.directPath || !s?.directPath) throw new Error(T('tools.wm.upload_suara_gagal'));

          const sekarang = Math.floor(Date.now() / 1000);
          const detik    = Number(asalAudio.seconds);

          const stickerMessage = {
            ...s,
            mimetype: 'image/webp',
            height: Number(stikerAudio.height) || 512,
            width:  Number(stikerAudio.width)  || 512,
            mediaKeyTimestamp: s.mediaKeyTimestamp || sekarang,
            isAnimated: true,
            stickerSentTs: Date.now(),
            audioMessage: {
              url: a.url,
              directPath: a.directPath,
              mediaKey: a.mediaKey,
              fileEncSha256: a.fileEncSha256,
              fileSha256: a.fileSha256,
              fileLength: a.fileLength,
              mediaKeyTimestamp: a.mediaKeyTimestamp || sekarang,
              ...(a.streamingSidecar ? { streamingSidecar: a.streamingSidecar } : {}),
              ...(asalAudio.waveform && asalAudio.waveform.length ? { waveform: asalAudio.waveform } : {}),
              mimetype: mimetypeAudio,
              ptt: asalAudio.ptt === true,
              seconds: Number.isFinite(detik) && detik > 0 ? Math.max(1, Math.round(detik)) : 1,
            },
          };

          const bytes = Buffer.from(proto.Message.encode({
            messageContextInfo: { messageSecret: randomBytes(32) },
            audioStickerMessage: { message: { stickerMessage } },
          }).finish());

          // Sementara: bukti angka saat Pak tes `.wm` di stiker bersuara.
          console.log('[WM-SUARA]', JSON.stringify({
            mime: mimetypeAudio,
            detik: asalAudio.seconds,
            pttAsal: asalAudio.ptt,
            audioKB: Math.round(audioBuf.length / 1024),
            upLen: a.fileLength,
            upSeconds: a.seconds,
            adaDp: !!a.directPath,
            stikerKB: Math.round(withExif.length / 1024),
            bytes: bytes.length,
          }));

          if (String(jid).endsWith('@g.us')) {
            await client.message.kirimPesanGrupMentah(jid, bytes, { mediatype: 'sticker' });
          } else {
            await client.message.kirimPesanDMMentah(jid, bytes, { mediatype: 'sticker' });
          }
          return true;
        }

        await client.message.send(jid, {
          type: 'sticker',
          media: withExif,
          mimetype: 'image/webp',
        });
      } catch (e) {
        console.error('[WM] Error:', e.message);
        await reply(T('tools.wm.gagal', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── poll ──────────────────────────────────────────────────────────────
    case 'poll': {
      // Format: .poll Pertanyaan? | Opsi1 | Opsi2 | Opsi3
      const full  = args.join(' ');
      const parts = full.split('|').map(s => s.trim()).filter(Boolean);
      if (parts.length < 3) {
        await reply(T('tools.poll.format', { p }));
        return true;
      }
      const question = parts[0];
      const options  = parts.slice(1);
      try {
        await client.message.send(jid, {
          type: 'poll',
          name: question,
          options: options,
          selectableCount: 1,
        });
      } catch (e) {
        console.error('[Poll] Error:', e.message);
        // Fallback text poll
        const optList = options.map((o, i) => `${i + 1}. ${o}`).join('\n');
        await reply(T('tools.poll.fallback', { tanya: question, opsi: optList }));
      }
      return true;
    }

    // ── tovn / 2vo / tomp3 — convert audio/video ke VN atau MP3 ────────────
    case 'tovn':
    case '2vo':
    case 'tomp3': {
      const mauMp3   = command === 'tomp3';
      const rawMsg   = msg.message || {};
      const msgType  = Object.keys(rawMsg)[0] || '';
      const contextInfoTovn = rawMsg?.extendedTextMessage?.contextInfo
        || rawMsg?.audioMessage?.contextInfo
        || rawMsg?.videoMessage?.contextInfo
        || rawMsg?.stickerMessage?.contextInfo
        || rawMsg?.audioStickerMessage?.contextInfo
        || null;
      const quoted   = contextInfoTovn?.quotedMessage;
      const quotedType = quoted ? Object.keys(quoted)[0] : null;

      // Stiker audio dapat datang sebagai stickerMessage.audioMessage ataupun
      // dibungkus audioStickerMessage.message.stickerMessage. Salinan quote WA
      // sering tidak membawa audioMessage, jadi cocokkan fileSha256 stiker ke
      // cache stikerAudioCache yang sudah ada.
      const audioCacheTovn = require('../../engine/stikerAudioCache');
      const stikerDariWadah = (wadah) => audioCacheTovn.dariKonten(wadah) || wadah?.stickerMessage || null;
      const stikerLangsungTovn = stikerDariWadah(rawMsg?.audioStickerMessage) || stikerDariWadah(rawMsg);
      const stikerQuotedTovn = stikerDariWadah(quoted?.audioStickerMessage) || stikerDariWadah(quoted);
      let audioStikerLangsung = stikerLangsungTovn?.audioMessage || null;
      let audioStikerQuoted = stikerQuotedTovn?.audioMessage || null;
      if (!audioStikerLangsung && stikerLangsungTovn) audioStikerLangsung = audioCacheTovn.ambil(stikerLangsungTovn);
      if (!audioStikerQuoted && stikerQuotedTovn) audioStikerQuoted = audioCacheTovn.ambil(stikerQuotedTovn);

      const allowed  = ['audioMessage', 'videoMessage', 'documentMessage'];
      const isDirect = allowed.includes(msgType) || msgType === 'audioStickerMessage' || Boolean(audioStikerLangsung);
      const isQuoted = allowed.includes(quotedType) || quotedType === 'audioStickerMessage' || Boolean(audioStikerQuoted);

      if (!isDirect && !isQuoted) {
        await reply(T('tools.tovn.butuh_media', { p, cmd: command, jenis: mauMp3 ? 'MP3' : T('tools.istilah.voice_note') }));
        return true;
      }

      let tmpIn, tmpOut;
      try {
        await react(mess.reactLoading);
        const fs     = require('fs');
        const path   = require('path');
        const os     = require('os');
        const { spawn } = require('child_process');

        let srcType, srcContent;
        const pakaiQuotedTovn = Boolean(quoted) && (isQuoted && (!isDirect || msgType === 'extendedTextMessage'));
        if (pakaiQuotedTovn) {
          srcType    = audioStikerQuoted ? 'audioMessage' : quotedType;
          srcContent = audioStikerQuoted || quoted?.[srcType];
        } else if (isDirect) {
          srcType    = audioStikerLangsung ? 'audioMessage' : msgType;
          srcContent = audioStikerLangsung || rawMsg[srcType];
        } else {
          srcType    = audioStikerQuoted ? 'audioMessage' : quotedType;
          srcContent = audioStikerQuoted || quoted?.[srcType];
        }
        if (!srcContent) throw new Error(T('tools.tovn.butuh_media', { p, cmd: command, jenis: mauMp3 ? 'MP3' : T('tools.istilah.voice_note') }));
        const fixed = Object.assign({}, srcContent);
        for (const f of ['mediaKey','fileSha256','fileEncSha256']) {
          if (typeof fixed[f] === 'string') fixed[f] = Buffer.from(fixed[f], 'base64');
        }
        const inBuf = Buffer.from(await client.message.downloadBytes({ [srcType]: fixed }));
        let inExt = mimeToExt(srcContent.mimetype || (srcType === 'videoMessage' ? 'video/mp4' : 'audio/mpeg'));
        if (inExt === 'bin') inExt = srcType === 'videoMessage' ? 'mp4' : 'mp3';
        const outExt = mauMp3 ? 'mp3' : 'ogg';
        tmpIn  = path.join(os.tmpdir(), `audio_in_${Date.now()}.${inExt}`);
        tmpOut = path.join(os.tmpdir(), `audio_out_${Date.now()}.${outExt}`);
        fs.writeFileSync(tmpIn, inBuf);

        // Deteksi jalur audio dulu. Video bisu sebelumnya cuma menghasilkan
        // "ffmpeg exit 1", padahal penyebabnya bisa dijelaskan ke user.
        const probe = await new Promise((resolve) => {
          const pr = spawn('ffprobe', ['-v', 'error', '-select_streams', 'a:0',
            '-show_entries', 'stream=codec_name:format=duration', '-of', 'json', tmpIn]);
          let out = '';
          pr.stdout.on('data', (d) => { out += d; });
          pr.on('error', () => resolve({ codec: '', seconds: null }));
          pr.on('close', () => {
            try {
              const j = JSON.parse(out);
              resolve({
                codec: j.streams?.[0]?.codec_name || '',
                seconds: Math.max(1, Math.round(Number(j.format?.duration) || 0)) || null,
              });
            } catch { resolve({ codec: '', seconds: null }); }
          });
        });
        if (!probe.codec) throw new Error(T('tools.tovn.tanpa_audio'));

        await new Promise((resolve, reject) => {
          // HE-AAC bisa bikin start_pts negatif; WA menolak audio hasilnya.
          const norm = mauMp3 ? 'aresample=44100:async=1:first_pts=0' : 'aresample=48000:async=1:first_pts=0';
          const ffArgs = mauMp3
            ? ['-y', '-i', tmpIn, '-map', '0:a:0', '-vn', '-map_metadata', '-1',
               '-af', norm, '-c:a', 'libmp3lame', '-b:a', '192k', '-ar', '44100',
               '-avoid_negative_ts', 'make_zero', tmpOut]
            : ['-y', '-i', tmpIn, '-map', '0:a:0', '-vn', '-map_metadata', '-1',
               '-af', norm, '-c:a', 'libopus', '-b:a', '64k', '-ar', '48000', '-ac', '1',
               '-application', 'audio', '-compression_level', '10',
               '-avoid_negative_ts', 'make_zero', tmpOut];
          const ff = spawn('ffmpeg', ffArgs);
          let err = '';
          ff.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
          ff.on('error', reject);
          ff.on('close', code => code !== 0
            ? reject(new Error(`ffmpeg exit ${code}: ${err.split('\n').filter(Boolean).pop() || 'unknown'}`))
            : resolve());
        });

        const outBuf = fs.readFileSync(tmpOut);
        await client.message.send(jid, {
          type: 'audio',
          media: outBuf,
          mimetype: mauMp3 ? 'audio/mpeg' : 'audio/ogg; codecs=opus',
          ptt: !mauMp3,
          ...(probe.seconds ? { seconds: probe.seconds } : {}),
        });
        await react(mess.reactSuccess);
      } catch (e) {
        console.error('[TOVN/TOMP3] gagal:', e?.message || e);
        await react(mess.reactError);
        await reply(T('tools.tovn.gagal', { jenis: mauMp3 ? 'MP3' : T('tools.istilah.voice_note'), err: rapikanError(e) }));
      } finally {
        const fs = require('fs');
        if (tmpIn) { try { fs.unlinkSync(tmpIn); } catch {} }
        if (tmpOut) { try { fs.unlinkSync(tmpOut); } catch {} }
      }
      return true;
    }

    // ── todoc — kirim ulang media/file sebagai dokumen ────────────────────
    case 'todoc': {
      const rawMsg     = msg.message || {};
      const msgType    = Object.keys(rawMsg)[0] || '';
      const quoted     = rawMsg?.extendedTextMessage?.contextInfo?.quotedMessage;
      const quotedType = quoted ? Object.keys(quoted)[0] : null;

      const allowed    = ['imageMessage','videoMessage','audioMessage','documentMessage','stickerMessage'];
      const isDirect   = allowed.includes(msgType);
      const isQuoted   = allowed.includes(quotedType);

      if (!isDirect && !isQuoted) {
        await reply(T('tools.todoc.butuh_file', { p }));
        return true;
      }

      try {
        await react(mess.reactLoading);
        const srcType    = isDirect ? msgType : quotedType;
        const srcContent = isDirect ? rawMsg[srcType] : quoted[srcType];
        const fixed      = Object.assign({}, srcContent);
        for (const f of ['mediaKey','fileSha256','fileEncSha256']) {
          if (typeof fixed[f] === 'string') fixed[f] = Buffer.from(fixed[f], 'base64');
        }
        const buf  = Buffer.from(await client.message.downloadBytes({ [srcType]: fixed }));
        const mime = srcContent.mimetype || 'application/octet-stream';
        const ext  = mimeToExt(mime);
        const fileName = srcContent.fileName || `file_${Date.now()}.${ext}`;

        await client.message.send(jid, {
          type: 'document',
          media: buf,
          mimetype: mime,
          fileName,
        });
        await react(mess.reactSuccess);
      } catch (e) {
        await react(mess.reactError);
        await reply(T('tools.todoc.gagal', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── readmore ──────────────────────────────────────────────────────────
    case 'readmore': {
      const text = args.join(' ');
      if (!text) { await reply(T('tools.readmore.pakai', { p })); return true; }
      const readMore = String.fromCharCode(8206).repeat(4001);
      const [left = '', right = ''] = text.split('|');
      await client.message.send(jid, { type: 'text', text: left + readMore + right });
      return true;
    }

    // ── base64 / encode ───────────────────────────────────────────────────
    // `.base64` ada di limitedCmds + ALL_COMMANDS, tapi handler-nya cuma
    // `case 'encode'`. Akibatnya `.base64` MOTONG limit lalu bot DIAM —
    // limit kebuang tanpa balasan. Dua-duanya diarahkan ke blok yang sama.
    case 'base64':
    case 'encode': {
      const text = args.join(' ');
      if (!text) { await reply(T('tools.base64.pakai_encode', { p })); return true; }
      await reply(T('tools.base64.hasil_encode', { hasil: Buffer.from(text).toString('base64') }));
      return true;
    }

    case 'decode': {
      const text = args.join(' ');
      if (!text) { await reply(T('tools.base64.pakai_decode', { p })); return true; }
      try {
        await reply(T('tools.base64.hasil_decode', { hasil: Buffer.from(text, 'base64').toString('utf-8') }));
      } catch {
        await reply(T('tools.base64.invalid'));
      }
      return true;
    }

    // ── brat — Brat text image maker ─────────────────────────────────────
    case 'brat': {
      const text = args.join(' ').trim();
      if (!text) { await reply(T('tools.brat.pakai', { p })); return true; }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const res = await axios.get(`${process.env.BASE_API}api/maker/brat`, {
          params: { text },
          headers: { 'X-API-Key': process.env.KEY_API },
          responseType: 'arraybuffer',
          timeout: 30000,
        });
        const buffer = Buffer.from(res.data);
        const ct = res.headers['content-type'] || 'image/jpeg';
        const sharp = require('sharp');
        const webpBuffer = await sharp(buffer)
          .resize(512, 512, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
          .webp({ quality: 90 })
          .toBuffer();
        const stickerBuffer = await addStickerExif(webpBuffer, process.env.STICKER_PACK_NAME, process.env.STICKER_AUTHOR);
        await client.message.send(jid, {
          type: 'sticker',
          media: stickerBuffer,
          mimetype: 'image/webp',
        }, { quoted: ctx.msg });
        await react(mess.reactSuccess);
      } catch (e) {
        await react(mess.reactError);
        await reply(`${mess.error}
${rapikanError(e)}`);
      }
      return true;
    }

    // ── bratvid — Brat animated sticker video ────────────────────────────
    case 'bratvid': {
      const text = args.join(' ').trim();
      if (!text) { await reply(T('tools.bratvid.pakai', { p })); return true; }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const res = await axios.get(`${process.env.BASE_API}api/maker/bratvid`, {
          params: { text, color: '#ffffff' },
          headers: { 'X-API-Key': process.env.KEY_API },
          responseType: 'arraybuffer',
          timeout: 30000,
        });
        const buffer = Buffer.from(res.data);
        // Sumbernya MP4 4,5 detik → di-loop biar genap 10 detik.
        const os   = require('os');
        const path = require('path');
        const fs   = require('fs');
        const tmpIn  = path.join(os.tmpdir(), `bratvid_in_${Date.now()}.mp4`);
        const tmpOut = path.join(os.tmpdir(), `bratvid_out_${Date.now()}.webp`);
        fs.writeFileSync(tmpIn, buffer);
        const { buf: webpBuffer } = await videoKeStickerWebp(tmpIn, tmpOut, { loop: true });
        try { fs.unlinkSync(tmpIn); } catch {}
        try { fs.unlinkSync(tmpOut); } catch {}
        const stickerBuffer = await addStickerExif(webpBuffer, process.env.STICKER_PACK_NAME, process.env.STICKER_AUTHOR);
        await client.message.send(jid, {
          type: 'sticker',
          media: stickerBuffer,
          mimetype: 'image/webp',
        }, { quoted: ctx.msg });
        await react(mess.reactSuccess);
      } catch (e) {
        await react(mess.reactError);
        await reply(`${mess.error}
${rapikanError(e)}`);
      }
      return true;
    }

    // ── attp — Animated Text To Picture (sticker) ────────────────────────
    case 'attp': {
      const text = args.join(' ').trim();
      if (!text) { await reply(T('tools.attp.pakai', { p })); return true; }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const res = await axios.get(`${process.env.BASE_API}api/maker/attp`, {
          params: { text },
          headers: { 'X-API-Key': process.env.KEY_API },
          responseType: 'arraybuffer',
          timeout: 30000,
        });
        const buffer = Buffer.from(res.data);
        // Sumbernya GIF 0,8 detik isi 20 warna (BE: FRAME_COUNT 20 × 40ms).
        // Diregang 12,5× + diinterpolasi jadi 60 frame/10 detik: warnanya jalan
        // sekali dari merah → kuning → hijau → biru → ungu (nggak ngulang kayak
        // loop) TAPI tetep ganti ~6×/detik (tanpa interpolasi cuma 2×/detik,
        // keliatan diam).
        const os   = require('os');
        const path = require('path');
        const fs   = require('fs');
        const tmpIn  = path.join(os.tmpdir(), `attp_in_${Date.now()}.gif`);
        const tmpOut = path.join(os.tmpdir(), `attp_out_${Date.now()}.webp`);
        fs.writeFileSync(tmpIn, buffer);
        const { buf: webpBuffer } = await videoKeStickerWebp(tmpIn, tmpOut, { regang: 12.5, fps: 6, halus: true });
        try { fs.unlinkSync(tmpIn); } catch {}
        try { fs.unlinkSync(tmpOut); } catch {}
        const stickerBuffer = await addStickerExif(webpBuffer, process.env.STICKER_PACK_NAME, process.env.STICKER_AUTHOR);
        await client.message.send(jid, {
          type: 'sticker',
          media: stickerBuffer,
          mimetype: 'image/webp',
        }, { quoted: ctx.msg });
        await react(mess.reactSuccess);
      } catch (e) {
        await react(mess.reactError);
        await reply(`${mess.error}
${rapikanError(e)}`);
      }
      return true;
    }

    // ── fakech — Fake Channel iOS ─────────────────────────────────────────
    case 'fakech': {
      const rawArgs = args.join(' ').trim();
      if (!rawArgs) {
        await reply(T('tools.fakech.pakai', { p }));
        return true;
      }

      const rawMsg     = msg.message || {};
      const msgType    = Object.keys(rawMsg)[0] || '';
      const quoted     = rawMsg?.extendedTextMessage?.contextInfo?.quotedMessage;
      const quotedType = quoted ? Object.keys(quoted)[0] : null;

      const isDirectImg = msgType === 'imageMessage';
      const isQuotedImg = quotedType === 'imageMessage';

      if (!isDirectImg && !isQuotedImg) {
        await reply(T('tools.fakech.butuh_foto', { p }));
        return true;
      }

      // parse nama dan followers — split koma pertama
      const commaIdx = rawArgs.indexOf(',');
      const nama      = commaIdx !== -1 ? rawArgs.slice(0, commaIdx).trim() : rawArgs.trim();
      const followers = commaIdx !== -1 ? rawArgs.slice(commaIdx + 1).trim() : '0';

      // format waktu otomatis HH.MM
      const now  = new Date();
      const time = `${String(now.getHours()).padStart(2, '0')}.${String(now.getMinutes()).padStart(2, '0')}`;

      try {
        await react(mess.reactLoading);
        const axios   = require('axios');
        const FormData = require('form-data');

        // download buffer foto
        let imgBuffer;
        if (isDirectImg) {
          const content = rawMsg.imageMessage;
          const fixed   = Object.assign({}, content);
          for (const f of ['mediaKey', 'fileSha256', 'fileEncSha256']) {
            if (typeof fixed[f] === 'string') fixed[f] = Buffer.from(fixed[f], 'base64');
          }
          imgBuffer = Buffer.from(await client.message.downloadBytes({ imageMessage: fixed }));
        } else {
          const content = quoted.imageMessage;
          const fixed   = Object.assign({}, content);
          for (const f of ['mediaKey', 'fileSha256', 'fileEncSha256']) {
            if (typeof fixed[f] === 'string') fixed[f] = Buffer.from(fixed[f], 'base64');
          }
          imgBuffer = Buffer.from(await client.message.downloadBytes({ imageMessage: fixed }));
        }

        // upload foto → dapat URL publik
        const form = new FormData();
        form.append('file', imgBuffer, { filename: `fakech_${Date.now()}.jpg`, contentType: 'image/jpeg' });
        const uploadRes = await axios.post(`${process.env.BASE_API}api/upload/tmpfiles`, form, {
          headers: { ...form.getHeaders(), 'X-API-Key': process.env.KEY_API },
          timeout: 20000,
        });
        const imageUrl = await urlGambar(uploadRes);
        if (!imageUrl) throw new Error(T('tools.umum.upload_foto_gagal'));

        const res = await axios.get(`${process.env.BASE_API}api/maker/fake-channel-ios`, {
          params: { name: nama, followers, time, image: imageUrl },
          headers: { 'X-API-Key': process.env.KEY_API },
          responseType: 'arraybuffer',
          timeout: 30000,
        });
        const resultBuffer  = Buffer.from(res.data);
        const jpegThumbnail = await genThumbnail(resultBuffer, 'image/png');
        await client.message.send(jid, {
          type: 'image',
          media: resultBuffer,
          mimetype: 'image/png',
          caption: '',
          ...(jpegThumbnail ? { jpegThumbnail } : {}),
        });
        await react(mess.reactSuccess);
      } catch (e) {
        await react(mess.reactError);
        await reply(`${mess.error}
${rapikanError(e)}`);
      }
      return true;
    }

    // ── fakecall — Fake Call Android ─────────────────────────────────────
    case 'fakecall': {
      const rawArgs = args.join(' ').trim();
      if (!rawArgs) {
        await reply(T('tools.fakecall.pakai', { p }));
        return true;
      }

      const rawMsg2     = msg.message || {};
      const msgType2    = Object.keys(rawMsg2)[0] || '';
      const quoted2     = rawMsg2?.extendedTextMessage?.contextInfo?.quotedMessage;
      const quotedType2 = quoted2 ? Object.keys(quoted2)[0] : null;

      const isDirectImg2 = msgType2 === 'imageMessage';
      const isQuotedImg2 = quotedType2 === 'imageMessage';

      if (!isDirectImg2 && !isQuotedImg2) {
        await reply(T('tools.fakecall.butuh_foto', { p }));
        return true;
      }

      const commaIdx2  = rawArgs.indexOf(',');
      const nama2      = commaIdx2 !== -1 ? rawArgs.slice(0, commaIdx2).trim() : rawArgs.trim();
      const duration   = commaIdx2 !== -1 ? rawArgs.slice(commaIdx2 + 1).trim() : '00:00:00';

      try {
        await react(mess.reactLoading);
        const axios    = require('axios');
        const FormData = require('form-data');

        // download buffer foto
        let imgBuffer;
        if (isDirectImg2) {
          const content = rawMsg2.imageMessage;
          const fixed   = Object.assign({}, content);
          for (const f of ['mediaKey', 'fileSha256', 'fileEncSha256']) {
            if (typeof fixed[f] === 'string') fixed[f] = Buffer.from(fixed[f], 'base64');
          }
          imgBuffer = Buffer.from(await client.message.downloadBytes({ imageMessage: fixed }));
        } else {
          const content = quoted2.imageMessage;
          const fixed   = Object.assign({}, content);
          for (const f of ['mediaKey', 'fileSha256', 'fileEncSha256']) {
            if (typeof fixed[f] === 'string') fixed[f] = Buffer.from(fixed[f], 'base64');
          }
          imgBuffer = Buffer.from(await client.message.downloadBytes({ imageMessage: fixed }));
        }

        // upload foto → dapat URL publik
        const form2 = new FormData();
        form2.append('file', imgBuffer, { filename: `fakecall_${Date.now()}.jpg`, contentType: 'image/jpeg' });
        const uploadRes2 = await axios.post(`${process.env.BASE_API}api/upload/tmpfiles`, form2, {
          headers: { ...form2.getHeaders(), 'X-API-Key': process.env.KEY_API },
          timeout: 20000,
        });
        const imageUrl2 = await urlGambar(uploadRes2);
        if (!imageUrl2) throw new Error(T('tools.umum.upload_foto_gagal'));

        const res2 = await axios.get(`${process.env.BASE_API}api/maker/fakecallandro`, {
          params: { name: nama2, duration, image: imageUrl2 },
          headers: { 'X-API-Key': process.env.KEY_API },
          responseType: 'arraybuffer',
          timeout: 30000,
        });
        const resultBuffer2  = Buffer.from(res2.data);
        const jpegThumbnail2 = await genThumbnail(resultBuffer2, 'image/png');
        await client.message.send(jid, {
          type: 'image',
          media: resultBuffer2,
          mimetype: 'image/png',
          caption: '',
          ...(jpegThumbnail2 ? { jpegThumbnail: jpegThumbnail2 } : {}),
        });
        await react(mess.reactSuccess);
      } catch (e) {
        await react(mess.reactError);
        await reply(`${mess.error}
${rapikanError(e)}`);
      }
      return true;
    }

    // ── fakecallip — Fake Call iPhone ────────────────────────────────────
    case 'fakecallip': {
      const rawArgs = args.join(' ').trim();
      if (!rawArgs) {
        await reply(T('tools.fakecallip.pakai', { p }));
        return true;
      }

      const rawMsg3     = msg.message || {};
      const msgType3    = Object.keys(rawMsg3)[0] || '';
      const quoted3     = rawMsg3?.extendedTextMessage?.contextInfo?.quotedMessage;
      const quotedType3 = quoted3 ? Object.keys(quoted3)[0] : null;

      const isDirectImg3 = msgType3 === 'imageMessage';
      const isQuotedImg3 = quotedType3 === 'imageMessage';

      if (!isDirectImg3 && !isQuotedImg3) {
        await reply(T('tools.fakecallip.butuh_foto', { p }));
        return true;
      }

      const commaIdx3 = rawArgs.indexOf(',');
      const nama3     = commaIdx3 !== -1 ? rawArgs.slice(0, commaIdx3).trim() : rawArgs.trim();
      const duration3 = commaIdx3 !== -1 ? rawArgs.slice(commaIdx3 + 1).trim() : '00:00:00';

      try {
        await react(mess.reactLoading);
        const axios    = require('axios');
        const FormData = require('form-data');

        let imgBuffer;
        if (isDirectImg3) {
          const content = rawMsg3.imageMessage;
          const fixed   = Object.assign({}, content);
          for (const f of ['mediaKey', 'fileSha256', 'fileEncSha256']) {
            if (typeof fixed[f] === 'string') fixed[f] = Buffer.from(fixed[f], 'base64');
          }
          imgBuffer = Buffer.from(await client.message.downloadBytes({ imageMessage: fixed }));
        } else {
          const content = quoted3.imageMessage;
          const fixed   = Object.assign({}, content);
          for (const f of ['mediaKey', 'fileSha256', 'fileEncSha256']) {
            if (typeof fixed[f] === 'string') fixed[f] = Buffer.from(fixed[f], 'base64');
          }
          imgBuffer = Buffer.from(await client.message.downloadBytes({ imageMessage: fixed }));
        }

        const form3 = new FormData();
        form3.append('file', imgBuffer, { filename: `fakecallip_${Date.now()}.jpg`, contentType: 'image/jpeg' });
        const uploadRes3 = await axios.post(`${process.env.BASE_API}api/upload/tmpfiles`, form3, {
          headers: { ...form3.getHeaders(), 'X-API-Key': process.env.KEY_API },
          timeout: 20000,
        });
        const imageUrl3 = await urlGambar(uploadRes3);
        if (!imageUrl3) throw new Error(T('tools.umum.upload_foto_gagal'));

        const res3 = await axios.get(`${process.env.BASE_API}api/maker/fakecalliphone`, {
          params: { name: nama3, duration: duration3, image: imageUrl3 },
          headers: { 'X-API-Key': process.env.KEY_API },
          responseType: 'arraybuffer',
          timeout: 30000,
        });
        const resultBuffer3  = Buffer.from(res3.data);
        const jpegThumbnail3 = await genThumbnail(resultBuffer3, 'image/png');
        await client.message.send(jid, {
          type: 'image',
          media: resultBuffer3,
          mimetype: 'image/png',
          caption: '',
          ...(jpegThumbnail3 ? { jpegThumbnail: jpegThumbnail3 } : {}),
        });
        await react(mess.reactSuccess);
      } catch (e) {
        await react(mess.reactError);
        await reply(`${mess.error}
${rapikanError(e)}`);
      }
      return true;
    }

    // ── fakedana — Fake Dana balance ─────────────────────────────────────
    case 'fakedana': {
      const amount = args.join(' ').trim();
      if (!amount) { await reply(T('tools.fakedana.pakai', { p })); return true; }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const res = await axios.get(`${process.env.BASE_API}api/maker/fakedana`, {
          params: { amount },
          headers: { 'X-API-Key': process.env.KEY_API },
          responseType: 'arraybuffer',
          timeout: 30000,
        });
        const resultBuffer  = Buffer.from(res.data);
        const jpegThumbnail = await genThumbnail(resultBuffer, 'image/png');
        await client.message.send(jid, {
          type: 'image',
          media: resultBuffer,
          mimetype: 'image/png',
          caption: '',
          ...(jpegThumbnail ? { jpegThumbnail } : {}),
        });
        await react(mess.reactSuccess);
      } catch (e) {
        await react(mess.reactError);
        await reply(`${mess.error}
${rapikanError(e)}`);
      }
      return true;
    }

    // ── fakeovo — Fake OVO balance ────────────────────────────────────────
    case 'fakeovo': {
      const amount = args.join(' ').trim();
      if (!amount) { await reply(T('tools.fakeovo.pakai', { p })); return true; }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const res = await axios.get(`${process.env.BASE_API}api/maker/fakeovo`, {
          params: { amount },
          headers: { 'X-API-Key': process.env.KEY_API },
          responseType: 'arraybuffer',
          timeout: 30000,
        });
        const resultBuffer  = Buffer.from(res.data);
        const jpegThumbnail = await genThumbnail(resultBuffer, 'image/png');
        await client.message.send(jid, {
          type: 'image',
          media: resultBuffer,
          mimetype: 'image/png',
          caption: '',
          ...(jpegThumbnail ? { jpegThumbnail } : {}),
        });
        await react(mess.reactSuccess);
      } catch (e) {
        await react(mess.reactError);
        await reply(`${mess.error}
${rapikanError(e)}`);
      }
      return true;
    }

    // ── fakegcios — Fake GC iOS ───────────────────────────────────────────
    case 'fakegcios': {
      const rawArgs = args.join(' ').trim();
      if (!rawArgs) {
        await reply(T('tools.fakegcios.pakai', { p }));
        return true;
      }

      const rawMsgGc     = msg.message || {};
      const msgTypeGc    = Object.keys(rawMsgGc)[0] || '';
      const quotedGc     = rawMsgGc?.extendedTextMessage?.contextInfo?.quotedMessage;
      const quotedTypeGc = quotedGc ? Object.keys(quotedGc)[0] : null;
      const isDirectGc   = msgTypeGc === 'imageMessage';
      const isQuotedGc   = quotedTypeGc === 'imageMessage';

      if (!isDirectGc && !isQuotedGc) {
        await reply(T('tools.fakegcios.butuh_foto', { p }));
        return true;
      }

      const commaIdxGc = rawArgs.indexOf(',');
      const namaGc     = commaIdxGc !== -1 ? rawArgs.slice(0, commaIdxGc).trim() : rawArgs.trim();
      const membersGc  = commaIdxGc !== -1 ? rawArgs.slice(commaIdxGc + 1).trim() : '0';

      try {
        await react(mess.reactLoading);
        const axios    = require('axios');
        const FormData = require('form-data');

        let imgBuffer;
        if (isDirectGc) {
          const content = rawMsgGc.imageMessage;
          const fixed   = Object.assign({}, content);
          for (const f of ['mediaKey', 'fileSha256', 'fileEncSha256']) {
            if (typeof fixed[f] === 'string') fixed[f] = Buffer.from(fixed[f], 'base64');
          }
          imgBuffer = Buffer.from(await client.message.downloadBytes({ imageMessage: fixed }));
        } else {
          const content = quotedGc.imageMessage;
          const fixed   = Object.assign({}, content);
          for (const f of ['mediaKey', 'fileSha256', 'fileEncSha256']) {
            if (typeof fixed[f] === 'string') fixed[f] = Buffer.from(fixed[f], 'base64');
          }
          imgBuffer = Buffer.from(await client.message.downloadBytes({ imageMessage: fixed }));
        }

        const formGc = new FormData();
        formGc.append('file', imgBuffer, { filename: `fakegcios_${Date.now()}.jpg`, contentType: 'image/jpeg' });
        const uploadResGc = await axios.post(`${process.env.BASE_API}api/upload/tmpfiles`, formGc, {
          headers: { ...formGc.getHeaders(), 'X-API-Key': process.env.KEY_API },
          timeout: 20000,
        });
        const imageUrlGc = await urlGambar(uploadResGc);
        if (!imageUrlGc) throw new Error(T('tools.umum.upload_foto_gagal'));

        const resGc = await axios.get(`${process.env.BASE_API}api/maker/fakegcios`, {
          params: { name: namaGc, members: membersGc, image: imageUrlGc },
          headers: { 'X-API-Key': process.env.KEY_API },
          responseType: 'arraybuffer',
          timeout: 30000,
        });
        const resultBufferGc  = Buffer.from(resGc.data);
        const jpegThumbnailGc = await genThumbnail(resultBufferGc, 'image/png');
        await client.message.send(jid, {
          type: 'image',
          media: resultBufferGc,
          mimetype: 'image/png',
          caption: '',
          ...(jpegThumbnailGc ? { jpegThumbnail: jpegThumbnailGc } : {}),
        });
        await react(mess.reactSuccess);
      } catch (e) {
        await react(mess.reactError);
        await reply(`${mess.error}
${rapikanError(e)}`);
      }
      return true;
    }

    // ── fakepptele — Fake Telegram Profile ───────────────────────────────
    case 'fakepptele': {
      const rawArgs = args.join(' ').trim();
      if (!rawArgs) {
        await reply(T('tools.fakepptele.pakai', { p }));
        return true;
      }

      const rawMsgTele     = msg.message || {};
      const msgTypeTele    = Object.keys(rawMsgTele)[0] || '';
      const quotedTele     = rawMsgTele?.extendedTextMessage?.contextInfo?.quotedMessage;
      const quotedTypeTele = quotedTele ? Object.keys(quotedTele)[0] : null;
      const isDirectTele   = msgTypeTele === 'imageMessage';
      const isQuotedTele   = quotedTypeTele === 'imageMessage';

      if (!isDirectTele && !isQuotedTele) {
        await reply(T('tools.fakepptele.butuh_foto', { p }));
        return true;
      }

      // parse nama,username,bio — split koma
      const partsTele = rawArgs.split(',').map(s => s.trim());
      const namaTele    = partsTele[0] || 'Unknown';
      const usernameTele = partsTele[1] || 'unknown';
      const bioTele     = partsTele.slice(2).join(',').trim() || '-';

      // nomor HP dari JID pengirim — format +62 812-3456-7890
      const senderNum = (msg.key?.remoteJid || jid).replace('@s.whatsapp.net', '').replace('@g.us', '');
      const phoneTele = '+' + senderNum.replace(/(\d{2})(\d{3})(\d{4})(\d+)/, '$1 $2-$3-$4');

      try {
        await react(mess.reactLoading);
        const axios    = require('axios');
        const FormData = require('form-data');

        let imgBuffer;
        if (isDirectTele) {
          const content = rawMsgTele.imageMessage;
          const fixed   = Object.assign({}, content);
          for (const f of ['mediaKey', 'fileSha256', 'fileEncSha256']) {
            if (typeof fixed[f] === 'string') fixed[f] = Buffer.from(fixed[f], 'base64');
          }
          imgBuffer = Buffer.from(await client.message.downloadBytes({ imageMessage: fixed }));
        } else {
          const content = quotedTele.imageMessage;
          const fixed   = Object.assign({}, content);
          for (const f of ['mediaKey', 'fileSha256', 'fileEncSha256']) {
            if (typeof fixed[f] === 'string') fixed[f] = Buffer.from(fixed[f], 'base64');
          }
          imgBuffer = Buffer.from(await client.message.downloadBytes({ imageMessage: fixed }));
        }

        const formTele = new FormData();
        formTele.append('file', imgBuffer, { filename: `fakepptele_${Date.now()}.jpg`, contentType: 'image/jpeg' });
        const uploadResTele = await axios.post(`${process.env.BASE_API}api/upload/tmpfiles`, formTele, {
          headers: { ...formTele.getHeaders(), 'X-API-Key': process.env.KEY_API },
          timeout: 20000,
        });
        const imageUrlTele = await urlGambar(uploadResTele);
        if (!imageUrlTele) throw new Error(T('tools.umum.upload_foto_gagal'));

        const resTele = await axios.get(`${process.env.BASE_API}api/maker/fakepptele`, {
          params: { name: namaTele, phone: phoneTele, bio: bioTele, username: usernameTele, image: imageUrlTele },
          headers: { 'X-API-Key': process.env.KEY_API },
          responseType: 'arraybuffer',
          timeout: 30000,
        });
        const resultBufferTele  = Buffer.from(resTele.data);
        const jpegThumbnailTele = await genThumbnail(resultBufferTele, 'image/png');
        await client.message.send(jid, {
          type: 'image',
          media: resultBufferTele,
          mimetype: 'image/png',
          caption: '',
          ...(jpegThumbnailTele ? { jpegThumbnail: jpegThumbnailTele } : {}),
        });
        await react(mess.reactSuccess);
      } catch (e) {
        await react(mess.reactError);
        await reply(`${mess.error}
${rapikanError(e)}`);
      }
      return true;
    }

    // ── igqc — Fake Instagram Quote Chat ─────────────────────────────────
    case 'igqc': {
      const text = args.join(' ').trim();
      if (!text) {
        await reply(T('tools.igqc.pakai', { p }));
        return true;
      }

      // format waktu otomatis — singkatan hari Indonesia + jam.menit
      const hariId = ['MIN', 'SEN', 'SEL', 'RAB', 'KAM', 'JUM', 'SAB'];
      const nowIg  = new Date();
      const timeIg = `${hariId[nowIg.getDay()]} ${String(nowIg.getHours()).padStart(2, '0')}.${String(nowIg.getMinutes()).padStart(2, '0')}`;

      try {
        await react(mess.reactLoading);
        const axios    = require('axios');
        const FormData = require('form-data');

        // foto OPSIONAL: kalau ada direct image / reply image, upload & kirim param image
        const rawMsgIg     = msg.message || {};
        const msgTypeIg    = Object.keys(rawMsgIg)[0] || '';
        const quotedIg     = rawMsgIg?.extendedTextMessage?.contextInfo?.quotedMessage;
        const quotedTypeIg = quotedIg ? Object.keys(quotedIg)[0] : null;
        const isDirectIg   = msgTypeIg === 'imageMessage';
        const isQuotedIg   = quotedTypeIg === 'imageMessage';

        let imageUrlIg = null;
        if (isDirectIg || isQuotedIg) {
          const content = isDirectIg ? rawMsgIg.imageMessage : quotedIg.imageMessage;
          const fixed   = Object.assign({}, content);
          for (const f of ['mediaKey', 'fileSha256', 'fileEncSha256']) {
            if (typeof fixed[f] === 'string') fixed[f] = Buffer.from(fixed[f], 'base64');
          }
          const imgBuffer = Buffer.from(await client.message.downloadBytes({ imageMessage: fixed }));
          const formIg = new FormData();
          formIg.append('file', imgBuffer, { filename: `igqc_${Date.now()}.jpg`, contentType: 'image/jpeg' });
          const uploadResIg = await axios.post(`${process.env.BASE_API}api/upload/tmpfiles`, formIg, {
            headers: { ...formIg.getHeaders(), 'X-API-Key': process.env.KEY_API },
            timeout: 20000,
          });
          imageUrlIg = await urlGambar(uploadResIg);
        }

        const paramsIg = { text, time: timeIg };
        if (imageUrlIg) paramsIg.image = imageUrlIg;

        const resIg = await axios.get(`${process.env.BASE_API}api/maker/igqc`, {
          params: paramsIg,
          headers: { 'X-API-Key': process.env.KEY_API },
          responseType: 'arraybuffer',
          timeout: 30000,
        });
        const resultBufferIg  = Buffer.from(resIg.data);
        const jpegThumbnailIg = await genThumbnail(resultBufferIg, 'image/png');
        await client.message.send(jid, {
          type: 'image',
          media: resultBufferIg,
          mimetype: 'image/png',
          caption: '',
          ...(jpegThumbnailIg ? { jpegThumbnail: jpegThumbnailIg } : {}),
        });
        await react(mess.reactSuccess);
      } catch (e) {
        await react(mess.reactError);
        await reply(`${mess.error}
${rapikanError(e)}`);
      }
      return true;
    }

    // ── igstoryimg — Fake Instagram Story Image ──────────────────────────
    case 'igstoryimg': {
      const rawArgs = args.join(' ').trim();
      if (!rawArgs) {
        await reply(T('tools.igstoryimg.pakai', { p }));
        return true;
      }

      const rawMsgIs     = msg.message || {};
      const msgTypeIs    = Object.keys(rawMsgIs)[0] || '';
      const quotedIs     = rawMsgIs?.extendedTextMessage?.contextInfo?.quotedMessage;
      const quotedTypeIs = quotedIs ? Object.keys(quotedIs)[0] : null;
      const isDirectIs   = msgTypeIs === 'imageMessage';
      const isQuotedIs   = quotedTypeIs === 'imageMessage';

      if (!isDirectIs && !isQuotedIs) {
        await reply(T('tools.igstoryimg.butuh_foto', { p }));
        return true;
      }

      const commaIdxIs = rawArgs.indexOf(',');
      const namaIs     = commaIdxIs !== -1 ? rawArgs.slice(0, commaIdxIs).trim() : rawArgs.trim();
      const usernameIs = commaIdxIs !== -1 ? rawArgs.slice(commaIdxIs + 1).trim() : namaIs.toLowerCase();

      try {
        await react(mess.reactLoading);
        const axios    = require('axios');
        const FormData = require('form-data');

        let imgBuffer;
        if (isDirectIs) {
          const content = rawMsgIs.imageMessage;
          const fixed   = Object.assign({}, content);
          for (const f of ['mediaKey', 'fileSha256', 'fileEncSha256']) {
            if (typeof fixed[f] === 'string') fixed[f] = Buffer.from(fixed[f], 'base64');
          }
          imgBuffer = Buffer.from(await client.message.downloadBytes({ imageMessage: fixed }));
        } else {
          const content = quotedIs.imageMessage;
          const fixed   = Object.assign({}, content);
          for (const f of ['mediaKey', 'fileSha256', 'fileEncSha256']) {
            if (typeof fixed[f] === 'string') fixed[f] = Buffer.from(fixed[f], 'base64');
          }
          imgBuffer = Buffer.from(await client.message.downloadBytes({ imageMessage: fixed }));
        }

        const formIs = new FormData();
        formIs.append('file', imgBuffer, { filename: `igstory_${Date.now()}.jpg`, contentType: 'image/jpeg' });
        const uploadResIs = await axios.post(`${process.env.BASE_API}api/upload/tmpfiles`, formIs, {
          headers: { ...formIs.getHeaders(), 'X-API-Key': process.env.KEY_API },
          timeout: 20000,
        });
        const imageUrlIs = await urlGambar(uploadResIs);
        if (!imageUrlIs) throw new Error(T('tools.umum.upload_foto_gagal'));

        // pp: coba ambil dari WhatsApp, fallback ke foto yang di-reply
        let ppUrl = imageUrlIs;
        try {
          const senderJid = msg.key?.participant || msg.key?.remoteJid || jid;
          ppUrl = await client.profile.getProfilePicture(senderJid, 'image') || imageUrlIs;
        } catch { /* fallback ke foto reply */ }

        const resIs = await axios.get(`${process.env.BASE_API}api/maker/igstoryimg`, {
          params: { name: namaIs, username: usernameIs, photo: imageUrlIs, pp: ppUrl },
          headers: { 'X-API-Key': process.env.KEY_API },
          responseType: 'arraybuffer',
          timeout: 30000,
        });
        const resultBufferIs  = Buffer.from(resIs.data);
        const jpegThumbnailIs = await genThumbnail(resultBufferIs, 'image/png');
        await client.message.send(jid, {
          type: 'image',
          media: resultBufferIs,
          mimetype: 'image/png',
          caption: '',
          ...(jpegThumbnailIs ? { jpegThumbnail: jpegThumbnailIs } : {}),
        });
        await react(mess.reactSuccess);
      } catch (e) {
        await react(mess.reactError);
        await reply(`${mess.error}
${rapikanError(e)}`);
      }
      return true;
    }

    // ── iqc — Fake iMessage Quote Chat ───────────────────────────────────
    // .iqc teks | theme=dark|light | battery=67 | time=12.30
    // Gambar/stiker dari pesan atau reply dipakai sebagai image.
    case 'iqc': {
      const rawIqc = args.join(' ').trim();
      if (!rawIqc) {
        await reply(`Gunakan: *${p}iqc teks*\nContoh: *${p}iqc Halo genk | theme=dark | battery=67 | time=12.30*`);
        return true;
      }

      const bagianIqc = rawIqc.split('|').map((x) => x.trim());
      const textIqc = (bagianIqc.shift() || '').trim();
      if (!textIqc) {
        await reply(`Teks tidak boleh kosong. Contoh: *${p}iqc Halo genk*`);
        return true;
      }

      const paramsIqc = { text: textIqc };
      for (const bagian of bagianIqc) {
        if (!bagian) continue;
        const samaDengan = bagian.indexOf('=');
        if (samaDengan < 1) continue;
        const kunci = bagian.slice(0, samaDengan).trim().toLowerCase();
        const nilai = bagian.slice(samaDengan + 1).trim();
        if (!nilai) continue;

        if (kunci === 'theme') {
          const tema = nilai.toLowerCase();
          if (!['dark', 'light'].includes(tema)) {
            await reply('❌ theme harus *dark* atau *light*.');
            return true;
          }
          paramsIqc.theme = tema;
        } else if (kunci === 'battery') {
          const baterai = Number(nilai);
          if (!Number.isInteger(baterai) || baterai < 0 || baterai > 100) {
            await reply('❌ battery harus angka bulat 0–100.');
            return true;
          }
          paramsIqc.battery = String(baterai);
        } else if (kunci === 'time') {
          if (!/^([01]\d|2[0-3])\.[0-5]\d$/.test(nilai)) {
            await reply('❌ Format time harus HH.mm, misalnya *12.30*.');
            return true;
          }
          paramsIqc.time = nilai;
        }
      }

      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const { ambilMediaIqc, unggahMediaIqc } = require('../../engine/iqcMedia');

        // Media opsional; kegagalan unduh/upload tidak menggagalkan kartu teks.
        try {
          const mediaIqc = await ambilMediaIqc(ctx);
          if (mediaIqc) {
            const FormData = require('form-data');
            const url = await unggahMediaIqc(axios, FormData, mediaIqc, 'iqc');
            if (url) paramsIqc.image = url;
          }
        } catch (eMediaIqc) {
          console.warn('[iqc] media dilewati:', eMediaIqc?.response?.status || eMediaIqc.message);
        }

        const resIqc = await axios.get(`${process.env.BASE_API}api/maker/iqc`, {
          params: paramsIqc,
          headers: { 'X-API-Key': process.env.KEY_API },
          responseType: 'arraybuffer',
          timeout: 45000,
          maxContentLength: 20 * 1024 * 1024,
          validateStatus: () => true,
        });
        const ctIqc = String(resIqc.headers['content-type'] || '');
        const resultBufferIqc = Buffer.from(resIqc.data || []);
        if (resIqc.status !== 200 || /json/i.test(ctIqc) || resultBufferIqc.length < 1000) {
          throw new Error(/json/i.test(ctIqc) ? resultBufferIqc.toString('utf8').slice(0, 180) : `HTTP ${resIqc.status}`);
        }

        const jpegThumbnailIqc = await genThumbnail(resultBufferIqc, ctIqc || 'image/png');
        await client.message.send(jid, {
          type: 'image',
          media: resultBufferIqc,
          mimetype: ctIqc || 'image/png',
          caption: '',
          ...(jpegThumbnailIqc ? { jpegThumbnail: jpegThumbnailIqc } : {}),
        });
        await react(mess.reactSuccess);
      } catch (e) {
        await react(mess.reactError);
        await reply(`${mess.error}\n${rapikanError(e)}`);
      }
      return true;
    }

    // ── iqcchat — Fake iMessage chat card ─────────────────────────────────
    // .iqcchat pesan | theme=dark|light
    // Gambar/stiker dari pesan atau reply dipakai sebagai image.
    case 'iqcchat': {
      const rawIqcchat = args.join(' ').trim();
      if (!rawIqcchat) {
        await reply(`Gunakan: *${p}iqcchat pesan*\nContoh: *${p}iqcchat Halo genk | theme=dark*`);
        return true;
      }

      const bagianIqcchat = rawIqcchat.split('|').map((x) => x.trim());
      const messageIqcchat = (bagianIqcchat.shift() || '').trim();
      if (!messageIqcchat) {
        await reply(`Pesan tidak boleh kosong. Contoh: *${p}iqcchat Halo genk*`);
        return true;
      }

      const paramsIqcchat = { message: messageIqcchat };
      for (const bagian of bagianIqcchat) {
        if (!bagian) continue;
        const samaDengan = bagian.indexOf('=');
        if (samaDengan < 1) continue;
        const kunci = bagian.slice(0, samaDengan).trim().toLowerCase();
        const nilai = bagian.slice(samaDengan + 1).trim();
        if (kunci !== 'theme' || !nilai) continue;
        const tema = nilai.toLowerCase();
        if (!['dark', 'light'].includes(tema)) {
          await reply('❌ theme harus *dark* atau *light*.');
          return true;
        }
        paramsIqcchat.theme = tema;
      }

      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const { ambilMediaIqc, unggahMediaIqc } = require('../../engine/iqcMedia');

        try {
          const mediaIqcchat = await ambilMediaIqc(ctx);
          if (mediaIqcchat) {
            const FormData = require('form-data');
            const url = await unggahMediaIqc(axios, FormData, mediaIqcchat, 'iqcchat');
            if (url) paramsIqcchat.image = url;
          }
        } catch (eMediaIqcchat) {
          console.warn('[iqcchat] media dilewati:', eMediaIqcchat?.response?.status || eMediaIqcchat.message);
        }

        const resIqcchat = await axios.get(`${process.env.BASE_API}api/maker/iqc-chat`, {
          params: paramsIqcchat,
          headers: { 'X-API-Key': process.env.KEY_API },
          responseType: 'arraybuffer',
          timeout: 45000,
          maxContentLength: 20 * 1024 * 1024,
          validateStatus: () => true,
        });
        const ctIqcchat = String(resIqcchat.headers['content-type'] || '');
        const bufIqcchat = Buffer.from(resIqcchat.data || []);
        if (resIqcchat.status !== 200 || /json/i.test(ctIqcchat) || bufIqcchat.length < 1000) {
          throw new Error(/json/i.test(ctIqcchat) ? bufIqcchat.toString('utf8').slice(0, 180) : `HTTP ${resIqcchat.status}`);
        }

        const thumbIqcchat = await genThumbnail(bufIqcchat, ctIqcchat || 'image/png');
        await client.message.send(jid, {
          type: 'image',
          media: bufIqcchat,
          mimetype: ctIqcchat || 'image/png',
          caption: '',
          ...(thumbIqcchat ? { jpegThumbnail: thumbIqcchat } : {}),
        });
        await react(mess.reactSuccess);
      } catch (e) {
        await react(mess.reactError);
        await reply(`${mess.error}\n${rapikanError(e)}`);
      }
      return true;
    }

    // ── iqcsw / isw — IQC untuk status WhatsApp ────────────────────────────
    // Bentuk: .iqcsw teks | .iqcsw teks | time=23.45 | thumb=https://...
    // `message` dan `text` dari API sama-sama diterima; di sini dipakai message.
    case 'iqcsw':
    case 'isw': {
      const rawIqcsw = args.join(' ').trim();
      if (!rawIqcsw) {
        await reply(`Gunakan: *${p}iqcsw teks*\nContoh: *${p}iqcsw Halo genk | time=23.45*\nTambahkan *| thumb=URL* untuk gambar.`);
        return true;
      }

      // Pemisah parameter memakai "|" di luar teks. Teks bisa berisi baris baru.
      const bagianIqcsw = rawIqcsw.split('|').map((x) => x.trim());
      const messageIqcsw = (bagianIqcsw.shift() || '').trim();
      if (!messageIqcsw) {
        await reply(`Teks status tidak boleh kosong. Contoh: *${p}iqcsw Halo genk*`);
        return true;
      }
      if (messageIqcsw.length > 400) {
        await reply('❌ Teks maksimal 400 karakter.');
        return true;
      }

      const paramsIqcsw = { message: messageIqcsw };
      for (const bagian of bagianIqcsw) {
        if (!bagian) continue;
        const samaDengan = bagian.indexOf('=');
        if (samaDengan < 1) continue;
        const kunci = bagian.slice(0, samaDengan).trim().toLowerCase();
        const nilai = bagian.slice(samaDengan + 1).trim();
        if (!nilai) continue;

        if (kunci === 'time') {
          if (!/^([01]\d|2[0-3])\.[0-5]\d$/.test(nilai)) {
            await reply('❌ Format time harus HH.mm, misalnya *23.45*.');
            return true;
          }
          paramsIqcsw.time = nilai;
        } else if (kunci === 'thumb') {
          if (!/^https?:\/\//i.test(nilai)) {
            await reply('❌ thumb harus berupa URL http/https.');
            return true;
          }
          paramsIqcsw.thumb = nilai;
        }
      }

      try {
        await react(mess.reactLoading);
        const axios = require('axios');

        // Media opsional: gambar/stiker dari pesan langsung atau yang dibalas.
        // thumb=URL eksplisit tetap menang. Helper dipakai bersama .iqc/.iqcchat
        // supaya perilaku gambar dan stiker konsisten.
        if (!paramsIqcsw.thumb) {
          try {
            const { ambilMediaIqc, unggahMediaIqc } = require('../../engine/iqcMedia');
            const FormData = require('form-data');
            const mediaIqcsw = await ambilMediaIqc(ctx);
            if (mediaIqcsw) {
              const url = await unggahMediaIqc(axios, FormData, mediaIqcsw, 'iqcsw');
              if (url) paramsIqcsw.thumb = url;
            }
          } catch (eMediaIqcsw) {
            // Media opsional: kegagalan unduh/upload tidak boleh menggagalkan status teks.
            console.warn('[iqcsw] media dilewati:', eMediaIqcsw?.response?.status || eMediaIqcsw.message);
          }
        }

        const resIqcsw = await axios.get(`${process.env.BASE_API}api/maker/iqc-status`, {
          params: paramsIqcsw,
          headers: { 'X-API-Key': process.env.KEY_API },
          responseType: 'arraybuffer',
          timeout: 45000,
          maxContentLength: 20 * 1024 * 1024,
          validateStatus: () => true,
        });

        const ctIqcsw = String(resIqcsw.headers['content-type'] || '');
        const bufIqcsw = Buffer.from(resIqcsw.data || []);
        if (resIqcsw.status !== 200 || /json/i.test(ctIqcsw) || bufIqcsw.length < 1000) {
          const detailIqcsw = /json/i.test(ctIqcsw)
            ? bufIqcsw.toString('utf8').slice(0, 180)
            : `HTTP ${resIqcsw.status}`;
          throw new Error(detailIqcsw);
        }

        const thumbIqcsw = await genThumbnail(bufIqcsw, ctIqcsw || 'image/png', 96);
        await client.message.send(jid, {
          type: 'image',
          media: bufIqcsw,
          mimetype: ctIqcsw || 'image/png',
          caption: '',
          ...(thumbIqcsw ? { jpegThumbnail: thumbIqcsw } : {}),
        });
        await react(mess.reactSuccess);
      } catch (e) {
        await react(mess.reactError);
        await reply(`${mess.error}\n${rapikanError(e)}`);
      }
      return true;
    }

    // ── ttqc — TikTok-style Quote Card ───────────────────────────────────
    case 'ttqc': {
      const textTtqc = args.join(' ').trim();
      if (!textTtqc) {
        await reply(T('tools.ttqc.pakai', { p }));
        return true;
      }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');

        const senderJidTtqc  = msg.key?.participant || msg.key?.remoteJid || jid;
        const usernameTtqc   = ctx.pushName || sender.split('@')[0] || 'User';

        // pp opsional dari profile WA sender
        let ppUrlTtqc = null;
        try {
          const ppRawTtqc = await client.profile.getProfilePicture(senderJidTtqc, 'image');
          ppUrlTtqc = (ppRawTtqc && typeof ppRawTtqc === 'object') ? (ppRawTtqc.url || null) : (ppRawTtqc || null);
        } catch { /* pp opsional */ }

        const paramsTtqc = { username: usernameTtqc, text: textTtqc };
        if (ppUrlTtqc) paramsTtqc.pp = ppUrlTtqc;

        const resTtqc = await axios.get(`${process.env.BASE_API}api/maker/ttqc`, {
          params: paramsTtqc,
          headers: { 'X-API-Key': process.env.KEY_API },
          responseType: 'arraybuffer',
          timeout: 30000,
        });
        const bufTtqc       = Buffer.from(resTtqc.data);
        const thumbTtqc     = await genThumbnail(bufTtqc, 'image/png');
        await client.message.send(jid, {
          type: 'image',
          media: bufTtqc,
          mimetype: 'image/png',
          caption: '',
          ...(thumbTtqc ? { jpegThumbnail: thumbTtqc } : {}),
        });
        await react(mess.reactSuccess);
      } catch (e) {
        await react(mess.reactError);
        await reply(`${mess.error}
${rapikanError(e)}`);
      }
      return true;
    }

    // ── dafont — Search Font di DaFont ───────────────────────────────────
    case 'dafont': {
      const queryFont = args.join(' ').trim();
      if (!queryFont) {
        await reply(T('tools.dafont.pakai', { p }));
        return true;
      }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const res = await axios.get(`${process.env.BASE_API}api/search/dafont`, {
          params: { action: 'search', query: queryFont },
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 15000,
        });
        const results = (res.data?.result ?? res.data?.results);
        if (!results || results.length === 0) {
          await react(mess.reactError);
          await reply(T('tools.font.tidak_ada', { q: queryFont }));
          return true;
        }
        // Kirim preview image font pertama + daftar hasil
        const first = results[0];
        let text = T('tools.dafont.judul', { q: queryFont });
        results.slice(0, 5).forEach((f, i) => {
          text += `*${i + 1}. ${f.title}*\n`;
          text += T('tools.dafont.author', { isi: f.author || '-' });
          text += T('tools.dafont.theme', { isi: f.theme || '-' });
          text += T('tools.dafont.downloads', { isi: Number(f.totalDownloads).toLocaleString('id-ID') });
          text += `🔗 ${f.link}\n\n`;
        });
        text += T('tools.dafont.footer', { tampil: Math.min(results.length, 5), total: results.length });

        // Kirim preview image font pertama
        if (first.previewImage) {
          try {
            const imgRes = await axios.get(first.previewImage, { responseType: 'arraybuffer', timeout: 10000 });
            const imgBuf = Buffer.from(imgRes.data);
            const thumb  = await genThumbnail(imgBuf, 'image/png');
            await client.message.send(jid, {
              type: 'image',
              media: imgBuf,
              mimetype: 'image/png',
              caption: text,
              ...(thumb ? { jpegThumbnail: thumb } : {}),
            });
          } catch {
            // fallback tanpa gambar
            await reply(text);
          }
        } else {
          await reply(text);
        }
        await react(mess.reactSuccess);
      } catch (e) {
        await react(mess.reactError);
        await reply(`${mess.error}
${rapikanError(e)}`);
      }
      return true;
    }

    // ── dafontdl — Download Font dari DaFont ─────────────────────────────
    case 'dafontdl': {
      const queryDl = args.join(' ').trim();
      if (!queryDl) {
        await reply(T('tools.dafontdl.pakai', { p }));
        return true;
      }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');

        // Deteksi apakah input URL dafont atau nama font
        const isDafontUrl = /^https?:\/\/(www\.)?dafont\.com\/.+\.font/.test(queryDl);
        let fontUrl;

        if (isDafontUrl) {
          // Langsung pakai URL yang diberikan
          fontUrl = queryDl;
        } else {
          // Search dulu untuk dapat link font
          const searchRes = await axios.get(`${process.env.BASE_API}api/search/dafont`, {
            params: { action: 'search', query: queryDl },
            headers: { 'X-API-Key': process.env.KEY_API },
            timeout: 15000,
          });
          const searchResults = (searchRes.data?.result ?? searchRes.data?.results);
          if (!searchResults || searchResults.length === 0) {
            await react(mess.reactError);
            await reply(T('tools.font.tidak_ada', { q: queryDl }));
            return true;
          }
          fontUrl = searchResults[0].link;
        }

        // Hit download endpoint
        const dlRes = await axios.get(`${process.env.BASE_API}api/search/dafont`, {
          params: { action: 'download', url: fontUrl },
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 15000,
        });
        const dlData = (dlRes.data?.result ?? dlRes.data?.results);
        if (!dlData || !dlData.downloadLinks || dlData.downloadLinks.length === 0) {
          await react(mess.reactError);
          await reply(T('tools.dafontdl.link_tidak_ada', { font: topFont.title }));
          return true;
        }

        const dlLink = dlData.downloadLinks[0];
        const info   = dlData.info || {};
        const files  = Array.isArray(info.files) ? info.files : [];

        // caption info font
        let caption = `🔤 *${dlData.title}*\n`;
        if (dlData.author)  caption += T('tools.dafont.author', { isi: dlData.author });
        if (info.licence)   caption += T('tools.dafont.lisensi', { isi: info.licence });
        if (info.downloads) caption += `⬇️ ${info.downloads}\n`;
        if (files.length)   caption += T('tools.dafont.files', { n: files.length });

        // Step 3: download file zip
        const zipRes = await axios.get(dlLink.url, {
          responseType: 'arraybuffer',
          timeout: 60000,
          headers: { 'User-Agent': 'Mozilla/5.0' },
        });
        const zipBuf      = Buffer.from(zipRes.data);
        const zipFilename = `${dlData.title.replace(/\s+/g, '_')}.zip`;

        await client.message.send(jid, {
          type: 'document',
          media: zipBuf,
          mimetype: 'application/zip',
          fileName: zipFilename,
          caption,
        });
        await react(mess.reactSuccess);
      } catch (e) {
        await react(mess.reactError);
        await reply(`${mess.error}
${rapikanError(e)}`);
      }
      return true;
    }

    // ── artinama — Arti Nama ─────────────────────────────────────────────
    case 'artinama': {
      const namaArti = args.join(' ').trim();
      if (!namaArti) { await reply(T('tools.artinama.pakai', { p })); return true; }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const res = await axios.get(`${process.env.BASE_API}api/search/arti-nama`, {
          params: { nama: namaArti }, headers: { 'X-API-Key': process.env.KEY_API }, timeout: 15000,
        });
        const d = (res.data?.result ?? res.data?.results);
        if (!d) throw new Error(T('tools.err.nama_tidak_ada'));
        let text = T('tools.label.arti_nama', { q: d.nama || namaArti });
        if (d.arti) text += `📖 ${d.arti}\n`;
        if (d.asal) text += T('tools.label.asal', { isi: d.asal });
        if (d.karakter) text += T('tools.label.karakter', { isi: d.karakter });
        if (typeof d === 'string') text += d;
        if (typeof d === 'object' && !d.arti) text += JSON.stringify(d, null, 2);
        await reply(text);
        await react(mess.reactSuccess);
      } catch (e) { await react(mess.reactError); await reply(`${mess.error}
${rapikanError(e)}`); }
      return true;
    }

    // ── bandinghp — Banding 2 HP ──────────────────────────────────────────
    case 'bandinghp':
    case 'comparehp': {
      const bhArgs = args.join(' ');
      if (!bhArgs.includes('vs') && !bhArgs.includes('>')) {
        await reply(T('tools.bandinghp.pakai', { p }));
        return true;
      }
      const sep = bhArgs.includes(' vs ') ? ' vs ' : '>';
      const [hp1, hp2] = bhArgs.split(sep).map(s => s.trim());
      if (!hp1 || !hp2) { await reply(T('tools.bandinghp.dua_hp')); return true; }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const res = await axios.get(`${process.env.BASE_API}api/search/banding-hp`, {
          params: { hp1, hp2 }, headers: { 'X-API-Key': process.env.KEY_API }, timeout: 20000,
        });
        const d = (res.data?.result ?? res.data?.results);
        if (!d) throw new Error(T('tools.err.data_tidak_ada'));
        let text = T('tools.label.perbandingan_hp');
        text += `*${hp1.toUpperCase()}* vs *${hp2.toUpperCase()}*\n\n`;
        if (Array.isArray(d)) {
          d.forEach(row => { text += `• ${row}\n`; });
        } else if (typeof d === 'object') {
          for (const [k, v] of Object.entries(d)) { text += `*${k}:* ${v}\n`; }
        }
        if (text.length > 4000) text = text.slice(0, 4000) + T('tools.umum.terpotong');
        await reply(text);
        await react(mess.reactSuccess);
      } catch (e) { await react(mess.reactError); await reply(`${mess.error}
${rapikanError(e)}`); }
      return true;
    }

    // ── wilayah — Cari Wilayah dari Kode Pos ─────────────────────────────
    case 'wilayah':
    case 'cariwilayah': {
      const kpWilayah = args[0]?.trim();
      if (!kpWilayah) { await reply(T('tools.wilayah.pakai', { p })); return true; }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const res = await axios.get(`${process.env.BASE_API}api/search/cari-wilayah`, {
          params: { kodepos: kpWilayah }, headers: { 'X-API-Key': process.env.KEY_API }, timeout: 15000,
        });
        const d = (res.data?.result ?? res.data?.results);
        if (!d) throw new Error(T('tools.err.kodepos_tidak_ada'));
        let text = T('tools.label.wilayah_kodepos', { q: kpWilayah });
        if (Array.isArray(d)) {
          d.forEach(r => { text += `🏘️ ${r.kelurahan}, ${r.kecamatan}, ${r.kota}, ${r.provinsi}\n`; });
        } else if (typeof d === 'object') {
          for (const [k, v] of Object.entries(d)) { text += `*${k}:* ${v}\n`; }
        }
        await reply(text);
        await react(mess.reactSuccess);
      } catch (e) { await react(mess.reactError); await reply(`${mess.error}
${rapikanError(e)}`); }
      return true;
    }

    // ── imei — Cek IMEI HP ────────────────────────────────────────────────
    case 'imei':
    case 'cekimei': {
      const imeiNum = args[0]?.trim();
      if (!imeiNum) { await reply(T('tools.imei.pakai', { p })); return true; }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const res = await axios.get(`${process.env.BASE_API}api/search/check-imei`, {
          params: { imei: imeiNum }, headers: { 'X-API-Key': process.env.KEY_API }, timeout: 15000,
        });
        const d = (res.data?.result ?? res.data?.results);
        if (!d) throw new Error(T('tools.err.imei_tidak_valid'));
        let text = T('tools.label.cek_imei', { q: imeiNum });
        if (typeof d === 'object') {
          for (const [k, v] of Object.entries(d)) { if (v) text += `*${k}:* ${v}\n`; }
        } else { text += d; }
        await reply(text);
        await react(mess.reactSuccess);
      } catch (e) { await react(mess.reactError); await reply(`${mess.error}
${rapikanError(e)}`); }
      return true;
    }

    // ── gempa — Info Gempa Bumi ───────────────────────────────────────────
    case 'gempa': {
      const gempaType = args[0]?.trim() || 'terkini';
      const validTypes = ['terkini', 'dirasakan', 'terbesar'];
      if (args[0] && !validTypes.includes(gempaType)) {
        await reply(T('tools.gempa.pakai', { p }));
        return true;
      }
      const typeGempa = validTypes.includes(gempaType) ? gempaType : 'terkini';
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const res = await axios.get(`${process.env.BASE_API}api/search/gempa`, {
          params: { type: typeGempa }, headers: { 'X-API-Key': process.env.KEY_API }, timeout: 15000,
        });
        const d = (res.data?.result ?? res.data?.results);
        if (!d) throw new Error(T('tools.err.gempa_tidak_ada'));
        // response: { type, gempa: {...} } atau { type, gempa: [{...}] }
        const gempaData = d.gempa;
        if (!gempaData) throw new Error(T('tools.err.gempa_tidak_ada'));
        const typeLabel = typeGempa.charAt(0).toUpperCase() + typeGempa.slice(1);
        const formatGempa = (g) => {
          let t = '';
          t += T('tools.label.tanggal', { isi: `${g.tanggal || '-'} ${g.jam || ''}` });
          t += T('tools.label.wilayah', { isi: g.wilayah || g.lokasi || '-' });
          t += T('tools.label.magnitudo', { isi: g.magnitude || g.mag || '-' });
          t += T('tools.label.kedalaman', { isi: g.kedalaman || '-' });
          if (g.lintang) t += T('tools.label.koordinat', { isi: `${g.lintang}, ${g.bujur || ''}` });
          if (g.dirasakan) t += T('tools.label.dirasakan', { isi: g.dirasakan });
          if (g.potensi) t += T('tools.label.potensi', { isi: g.potensi });
          return t;
        };
        if (Array.isArray(gempaData)) {
          let text = T('tools.label.info_gempa', { tipe: typeLabel });
          gempaData.slice(0, 5).forEach((g, i) => {
            text += `*${i+1}.* M${g.magnitude || g.mag || '-'} — ${g.wilayah || g.lokasi || '-'}\n`;
            text += `   ⏰ ${g.tanggal || '-'} ${g.jam || ''} | 🌊 ${g.kedalaman || '-'}\n`;
            if (g.potensi) text += `   ⚠️ ${g.potensi}\n`;
            text += '\n';
          });
          await reply(text.trim());
        } else {
          const caption = T('tools.label.info_gempa', { tipe: typeLabel }) + formatGempa(gempaData);
          if (gempaData.shakemap) {
            try {
              const imgRes = await axios.get(gempaData.shakemap, { responseType: 'arraybuffer', timeout: 15000 });
              await client.message.send(jid, { type: 'image', media: Buffer.from(imgRes.data), mimetype: 'image/jpeg', caption: caption.trim() });
            } catch { await reply(caption.trim()); }
          } else {
            await reply(caption.trim());
          }
        }
        await react(mess.reactSuccess);
      } catch (e) { await react(mess.reactError); await reply(`${mess.error}
${rapikanError(e)}`); }
      return true;
    }

    // ── cuaca — Info Cuaca ───────────────────────────────────────────────
    case 'cuaca':
    case 'weather': {
      const kotaCuaca = args.join(' ').trim();
      if (!kotaCuaca) { await reply(T('tools.cuaca.pakai', { p })); return true; }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const { data } = await axios.get(`${process.env.BASE_API}api/tools/cuaca`, {
          params: { kota: kotaCuaca }, headers: { 'X-API-Key': process.env.KEY_API }, timeout: 15000,
        });
        const d = data?.result;
        if (!d) throw new Error(T('tools.err.cuaca_tidak_ada'));
        const loc = d.location || {};
        const c = d.cuaca || {};
        const w = d.angin || {};
        const a = d.atmosfer || {};
        const s = d.astronomi || {};
        let text = T('tools.label.cuaca', { kota: loc.kota || kotaCuaca });
        if (loc.region) text += `📍 ${loc.area_terdekat || ''}, ${loc.region}, ${loc.negara || ''}\n\n`;
        text += T('tools.label.kondisi', { isi: c.kondisi || '-' });
        text += T('tools.label.suhu', { isi: c.suhu || '-', rasa: c.terasa || '-' });
        text += T('tools.label.minmax', { min: c.suhu_min || '-', max: c.suhu_max || '-' });
        text += T('tools.label.kelembaban', { isi: c.kelembaban || '-' });
        text += T('tools.label.angin', { isi: w.kecepatan || '-', arah: w.arah || '-' });
        text += T('tools.label.jarak_pandang', { isi: a.jarak_pandang || '-' });
        text += T('tools.label.uv', { isi: a.uv_index || '-' });
        text += T('tools.label.terbit', { isi: s.matahari_terbit || '-' });
        text += T('tools.label.terbenam', { isi: s.matahari_terbenam || '-' });
        text += T('tools.label.fase_bulan', { isi: s.fase_bulan || '-' });
        await reply(text.trim());
        await react(mess.reactSuccess);
      } catch (e) { await react(mess.reactError); await reply(`${mess.error}
${rapikanError(e)}`); }
      return true;
    }

    // ── accuweather — Prakiraan Cuaca AccuWeather ────────────────────────
    case 'accuweather':
    case 'prakiraan': {
      const kotaAccu = args.join(' ').trim();
      if (!kotaAccu) { await reply(T('tools.accuweather.pakai', { p })); return true; }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const { data } = await axios.get(`${process.env.BASE_API}api/tools/accu-weather`, {
          params: { city: kotaAccu }, headers: { 'X-API-Key': process.env.KEY_API }, timeout: 15000,
        });
        const d = (data?.result ?? data?.results);
        if (!d) throw new Error(T('tools.err.data_tidak_tersedia'));
        const loc = d.location || {};
        const forecasts = d.forecastData?.DailyForecasts || [];
        let text = T('tools.accu.judul', { kota: loc.name || kotaAccu, negara: loc.country || '' });
        if (d.forecastData?.Text) text += `_${d.forecastData.Text}_\n\n`;
        forecasts.slice(0, 5).forEach(f => {
          text += T('tools.accu.hari', { tgl: f.Date });
          text += `   🌡️ ${f.Temperature?.Min}° — ${f.Temperature?.Max}°\n`;
          text += T('tools.accu.siang', { isi: f.Day?.IconPhrase || '-' });
          text += T('tools.accu.malam', { isi: f.Night?.IconPhrase || '-' });
          if (f.Day?.HasPrecipitation) text += T('tools.accu.hujan', { isi: f.Day?.PrecipitationProbability });
          text += '\n';
        });
        await reply(text.trim());
        await react(mess.reactSuccess);
      } catch (e) { await react(mess.reactError); await reply(`${mess.error}
${rapikanError(e)}`); }
      return true;
    }

    // ── checkwa — Cek Nomor WhatsApp ─────────────────────────────────────
    case 'checkwa':
    case 'cekwa': {
      const nomorWa = args[0]?.replace(/\D/g, '');
      if (!nomorWa) { await reply(T('tools.checkwa.pakai', { p })); return true; }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        // Provider menghapus endpoint lama (tools/checkwa). Penggantinya
        // POST /api/check/wa-ban, dan hasilnya ada di `data`, bukan `results`.
        const { data } = await axios.post(`${process.env.BASE_API}api/check/wa-ban`,
          { number: nomorWa },
          { headers: { 'X-API-Key': process.env.KEY_API, 'Content-Type': 'application/json' }, timeout: 20000 });
        const d = data?.data;
        if (!d) throw new Error(T('tools.err.cek_nomor_gagal'));
        let text = T('tools.label.cek_wa');
        text += T('tools.label.nomor', { isi: d.number });
        text += T('tools.label.terdaftar', { isi: d.registered ? T('tools.umum.ya') : T('tools.umum.tidak') });
        text += T('tools.label.banned', { isi: d.banned ? T('tools.umum.ya') : T('tools.umum.tidak') });
        text += T('tools.label.status', { isi: d.message || d.status || '-' });
        await reply(text.trim());
        await react(mess.reactSuccess);
      } catch (e) { await react(mess.reactError); await reply(`${mess.error}
${rapikanError(e)}`); }
      return true;
    }

    // ── bypass — Bypass Link ──────────────────────────────────────────────
    case 'bypass': {
      const bypassUrl = args[0];
      if (!bypassUrl) { await reply(T('tools.bypass.pakai', { p })); return true; }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const { data } = await axios.get(`${process.env.BASE_API}api/bypass/universal`, {
          params: { url: bypassUrl }, headers: { 'X-API-Key': process.env.KEY_API }, timeout: 30000,
        });
        const d = (data?.result ?? data?.results);
        if (!d?.result) throw new Error(T('tools.err.bypass_gagal'));
        await reply(T('tools.bypass.hasil', { input: d.input, hasil: d.result }));
        await react(mess.reactSuccess);
      } catch (e) { await react(mess.reactError); await reply(`${mess.error}
${rapikanError(e)}`); }
      return true;
    }

    // ── bypasssfl — Bypass Shrinkfly ─────────────────────────────────────
    case 'bypasssfl':
    case 'bpsfl': {
      const sflUrl = args[0];
      if (!sflUrl) { await reply(T('tools.bypasssfl.pakai', { p })); return true; }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const { data } = await axios.get(`${process.env.BASE_API}api/bypass/sfl`, {
          params: { url: sflUrl }, headers: { 'X-API-Key': process.env.KEY_API }, timeout: 30000,
        });
        const d = (data?.result ?? data?.results);
        if (!d?.final_url) throw new Error(T('tools.err.bypass_gagal'));
        await reply(T('tools.bypasssfl.hasil', { hasil: d.final_url }));
        await react(mess.reactSuccess);
      } catch (e) { await react(mess.reactError); await reply(`${mess.error}
${rapikanError(e)}`); }
      return true;
    }

    // ── translate — Terjemahkan Teks ─────────────────────────────────────
    case 'translate':
    case 'terjemah':
    case 'tr': {
      // Usage: .translate <lang> <text> atau .translate <text> (default to id)
      const langCodes = ['id','en','ja','ko','zh','ar','fr','de','es','pt','ru','th','vi','ms','tr'];
      let trLang = 'id', trText = '';
      if (args.length > 1 && langCodes.includes(args[0].toLowerCase())) {
        trLang = args[0].toLowerCase();
        trText = args.slice(1).join(' ').trim();
      } else {
        trText = args.join(' ').trim();
      }
      if (!trText) { await reply(T('tools.translate.pakai', { p })); return true; }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const { data } = await axios.get(`${process.env.BASE_API}api/tools/google-translate`, {
          params: { text: trText, to: trLang }, headers: { 'X-API-Key': process.env.KEY_API }, timeout: 15000,
        });
        const d = (data?.result ?? data?.results);
        if (!d?.translated) throw new Error(T('tools.err.terjemah_gagal'));
        let text = T('tools.translate.judul');
        text += T('tools.translate.sumber', { isi: d.source_lang || 'auto' });
        text += T('tools.translate.target', { isi: d.target_lang });
        text += T('tools.translate.original', { isi: d.original });
        text += T('tools.translate.hasil', { isi: d.translated });
        await reply(text.trim());
        await react(mess.reactSuccess);
      } catch (e) { await react(mess.reactError); await reply(`${mess.error}
${rapikanError(e)}`); }
      return true;
    }

    // ── editimg / editimage — AI image edit khusus premium ───────────────
    // Reply/kirim gambar dengan caption: .editimg ubah handphone jadi iPhone
    // Premium: 10 edit/hari. Owner/developer bebas.
    case 'editimg':
    case 'editimage': {
      if (!ctx.isPremium && !ctx.isOwner && !ctx.isDev) {
        await reply(mess.onlyPremium);
        return true;
      }

      const promptEdit = args.join(' ').trim();
      if (!promptEdit) {
        await reply(`Reply/kirim gambar dengan caption: *${p}editimg <prompt>*\nContoh: *${p}editimg ubah handphone jadi iPhone*`);
        return true;
      }
      if (promptEdit.length > 500) {
        await reply('❌ Prompt maksimal 500 karakter.');
        return true;
      }

      let mediaEdit;
      try {
        mediaEdit = await extractMedia(ctx, ['imageMessage']);
      } catch (eMediaEdit) {
        await reply(`❌ Gambar tidak dapat diunduh: ${rapikanError(eMediaEdit)}`);
        return true;
      }
      if (!mediaEdit) {
        await reply(`❌ Reply atau kirim gambar terlebih dahulu.\nContoh: *${p}editimg ubah background jadi pantai*`);
        return true;
      }
      if (mediaEdit.buffer.length > 10 * 1024 * 1024) {
        await reply('❌ Ukuran gambar maksimal 10 MB.');
        return true;
      }

      const bebasEdit = ctx.isOwner || ctx.isDev;
      const LIMIT_EDIT = 10;
      let kuotaEdit = null;
      if (!bebasEdit) {
        kuotaEdit = await db.usage.klaim(botData.id, sender, 'editimage', LIMIT_EDIT);
        if (!kuotaEdit.ok) {
          await reply(`⏳ Kuota *editimage* hari ini habis (*${kuotaEdit.jumlah}/${LIMIT_EDIT}*).\nKuota direset pukul 00.00 WIB.`);
          return true;
        }
      }

      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const FormData = require('form-data');
        const formEdit = new FormData();
        formEdit.append('file', mediaEdit.buffer, {
          filename: namaFileAman(null, mediaEdit.mime), contentType: mediaEdit.mime,
        });
        const uploadEdit = await axios.post(`${process.env.BASE_API}api/upload/tmpfiles`, formEdit, {
          headers: { ...formEdit.getHeaders(), 'X-API-Key': process.env.KEY_API },
          timeout: 45000, maxBodyLength: Infinity,
          httpsAgent: new (require('https').Agent)({ family: 4 }),
        });
        const imageUrlEdit = await urlGambar(uploadEdit);
        if (!imageUrlEdit) throw new Error('Upload gambar gagal: URL tidak ditemukan');

        const resEdit = await axios.get(`${process.env.BASE_API}api/tools/image/imageedit`, {
          params: { image: imageUrlEdit, prompt: promptEdit },
          headers: { 'X-API-Key': process.env.KEY_API },
          responseType: 'arraybuffer', timeout: 180000,
          maxContentLength: 30 * 1024 * 1024, maxBodyLength: 30 * 1024 * 1024,
          validateStatus: () => true,
          httpsAgent: new (require('https').Agent)({ family: 4 }),
        });
        const ctEdit = String(resEdit.headers['content-type'] || '');
        const hasilEdit = Buffer.from(resEdit.data || []);
        if (resEdit.status !== 200 || /json/i.test(ctEdit) || !/^image\//i.test(ctEdit) || hasilEdit.length < 500) {
          const detail = /json/i.test(ctEdit) || /text/i.test(ctEdit)
            ? hasilEdit.toString('utf8').slice(0, 300)
            : `HTTP ${resEdit.status}`;
          throw new Error(detail || 'API edit gambar gagal');
        }

        const { buf: mediaHasilEdit, ct: ctHasilEdit } = await jpegkan(hasilEdit, ctEdit);
        const thumbEdit = await genThumbnail(mediaHasilEdit, ctHasilEdit);
        const sisaTeks = bebasEdit ? '' : `\n\n🎟️ Sisa kuota hari ini: *${Math.max(0, LIMIT_EDIT - kuotaEdit.jumlah)}/${LIMIT_EDIT}*`;
        await client.message.send(jid, {
          type: 'image', media: mediaHasilEdit, mimetype: ctHasilEdit,
          caption: `✨ *EDIT IMAGE*\n📝 ${promptEdit.slice(0, 200)}${sisaTeks}`,
          ...(thumbEdit ? { jpegThumbnail: thumbEdit } : {}),
        });
        await react(mess.reactSuccess);
      } catch (e) {
        // Request gagal sebelum menghasilkan gambar: kembalikan satu kuota premium.
        if (kuotaEdit) {
          try { await db.usage.batal(botData.id, sender, 'editimage'); } catch (eRollback) {
            console.warn('[editimage] rollback kuota gagal:', eRollback.message);
          }
        }
        await react(mess.reactError);
        await reply(`${mess.error}\n${rapikanError(e)}`);
      }
      return true;
    }

    // ── removebg — Hapus background gambar (Pixelcut, lewat API YaPari) ────
    case 'removebg':
    case 'rbg': {
      const media = await extractMedia(ctx, ['imageMessage']);
      if (!media) {
        await reply(T('tools.removebg.butuh_gambar', { p }));
        return true;
      }
      try {
        await react(mess.reactLoading);
        // Buffer WA dikirim LANGSUNG sebagai multipart (field `file`).
        // Mode `url` upstream (Pixelcut) rawan gagal: host hasil upload ditolak
        // Pixelcut (put.icu → HTTP 400) atau cert-nya expired (i.top4top.io).
        // POST langsung tidak perlu upload dulu → lebih cepat dan tidak bergantung host.
        const axios    = require('axios');
        const FormData = require('form-data');
        const formBg   = new FormData();
        formBg.append('file', media.buffer, {
          filename: namaFileAman(null, media.mime), contentType: media.mime,
        });
        const res = await axios.post(apiUrl('api/tools/removebg'), formBg, {
          headers: { ...formBg.getHeaders(), ...apiAuth() },
          maxBodyLength: Infinity, maxContentLength: Infinity,
          responseType: 'arraybuffer', timeout: 60000,
        });
        const hasil = Buffer.from(res.data);
        if (!hasil.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4E, 0x47]))) {
          throw new Error(T('tools.err.api_bukan_png'));
        }
        // Image message + mimetype image/png: engine lama ngunggah byte APA ADANYA
        // (nggak re-encode), jadi alpha tetep utuh.
        await client.message.send(jid, {
          type: 'image',
          media: hasil,
          mimetype: 'image/png',
        });
        await react(mess.reactSuccess);
      } catch (e) { await react(mess.reactError); await reply(`${mess.error}\n${rapikanError(e)}`); }
      return true;
    }

    // ── qrcode — Buat QR Code ─────────────────────────────────────────────
    case 'qrcode':
    case 'qr': {
      const qrText = args.join(' ').trim();
      if (!qrText) { await reply(T('tools.qr.pakai', { p })); return true; }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const res = await axios.get(`${process.env.BASE_API}api/tools/qrcode`, {
          params: { text: qrText }, headers: { 'X-API-Key': process.env.KEY_API }, timeout: 15000, responseType: 'arraybuffer',
        });
        await client.message.send(jid, { type: 'image', media: Buffer.from(res.data), mimetype: 'image/png', caption: T('tools.qr.caption', { isi: qrText }) });
        await react(mess.reactSuccess);
      } catch (e) { await react(mess.reactError); await reply(`${mess.error}
${rapikanError(e)}`); }
      return true;
    }

    // ── decodeqr — Decode QR Code dari Gambar ────────────────────────────
    case 'decodeqr':
    case 'readqr': {
      const media = await extractMedia(ctx, ['imageMessage']);
      if (!media) {
        await reply(T('tools.decodeqr.butuh_gambar', { p }));
        return true;
      }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        // Upload gambar dulu
        const FormData = require('form-data');
        const form = new FormData();
        form.append('file', media.buffer, { filename: 'qr.png', contentType: media.mime || 'image/png' });
        const upload = await axios.post(`${process.env.BASE_API}api/upload/tmpfiles`, form, {
          headers: { ...form.getHeaders(), 'X-API-Key': process.env.KEY_API }, timeout: 30000,
        });
        const imgUrl = await urlGambar(upload);
        if (!imgUrl) throw new Error(T('tools.err.upload_gambar_gagal'));
        const { data } = await axios.get(`${process.env.BASE_API}api/tools/decode-qr`, {
          params: { url: imgUrl }, headers: { 'X-API-Key': process.env.KEY_API }, timeout: 15000,
        });
        const teks = (data?.result ?? data?.results)?.teks;
        if (!teks) throw new Error(T('tools.err.qr_tidak_terbaca'));
        await reply(T('tools.decodeqr.hasil', { isi: teks }));
        await react(mess.reactSuccess);
      } catch (e) { await react(mess.reactError); await reply(`${mess.error}
${rapikanError(e)}`); }
      return true;
    }

    // ── ocr — Baca Teks dari Gambar ──────────────────────────────────────
    case 'ocr': {
      // Mode: reply gambar, kirim gambar+caption, atau .ocr <url gambar>
      const media = await extractMedia(ctx, ['imageMessage']);
      const urlInput = args[0];
      if (!media && !urlInput) { await reply(T('tools.ocr.pakai', { p })); return true; }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        let imgUrl = urlInput && /^https?:\/\//i.test(urlInput) ? urlInput : null;
        if (!imgUrl && media) {
          const FormData = require('form-data');
          const form = new FormData();
          form.append('file', media.buffer, { filename: 'ocr.jpg', contentType: media.mime || 'image/jpeg' });
          const upload = await axios.post(`${process.env.BASE_API}api/upload/tmpfiles`, form, {
            headers: { ...form.getHeaders(), 'X-API-Key': process.env.KEY_API }, timeout: 30000,
          });
          imgUrl = await urlGambar(upload);
          if (!imgUrl) throw new Error(T('tools.err.upload_gambar_gagal'));
        }
        const { data } = await axios.get(`${process.env.BASE_API}api/tools/ocr`, {
          params: { url: imgUrl }, headers: { 'X-API-Key': process.env.KEY_API }, timeout: 30000,
        });
        const teks = (data?.result ?? data?.results)?.teks;
        if (!teks) throw new Error(T('tools.err.teks_tidak_terdeteksi'));
        await reply(T('tools.ocr.hasil', { isi: teks }));
        await react(mess.reactSuccess);
      } catch (e) { await react(mess.reactError); await reply(`${mess.error}
${rapikanError(e)}`); }
      return true;
    }

    // ── upscale — Perbesar Resolusi Gambar ───────────────────────────────
    case 'upscale':
    case 'hd':
    case 'enhance': {
      const media = await extractMedia(ctx, ['imageMessage']);
      const urlInput = args[0];
      if (!media && !urlInput) { await reply(T('tools.upscale.pakai', { p })); return true; }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        let imgUrl = urlInput && /^https?:\/\//i.test(urlInput) ? urlInput : null;
        if (!imgUrl && media) {
          const FormData = require('form-data');
          const form = new FormData();
          form.append('file', media.buffer, { filename: 'img.jpg', contentType: media.mime || 'image/jpeg' });
          const upload = await axios.post(`${process.env.BASE_API}api/upload/tmpfiles`, form, {
            headers: { ...form.getHeaders(), 'X-API-Key': process.env.KEY_API }, timeout: 30000,
          });
          // Upstream enhance (Ihancer) cuma bisa mengambil host direct_url.
          const hasilUpload = upload?.data?.result || upload?.data?.results || {};
          imgUrl = hasilUpload.direct_url || (await urlGambar(upload));
          if (!imgUrl) throw new Error(T('tools.err.upload_gambar_gagal'));
        }
        let upBuf = null;
        try {
          const r = await axios.get(`${process.env.BASE_API}api/tools/image/enhance`, {
            params: { url: imgUrl, method: 4 }, // 4 = Upscale
            headers: { 'X-API-Key': process.env.KEY_API },
            responseType: 'arraybuffer',
            timeout: 150000,
            validateStatus: () => true,
          });
          const ct = String(r.headers?.['content-type'] || '');
          if (r.status === 200 && /^image\//i.test(ct)) {
            upBuf = Buffer.from(r.data);
          } else {
            let pesan = '';
            try { pesan = JSON.parse(Buffer.from(r.data).toString('utf8'))?.message || ''; } catch { pesan = ''; }
            console.log('[hd] enhance gagal:', r.status, ct || '-', pesan || '-');
          }
        } catch (e) {
          console.log('[hd] enhance error:', e?.message || e);
          upBuf = null;
        }
        // API upscale kerap balas 500 dari provider. Kalau begitu, naikkan
        // resolusi lokal pakai sharp supaya perintahnya tetap berguna.
        if (!upBuf) {
          let dasar = media?.buffer || null;
          if (!dasar && imgUrl) {
            const r0 = await axios.get(imgUrl, { responseType: 'arraybuffer', timeout: 30000 });
            dasar = Buffer.from(r0.data);
          }
          if (!dasar) throw new Error(T('tools.err.upscale_gagal'));
          upBuf = await upscaleLokal(dasar);
        }
        const thumb = await genThumbnail(upBuf, 'image/jpeg');
        await client.message.send(jid, { type: 'image', media: upBuf, mimetype: 'image/jpeg', caption: T('tools.upscale.caption'), ...(thumb ? { jpegThumbnail: thumb } : {}) });
        await react(mess.reactSuccess);
      } catch (e) { await react(mess.reactError); await reply(`${mess.error}
${rapikanError(e)}`); }
      return true;
    }

    // ── ssweb — Screenshot Website ───────────────────────────────────────
    case 'ssweb':
    case 'ss':
    case 'screenshot': {
      const ssRaw = args.join(' ').trim();
      if (!ssRaw) { await reply(T('tools.ssweb.pakai', { p })); return true; }
      // URL telanjang ("luminara.com") → tambah https:// biar API nggak balikin 400
      const ssUrl = /^https?:\/\//i.test(ssRaw) ? ssRaw : `https://${ssRaw}`;
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const { data } = await axios.get(`${process.env.BASE_API}api/tools/ssweb`, {
          params: { url: ssUrl }, headers: { 'X-API-Key': process.env.KEY_API }, timeout: 20000,
        });
        const imgUrl = (data?.result ?? data?.results)?.screenshot_url;
        if (!imgUrl) throw new Error(data?.message || T('tools.err.screenshot_gagal'));
        const res = await axios.get(imgUrl, { responseType: 'arraybuffer', timeout: 30000 });
        await client.message.send(jid, { type: 'image', media: Buffer.from(res.data), mimetype: 'image/jpeg', caption: T('tools.ssweb.caption', { isi: ssUrl }) });
        await react(mess.reactSuccess);
      } catch (e) { await react(mess.reactError); await reply(`${mess.error}\n${rapikanError(e)}`); }
      return true;
    }

    // ── fancytext — Fancy Text Generator ─────────────────────────────────
    case 'fancytext':
    case 'fancy': {
      const fancyInput = args.join(' ').trim();
      if (!fancyInput) { await reply(T('tools.fancy.pakai', { p })); return true; }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const { data } = await axios.get(`${process.env.BASE_API}api/tools/fancytext`, {
          params: { text: fancyInput }, headers: { 'X-API-Key': process.env.KEY_API }, timeout: 15000,
        });
        const d = (data?.result ?? data?.results);
        if (!d?.styles?.length) throw new Error(T('tools.err.gagal_generate'));
        let text = T('tools.fancy.judul', { q: fancyInput });
        d.styles.forEach(s => { text += `*${s.style}:* ${s.result}\n`; });
        await reply(text.trim());
        await react(mess.reactSuccess);
      } catch (e) { await react(mess.reactError); await reply(`${mess.error}
${rapikanError(e)}`); }
      return true;
    }

    // ── harga — Harga saham / crypto / forex / logam mulia ────────────────
    // SATU command buat semua kelas aset. Yang nentuin jenisnya endpoint
    // `api/tools/harga-saham`, bukan nama command — simbolnya udah jelas
    // sendiri (.JK saham IDX, -USD crypto, =X forex, ^ indeks, XAU logam).
    // Command terpisah per kelas aset = nol manfaat, cuma nambah entri menu.
    case 'market':
    case 'saham':
    case 'crypto':
    case 'koin':
    case 'forex':
    case 'kurs':
    case 'emas':
    case 'gold':
    case 'xau':
    case 'silver': {
      const IKON = { EQUITY: '📈', CRYPTOCURRENCY: '🪙', CURRENCY: '💱', INDEX: '📉', LOGAM_MULIA: '🥇' };
      const ikon = (j) => IKON[j] || '📊';
      // `perubahan_persen` dari API udah string ("-1.19%") — panah ngikut tandanya.
      const panah = (pc) => (pc == null ? '' : ` ${String(pc).startsWith('-') ? '🔴' : '🟢'} ${String(pc).replace('-', '')}`);
      const simbol = args.join(' ').trim().toUpperCase();
      try {
        await react(mess.reactLoading);

        // Tanpa simbol = SEMUA kelas aset sekaligus. Endpoint-nya yang default ke
        // `mode=ringkasan` kalau `symbol` kosong — bot nggak nyimpen daftar apa-apa.
        if (!simbol) {
          const { data } = await apiGet('api/tools/harga-saham', { timeout: 30000 });
          const d = (data?.result ?? data?.results);
          if (!d) throw new Error(T('tools.err.harga_tidak_ada'));
          const grup = [
            [T('tools.market.grup_logam'), d.logam_mulia],
            [T('tools.market.grup_indeks'), d.indeks],
            [T('tools.market.grup_forex'), d.forex],
            [T('tools.market.grup_crypto'), d.crypto],
            [T('tools.market.grup_saham'), d.saham],
          ].map(([judul, items]) => [judul, (items || []).filter(Boolean)]);
          if (!grup.some(([, items]) => items.length)) throw new Error(T('tools.err.harga_gagal_ambil'));

          // Zona waktu WAJIB dipatok: VPS B jalan UTC, jadi tanpa ini jam 05:00 WIB
          // tanggalnya masih ketulis kemarin (24 Sept UTC).
          let teks = T('tools.market.judul', { tgl: new Date().toLocaleDateString('id-ID', { dateStyle: 'long', timeZone: 'Asia/Jakarta' }) });
          for (const [judul, items] of grup) {
            if (!items.length) continue;
            teks += `\n*${judul}*\n`;
            for (const it of items) teks += `${it.symbol.replace(/=X$|\.JK$/, '')} — ${it.harga_format}${panah(it.perubahan_persen)}\n`;
          }
          // Yang gagal jangan disembunyiin, tapi juga jangan bikin pesan penuh.
          const gagal = (d.gagal || []).map((x) => x.symbol.replace(/=X$|\.JK$/, ''));
          if (gagal.length) teks += T('tools.market.gagal', { daftar: gagal.join(', ') });
          teks += T('tools.market.hint', { p });
          await reply(teks.trim());
          await react(mess.reactSuccess);
          return true;
        }

        const ambil = (s) => apiGet('api/tools/harga-saham', { params: { symbol: s }, timeout: 20000 });
        let res;
        try {
          res = await ambil(simbol);
        } catch (e) {
          // `bbca` → BBCA.JK: orang IDX nggak pernah ngetik `.JK`, tapi `AAPL`
          // polos harus tetep AAPL. Jadi coba apa adanya DULU, tempel `.JK`
          // cuma kalau ditolak (400 = simbol nggak ada) — bukan nembak `.JK`
          // di awal, yang bikin saham US nggak pernah ketemu.
          if (e.response?.status === 400 && /^[A-Z]{2,5}$/.test(simbol)) res = await ambil(`${simbol}.JK`);
          else throw e;
        }
        const d = (res.data?.result ?? res.data?.results);
        if (!d) throw new Error(T('tools.err.simbol_tidak_ketemu', { simbol }));

        let text = `${ikon(d.jenis)} *${d.nama || d.symbol}*\n`;
        text += `🔖 ${d.symbol}${d.bursa ? ` · ${d.bursa}` : ''}\n\n`;
        text += `💰 *${d.harga_format || d.harga}*\n`;
        if (d.perubahan_persen != null) text += T('tools.market.sebelumnya', { panah: panah(d.perubahan_persen).trim() });
        if (d.harga_idr) text += T('tools.market.idr', { isi: d.harga_idr.toLocaleString('id-ID') });
        const waktu = d.waktu || d.updated_at;
        if (waktu) {
          text += `\n🕐 ${new Date(waktu).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' })} ${d.zona_waktu || ''}`.trimEnd();
        }
        await reply(text.trim());
        await react(mess.reactSuccess);
      } catch (e) {
        await react(mess.reactError);
        // Pesan 400 dari API udah kalimat manusia ("Simbol 'X' tidak ditemukan…")
        // — pakai itu, jangan ditimpa "Request failed with status code 400".
        await reply(`${mess.error}
${rapikanError(e)}`);
      }
      return true;
    }

    // ── nikinfo — Info NIK KTP ────────────────────────────────────────────
    case 'nik':
    case 'nikinfo': {
      const nikInput = args[0];
      if (!nikInput || nikInput.length < 16) { await reply(T('tools.nik.pakai', { p })); return true; }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const { data } = await axios.get(`${process.env.BASE_API}api/tools/nik-info`, {
          params: { nik: nikInput }, headers: { 'X-API-Key': process.env.KEY_API }, timeout: 15000,
        });
        const d = (data?.result ?? data?.results);
        if (!d) throw new Error(T('tools.err.nik_invalid'));
        const lok = d.lokasi || {};
        let text = T('tools.nik.judul');
        text += T('tools.nik.nomor', { isi: d.nik });
        text += T('tools.nik.jenis_kelamin', { isi: d.jenis_kelamin || '-' });
        text += T('tools.nik.tgl_lahir', { isi: d.tanggal_lahir || '-' });
        text += T('tools.nik.usia', { isi: d.usia || '-' });
        text += T('tools.nik.ulang_tahun', { isi: d.ulang_tahun_berikutnya || '-' });
        text += T('tools.nik.zodiak', { isi: d.zodiak || '-' });
        if (d.weton_jawa) text += T('tools.nik.weton', { isi: d.weton_jawa });
        if (lok.provinsi?.nama) text += T('tools.nik.provinsi', { isi: lok.provinsi.nama });
        if (lok.kota_kabupaten?.nama) text += T('tools.nik.kota', { isi: lok.kota_kabupaten.nama });
        if (lok.kecamatan?.nama) text += T('tools.nik.kecamatan', { isi: lok.kecamatan.nama });
        await reply(text.trim());
        await react(mess.reactSuccess);
      } catch (e) { await react(mess.reactError); await reply(`${mess.error}
${rapikanError(e)}`); }
      return true;
    }

    // ── iplookup — IP/Domain Lookup ───────────────────────────────────────
    case 'iplookup':
    case 'ipcek': {
      const ipInput = args[0];
      if (!ipInput) { await reply(T('tools.iplookup.pakai', { p })); return true; }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const { data } = await axios.get(`${process.env.BASE_API}api/tools/ip-lookup`, {
          params: { query: ipInput }, headers: { 'X-API-Key': process.env.KEY_API }, timeout: 15000,
        });
        const d = (data?.result ?? data?.results)?.geo || (data?.result ?? data?.results);
        if (!d) throw new Error(T('tools.err.lookup_ip_gagal'));
        let text = T('tools.ip.judul');
        text += T('tools.ip.query', { isi: ipInput });
        text += T('tools.ip.ip', { isi: d.ip || '-' });
        if (d.hostname) text += T('tools.ip.hostname', { isi: d.hostname });
        if (d.city) text += T('tools.ip.kota', { isi: d.city });
        if (d.region) text += T('tools.ip.region', { isi: d.region });
        if (d.countryName) text += T('tools.ip.negara', { negara: d.countryName, kode: d.country || '' });
        if (d.org) text += T('tools.ip.org', { isi: d.org });
        if (d.timezone) text += T('tools.ip.timezone', { isi: d.timezone });
        await reply(text.trim());
        await react(mess.reactSuccess);
      } catch (e) { await react(mess.reactError); await reply(`${mess.error}
${rapikanError(e)}`); }
      return true;
    }

    // ── reverseip — Reverse IP Lookup ─────────────────────────────────────
    case 'reverseip': {
      const ripInput = args[0];
      if (!ripInput) { await reply(T('tools.reverseip.pakai', { p })); return true; }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const { data } = await axios.get(`${process.env.BASE_API}api/tools/reverse-ip`, {
          params: { ip: ripInput }, headers: { 'X-API-Key': process.env.KEY_API }, timeout: 15000,
        });
        const d = (data?.result ?? data?.results);
        if (!d) throw new Error(T('tools.err.reverse_ip_gagal'));
        const domains = d.domains || [];
        let text = T('tools.reverse.judul');
        text += T('tools.reverse.ip', { isi: d.ip || ripInput });
        text += T('tools.reverse.total', { isi: d.total || domains.length });
        if (domains.length) {
          text += T('tools.reverse.daftar', { tampil: Math.min(10, domains.length), total: d.total });
          domains.slice(0, 10).forEach(dm => { text += `• ${dm}\n`; });
        }
        await reply(text.trim());
        await react(mess.reactSuccess);
      } catch (e) { await react(mess.reactError); await reply(`${mess.error}
${rapikanError(e)}`); }
      return true;
    }

    // ── httpheaders — HTTP Headers Checker ───────────────────────────────
    case 'httpheaders':
    case 'headers': {
      const headerUrl = args[0];
      if (!headerUrl) { await reply(T('tools.httpheaders.pakai', { p })); return true; }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const { data } = await axios.get(`${process.env.BASE_API}api/tools/http-headers`, {
          params: { url: headerUrl }, headers: { 'X-API-Key': process.env.KEY_API }, timeout: 15000,
        });
        const d = (data?.result ?? data?.results);
        if (!d) throw new Error(T('tools.err.headers_gagal'));
        const headers = d.headers || {};
        const sec = d.security || {};
        let text = T('tools.http.judul');
        text += T('tools.http.url', { isi: d.url || headerUrl });
        text += T('tools.http.status', { isi: d.status || '-' });
        const importantHeaders = ['content-type','server','x-powered-by','cache-control','content-encoding'];
        importantHeaders.forEach(k => { if (headers[k]) text += `*${k}:* ${headers[k]}\n`; });
        if (Object.keys(sec).length) {
          text += T('tools.http.security');
          Object.entries(sec).slice(0, 5).forEach(([k, v]) => { text += `• ${k}: ${v}\n`; });
        }
        await reply(text.trim());
        await react(mess.reactSuccess);
      } catch (e) { await react(mess.reactError); await reply(`${mess.error}
${rapikanError(e)}`); }
      return true;
    }

    // ── nationalday — Hari Peringatan Nasional ────────────────────────────
    case 'nationalday':
    case 'hariini': {
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const { data } = await axios.get(`${process.env.BASE_API}api/tools/national-day`, {
          params: { sort: 'asc' }, headers: { 'X-API-Key': process.env.KEY_API }, timeout: 15000,
        });
        const d = (data?.result ?? data?.results);
        if (!d) throw new Error('Data tidak tersedia');
        const holidays = d.holidays || [];
        let text = T('tools.nationalday.judul', { tgl: d.scraped_date || '' });
        text += T('tools.nationalday.total', { n: d.total_holidays });
        holidays.slice(0, 8).forEach((h, i) => {
          text += `*${i+1}. ${h.name}*\n`;
          if (h.date) text += `   📅 ${h.date}\n`;
          text += '\n';
        });
        await reply(text.trim());
        await react(mess.reactSuccess);
      } catch (e) { await react(mess.reactError); await reply(`${mess.error}
${rapikanError(e)}`); }
      return true;
    }

    // ── shalat — Jadwal Shalat ────────────────────────────────────────────
    case 'shalat':
    case 'jadwalshalat': {
      const kotaShalat = args.join(' ').trim();
      if (!kotaShalat) { await reply(T('tools.shalat.pakai', { p })); return true; }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const { data } = await axios.get(`${process.env.BASE_API}api/tools/jadwal-shalat`, {
          params: { kota: kotaShalat }, headers: { 'X-API-Key': process.env.KEY_API }, timeout: 15000,
        });
        const d = (data?.result ?? data?.results);
        if (!d) throw new Error('Data tidak tersedia');
        const j = d.jadwal || {};
        const tgl = d.tanggal || {};
        let text = T('tools.shalat.judul', { kota: d.lokasi?.kota || kotaShalat });
        text += T('tools.shalat.tanggal', { masehi: tgl.masehi || '', hijriyah: tgl.hijriyah || '' });
        text += T('tools.shalat.imsak', { isi: j.imsak || '-' });
        text += T('tools.shalat.subuh', { isi: j.subuh || '-' });
        text += T('tools.shalat.terbit', { isi: j.terbit || '-' });
        text += T('tools.shalat.dhuha', { isi: j.dhuha || '-' });
        text += T('tools.shalat.dzuhur', { isi: j.dzuhur || '-' });
        text += T('tools.shalat.ashar', { isi: j.ashar || '-' });
        text += T('tools.shalat.maghrib', { isi: j.maghrib || '-' });
        text += T('tools.shalat.isya', { isi: j.isya || '-' });
        await reply(text.trim());
        await react(mess.reactSuccess);
      } catch (e) { await react(mess.reactError); await reply(`${mess.error}
${rapikanError(e)}`); }
      return true;
    }

    // ── kalendershalat — Kalender Shalat Bulanan ──────────────────────────
    case 'kalendershalat':
    case 'kshalat': {
      // Usage: .kalendershalat <kota> [bulan] [tahun]
      const [kotaKS, bulanKS, tahunKS] = args;
      if (!kotaKS) { await reply(T('tools.kshalat.pakai', { p })); return true; }
      const now = new Date();
      const bln = bulanKS || String(now.getMonth() + 1);
      const thn = tahunKS || String(now.getFullYear());
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const { data } = await axios.get(`${process.env.BASE_API}api/tools/kalender-shalat`, {
          params: { kota: kotaKS, bulan: bln, tahun: thn }, headers: { 'X-API-Key': process.env.KEY_API }, timeout: 15000,
        });
        const d = (data?.result ?? data?.results);
        if (!d) throw new Error('Data tidak tersedia');
        const kalender = d.kalender || [];
        let text = T('tools.kshalat.judul', { lokasi: d.lokasi });
        text += T('tools.kshalat.bulan', { bulan: d.bulan, tahun: d.tahun, n: d.total_hari });
        // Tampil 7 hari pertama
        kalender.slice(0, 7).forEach(k => {
          text += `*${k.tanggal} (${k.hari})*\n`;
          const w = k.waktu || {};
          text += T('tools.kshalat.baris', { subuh: w.subuh || '-', dzuhur: w.dzuhur || '-', ashar: w.ashar || '-', maghrib: w.maghrib || '-', isya: w.isya || '-' });
        });
        if (kalender.length > 7) text += T('tools.kshalat.lainnya', { n: kalender.length - 7 });
        await reply(text.trim());
        await react(mess.reactSuccess);
      } catch (e) { await react(mess.reactError); await reply(`${mess.error}
${rapikanError(e)}`); }
      return true;
    }

    // ── konversitanggal — Konversi Tanggal Masehi-Hijriyah ───────────────
    case 'konversitanggal':
    case 'tanggal': {
      const tglInput = args[0];
      if (!tglInput) { await reply(T('tools.konversi.pakai', { p })); return true; }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const { data } = await axios.get(`${process.env.BASE_API}api/tools/konversi-tanggal`, {
          params: { tanggal: tglInput }, headers: { 'X-API-Key': process.env.KEY_API }, timeout: 15000,
        });
        const d = (data?.result ?? data?.results);
        if (!d) throw new Error(T('tools.err.konversi_gagal'));
        const m = d.masehi || {};
        const h = d.hijriyah || {};
        let text = T('tools.konversi.judul');
        text += T('tools.konversi.masehi');
        text += `   ${m.format_panjang || m.tanggal || '-'}\n\n`;
        text += T('tools.konversi.hijriyah');
        text += `   ${h.format_panjang || h.tanggal || '-'}\n`;
        if (h.hari) text += T('tools.konversi.hari', { isi: h.hari });
        await reply(text.trim());
        await react(mess.reactSuccess);
      } catch (e) { await react(mess.reactError); await reply(`${mess.error}
${rapikanError(e)}`); }
      return true;
    }

    // ── duolingo — Cari User Duolingo ─────────────────────────────────────
    case 'duolingo': {
      const qDuo = args.join(' ').trim();
      if (!qDuo) { await reply(T('tools.duolingo.pakai', { p })); return true; }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const res = await axios.get(`${process.env.BASE_API}api/stalker/duolingo`, {
          params: { query: qDuo }, headers: { 'X-API-Key': process.env.KEY_API }, timeout: 15000,
        });
        const d = (res.data?.result ?? res.data?.results);
        if (!d) throw new Error(T('tools.err.user_tidak_ada'));
        const users = d.users || (Array.isArray(d) ? d : []);
        if (!users.length) throw new Error(T('tools.err.user_tidak_ada'));
        let text = T('tools.duolingo.judul', { q: qDuo, n: d.totalResults || users.length });
        users.slice(0, 5).forEach((u, i) => {
          text += `*${i+1}. ${u.name || u.username}* (@${u.username})\n`;
          text += `   ⚡ XP: ${(u.totalXP || 0).toLocaleString()}\n`;
          if (u.learningLanguage) text += T('tools.duolingo.belajar', { isi: u.learningLanguage });
          if (u.hasSubscription) text += T('tools.duolingo.premium');
          text += '\n';
        });
        await reply(text.trim());
        await react(mess.reactSuccess);
      } catch (e) { await react(mess.reactError); await reply(`${mess.error}
${rapikanError(e)}`); }
      return true;
    }

    // ── npm — Info Package NPM ────────────────────────────────────────────
    case 'npm': {
      const pkgNpm = args.join(' ').trim();
      if (!pkgNpm) { await reply(T('tools.npm.pakai', { p })); return true; }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const res = await axios.get(`${process.env.BASE_API}api/search/npm`, {
          params: { package: pkgNpm }, headers: { 'X-API-Key': process.env.KEY_API }, timeout: 15000,
        });
        const d = (res.data?.result ?? res.data?.results);
        if (!d) throw new Error(T('tools.err.package_tidak_ada'));
        let text = `📦 *NPM: ${d.name || pkgNpm}*\n\n`;
        if (d.description) text += `📝 ${d.description}\n`;
        if (d.version)     text += T('tools.npm.versi', { isi: d.version });
        if (d.author)      text += `👤 Author: ${typeof d.author === 'object' ? d.author.name : d.author}\n`;
        if (d.license)     text += T('tools.npm.lisensi', { isi: d.license });
        if (d.downloads)   text += T('tools.npm.downloads', { isi: d.downloads });
        if (d.homepage)    text += `🏠 ${d.homepage}\n`;
        if (d.repository)  text += `💻 ${typeof d.repository === 'object' ? d.repository.url : d.repository}\n`;
        if (d.keywords?.length) text += `🏷️ ${d.keywords.slice(0,8).join(', ')}\n`;
        await reply(text);
        await react(mess.reactSuccess);
      } catch (e) { await react(mess.reactError); await reply(`${mess.error}
${rapikanError(e)}`); }
      return true;
    }

    // ── resep — Cari Resep Masakan ────────────────────────────────────────
    case 'resep': {
      const qResep = args.join(' ').trim();
      if (!qResep) { await reply(T('tools.resep.pakai', { p })); return true; }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const res = await axios.get(`${process.env.BASE_API}api/search/resep`, {
          params: { q: qResep }, headers: { 'X-API-Key': process.env.KEY_API }, timeout: 15000,
        });
        const d = (res.data?.result ?? res.data?.results);
        if (!d) throw new Error(T('tools.err.resep_tidak_ada'));
        const item = Array.isArray(d) ? d[0] : d;
        let text = `🍳 *${item.judul || item.title || qResep}*\n\n`;
        if (item.porsi)    text += T('tools.resep.porsi', { isi: item.porsi });
        if (item.waktu)    text += T('tools.resep.waktu', { isi: item.waktu });
        if (item.bahan?.length) {
          text += T('tools.resep.bahan');
          item.bahan.forEach(b => { text += `• ${b}\n`; });
        }
        if (item.langkah?.length) {
          text += T('tools.resep.langkah');
          item.langkah.slice(0, 8).forEach((l, i) => { text += `${i+1}. ${l}\n`; });
          if (item.langkah.length > 8) text += T('tools.resep.langkah_lagi', { n: item.langkah.length - 8 });
        }
        if (item.url) text += `\n🔗 ${item.url}`;
        if (text.length > 4000) text = text.slice(0, 4000) + T('tools.umum.terpotong');
        await reply(text);
        await react(mess.reactSuccess);
      } catch (e) { await react(mess.reactError); await reply(`${mess.error}
${rapikanError(e)}`); }
      return true;
    }

    // ── steam — Cari Game di Steam ────────────────────────────────────────
    case 'steam': {
      const qSteam = args.join(' ').trim();
      if (!qSteam) { await reply(T('tools.steam.pakai', { p })); return true; }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const res = await axios.get(`${process.env.BASE_API}api/search/steam`, {
          params: { query: qSteam }, headers: { 'X-API-Key': process.env.KEY_API }, timeout: 15000,
        });
        const d = (res.data?.result ?? res.data?.results);
        if (!d) throw new Error(T('tools.err.game_tidak_ada'));
        const item = Array.isArray(d) ? d[0] : (Array.isArray(d?.games) ? d.games[0] : d);
        let text = `🎮 *${item.nama || item.name || item.title || qSteam}*\n\n`;
        if (item.harga || item.price)  text += T('tools.steam.harga', { isi: item.harga || item.price });
        if (item.developer)            text += `👨‍💻 Developer: ${item.developer}\n`;
        if (item.publisher)            text += `🏢 Publisher: ${item.publisher}\n`;
        if (item.tanggal || item.release_date) text += T('tools.steam.rilis', { isi: item.tanggal || item.release_date });
        if (item.genre)                text += `🏷️ Genre: ${item.genre}\n`;
        if (item.rating)               text += `⭐ Rating: ${item.rating}\n`;
        if (item.deskripsi || item.description) text += `\n📝 ${(item.deskripsi || item.description).slice(0, 300)}...\n`;
        if (item.url || item.link)     text += `\n🔗 ${item.url || item.link}`;
        if (Array.isArray(d) && d.length > 1) {
          text += T('tools.steam.lainnya', { isi: d.slice(1,4).map(g => g.nama || g.name || g.title).join(', ') });
        }
        await reply(text);
        await react(mess.reactSuccess);
      } catch (e) { await react(mess.reactError); await reply(`${mess.error}
${rapikanError(e)}`); }
      return true;
    }

    // ── play — Putar lagu: yt-dlp lokal (URL terikat IP server sendiri) ──
    // Akar fix ETIMEDOUT: URL googlevideo IP-locked ke pembuatnya. Kalau URL dibuat
    // di VPS A, VPS B nggak bisa download (ditolak instan). yt-dlp lokal → URL pakai IP sendiri.
    case 'play': {
      const qPlay = args.join(' ').trim();
      if (!qPlay) { await reply(T('tools.play.pakai', { p })); return true; }
      try {
        await react(mess.reactLoading);

        // Metadata Spotify dan kandidat YouTube dicari paralel. Download Spotify
        // tetap dicoba pertama; fallback YouTube sudah siap jika Spotify gagal,
        // sehingga latency search tidak ditambahkan secara berurutan.
        const spotifyPromise = ambilAudioSpotify(qPlay);
        const fallbackPromise = ambilAudioLagu(qPlay).catch((e) => ({ ok: false, alasan: e.message }));
        let lagu = await spotifyPromise;
        const meta = lagu.meta || (lagu.ok ? lagu : null);

        if (!lagu.ok) {
          const cadangan = await fallbackPromise;
          if (!cadangan.ok) throw new Error(cadangan.alasan || lagu.alasan);
          lagu = {
            ok: true,
            buf: cadangan.buf,
            mime: cadangan.mime,
            title: meta?.title || cadangan.title || qPlay,
            artist: meta?.artist || cadangan.artist || '',
            album: meta?.album || '',
            cover: meta?.cover || '',
            url: meta?.url || '',
            dur: meta?.dur || cadangan.dur || '',
            cached: cadangan.cached,
          };
        } else {
          // Cegah unhandled rejection jika Spotify berhasil lebih dulu.
          fallbackPromise.catch(() => {});
        }

        const caption =
          T('tools.play.judul', { judul: lagu.title || qPlay, dur: lagu.dur ? ` [${lagu.dur}]` : '' }) +
          `👤 ${lagu.artist || '-'}` +
          (lagu.album ? `\n💿 ${lagu.album}` : '') +
          (lagu.url ? `\n🔗 ${lagu.url}` : '') +
          (lagu.cached ? '\n⚡ _(cache)_' : '');

        let detailTerkirim = false;
        if (lagu.cover) {
          try {
            const axios = require('axios');
            const resCover = await axios.get(lagu.cover, { responseType: 'arraybuffer', timeout: 15000 });
            await client.message.send(jid, {
              type: 'image', media: Buffer.from(resCover.data),
              mimetype: resCover.headers['content-type'] || 'image/jpeg', caption,
            });
            detailTerkirim = true;
          } catch { /* cover gagal → kirim teks biasa di bawah */ }
        }
        if (!detailTerkirim) await reply(caption);

        await client.message.send(jid, { type: 'audio', media: lagu.buf, mimetype: lagu.mime });
        await react(mess.reactSuccess);
      } catch (e) {
        await react(mess.reactError);
        const msgErr = rapikanError(e);
        await reply(T('tools.play.gagal') + `\n${msgErr ? `_${msgErr}_` : T('tools.play.gagal_hint')}`);
      }
      return true;
    }

    // ── lk21trending — LK21 Trending ──────────────────────────────────────
    case 'lk21':
    case 'lk21trending': {
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const res = await axios.get(`${process.env.BASE_API}api/search/lk21-trending`, {
          headers: { 'X-API-Key': process.env.KEY_API }, timeout: 15000,
        });
        const d = (res.data?.result ?? res.data?.results);
        if (!d) throw new Error('Data tidak tersedia');
        const list = Array.isArray(d) ? d : (d.movies || d.films || []);
        let text = T('tools.lk21.judul');
        list.slice(0, 8).forEach((f, i) => {
          text += `*${i+1}. ${f.judul || f.title || '-'}*\n`;
          if (f.tahun || f.year) text += `📅 ${f.tahun || f.year}\n`;
          if (f.rating)          text += `⭐ ${f.rating}\n`;
          if (f.url || f.link)   text += `🔗 ${f.url || f.link}\n`;
          text += '\n';
        });
        await reply(text.trim());
        await react(mess.reactSuccess);
      } catch (e) { await react(mess.reactError); await reply(`${mess.error}
${rapikanError(e)}`); }
      return true;
    }

    // ── lk21search — Cari Film di LK21 ───────────────────────────────────
    case 'lk21search':
    case 'filmsearch': {
      const qLk21 = args.join(' ').trim();
      if (!qLk21) { await reply(T('tools.lk21search.pakai', { p })); return true; }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const res = await axios.get(`${process.env.BASE_API}api/search/lk21-search`, {
          params: { q: qLk21 }, headers: { 'X-API-Key': process.env.KEY_API }, timeout: 15000,
        });
        const d = (res.data?.result ?? res.data?.results);
        if (!d) throw new Error(T('tools.err.film_tidak_ada'));
        const list = Array.isArray(d) ? d : (d.movies || d.results || [d]);
        let text = T('tools.lk21search.judul', { q: qLk21 });
        list.slice(0, 5).forEach((f, i) => {
          text += `*${i+1}. ${f.judul || f.title || '-'}*\n`;
          if (f.tahun || f.year) text += `📅 ${f.tahun || f.year}\n`;
          if (f.type)            text += `📺 ${f.type}\n`;
          if (f.url || f.link)   text += `🔗 ${f.url || f.link}\n`;
          text += '\n';
        });
        await reply(text.trim());
        await react(mess.reactSuccess);
      } catch (e) { await react(mess.reactError); await reply(`${mess.error}
${rapikanError(e)}`); }
      return true;
    }

    // ── mcpedl — Cari Addon MCPE ──────────────────────────────────────────
    case 'mcpedl': {
      const qMcpe = args.join(' ').trim();
      if (!qMcpe) { await reply(T('tools.mcpedl.pakai', { p })); return true; }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const res = await axios.get(`${process.env.BASE_API}api/search/mcpedl`, {
          params: { query: qMcpe }, headers: { 'X-API-Key': process.env.KEY_API }, timeout: 15000,
        });
        const d = (res.data?.result ?? res.data?.results);
        if (!d) throw new Error(T('tools.err.addon_tidak_ada'));
        const list = Array.isArray(d) ? d : (d?.results || [d]);
        let text = T('tools.mcpedl.judul', { q: qMcpe });
        list.slice(0, 5).forEach((a, i) => {
          text += `*${i+1}. ${a.judul || a.title || a.nama || '-'}*\n`;
          if (a.kategori || a.category) text += `🏷️ ${a.kategori || a.category}\n`;
          if (a.download || a.downloads) text += `⬇️ ${a.download || a.downloads}\n`;
          if (a.url || a.link)          text += `🔗 ${a.url || a.link}\n`;
          text += '\n';
        });
        await reply(text.trim());
        await react(mess.reactSuccess);
      } catch (e) { await react(mess.reactError); await reply(`${mess.error}
${rapikanError(e)}`); }
      return true;
    }

    // ── news — Berita Terkini ─────────────────────────────────────────────
    // ── berita — Berita Terkini ───────────────────────────────────────────
    case 'berita': {
      const sumberMap = {
        detik: 'Detik', cnn: 'CNN Indonesia', cnbc: 'CNBC Indonesia',
        kompas: 'Kompas', tribun: 'Tribun News', indozone: 'Indozone',
        inews: 'iNews', kontan: 'Kontan', daily: 'Daily News',
      };
      const sumberKey = args[0]?.toLowerCase().trim();
      if (!sumberKey || !sumberMap[sumberKey]) {
        const daftar = Object.entries(sumberMap).map(([k, v]) => `• ${p}berita ${k} — ${v}`).join('\n');
        await reply(T('tools.berita.pakai', { p, daftar }));
        return true;
      }
      const sumberLabel = sumberMap[sumberKey];
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const res = await axios.get(`${process.env.BASE_API}api/search/news`, {
          params: { sumber: sumberKey }, headers: { 'X-API-Key': process.env.KEY_API }, timeout: 15000,
        });
        const d = (res.data?.result ?? res.data?.results);
        if (!d) throw new Error(T('tools.err.berita_tidak_ada'));
        const list = Array.isArray(d.berita) ? d.berita : (Array.isArray(d) ? d : []);
        if (!list.length) throw new Error(T('tools.err.berita_kosong'));
        let text = T('tools.berita.judul', { sumber: sumberLabel });
        text += T('tools.berita.total', { n: d.total || list.length });
        list.slice(0, 5).forEach((n, i) => {
          text += `*${i+1}. ${n.berita || n.judul || n.title || '-'}*\n`;
          if (n.berita_diupload || n.tanggal) text += `⏰ ${n.berita_diupload || n.tanggal}\n`;
          if (n.berita_url || n.url)          text += `🔗 ${n.berita_url || n.url}\n`;
          text += '\n';
        });
        await reply(text.trim());
        await react(mess.reactSuccess);
      } catch (e) { await react(mess.reactError); await reply(`${mess.error}
${rapikanError(e)}`); }
      return true;
    }

    // ── pinterest / pin — Cari gambar Pinterest
    // SEARCH pakai nama polos (.pin/.pinterest); DOWNLOAD pakai akhiran dl (.pindl).
    case 'pinterest':
    case 'pin': {
      const qPin = args.join(' ').trim();
      if (!qPin) { await reply(T('tools.pin.pakai', { p })); return true; }
      // Kalau yang dikirim tautan pin, langsung unduh medianya (bukan cari).
      if (/^https?:\/\//i.test(qPin) && /pin\.it|pinterest\./i.test(qPin)) {
        try {
          await react(mess.reactLoading);
          await kirimMediaPinterest({ client, jid, url: qPin, mess, T });
          await react(mess.reactSuccess);
        } catch (e) { await react(mess.reactError); await reply(T('tools.err.pin_download_gagal', { err: rapikanError(e) })); }
        return true;
      }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const res = await axios.get(`${process.env.BASE_API}api/search/pinterest`, {
          params: { q: qPin }, headers: { 'X-API-Key': process.env.KEY_API }, timeout: 15000,
        });
        // API sekarang mengembalikan { result: { value: [ ...pin ] } }, bukan array langsung.
        const raw = (res.data?.result?.value ?? res.data?.result ?? res.data?.results);
        const list = Array.isArray(raw) ? raw : (Array.isArray(raw?.value) ? raw.value : []);
        if (!list.length) throw new Error(T('tools.err.tidak_ada_hasil'));
        // Acak: tiap kali .pin dipakai, foto yang tampil bisa berbeda.
        const pilih = pilihAcak(list, PIN_PER_BATCH);
        await kirimFotoPin({ client, jid, q: qPin, list: pilih, mulai: 0, sampai: pilih.length });
        await react(mess.reactSuccess);
      } catch (e) { await react(mess.reactError); await reply(`${mess.error}
${rapikanError(e)}`); }
      return true;
    }

    // ── tokopedia — Search Produk Tokopedia ───────────────────────────────
    case 'tokopedia':
    case 'toped': {
      const qToped = args.join(' ').trim();
      if (!qToped) { await reply(T('tools.tokopedia.pakai', { p })); return true; }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const res = await axios.get(`${process.env.BASE_API}api/search/tokopedia`, {
          params: { q: qToped, page: '1', limit: '10' }, headers: { 'X-API-Key': process.env.KEY_API }, timeout: 15000,
        });
        const d = (res.data?.result ?? res.data?.results);
        if (!d) throw new Error(T('tools.err.produk_tidak_ada'));
        const list = Array.isArray(d) ? d : (d.value || d.products || d.data || []);
        let text = T('tools.tokopedia.judul', { q: qToped });
        list.slice(0, 5).forEach((p, i) => {
          text += `*${i+1}. ${p.nama || p.name || p.Name || p.judul || '-'}*\n`;
          if (p.harga || p.price || p.Price)    text += `💰 ${p.harga || p.price || p.Price}\n`;
          if (p.toko || p.shop)      text += `🏪 ${p.toko || p.shop}\n`;
          if (p.rating)              text += `⭐ ${p.rating}\n`;
          if (p.terjual || p.sold)   text += T('tools.tokopedia.terjual', { isi: p.terjual || p.sold });
          if (p.url || p.link || p.Url)       text += `🔗 ${p.url || p.link || p.Url}\n`;
          text += '\n';
        });
        if (text.length > 4000) text = text.slice(0, 4000) + T('tools.umum.terpotong');
        await reply(text.trim());
        await react(mess.reactSuccess);
      } catch (e) { await react(mess.reactError); await reply(`${mess.error}
${rapikanError(e)}`); }
      return true;
    }

    // ── nimegami — Nimegami Home ──────────────────────────────────────────
    case 'nimegami': {
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const res = await axios.get(`${process.env.BASE_API}api/search/nimegami-home`, {
          headers: { 'X-API-Key': process.env.KEY_API }, timeout: 15000,
        });
        const d = (res.data?.result ?? res.data?.results);
        if (!d) throw new Error('Data tidak tersedia');
        let text = T('tools.nimegami.judul');
        const list = Array.isArray(d) ? d : (d.anime || d.list || []);
        list.slice(0, 8).forEach((a, i) => {
          text += `*${i+1}. ${a.judul || a.title || '-'}*\n`;
          if (a.episode) text += T('tools.nimegami.ep', { isi: a.episode });
          if (a.url || a.link) text += `🔗 ${a.url || a.link}\n`;
          text += '\n';
        });
        await reply(text.trim());
        await react(mess.reactSuccess);
      } catch (e) { await react(mess.reactError); await reply(`${mess.error}
${rapikanError(e)}`); }
      return true;
    }

    // ── nimegamis — Search Anime di Nimegami ─────────────────────────────
    case 'nimegamis':
    case 'animesearch': {
      const qNime = args.join(' ').trim();
      if (!qNime) { await reply(T('tools.nimegamis.pakai', { p })); return true; }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const res = await axios.get(`${process.env.BASE_API}api/search/nimegami-search`, {
          params: { query: qNime }, headers: { 'X-API-Key': process.env.KEY_API }, timeout: 15000,
        });
        const d = (res.data?.result ?? res.data?.results);
        if (!d) throw new Error(T('tools.err.anime_tidak_ada'));
        const list = Array.isArray(d) ? d : [d];
        let text = T('tools.nimegamis.judul', { q: qNime });
        list.slice(0, 5).forEach((a, i) => {
          text += `*${i+1}. ${a.judul || a.title || '-'}*\n`;
          if (a.genre)   text += `🏷️ ${a.genre}\n`;
          if (a.status)  text += `📺 ${a.status}\n`;
          if (a.url || a.link) text += `🔗 ${a.url || a.link}\n`;
          text += '\n';
        });
        await reply(text.trim());
        await react(mess.reactSuccess);
      } catch (e) { await react(mess.reactError); await reply(`${mess.error}
${rapikanError(e)}`); }
      return true;
    }

    // ── shinigami — Search Manga di Shinigami ─────────────────────────────
    case 'shinigami': {
      const qShini = args.join(' ').trim() || 'comedy';
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const res = await axios.get(`${process.env.BASE_API}api/search/shinigami`, {
          params: { q: qShini, page: '1', limit: '10' }, headers: { 'X-API-Key': process.env.KEY_API }, timeout: 15000,
        });
        const d = (res.data?.result ?? res.data?.results);
        if (!d) throw new Error(T('tools.err.manga_tidak_ada'));
        const list = Array.isArray(d) ? d : (d.results || d.data || d.manga || []);
        let text = T('tools.shinigami.judul', { q: qShini });
        list.slice(0, 5).forEach((m, i) => {
          text += `*${i+1}. ${m.judul || m.title || '-'}*\n`;
          if (m.genre)   text += `🏷️ ${Array.isArray(m.genre) ? m.genre.join(', ') : m.genre}\n`;
          if (m.status)  text += `📺 ${m.status}\n`;
          if (m.chapter) text += T('tools.shinigami.ch', { isi: m.chapter });
          if (m.url || m.link) text += `🔗 ${m.url || m.link}\n`;
          text += '\n';
        });
        await reply(text.trim());
        await react(mess.reactSuccess);
      } catch (e) { await react(mess.reactError); await reply(`${mess.error}
${rapikanError(e)}`); }
      return true;
    }

    // ── spotify — Cari lagu di Spotify (nama polos) ──────────────────────
    // SEARCH = nama polos (.spotify). DOWNLOAD dari LINK = akhiran dl (.spotifydl).
    // Field dari BE: name / artist / album / duration / tid (bukan judul/artis).
    case 'spotify': {
      const qSpot = args.join(' ').trim();
      if (!qSpot) { await reply(T('tools.spotify.pakai', { p })); return true; }
      try {
        await react(mess.reactLoading);

        // Sumber tetap Spotify: helper ini mengambil metadata + cover + audio
        // dari api/search/spotify dan api/download/spotify, sama seperti .play.
        let lagu = await ambilAudioSpotify(qSpot);
        let catatanAudio = '';
        if (!lagu.ok) {
          const metaGagal = lagu.meta;
          // Metadata/cover Spotify tetap bisa ditampilkan bila search berhasil.
          // Audio dicoba melalui helper cadangan yang sudah dipakai .play.
          const cadangan = await ambilAudioLagu(metaGagal
            ? `${metaGagal.title} ${String(metaGagal.artist || '').split(',')[0]}`.trim()
            : qSpot);
          if (!cadangan.ok) {
            const detail = lagu.alasan || T('tools.play.spotify_down');
            await react(mess.reactError);
            await reply(T('tools.spotify.gagal_cari') + `\n_${detail}_`);
            return true;
          }
          catatanAudio = `\n\nℹ️ _Audio Spotify: ${lagu.alasan} Audio dikirim melalui sumber cadangan._`;
          lagu = {
            ok: true,
            buf: cadangan.buf,
            mime: cadangan.mime,
            title: metaGagal?.title || cadangan.title || qSpot,
            artist: metaGagal?.artist || cadangan.artist || '',
            album: metaGagal?.album || '',
            cover: metaGagal?.cover || '',
            dur: metaGagal?.dur || cadangan.dur || '',
            url: metaGagal?.url || '',
          };
        }

        const caption =
          T('tools.play.judul', { judul: lagu.title || qSpot, dur: lagu.dur ? ` [${lagu.dur}]` : '' }) +
          `👤 *Artis:* ${lagu.artist || '-'}` +
          (lagu.album ? `\n💿 *Album:* ${lagu.album}` : '') +
          (lagu.url ? `\n🔗 ${lagu.url}` : '') +
          catatanAudio +
          `\n\n_${T('tools.spotify.hint', { p })}_`;

        // Format kartu lagu: thumbnail/cover dengan caption rapi, kemudian audio.
        // Jika cover gagal diunduh, caption tetap dikirim sebagai teks agar info
        // lagu tidak hilang; audio tetap diproses setelahnya.
        let detailTerkirim = false;
        if (lagu.cover) {
          try {
            const axios = require('axios');
            const resCover = await axios.get(lagu.cover, {
              responseType: 'arraybuffer', timeout: 20000,
              headers: { 'User-Agent': 'Mozilla/5.0' },
            });
            const coverBuf = Buffer.from(resCover.data || []);
            if (coverBuf.length > 500) {
              const { buf: coverFix, ct: coverCt } = await jpegkan(coverBuf, resCover.headers['content-type'] || 'image/jpeg');
              const thumbCover = await genThumbnail(coverFix, coverCt);
              await client.message.send(jid, {
                type: 'image', media: coverFix, mimetype: coverCt, caption,
                ...(thumbCover ? { jpegThumbnail: thumbCover } : {}),
              });
              detailTerkirim = true;
            }
          } catch (eCover) {
            console.warn('[spotify] cover gagal:', eCover.message);
          }
        }
        if (!detailTerkirim) await reply(caption);

        await client.message.send(jid, {
          type: 'audio', media: lagu.buf, mimetype: lagu.mime || 'audio/mp4',
        });
        await react(mess.reactSuccess);
      } catch (e) {
        await react(mess.reactError);
        await reply(T('tools.spotify.gagal_cari') + `\n_${rapikanError(e) || T('tools.umum.coba_lagi')}_`);
      }
      return true;
    }

    // ── spotifylyrics — Lirik dari Spotify ────────────────────────────────
    case 'spotifylyrics':
    case 'slyrics': {
      const slArgs = args.join(' ').trim();
      if (!slArgs) { await reply(T('tools.slyrics.pakai', { p })); return true; }
      const hasSep = slArgs.includes(' - ');
      const slQuery = hasSep ? slArgs.split(' - ')[0].trim() : slArgs;
      const slArtist = hasSep ? slArgs.split(' - ')[1].trim() : '';
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const params = { query: slQuery };
        if (slArtist) params.artist = slArtist;
        const res = await axios.get(`${process.env.BASE_API}api/search/spotify-lyrics`, {
          params, headers: { 'X-API-Key': process.env.KEY_API }, timeout: 15000,
        });
        const d = (res.data?.result ?? res.data?.results);
        if (!d) throw new Error(T('tools.err.lirik_tidak_ada'));
        let text = T('tools.slyrics.judul', { isi: d.judul || d.title || slQuery });
        if (d.artis || d.artist) text += `👤 ${d.artis || d.artist}\n`;
        text += '\n';
        if (d.lirik || d.lyrics) text += d.lirik || d.lyrics;
        if (text.length > 4000) text = text.slice(0, 4000) + T('tools.umum.terpotong');
        await reply(text);
        await react(mess.reactSuccess);
      } catch (e) { await react(mess.reactError); await reply(`${mess.error}
${rapikanError(e)}`); }
      return true;
    }

    // ── tiktokphoto — Search Foto TikTok ─────────────────────────────────
    case 'tiktokphoto':
    case 'ttkphoto': {
      const qTtk = args.join(' ').trim();
      if (!qTtk) { await reply(T('tools.ttkphoto.pakai', { p })); return true; }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const res = await axios.get(`${process.env.BASE_API}api/search/tiktok-photo`, {
          params: { q: qTtk, count: '6' }, headers: { 'X-API-Key': process.env.KEY_API }, timeout: 15000,
        });
        const d = (res.data?.result ?? res.data?.results);
        if (!d) throw new Error(T('tools.err.tidak_ada_hasil'));
        const list = Array.isArray(d) ? d : [d];
        const item = list[0];
        const imgList = Array.isArray(item?.images) ? item.images : [];
        const imgs = imgList.length > 0
          ? imgList
          : [item?.gambar || item?.image || item?.cover || item?.url].filter(Boolean);
        if (imgs.length === 0) throw new Error(T('tools.err.tidak_ada_gambar'));
        let caption = T('tools.ttkphoto.caption', { q: qTtk });
        if (item?.title || item?.judul || item?.desc) caption += `📝 ${item.title || item.judul || item.desc}\n`;
        if (item?.author) caption += `👤 ${item.author}\n`;

        // Download semua paralel dulu — kirim beruntun-cepat biar WA grouping jadi album (swipe)
        const bufs = [];
        for (let i = 0; i < imgs.length; i++) {
          try {
            const imgRes = await axios.get(imgs[i], { responseType: 'arraybuffer', timeout: 10000 });
            bufs.push(Buffer.from(imgRes.data));
          } catch { /* skip gambar gagal */ }
        }
        if (bufs.length === 0) { await reply(caption); await react(mess.reactError); return true; }

        for (let i = 0; i < bufs.length; i++) {
          try {
            const thumb = await genThumbnail(bufs[i], 'image/jpeg');
            const cap = i === 0 ? caption : `Image ${i + 1} / ${bufs.length}`;
            await client.message.send(jid, {
              type: 'image', media: bufs[i], mimetype: 'image/jpeg', caption: cap,
              ...(thumb ? { jpegThumbnail: thumb } : {}),
            });
          } catch (e) {
            if (i === 0) await reply(caption);
          }
        }
        await react(mess.reactSuccess);
      } catch (e) { await react(mess.reactError); await reply(`${mess.error}
${rapikanError(e)}`); }
      return true;
    }

    // ── searchcode — Cari Kode di GitHub ──────────────────────────────────
    case 'searchcode': {
      const scArgs = args.join(' ').trim();
      if (!scArgs) { await reply(T('tools.searchcode.pakai', { p })); return true; }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const params = { q: scArgs };
        const res = await axios.get(`${process.env.BASE_API}api/search/searchcode`, {
          params, headers: { 'X-API-Key': process.env.KEY_API }, timeout: 15000,
        });
        const d = (res.data?.result ?? res.data?.results);
        if (!d) throw new Error('Tidak ada hasil');
        const list = Array.isArray(d) ? d : (d.results || [d]);
        let text = T('tools.searchcode.judul', { q: scArgs });
        list.slice(0, 5).forEach((c, i) => {
          text += `*${i+1}. ${c.nama || c.name || c.filename || '-'}*\n`;
          if (c.repo || c.repository) text += `📁 ${c.repo || c.repository}\n`;
          if (c.bahasa || c.language) text += `🔤 ${c.bahasa || c.language}\n`;
          if (c.url || c.link)        text += `🔗 ${c.url || c.link}\n`;
          text += '\n';
        });
        await reply(text.trim());
        await react(mess.reactSuccess);
      } catch (e) { await react(mess.reactError); await reply(`${mess.error}
${rapikanError(e)}`); }
      return true;
    }

    // ── lirik — Cari Lirik Lagu ───────────────────────────────────────────
    case 'lirik': {
      const qLirik = args.join(' ').trim();
      if (!qLirik) {
        await reply(T('tools.lirik.pakai', { p }));
        return true;
      }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const res = await axios.get(`${process.env.BASE_API}api/search/lirik`, {
          params: { q: qLirik },
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 15000,
        });
        const d = (res.data?.result ?? res.data?.results);
        if (!d) throw new Error(T('tools.err.lirik_tidak_ada'));
        let text = `🎵 *${d.judul}*\n`;
        text += `👤 ${d.artis}\n`;
        text += `🔗 ${d.url}\n\n`;
        text += d.lirik;
        // Potong jika terlalu panjang
        if (text.length > 4000) text = text.slice(0, 4000) + T('tools.umum.terpotong');
        await reply(text);
        await react(mess.reactSuccess);
      } catch (e) {
        await react(mess.reactError);
        await reply(`${mess.error}
${rapikanError(e)}`);
      }
      return true;
    }

    // ── genius — Search Lagu/Artis/Album di Genius ────────────────────────
    case 'genius': {
      const qGenius = args.join(' ').trim();
      if (!qGenius) {
        await reply(T('tools.genius.pakai', { p }));
        return true;
      }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const res = await axios.get(`${process.env.BASE_API}api/search/genius`, {
          params: { q: qGenius },
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 15000,
        });
        const sections = (res.data?.result ?? res.data?.results)?.sections || [];
        let text = T('tools.genius.judul', { q: qGenius });
        let hasResult = false;
        for (const section of sections) {
          const hits = section.hits?.filter(h => h.result) || [];
          if (!hits.length) continue;
          const label = section.type === 'song' ? T('tools.slyrics.lagu') :
                        section.type === 'artist' ? T('tools.slyrics.artis') :
                        section.type === 'album' ? T('tools.slyrics.album') : section.type;
          text += `*${label}*\n`;
          hits.slice(0, 3).forEach(h => {
            const r = h.result;
            text += `• ${r.full_title || r.name || r.title || r.login}\n`;
            if (r.url) text += `  ${r.url}\n`;
          });
          text += '\n';
          hasResult = true;
        }
        if (!hasResult) {
          await react(mess.reactError);
          await reply(T('tools.genius.kosong', { q: qGenius }));
          return true;
        }
        await reply(text.trim());
        await react(mess.reactSuccess);
      } catch (e) {
        await react(mess.reactError);
        await reply(`${mess.error}
${rapikanError(e)}`);
      }
      return true;
    }

    // ── gsmarena — Spesifikasi HP dari GSMArena ───────────────────────────
    case 'gsmarena':
    case 'spek': {
      const qHp = args.join(' ').trim();
      if (!qHp) {
        await reply(T('tools.gsmarena.pakai', { p }));
        return true;
      }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const res = await axios.get(`${process.env.BASE_API}api/search/gsmarena`, {
          params: { q: qHp },
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 20000,
        });
        const d = (res.data?.result ?? res.data?.results);
        if (!d) throw new Error(T('tools.err.hp_tidak_ada'));
        const spek = d.spesifikasi || {};
        let text = `📱 *${d.nama}*\n🔗 ${d.url}\n\n`;
        const fields = ['Announced','Status','OS','Chipset','CPU','GPU','Dimensions','Weight','Display','Size','Resolution','Internal','Triple','Single','Battery','Charging','WLAN','Bluetooth','NFC','USB','Price'];
        for (const f of fields) {
          if (spek[f]) text += `*${f}:* ${spek[f]}\n`;
        }
        if (text.length > 4000) text = text.slice(0, 4000) + T('tools.umum.terpotong');
        if (d.gambar) {
          try {
            const imgRes = await axios.get(d.gambar, { responseType: 'arraybuffer', timeout: 10000 });
            const imgBuf = Buffer.from(imgRes.data);
            const thumb  = await genThumbnail(imgBuf, 'image/jpeg');
            await client.message.send(jid, {
              type: 'image', media: imgBuf, mimetype: 'image/jpeg', caption: text,
              ...(thumb ? { jpegThumbnail: thumb } : {}),
            });
          } catch { await reply(text); }
        } else {
          await reply(text);
        }
        await react(mess.reactSuccess);
      } catch (e) {
        await react(mess.reactError);
        await reply(`${mess.error}
${rapikanError(e)}`);
      }
      return true;
    }

    // ── jarak — Jarak & Estimasi Biaya Antar Kota ────────────────────────
    case 'jarak': {
      const jarakArgs = args.join(' ').trim();
      if (!jarakArgs || !jarakArgs.includes('>')) {
        await reply(T('tools.jarak.pakai', { p }));
        return true;
      }
      const [fromCity, toCity] = jarakArgs.split('>').map(s => s.trim());
      if (!fromCity || !toCity) {
        await reply(T('tools.jarak.pakai', { p }));
        return true;
      }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const res = await axios.get(`${process.env.BASE_API}api/search/jarak`, {
          params: { from: fromCity, to: toCity },
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 20000,
        });
        const d = (res.data?.result ?? res.data?.results);
        if (!d) throw new Error(T('tools.err.jarak_gagal'));
        let text = T('tools.jarak.judul');
        text += T('tools.jarak.dari', { isi: d.dari });
        text += T('tools.jarak.ke', { isi: d.ke });
        text += T('tools.jarak.jarak', { isi: d.jarak?.km });
        text += T('tools.jarak.waktu', { isi: d.durasi?.teks });
        text += T('tools.jarak.biaya');
        text += T('tools.jarak.bbm', { isi: d.estimasi_biaya?.bbm });
        text += T('tools.jarak.tol', { isi: d.estimasi_biaya?.tol_perkiraan });
        if (d.estimasi_biaya?.catatan) text += `\n_${d.estimasi_biaya.catatan}_`;
        await reply(text);
        await react(mess.reactSuccess);
      } catch (e) {
        await react(mess.reactError);
        await reply(`${mess.error}
${rapikanError(e)}`);
      }
      return true;
    }

    // ── kbbi — Kamus Besar Bahasa Indonesia ──────────────────────────────
    case 'kbbi': {
      const kataKbbi = args.join(' ').trim();
      if (!kataKbbi) {
        await reply(T('tools.kbbi.pakai', { p }));
        return true;
      }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const res = await axios.get(`${process.env.BASE_API}api/search/kbbi`, {
          params: { kata: kataKbbi },
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 15000,
        });
        const d = (res.data?.result ?? res.data?.results);
        if (!d || !d.arti?.length) throw new Error(T('tools.err.kata_kbbi'));
        let text = T('tools.kbbi.judul', { isi: d.kata, url: d.url });
        d.arti.forEach((a, i) => { text += `${i + 1}. ${a}\n`; });
        if (d.lainnya?.length) {
          text += T('tools.kbbi.contoh');
          d.lainnya.forEach(l => { text += `• ${l}\n`; });
        }
        await reply(text);
        await react(mess.reactSuccess);
      } catch (e) {
        await react(mess.reactError);
        await reply(`${mess.error}
${rapikanError(e)}`);
      }
      return true;
    }

    // ── kodepos — Cari Kode Pos ───────────────────────────────────────────
    case 'kodepos': {
      const daerahKp = args.join(' ').trim();
      if (!daerahKp) {
        await reply(T('tools.kodepos.pakai', { p }));
        return true;
      }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const res = await axios.get(`${process.env.BASE_API}api/search/kodepos`, {
          params: { daerah: daerahKp },
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 15000,
        });
        const d = (res.data?.result ?? res.data?.results);
        if (!d || !d.results?.length) throw new Error(T('tools.err.daerah_tidak_ada'));
        let text = T('tools.kodepos.judul', { isi: d.query });
        text += T('tools.kodepos.total', { n: d.total });
        // Group by kecamatan
        const grouped = {};
        d.results.slice(0, 15).forEach(r => {
          const key = `${r.kecamatan} (${r.kode_pos})`;
          if (!grouped[key]) grouped[key] = [];
          grouped[key].push(r.kelurahan);
        });
        for (const [kec, kels] of Object.entries(grouped)) {
          text += `🏘️ *${kec}*\n`;
          kels.forEach(k => { text += `  • ${k}\n`; });
        }
        if (d.total > 15) text += T('tools.kodepos.lainnya', { n: d.total - 15 });
        await reply(text);
        await react(mess.reactSuccess);
      } catch (e) {
        await react(mess.reactError);
        await reply(`${mess.error}
${rapikanError(e)}`);
      }
      return true;
    }

    // ── kalkulator ────────────────────────────────────────────────────────
    case 'kalkulator': {
      const expr = args.join(' ').replace(/[^0-9+\-*/().\s]/g, '');
      if (!expr) { await reply(T('tools.kalkulator.pakai', { p })); return true; }
      try {
        // Safe eval using Function constructor limited to math
        // eslint-disable-next-line no-new-func
        const result = Function(`"use strict"; return (${expr})`)();
        if (typeof result !== 'number' || !isFinite(result)) throw new Error(T('tools.err.hasil_bukan_angka'));
        await reply(T('tools.kalkulator.judul', { expr, hasil: result }));
      } catch {
        await reply(T('tools.kalkulator.invalid'));
      }
      return true;
    }

    // ── pick ──────────────────────────────────────────────────────────────
    case 'pick': {
      const options = args.join(' ').split('|').map(s => s.trim()).filter(Boolean);
      if (options.length < 2) {
        await reply(T('tools.pick.pakai', { p }));
        return true;
      }
      const chosen = options[Math.floor(Math.random() * options.length)];
      await reply(T('tools.pick.judul', { opsi: options.join(', '), pilihan: chosen }));
      return true;
    }

    // ── tourl ─────────────────────────────────────────────────────────────
    case 'tourl':
    case 'upload': {
      const rawMsg    = msg.message || {};
      const msgType   = Object.keys(rawMsg)[0] || '';
      const quoted    = rawMsg?.extendedTextMessage?.contextInfo?.quotedMessage;
      const quotedType = quoted ? Object.keys(quoted)[0] : null;

      const mediaTypes = ['imageMessage','videoMessage','audioMessage','stickerMessage','documentMessage'];
      const isDirectMedia = mediaTypes.includes(msgType);
      const isQuotedMedia = quotedType && mediaTypes.includes(quotedType);

      if (!isDirectMedia && !isQuotedMedia) {
        await reply(T('tools.tourl.instruksi', { p }));
        return true;
      }

      try {
        let buffer, mime, filename;

        if (isDirectMedia) {
          const content = rawMsg[msgType];
          const fixed   = Object.assign({}, content);
          for (const f of ['mediaKey','fileSha256','fileEncSha256']) {
            if (typeof fixed[f] === 'string') fixed[f] = Buffer.from(fixed[f], 'base64');
          }
          buffer   = Buffer.from(await client.message.downloadBytes({ [msgType]: fixed }));
          mime     = content.mimetype || 'application/octet-stream';
          filename = namaFileAman(content.fileName, mime);
        } else {
          const content = quoted[quotedType];
          const fixed   = Object.assign({}, content);
          for (const f of ['mediaKey','fileSha256','fileEncSha256']) {
            if (typeof fixed[f] === 'string') fixed[f] = Buffer.from(fixed[f], 'base64');
          }
          buffer   = Buffer.from(await client.message.downloadBytes({ [quotedType]: fixed }));
          mime     = content.mimetype || 'application/octet-stream';
          filename = namaFileAman(content.fileName, mime);
        }

        // Cek ukuran file max 50MB (tmpfiles max 100MB)
        const MAX_TOURL_MB = 50;
        if (buffer.length > MAX_TOURL_MB * 1024 * 1024) {
          await reply(T('tools.tourl.terlalu_besar', { mb: MAX_TOURL_MB }));
          return true;
        }

        // Kirim loading dulu, ambil ID-nya untuk di-edit nanti
        await react(mess.reactLoading);
        const loadingSent = await client.message.send(jid, mess.loading);
        const loadingId   = loadingSent?.key?.id || loadingSent?.id || null;

        // .tourl memakai tmpfiles sesuai permintaan owner. Endpoint ini
        // menerima gambar/stiker dan mengembalikan result.file_url dengan
        // masa berlaku 3600 detik. tourl2 tetap memakai top4top permanen.
        const { url: fileUrl, expires, size } = await uploadInfo(buffer, filename, mime, {
          endpoint: 'api/upload/tmpfiles',
          timeout: 45000,
        });

        const typeEmoji = {
          imageMessage:    T('tools.tourl.gambar'),
          videoMessage:    T('tools.tourl.video'),
          audioMessage:    T('tools.tourl.audio'),
          stickerMessage:  T('tools.tourl.sticker'),
          documentMessage: T('tools.tourl.dokumen'),
        };
        const activeType = isDirectMedia ? msgType : quotedType;
        const mediaLabel = typeEmoji[activeType] || T('tools.tourl.media');

        // Helper: kirim hasil — edit pesan loading jika bisa, fallback ke reply biasa
        const sendResult = async (text) => {
          if (loadingId) {
            try {
              const botJid = (botData.bot_number || '').replace(/\D/g, '') + '@s.whatsapp.net';
              await client.message.send(jid, text, {
                editKey: { id: loadingId, ...(isGroup ? { participant: botJid } : {}) }
              });
              return;
            } catch { /* fallback ke reply biasa */ }
          }
          await reply(text);
        };

        const expiredText = expires || T('tools.umum.tidak_diketahui');
        const sizeKb = size ? `${(size / 1024).toFixed(1)} KB` : `${(buffer.length / 1024).toFixed(1)} KB`;

        await sendResult(T('tools.tourl.hasil', { url: fileUrl, ukuran: sizeKb, expired: expiredText, tipe: mediaLabel }));
      } catch (e) {
        await reply(`${mess.error}
${rapikanError(e)}`);
      }
      return true;
    }

    // ── tourl2 ────────────────────────────────────────────────────────────
    case 'tourl2':
    case 'upload2': {
      const rawMsg    = msg.message || {};
      const msgType   = Object.keys(rawMsg)[0] || '';
      const quoted    = rawMsg?.extendedTextMessage?.contextInfo?.quotedMessage;
      const quotedType = quoted ? Object.keys(quoted)[0] : null;

      const mediaTypes = ['imageMessage','videoMessage','audioMessage','stickerMessage','documentMessage'];
      const isDirectMedia = mediaTypes.includes(msgType);
      const isQuotedMedia = quotedType && mediaTypes.includes(quotedType);

      if (!isDirectMedia && !isQuotedMedia) {
        await reply(T('tools.tourl2.instruksi', { p }));
        return true;
      }

      try {
        let buffer, mime, filename;

        if (isDirectMedia) {
          const content = rawMsg[msgType];
          const fixed   = Object.assign({}, content);
          for (const f of ['mediaKey','fileSha256','fileEncSha256']) {
            if (typeof fixed[f] === 'string') fixed[f] = Buffer.from(fixed[f], 'base64');
          }
          buffer   = Buffer.from(await client.message.downloadBytes({ [msgType]: fixed }));
          mime     = content.mimetype || 'application/octet-stream';
          filename = namaFileAman(content.fileName, mime);
        } else {
          const content = quoted[quotedType];
          const fixed   = Object.assign({}, content);
          for (const f of ['mediaKey','fileSha256','fileEncSha256']) {
            if (typeof fixed[f] === 'string') fixed[f] = Buffer.from(fixed[f], 'base64');
          }
          buffer   = Buffer.from(await client.message.downloadBytes({ [quotedType]: fixed }));
          mime     = content.mimetype || 'application/octet-stream';
          filename = namaFileAman(content.fileName, mime);
        }

        // Cek ukuran file. nginx VPS A = client_max_body_size 100m, PHP post_max_size = 100M.
        // Cap bot 64MB biar aman di bawah keduanya.
        const MAX_TOURL2_MB = 64;
        if (buffer.length > MAX_TOURL2_MB * 1024 * 1024) {
          await reply(T('tools.tourl2.terlalu_besar', { mb: MAX_TOURL2_MB, ukuran: (buffer.length / 1024 / 1024).toFixed(1) }));
          return true;
        }

        await react(mess.reactLoading);
        const loadingSent = await client.message.send(jid, mess.loading);
        const loadingId   = loadingSent?.key?.id || loadingSent?.id || null;

        // v2 = URL PERMANEN (URL-nya ditampilkan ke user & mungkin disimpan)
        let info;
        let fallbackTourl2 = false;
        try {
          info = await uploadInfo(buffer, filename, mime, { v2: true });
        } catch (eUpload2) {
          // Provider permanen kadang menolak file/500 secara intermiten.
          // Coba tmpfiles sekali; jangan menampilkan error sebelum cadangan dicoba.
          console.warn('[tourl2] provider permanen gagal, coba tmpfiles:', eUpload2?.response?.status || eUpload2?.message || eUpload2);
          try {
            info = await uploadInfo(buffer, filename, mime, {
              endpoint: 'api/upload/tmpfiles', timeout: 45000,
            });
            fallbackTourl2 = true;
          } catch (eFallback2) {
            console.error('[tourl2] semua provider upload gagal:', eFallback2?.response?.status || '', eFallback2?.message || eFallback2);
            await reply(T('tools.tourl2.gagal', { err: rapikanError(eFallback2) }));
            return true;
          }
        }

        const sendResult = async (text) => {
          if (loadingId) {
            try {
              const botJid = (botData.bot_number || '').replace(/\D/g, '') + '@s.whatsapp.net';
              await client.message.send(jid, text, {
                editKey: { id: loadingId, ...(isGroup ? { participant: botJid } : {}) }
              });
              return;
            } catch { /* fallback ke reply biasa */ }
          }
          await reply(text);
        };

        const sizeKb = info.size ? `${(info.size / 1024).toFixed(1)} KB` : `${(buffer.length / 1024).toFixed(1)} KB`;
        const providerText = info.provider ? T('tools.tourl2.provider', { isi: info.provider }) : '';
        const expiredText = info.expires || (fallbackTourl2 ? 'Sementara' : T('tools.tourl2.permanen'));
        const catatanFallback = fallbackTourl2
          ? '\n\nℹ️ _Provider permanen sedang gangguan, file diupload ke provider sementara._'
          : '';

        await sendResult(T('tools.tourl2.hasil', { url: info.url, ukuran: sizeKb, expired: expiredText, provider: providerText }) + catatanFallback);
      } catch (e) {
        console.error('[tourl2] pemrosesan hasil gagal:', e?.message || e);
        await reply(`${mess.error}\n${rapikanError(e)}`);
      }
      return true;
    }

    // ── pay ───────────────────────────────────────────────────────────────
    case 'pay': {
      // Prioritas: qris_url di botData (URL) → fallback ke QRIS_DEFAULT di env (bisa path lokal atau URL)
      const qrisSource = botData.qris_url || mess.qrisDefault || '';
      if (!qrisSource) {
        await reply(T('tools.pay.belum_set'));
        return true;
      }
      try {
        const fs   = require('fs');
        const path = require('path');
        let buf, mime;

        const isUrl = qrisSource.startsWith('http://') || qrisSource.startsWith('https://');
        if (isUrl) {
          const res    = await fetch(qrisSource);
          const arrBuf = await res.arrayBuffer();
          buf  = Buffer.from(arrBuf);
          mime = res.headers.get('content-type')?.split(';')[0] || 'image/jpeg';
        } else {
          // Path lokal — resolve relatif ke root project
          const absPath = path.isAbsolute(qrisSource)
            ? qrisSource
            : path.resolve(__dirname, '..', '..', qrisSource);
          if (!fs.existsSync(absPath)) throw new Error(T('tools.err.file_tidak_ada', { path: absPath }));
          buf  = fs.readFileSync(absPath);
          const ext  = path.extname(absPath).toLowerCase();
          const mimeMap = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };
          mime = mimeMap[ext] || 'image/jpeg';
        }

        const caption = T('tools.pay.caption', { footer: botData.footer_text || '' }).trim();
        let terkirim = false, errAkhir = null;

        // Upload media ke WA kadang gagal sesaat — coba ulang sebelum nyerah.
        for (let coba = 1; coba <= 3 && !terkirim; coba++) {
          try {
            await client.message.send(jid, { type: 'image', media: buf, mimetype: mime, caption });
            terkirim = true;
          } catch (e) {
            errAkhir = e;
            console.error(`[pay] kirim QRIS gagal (coba ${coba}/3):`, e && (e.message || e));
            if (coba < 3) await new Promise(r => setTimeout(r, 1500));
          }
        }

        // Masih gagal? Kirim sebagai dokumen gambar biar QRIS tetap sampai.
        if (!terkirim) {
          try {
            await client.message.send(jid, { type: 'document', media: buf, mimetype: mime, fileName: 'qris.jpg', caption });
            terkirim = true;
          } catch (e) {
            console.error(`[pay] kirim QRIS via dokumen gagal:`, e && (e.message || e));
            errAkhir = errAkhir || e;
          }
        }

        if (!terkirim) throw errAkhir;
      } catch (e) {
        await reply(T('tools.pay.gagal', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── rvo / readviewonce ────────────────────────────────────────────────────
    case 'rvo':
    case 'readviewonce':
    case 'readvo': {
      // Perintah ini bisa diketik sebagai teks/gambar/video — ambil contextInfo-nya
      // dari tipe node mana pun, jangan cuma extendedTextMessage.
      const ci = contextInfoPesan(ctx.msg?.message);
      const quoted = ci?.quotedMessage;
      if (!quoted) {
        await reply(T('tools.rvo.pakai', { p }));
        return true;
      }

      // Media yang sudah diselamatkan saat pesannya masuk — jalur paling andal,
      // tidak bergantung pada salinan quote yang sudah dikosongkan WhatsApp.
      //
      // Pencocokan id dibuat toleran: `contextInfo.stanzaId` kadang tidak sama
      // dengan `key.id` pesan asli (beda perangkat/penyimpanan), sehingga cache
      // yang sudah berisi pun bisa terlihat "meleset".
      const idCari = new Set(
        [ci?.stanzaId, ci?.remoteJid, ci?.participant]
          .filter((v) => typeof v === 'string' && v)
      );
      const normalId = (v) => String(v || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
      const cariCache = () => {
        for (const id of idCari) {
          const langsung = sekaliLihat.ambil(id);
          if (langsung) return langsung;
        }
        // Cadangan: bandingkan bentuk ternormalisasi, lalu pakai entri terakhir
        // yang masih segar bila hanya ada satu kandidat.
        const target = [...idCari].map(normalId).filter(Boolean);
        if (!target.length) return null;
        const daftar = sekaliLihat.daftarId();
        const cocok = daftar.find((id) => {
          const n = normalId(id);
          return target.some((t) => n.includes(t) || t.includes(n));
        });
        return cocok ? sekaliLihat.ambil(cocok) : null;
      };
      const tersimpan = cariCache();
      if (tersimpan) {
        const tipeKirim = { imageMessage: 'image', videoMessage: 'video',
          audioMessage: 'audio', documentMessage: 'document',
          stickerMessage: 'sticker' }[tersimpan.tipe] || 'image';
        await client.message.send(jid, {
          type: tipeKirim,
          media: tersimpan.buffer,
          mimetype: tersimpan.mimetype || 'image/jpeg',
        });
        return true;
      }

      // Cache meleset: catat id yang tersimpan biar bedanya kelihatan
      // (paling sering stanzaId di quote tidak sama dengan key.id pesan aslinya).
      const idTersedia = sekaliLihat.daftarId();
      console.warn(`[rvo] cache meleset | stanzaId=${ci?.stanzaId || '-'} | tersimpan=${idTersedia.slice(-5).join('|') || 'kosong'}`);

      // Buka bungkus view-once/ephemeral dulu: salinan di quote sering masih
      // terbungkus, jadi media-nya tidak ketemu.
      let isi = bukaBungkus(quoted);

      // Pesan sekali-lihat TEKS juga bisa dibuka — dulu jalur ini tidak ada,
      // jadi pesan sekali-lihat teks cuma dijawab "bukan media".
      const teksVo = typeof isi?.conversation === 'string' ? isi.conversation
        : (isi?.extendedTextMessage?.text || '');
      if (teksVo) {
        await reply(T('tools.rvo.teks', { isi: teksVo }));
        return true;
      }

      let mediaType = TIPE_MEDIA_RVO.find((t) => isi[t]);
      let mediaMsg  = mediaType ? isi[mediaType] : null;

      // Salinan di quote juga sering TIDAK lengkap: WhatsApp membuang
      // mediaKey/directPath pesan sekali-lihat, dan zapo menolaknya dengan
      // "message has no downloadable media" walau pesannya jelas ada di chat.
      // Ambil pesan ASLINYA dari cache engine lewat stanzaId.
      let sumber = 'quote';
      if (!siapUnduh(mediaMsg)) {
        const asli = ctx.sock?.message?.lookupQuote?.(ci?.remoteJid || ctx.jid, ci?.stanzaId);
        if (asli) {
          const isiAsli = bukaBungkus(asli);
          const t = TIPE_MEDIA_RVO.find((x) => isiAsli[x]);
          if (t && siapUnduh(isiAsli[t])) {
            mediaType = t; mediaMsg = isiAsli[t]; sumber = 'cache';
          }
        }
      }

      if (!mediaType || !mediaMsg) {
        await reply(T('tools.rvo.bukan_media'));
        return true;
      }

      // Placeholder view-once: WhatsApp cuma mengirim <unavailable type="view_once"/>
      // ke perangkat tertaut, dan zapo default-nya melewati resend subtype ini.
      // Coba minta ulang manual lewat PDO sebelum menyerah.
      if (!siapUnduh(mediaMsg)) {
        try {
          const hasilPdo = await ctx.sock?.message?.mintaUlangPlaceholder?.(
            { remoteJid: ci?.remoteJid || ctx.jid, id: ci?.stanzaId, participant: ci?.participant },
            12000
          );
          const infoPdo = (hasilPdo || []).find((x) => {
            const isiX = bukaBungkus(x?.message);
            return TIPE_MEDIA_RVO.some((t) => isiX?.[t]);
          });
          if (infoPdo) {
            const isiX = bukaBungkus(infoPdo.message);
            const tX = TIPE_MEDIA_RVO.find((t) => isiX?.[t]);
            if (tX && siapUnduh(isiX[tX])) {
              mediaType = tX; mediaMsg = isiX[tX]; sumber = 'pdo';
              console.log('[rvo] placeholder dipulihkan via PDO:', ci?.stanzaId, tX);
            }
          }
        } catch (e) {
          console.warn('[rvo] minta ulang placeholder gagal:', e?.message || e);
        }
      }

      // Masih belum punya jalur unduh? Minta pengirim unggah ulang (blob bisa
      // kedaluwarsa, atau media sekali lihat sudah dibersihkan server).
      if (!siapUnduh(mediaMsg)) {
        try {
          const key = {
            remoteJid: ci?.remoteJid || ctx.jid,
            id: ci?.stanzaId,
            fromMe: false,
            participant: ci?.participant,
          };
          const ulang = await ctx.sock?.message?.requestMediaReupload?.({ key, message: { [mediaType]: mediaMsg } });
          if (ulang?.result === 'success' && ulang.directPath) {
            mediaMsg = { ...mediaMsg, directPath: ulang.directPath };
            sumber = 'reupload';
          }
        } catch (e) {
          console.warn('[rvo] minta unggah ulang gagal:', e?.message || e);
        }
      }

      try {
        // Field biner WA bisa datang sebagai string base64/objek hasil serialisasi,
        // bukan Uint8Array — zapo hanya menerima Uint8Array.
        const fixed = Object.assign({}, mediaMsg);
        for (const f of ['mediaKey', 'fileSha256', 'fileEncSha256']) {
          const b = keBufferPesan(fixed[f]);
          if (b) fixed[f] = b;
        }

        const buf = await client.message.downloadBytes({ [mediaType]: fixed });
        if (!buf || !buf.length) { await reply(T('tools.rvo.gagal_unduh')); return true; }

        const mime = mediaMsg.mimetype || 'image/jpeg';
        const typeMap = {
          imageMessage:    'image',
          videoMessage:    'video',
          audioMessage:    'audio',
          documentMessage: 'document',
          stickerMessage:  'sticker',
        };
        const sendType = typeMap[mediaType] || 'image';

        await client.message.send(jid, {
          type:     sendType,
          media:    buf,
          mimetype: mime,
          caption:  mediaMsg.caption || '',
        });
        try {
          if (ci?.stanzaId) sekaliLihat.simpan?.(ci.stanzaId, { buffer: buf, mimetype: mime, tipe: mediaType });
        } catch { /* abaikan */ }
      } catch (e) {
        // Kalau gagal lagi, log bentuk node-nya — biar penyebabnya kelihatan,
        // bukan tebak-tebakan (field mana yang kosong, tipe mediaKey apa).
        // Jalan terakhir (pola dari plugin Baileys yang berhasil): relay node aslinya
        // apa adanya dengan flag viewOnce dilepas, biar perangkat penerima yang
        // mengambil medianya. Cuma berguna kalau node-nya masih utuh.
        if (siapUnduh(mediaMsg)) {
          try {
            await client.message.send(jid, { [mediaType]: { ...mediaMsg, viewOnce: false } });
            return true;
          } catch (e) {
            console.warn('[rvo] relay gagal:', e?.message || e);
          }
        }

        console.warn('[rvo] gagal unduh | sumber:', sumber, '| tipe:', mediaType,
          '| directPath:', typeof mediaMsg?.directPath,
          '| mediaKey:', mediaMsg?.mediaKey?.constructor?.name || typeof mediaMsg?.mediaKey,
          '| field:', Object.keys(mediaMsg || {}).join(','));
        // Tanpa mediaKey media tidak bisa didekripsi (WhatsApp membuang kuncinya).
        // Selama bot mengaku klien web, WhatsApp memang tidak mengirim media pesan
        // sekali-lihat ke bot — jadi jangan menyuruh user coba lagi tanpa guna.
        if (!keBufferPesan(mediaMsg?.mediaKey)) {
          await reply(T('tools.rvo.tidak_bisa_dibuka'));
            // penjelasan panjangnya ada di kamus (tools.rvo.tidak_bisa_dibuka)
            // supaya pesan ikut bahasa user.
        } else {
          await reply(T('tools.rvo.gagal_muat', { err: rapikanError(e) }));
        }
      }
      return true;
    }

    case 'chatgpt':
    case 'gpt': {
      const prompt = args.join(' ').trim();
      if (!prompt) {
        await reply(T('tools.chatgpt.pakai', { p }));
        return true;
      }
      try {
        const axios = require('axios');
        await react(mess.reactLoading);

        const sessionKey = `${botData.id}:${sender}`;
        const sesiGpt = gptSessions.get(sessionKey);

        const params = { prompt };
        if (sesiGpt) params.sessionId = sesiGpt; // API pakai sessionId (bukan conversationId)

        const { data } = await axios.get(`${process.env.BASE_API}api/ai/chatgpt`, {
          params,
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 30000,
        });
        const response = (data?.result ?? data?.results)?.response;
        const newConvId = (data?.result ?? data?.results)?.sessionId
                       || (data?.result ?? data?.results)?.conversationId;
        if (!response) throw new Error(T('tools.err.api_kosong'));

        // Simpan conversationId untuk sesi berikutnya
        if (newConvId) gptSessions.set(sessionKey, newConvId);

        // Bersihkan tag internal ChatGPT yang bocor ke response
        const clean = response
          .replace(/entity\["[^"]*","[^"]*","[^"]*"\]/g, '')
          .replace(/\[\s*\]/g, '')
          .trim();
        await react(mess.reactSuccess);
        await reply(T('tools.chatgpt.judul', { isi: clean }));
      } catch (e) {
        await react(mess.reactError);
        await reply(T('tools.gagal', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── aio — All-in-One Downloader ───────────────────────────────────────────
    case 'aio': {
      const url = args[0];
      if (!url) {
        await reply(T('tools.aio.pakai', { p }));
        return true;
      }
      try {
        const axios = require('axios');
        await react(mess.reactLoading);

        const { data } = await axios.get(`${process.env.BASE_API}api/download/aio`, {
          params: { url },
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 30000,
        });

        if (!data?.success || !(data?.result ?? data?.results)) throw new Error(T('tools.err.gagal_ambil_data'));

        const r        = data.result ?? data.results;
        const title    = r.title    || T('tools.umum.tidak_diketahui');
        const platform = r.platform || 'Unknown';
        const duration = r.duration_string || '';

        // Cari audio yang bisa di-download (bukan thumbnail/jpg, bukan HLS .m3u8)
        const audios = (r.audio || r.videos || []).filter(a =>
          a.url && !a.url.includes('.jpg') && !a.url.includes('.m3u8') && a.has_audio
        );
        const audioUrl = audios[0]?.url;

        // Cari video yang bisa di-download (bukan HLS .m3u8, bukan thumbnail)
        const videos = (r.videos || []).filter(v =>
          v.url && !v.url.includes('.m3u8') && !v.url.includes('.jpg')
        );
        const videoUrl = videos[0]?.url;

        // Info header
        const info = T('tools.aio.info', { judul: title, platform, durasi: duration ? T('tools.aio.durasi', { isi: duration }) : '' });

        // Headers umum untuk bypass CDN restriction
        const refererMap = {
          'tiktok':    'https://www.tiktok.com/',
          'youtube':   'https://www.youtube.com/',
          'instagram': 'https://www.instagram.com/',
          'bilibili':  'https://www.bilibili.com/',
          'twitter':   'https://twitter.com/',
          'facebook':  'https://www.facebook.com/',
        };
        const referer = refererMap[(platform || '').toLowerCase()] || 'https://www.google.com/';
        const dlHeaders = {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          'Referer':    referer,
        };

        if (videoUrl) {
          // Download video langsung (sebelum URL expired)
          const videoRes = await axios.get(videoUrl, {
            responseType: 'arraybuffer',
            timeout:      90000,
            headers:      dlHeaders,
            maxContentLength: 50 * 1024 * 1024, // max 50MB
          });
          const videoBuf = Buffer.from(videoRes.data);

          await react(mess.reactSuccess);
          await client.message.send(jid, {
            type:     'video',
            media:    videoBuf,
            mimetype: 'video/mp4',
            caption:  info,
          });
          videoBuf[0] = null;
        } else if (audioUrl) {
          // Tidak ada video, kirim audio saja
          const audioRes = await axios.get(audioUrl, {
            responseType: 'arraybuffer',
            timeout:      60000,
            headers:      dlHeaders,
          });
          const audioBuf = Buffer.from(audioRes.data);

          await react(mess.reactSuccess);
          await client.message.send(jid, {
            type:     'audio',
            media:    audioBuf,
            mimetype: 'audio/mp4',
          });
          audioBuf[0] = null; // hint GC untuk segera bebaskan memory
          await reply(T('tools.aio.audio_saja', { info }));
        } else {
          throw new Error(T('tools.err.tidak_ada_format'));
        }
      } catch (e) {
        await react(mess.reactError);
        await reply(T('tools.gagal_download', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── bratv2 — Brat sticker ─────────────────────────────────────────────────
    case 'bratv2': {
      const text = args.join(' ').trim();
      if (!text) {
        await reply(T('tools.bratv2.pakai', { p }));
        return true;
      }
      try {
        const axios  = require('axios');
        const os     = require('os');
        const path   = require('path');
        const fs     = require('fs');
        const { spawn } = require('child_process');
        await react(mess.reactLoading);

        const res = await axios.get(`${process.env.BASE_API}api/maker/bratv2`, {
          params:       { text },
          headers:      { 'X-API-Key': process.env.KEY_API },
          responseType: 'arraybuffer',
          timeout:      30000,
        });

        const mp4Buf = Buffer.from(res.data);
        const tmpDir = os.tmpdir();
        const tmpIn  = path.join(tmpDir, `bratv2_in_${Date.now()}.mp4`);
        const tmpOut = path.join(tmpDir, `bratv2_out_${Date.now()}.webp`);
        fs.writeFileSync(tmpIn, mp4Buf);

        await new Promise((resolve, reject) => {
          const ff = spawn('ffmpeg', [
            '-y',
            // Sumbernya MP4 4 detik → di-loop biar genap 10 detik. `-t` di depan
            // `-i` WAJIB: tanpa itu palettegen nunggu EOF yang nggak pernah
            // datang (input di-loop terus) dan perintahnya nggantung.
            '-stream_loop', '-1', '-t', '10',
            '-i', tmpIn,
            '-vcodec', 'libwebp',
            '-vf', "scale='min(512,iw)':'min(512,ih)':force_original_aspect_ratio=decrease,fps=15,pad=512:512:-1:-1:color=white@0.0,split[a][b];[a]palettegen=reserve_transparent=on:transparency_color=ffffff[p];[b][p]paletteuse",
            '-loop', '0', '-ss', '00:00:00', '-t', '00:00:10',
            '-preset', 'default', '-an', tmpOut
          ]);
          ff.on('error', reject);
          ff.on('close', code => code !== 0 ? reject(new Error(`ffmpeg exit code ${code}`)) : resolve());
        });

        const webpBuffer = fs.readFileSync(tmpOut);
        try { fs.unlinkSync(tmpIn); } catch {}
        try { fs.unlinkSync(tmpOut); } catch {}

        const finalBuf = await addStickerExif(webpBuffer, mess.packname, mess.author);
        await react(mess.reactSuccess);
        await client.message.send(jid, { type: 'sticker', media: finalBuf, mimetype: 'image/webp' }, { quoted: ctx.msg });
      } catch (e) {
        await react(mess.reactError);
        await reply(T('tools.gagal_umum', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── cekroblox / stalkroblox — Roblox User Info ───────────────────────────
    case 'cekroblox':
    case 'stalkroblox':
    case 'roblox':
    case 'cekroblox': {
      const username = String(args[0] || '').trim();
      if (!username) {
        await reply(T('tools.cekroblox.pakai', { p }));
        return true;
      }
      try {
        const axios = require('axios');
        await react(mess.reactLoading);

        // poster=true membuat API mengembalikan poster_url berisi profil,
        // groups, games, dan inventory dalam satu gambar.
        const { data } = await axios.get(`${process.env.BASE_API}api/stalker/roblox`, {
          params: { username, poster: 'true' },
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 60000,
          validateStatus: () => true,
        });

        const r = data?.result ?? data?.results;
        if (!data?.success || !r) throw new Error(data?.message || 'User tidak ditemukan');

        const { teksApi } = require('../../engine/htmlText');
        const num = (v) => Number(v || 0).toLocaleString('id-ID');
        const created = r.created ? new Date(r.created).toLocaleDateString('id-ID', { day: '2-digit', month: 'long', year: 'numeric' }) : '-';
        const yaTidak = (v) => v ? T('tools.umum.ya') : T('tools.umum.tidak');
        const usernameTampil = teksApi(r.username || username);
        const displayTampil = teksApi(r.display_name || r.username || username);
        const groupsRb = Array.isArray(r.groups) ? r.groups : [];
        const gamesRb = Array.isArray(r.games) ? r.games : [];
        const badgesRb = Array.isArray(r.badges) ? r.badges : [];
        const historyRb = Array.isArray(r.username_history) ? r.username_history : [];
        const inventoryRb = Array.isArray(r.inventory) ? r.inventory : [];
        const inventoryCountRb = Number(r.inventory_count) || inventoryRb.length;

        // Teks sengaja singkat karena detail visual sudah ada di poster API.
        const caption = [
          T('tools.roblox.judul'),
          ``,
          T('tools.roblox.username', { isi: usernameTampil }),
          T('tools.roblox.display', { isi: displayTampil }),
          T('tools.roblox.id', { isi: r.id || '-' }),
          T('tools.roblox.bergabung', { isi: created }),
          T('tools.roblox.verified', { isi: yaTidak(r.has_verified_badge) }),
          T('tools.roblox.banned', { isi: yaTidak(r.is_banned) }),
          ``,
          `👥 Friends     : ${num(r.friends_count)}`,
          `❤️ Followers   : ${num(r.followers_count)}`,
          `➡️ Following   : ${num(r.following_count)}`,
          ``,
          `🟢 Presence    : ${teksApi(r.presence || r.presence_status || '-')}`,
          r.last_location ? `📍 Last Seen   : ${teksApi(r.last_location)}` : '',
          `👥 Groups      : ${groupsRb.length}`,
          `🎮 Games       : ${gamesRb.length}`,
          `🎖️ Badges      : ${badgesRb.length}`,
          `📜 History     : ${historyRb.length}`,
          `🎒 Inventory   : ${num(inventoryCountRb)}${r.inventory_status ? ` · ${teksApi(r.inventory_status)}` : ''}`,
          `🔗 Profile     : ${r.profile_url || '-'}`,
        ].filter((baris) => baris !== '').join('\n');

        // Poster API adalah sumber visual utama. Jika URL berupa halaman
        // tmpfiles, pungut URL gambar langsung dari HTML-nya.
        const unduhGambarRb = async (urlRb) => {
          let resRb = await axios.get(String(urlRb).replace(/&amp;/g, '&'), {
            responseType: 'arraybuffer', timeout: 30000,
            headers: { 'User-Agent': 'Mozilla/5.0' }, validateStatus: () => true,
          });
          let ctRb = String(resRb.headers['content-type'] || '');
          let bufRb = Buffer.from(resRb.data || []);
          if (!/^image\//i.test(ctRb) && /tmpfiles\.org/.test(String(urlRb))) {
            const htmlRb = bufRb.toString('utf8');
            const cocokRb = htmlRb.match(/https:\/\/tmpfiles\.org\/dl\/[^"' <>]+\.(?:png|jpg|jpeg|webp)/i);
            if (cocokRb) {
              resRb = await axios.get(cocokRb[0], {
                responseType: 'arraybuffer', timeout: 30000,
                headers: { 'User-Agent': 'Mozilla/5.0', Referer: String(urlRb) },
              });
              ctRb = String(resRb.headers['content-type'] || '');
              bufRb = Buffer.from(resRb.data || []);
            }
          }
          return /^image\//i.test(ctRb) && bufRb.length > 500 ? { buf: bufRb, ct: ctRb } : null;
        };

        let terkirimRb = false;
        if (r.poster_url) {
          try {
            const posterRb = await unduhGambarRb(r.poster_url);
            if (posterRb) {
              const { buf: mediaRb, ct: ctRb } = await jpegkan(posterRb.buf, posterRb.ct);
              const thumbRb = await genThumbnail(mediaRb, ctRb, 96);
              await client.message.send(jid, {
                type: 'image', media: mediaRb, mimetype: ctRb, caption,
                ...(thumbRb ? { jpegThumbnail: thumbRb } : {}),
              });
              terkirimRb = true;
              console.log(`[stalkroblox] poster API terkirim: ${mediaRb.length} byte`);
            }
          } catch (ePosterRb) {
            console.warn('[stalkroblox] poster API dilewati:', ePosterRb.message);
          }
        }

        // Cadangan bila poster tidak tersedia/gagal: avatar headshot.
        if (!terkirimRb) {
          const avatarUtamaRb = r.avatar_headshot || r.avatar_full;
          if (avatarUtamaRb) {
            try {
              const avatarRb = await unduhGambarRb(avatarUtamaRb);
              if (avatarRb) {
                const { buf: mediaRb, ct: ctRb } = await jpegkan(avatarRb.buf, avatarRb.ct);
                const thumbRb = await genThumbnail(mediaRb, ctRb);
                await client.message.send(jid, {
                  type: 'image', media: mediaRb, mimetype: ctRb, caption,
                  ...(thumbRb ? { jpegThumbnail: thumbRb } : {}),
                });
                terkirimRb = true;
              }
            } catch (eAvatarRb) {
              console.warn('[stalkroblox] avatar dilewati:', eAvatarRb.message);
            }
          }
        }

        if (!terkirimRb) await reply(caption);

        // Avatar penuh hanya dikirim bila poster API tidak dipakai, supaya tidak dobel gambar.
        if (!terkirimRb && r.avatar_full && r.avatar_full !== r.avatar_headshot) {
          try {
            const fullRb = await unduhGambarRb(r.avatar_full);
            if (fullRb) {
              const { buf: mediaRb, ct: ctRb } = await jpegkan(fullRb.buf, fullRb.ct);
              const thumbRb = await genThumbnail(mediaRb, ctRb);
              await client.message.send(jid, {
                type: 'image', media: mediaRb, mimetype: ctRb,
                caption: `Avatar penuh @${usernameTampil}`,
                ...(thumbRb ? { jpegThumbnail: thumbRb } : {}),
              });
            }
          } catch (eFullRb) {
            console.warn('[stalkroblox] avatar penuh dilewati:', eFullRb.message);
          }
        }

        await react(mess.reactSuccess);
      } catch (e) {
        await react(mess.reactError);
        await reply(T('tools.gagal_umum', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── douyin / douyindl — Douyin Downloader ─────────────────────────────────
    case 'douyin':
    case 'douyindl': {
      const dyUrl = args[0];
      if (!dyUrl) {
        await reply(T('tools.douyin.pakai', { p }));
        return true;
      }
      try {
        const axios = require('axios');
        await react(mess.reactLoading);

        const { data } = await axios.get(`${process.env.BASE_API}api/download/douyin`, {
          params:  { url: dyUrl },
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 30000,
        });

        if (!data?.success || !(data?.result ?? data?.results)) throw new Error(T('tools.err.gagal_ambil_data'));

        const r       = data.result ?? data.results;
        const title   = r.title || T('tools.umum.tidak_diketahui');
        const caption = T('tools.douyin.caption', { judul: title });

        const videos   = (r.videos || []).filter(v => v.url && !v.url.includes('.m3u8'));
        const videoUrl = videos[0]?.url;
        if (!videoUrl) throw new Error(T('tools.err.tidak_ada_video'));

        const videoRes = await axios.get(videoUrl, {
          responseType:     'arraybuffer',
          timeout:          90000,
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            'Referer':    'https://www.douyin.com/',
          },
          maxContentLength: 50 * 1024 * 1024,
        });
        const videoBuf = Buffer.from(videoRes.data);

        await react(mess.reactSuccess);
        await client.message.send(jid, {
          type:     'video',
          media:    videoBuf,
          mimetype: 'video/mp4',
          caption,
        });
        videoBuf[0] = null;
      } catch (e) {
        await react(mess.reactError);
        await reply(T('tools.gagal_download', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── capcut / capcutdl — CapCut Downloader ────────────────────────────────
    case 'capcut':
    case 'capcutdl': {
      const ccUrl = args[0];
      if (!ccUrl) {
        await reply(T('tools.capcut.pakai', { p }));
        return true;
      }
      try {
        const axios = require('axios');
        await react(mess.reactLoading);

        const { data } = await axios.get(`${process.env.BASE_API}api/download/capcut`, {
          params:  { url: ccUrl },
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 30000,
        });

        if (!data?.success || !(data?.result ?? data?.results)) throw new Error(T('tools.err.gagal_ambil_data'));

        const r       = data.result ?? data.results;
        const title   = r.title || r.short_title || T('tools.umum.tidak_diketahui');
        const author  = r.author?.name || r.owner || 'Unknown';
        const caption = T('tools.capcut.caption', { judul: title, author });

        const videoUrl = r.video;
        if (!videoUrl) throw new Error('Tidak ada video yang bisa didownload');

        const videoRes = await axios.get(videoUrl, {
          responseType:     'arraybuffer',
          timeout:          90000,
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            'Referer':    'https://www.capcut.com/',
          },
          maxContentLength: 50 * 1024 * 1024,
        });
        const videoBuf = Buffer.from(videoRes.data);

        await react(mess.reactSuccess);
        await client.message.send(jid, {
          type:     'video',
          media:    videoBuf,
          mimetype: 'video/mp4',
          caption,
        });
        videoBuf[0] = null;
      } catch (e) {
        await react(mess.reactError);
        await reply(T('tools.gagal_download', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── bilibili / bilibildl — Bilibili Downloader ───────────────────────────
    case 'bilibili':
    case 'bilibildl': {
      const biliUrl = args[0];
      if (!biliUrl) {
        await reply(T('tools.bilibili.pakai', { p }));
        return true;
      }
      try {
        const axios = require('axios');
        await react(mess.reactLoading);

        const { data } = await axios.get(`${process.env.BASE_API}api/download/bilibili`, {
          params:  { url: biliUrl },
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 30000,
        });

        if (!data?.success || !(data?.result ?? data?.results)) throw new Error(T('tools.err.gagal_ambil_data'));

        const r        = data.result ?? data.results;
        const title    = r.title    || T('tools.umum.tidak_diketahui');
        const platform = r.platform || 'Bilibili';

        const videos = (r.videos || []).filter(v =>
          v.url && !v.url.includes('.m3u8') && !v.url.includes('.jpg')
        );
        const videoUrl = videos[0]?.url;
        if (!videoUrl) throw new Error(T('tools.err.tidak_ada_video'));

        const videoRes = await axios.get(videoUrl, {
          responseType:     'arraybuffer',
          timeout:          90000,
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            'Referer':    'https://www.bilibili.com/',
          },
          maxContentLength: 50 * 1024 * 1024,
        });
        const videoBuf = Buffer.from(videoRes.data);

        await react(mess.reactSuccess);
        await client.message.send(jid, {
          type:     'video',
          media:    videoBuf,
          mimetype: 'video/mp4',
          caption:  T('tools.bilibili.caption', { judul: title, platform }),
        });
        videoBuf[0] = null;
      } catch (e) {
        await react(mess.reactError);
        await reply(T('tools.gagal_download', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── deepai — Standard AI dengan sesi ─────────────────────────────────────
    case 'deepai': {
      const message = args.join(' ').trim();
      if (!message) {
        await reply(T('tools.deepai.pakai', { p }));
        return true;
      }
      try {
        const axios = require('axios');
        await react(mess.reactLoading);

        const sessionKey  = `${botData.id}:${sender}`;
        const sessionUuid = deepaiSessions.get(sessionKey);

        const params = { message, searchMode: true };
        if (sessionUuid) params.sessionUuid = sessionUuid;

        const { data } = await axios.get(`${process.env.BASE_API}api/ai/standard`, {
          params,
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 30000,
        });
        const _aiStd    = data?.result ?? data?.results ?? {};
        const text      = _aiStd.message ?? _aiStd.response;
        const newUuid   = _aiStd.sessionUuid ?? _aiStd.sessionId;
        if (!text) throw new Error(T('tools.err.api_kosong'));

        // Simpan sessionUuid untuk sesi berikutnya
        if (newUuid) deepaiSessions.set(sessionKey, newUuid);

        await react(mess.reactSuccess);
        await reply(T('tools.deepai.judul', { isi: text }));
      } catch (e) {
        await react(mess.reactError);
        await reply(T('tools.gagal', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── resetdeepai — Reset sesi DeepAI ──────────────────────────────────────
    case 'resetdeepai': {
      const sessionKey = `${botData.id}:${sender}`;
      if (deepaiSessions.has(sessionKey)) {
        deepaiSessions.delete(sessionKey);
        await reply(T('tools.resetdeepai.sukses'));
      } else {
        await reply(T('tools.resetdeepai.kosong'));
      }
      return true;
    }

    // ── ai — NoTrack AI / AI Vision ───────────────────────────────────────────
    case 'ai': {
      const rawMsg     = msg?.message || {};
      const msgType    = Object.keys(rawMsg)[0] || '';
      const quoted     = rawMsg?.extendedTextMessage?.contextInfo?.quotedMessage;
      const quotedType = quoted ? Object.keys(quoted)[0] : null;
      const isDirectImg = msgType === 'imageMessage';
      const isQuotedImg = quotedType && quotedType === 'imageMessage';

      // Jika ada gambar (direct atau reply), otomatis gunakan mode AI Vision
      if (isDirectImg || isQuotedImg) {
        try {
          const axios    = require('axios');
          const FormData = require('form-data');
          const userPrompt = args.join(' ').trim() || T('tools.ai.prompt_default');
          const prompt = T('tools.ai.prompt_suffix', { isi: userPrompt });
          await react(mess.reactLoading);

          let buffer, mime, filename;
          if (isDirectImg) {
            const content = rawMsg[msgType];
            const fixed = Object.assign({}, content);
            for (const f of ['mediaKey','fileSha256','fileEncSha256']) {
              if (typeof fixed[f] === 'string') fixed[f] = Buffer.from(fixed[f], 'base64');
            }
            buffer = Buffer.from(await client.message.downloadBytes({ [msgType]: fixed }));
            mime = content.mimetype || 'image/jpeg';
            filename = `img_${Date.now()}.${mimeToExt(mime)}`;
          } else {
            const content = quoted[quotedType];
            const fixed = Object.assign({}, content);
            for (const f of ['mediaKey','fileSha256','fileEncSha256']) {
              if (typeof fixed[f] === 'string') fixed[f] = Buffer.from(fixed[f], 'base64');
            }
            buffer = Buffer.from(await client.message.downloadBytes({ [quotedType]: fixed }));
            mime = content.mimetype || 'image/jpeg';
            filename = `img_${Date.now()}.${mimeToExt(mime)}`;
          }

          const form = new FormData();
          form.append('file', buffer, { filename, contentType: mime });
          const uploadRes = await axios.post(`${process.env.BASE_API}api/upload/tmpfiles`, form, {
            headers: { ...form.getHeaders(), 'X-API-Key': process.env.KEY_API },
            timeout: 20000,
          });
          const imageUrl = await urlGambar(uploadRes);
          if (!imageUrl) throw new Error(T('tools.err.upload_gambar'));

          const aiRes = await axios.get(`${process.env.BASE_API}api/ai/ai-image-read`, {
            params: { url: imageUrl, prompt },
            headers: { 'X-API-Key': process.env.KEY_API },
            timeout: 30000,
          });
          const answer = (aiRes.data?.result ?? aiRes.data?.results)?.answer;
          if (!answer) throw new Error(T('tools.err.ai_vision_kosong'));

          await react(mess.reactSuccess);
          await reply(T('tools.ai.vision_judul', { isi: answer }));
          return true;
        } catch (err) {
          await react(mess.reactError);
          await reply(T('tools.ai.gagal_baca', { err: rapikanError(err) }));
          return true;
        }
      }

      const message = args.join(' ').trim();
      if (!message) {
        await reply(T('tools.ai.pakai', { p }));
        return true;
      }
      try {
        const axios = require('axios');
        await react(mess.reactLoading);
        // Server AI kadang lambat (normal 4-12 detik). Timeout 30 detik tanpa
        // retry bikin satu momen lambat langsung jadi "koneksi ke servernya timeout".
        let data = null;
        let errAkhir = null;
        for (let coba = 1; coba <= 2; coba++) {
          try {
            const res = await axios.get(`${process.env.BASE_API}api/ai/chatgpt`, {
              params: { prompt: message },
              headers: { 'X-API-Key': process.env.KEY_API },
              timeout: 45000,
            });
            data = res.data;
            break;
          } catch (err) {
            errAkhir = err;
            const status = err?.response?.status;
            const bisaUlang = !status || status >= 500 || status === 429;
            if (coba === 2 || !bisaUlang) throw err;
            await new Promise((r) => setTimeout(r, 1200));
          }
        }
        if (!data) throw errAkhir || new Error(T('tools.err.api_kosong'));
        if (data?.success === false) {
          throw new Error(data?.message || data?.error?.message || T('tools.err.api_kosong'));
        }
        const hasil = data?.result;
        const text = typeof hasil?.response === 'string'
          ? hasil.response
          : Array.isArray(hasil?.responses)
            ? hasil.responses.map((r) => r.response).filter(Boolean).join('\n')
            : '';
        if (!text) throw new Error(T('tools.err.api_kosong'));
        await react(mess.reactSuccess);
        await reply(T('tools.ai.judul', { isi: text }));
      } catch (e) {
        await react(mess.reactError);
        await reply(T('tools.gagal', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── toghibli — Ghibli Style Generator ────────────────────────────────────
    case 'toghibli':
    case 'ghibli': {
      try {
        const axios    = require('axios');
        const FormData = require('form-data');

        const rawMsg     = msg.message || {};
        const msgType    = Object.keys(rawMsg)[0] || '';
        const quoted     = rawMsg?.extendedTextMessage?.contextInfo?.quotedMessage;
        const quotedType = quoted ? Object.keys(quoted)[0] : null;

        const imgTypes    = ['imageMessage'];
        const isDirectImg = imgTypes.includes(msgType);
        const isQuotedImg = quotedType && imgTypes.includes(quotedType);

        if (!isDirectImg && !isQuotedImg) {
          await reply(T('tools.toghibli.instruksi', { p }));
          return true;
        }

        await react(mess.reactLoading);

        // Download gambar dari WA
        let buffer, mime, filename;
        if (isDirectImg) {
          const content = rawMsg[msgType];
          const fixed   = Object.assign({}, content);
          for (const f of ['mediaKey','fileSha256','fileEncSha256']) {
            if (typeof fixed[f] === 'string') fixed[f] = Buffer.from(fixed[f], 'base64');
          }
          buffer   = Buffer.from(await client.message.downloadBytes({ [msgType]: fixed }));
          mime     = content.mimetype || 'image/jpeg';
          filename = `img_${Date.now()}.${mimeToExt(mime)}`;
        } else {
          const content = quoted[quotedType];
          const fixed   = Object.assign({}, content);
          for (const f of ['mediaKey','fileSha256','fileEncSha256']) {
            if (typeof fixed[f] === 'string') fixed[f] = Buffer.from(fixed[f], 'base64');
          }
          buffer   = Buffer.from(await client.message.downloadBytes({ [quotedType]: fixed }));
          mime     = content.mimetype || 'image/jpeg';
          filename = `img_${Date.now()}.${mimeToExt(mime)}`;
        }

        // Upload gambar ke YaPari untuk dapat URL publik
        const form = new FormData();
        form.append('file', buffer, { filename, contentType: mime });
        const uploadRes = await axios.post(`${process.env.BASE_API}api/upload/tmpfiles`, form, {
          headers: { ...form.getHeaders(), 'X-API-Key': process.env.KEY_API },
          timeout: 20000,
        });
        const imageUrl = await urlGambar(uploadRes);
        if (!imageUrl) throw new Error(T('tools.err.upload_gambar'));

        // Kirim ke Ghibli Style API (bisa lama ~30-40 detik)
        const aiRes = await axios.get(`${process.env.BASE_API}api/ai/ghibli-style`, {
          params: { url: imageUrl },
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 60000,
        });
        const resultUrl = (aiRes.data?.result ?? aiRes.data?.results)?.uploaded_url || (aiRes.data?.result ?? aiRes.data?.results)?.result_url;
        if (!resultUrl) throw new Error(T('tools.err.api_kosong'));

        // Download hasil gambar Ghibli
        const resultRes = await axios.get(resultUrl, { responseType: 'arraybuffer', timeout: 20000 });
        const resultBuf = Buffer.from(resultRes.data);

        await react(mess.reactSuccess);
        await client.message.send(jid, {
          type:    'image',
          media:   resultBuf,
          mimetype: 'image/jpeg',
          caption: '🎨 *Ghibli Style*\n\n_Powered by BotGenk_',
        });
      } catch (e) {
        await react(mess.reactError);
        console.error(`[bilibili debug] status: ${e.response?.status} url: ${e.config?.url?.slice(0,80)} msg: ${e.message}`);
        await reply(T('tools.gagal_download', { err: rapikanError(e) }));
      }
      return true;
    }

    case 'gemini': {
      const prompt = args.join(' ').trim();
      if (!prompt) {
        await reply(T('tools.gemini.pakai', { p }));
        return true;
      }
      try {
        const axios = require('axios');
        await react(mess.reactLoading);

        const sessionKey = `${botData.id}:${sender}`;
        const previousId = geminiSessions.get(sessionKey);

        const params = { prompt };
        if (previousId) params.previousId = previousId;

        const { data } = await axios.get(`${process.env.BASE_API}api/ai/gemini`, {
          params,
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 30000,
        });
        const _aiGem    = data?.result ?? data?.results ?? {};
        const text = _aiGem.text ?? _aiGem.response;
        const newId = _aiGem.id ?? _aiGem.sessionId;
        if (!text) throw new Error(T('tools.err.api_kosong'));

        // Simpan id untuk sesi berikutnya
        if (newId) geminiSessions.set(sessionKey, newId);

        await react(mess.reactSuccess);
        await reply(T('tools.gemini.judul', { isi: text }));
      } catch (e) {
        await react(mess.reactError);
        await reply(T('tools.gagal', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── resetgemini — Reset sesi Gemini ───────────────────────────────────────
    case 'resetgemini': {
      const sessionKey = `${botData.id}:${sender}`;
      if (geminiSessions.has(sessionKey)) {
        geminiSessions.delete(sessionKey);
        await reply(T('tools.resetgemini.sukses'));
      } else {
        await reply(T('tools.resetdeepai.kosong'));
      }
      return true;
    }

    // ── resetgpt — Reset sesi ChatGPT ────────────────────────────────────────
    case 'resetgpt': {
      const sessionKey = `${botData.id}:${sender}`;
      if (gptSessions.has(sessionKey)) {
        gptSessions.delete(sessionKey);
        await reply(T('tools.resetgpt.sukses'));
      } else {
        await reply(T('tools.resetdeepai.kosong'));
      }
      return true;
    }

    // ── tanyaimg — AI Image Reader ───────────────────────────────────────────
    case 'tanyaimg': {
      try {
        const axios    = require('axios');
        const FormData = require('form-data');

        const rawMsg     = msg.message || {};
        const msgType    = Object.keys(rawMsg)[0] || '';
        const quoted     = rawMsg?.extendedTextMessage?.contextInfo?.quotedMessage;
        const quotedType = quoted ? Object.keys(quoted)[0] : null;

        const imgTypes = ['imageMessage'];
        const isDirectImg = imgTypes.includes(msgType);
        const isQuotedImg = quotedType && imgTypes.includes(quotedType);

        if (!isDirectImg && !isQuotedImg) {
          await reply(T('tools.tanyaimg.pakai', { p }));
          return true;
        }

        // Ambil prompt dari args, default ke pertanyaan umum
        // Tambah instruksi supaya AI langsung jawab tanpa balik tanya
        const userPrompt = args.join(' ').trim() || T('tools.tanyaimg.prompt_default');
        const prompt = T('tools.tanyaimg.prompt_suffix', { isi: userPrompt });

        await react(mess.reactLoading);

        // Download gambar dari WA
        let buffer, mime, filename;
        if (isDirectImg) {
          const content = rawMsg[msgType];
          const fixed   = Object.assign({}, content);
          for (const f of ['mediaKey','fileSha256','fileEncSha256']) {
            if (typeof fixed[f] === 'string') fixed[f] = Buffer.from(fixed[f], 'base64');
          }
          buffer   = Buffer.from(await client.message.downloadBytes({ [msgType]: fixed }));
          mime     = content.mimetype || 'image/jpeg';
          filename = `img_${Date.now()}.${mimeToExt(mime)}`;
        } else {
          const content = quoted[quotedType];
          const fixed   = Object.assign({}, content);
          for (const f of ['mediaKey','fileSha256','fileEncSha256']) {
            if (typeof fixed[f] === 'string') fixed[f] = Buffer.from(fixed[f], 'base64');
          }
          buffer   = Buffer.from(await client.message.downloadBytes({ [quotedType]: fixed }));
          mime     = content.mimetype || 'image/jpeg';
          filename = `img_${Date.now()}.${mimeToExt(mime)}`;
        }

        // Upload gambar ke YaPari untuk dapat URL publik
        const form = new FormData();
        form.append('file', buffer, { filename, contentType: mime });
        const uploadRes = await axios.post(`${process.env.BASE_API}api/upload/tmpfiles`, form, {
          headers: { ...form.getHeaders(), 'X-API-Key': process.env.KEY_API },
          timeout: 20000,
        });
        const imageUrl = await urlGambar(uploadRes);
        if (!imageUrl) throw new Error(T('tools.err.upload_gambar_url'));

        // Kirim ke AI Image Reader
        const aiRes = await axios.get(`${process.env.BASE_API}api/ai/ai-image-read`, {
          params: { url: imageUrl, prompt },
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 30000,
        });

        const answer = (aiRes.data?.result ?? aiRes.data?.results)?.answer;
        if (!answer) throw new Error(T('tools.err.ai_jawaban_kosong'));

        await react(mess.reactSuccess);
        await reply(T('tools.tanyaimg.judul', { isi: answer }));
      } catch (e) {
        await react(mess.reactError);
        await reply(T('tools.ai.gagal_baca', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── mediafire — MediaFire Downloader ────────────────────────────────────────
    case 'mediafire':
    case 'mfdl': {
      const url = args[0];
      if (!url) {
        await reply(T('tools.mediafire.link', { p }));
        return true;
      }
      try {
        const axios = require('axios');
        await react(mess.reactLoading);
        const { data } = await axios.get(`${process.env.BASE_API}api/download/mediafire`, {
          params: { url },
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 30000,
        });
        const _mf      = data?.result ?? data?.results ?? {};
        const dl = _mf.downloadUrl || _mf.url;
        if (!dl) throw new Error(T('tools.err.link_download_kosong'));
        const res = await axios.get(dl, { responseType: 'arraybuffer', timeout: 60000 });
        const buf = Buffer.from(res.data);
        const ct  = res.headers['content-type'] || 'application/octet-stream';
        const ext = mimeToExt(ct);
        await react(mess.reactSuccess);
        if (ct.startsWith('video/')) {
          const thumb = await genThumbnail(buf, ct);
          await client.message.send(jid, { type: 'video', media: buf, mimetype: ct, caption: T('tools.mediafire.caption', { isi: dl }), ...(thumb ? { jpegThumbnail: thumb } : {}) });
        } else if (ct.startsWith('audio/')) {
          await client.message.send(jid, { type: 'audio', media: buf, mimetype: ct });
        } else if (ct.startsWith('image/')) {
          const thumb = await genThumbnail(buf, ct);
          await client.message.send(jid, { type: 'image', media: buf, mimetype: ct, caption: T('tools.mediafire.judul'), ...(thumb ? { jpegThumbnail: thumb } : {}) });
        } else {
          await reply(T('tools.mediafire.link_dl', { isi: dl }));
        }
      } catch (e) {
        await react(mess.reactError);
        await reply(T('tools.mediafire.gagal', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── likee — Likee Downloader ─────────────────────────────────────────────
    case 'likee':
    case 'likeedl': {
      const url = args[0];
      if (!url) {
        await reply(T('tools.likee.link', { p }));
        return true;
      }
      try {
        const axios = require('axios');
        await react(mess.reactLoading);
        const { data } = await axios.get(`${process.env.BASE_API}api/download/likee`, {
          params: { url },
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 30000,
        });
        const videos = (data?.result ?? data?.results)?.videos;
        if (!videos || !videos.length) throw new Error(T('tools.err.video_api_kosong'));
        await react(mess.reactSuccess);
        for (const v of videos) {
          const dlUrl = v.url || v.download_url || v;
          if (!dlUrl) continue;
          const res = await axios.get(dlUrl, { responseType: 'arraybuffer', timeout: 60000 });
          const thumb = await genThumbnail(Buffer.from(res.data), 'video/mp4');
          await client.message.send(jid, { type: 'video', media: Buffer.from(res.data), mimetype: 'video/mp4', caption: T('tools.likee.caption'), ...(thumb ? { jpegThumbnail: thumb } : {}) });
        }
      } catch (e) {
        await react(mess.reactError);
        await reply(T('tools.likee.gagal', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── moddroid — ModDroid Downloader ──────────────────────────────────────
    case 'moddroid':
    case 'moddroiddl': {
      const query = args.join(' ');
      if (!query) {
        await reply(T('tools.moddroid.link', { p }));
        return true;
      }
      try {
        const axios = require('axios');
        await react(mess.reactLoading);
        const { data } = await axios.get(`${process.env.BASE_API}api/download/moddroid`, {
          params: { query },
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 30000,
        });
        const results = (data?.result ?? data?.results)?.results;
        if (!results || !results.length) throw new Error(T('tools.err.api_kosong'));
        await react(mess.reactSuccess);
        let txt = T('tools.moddroid.judul');
        for (const r of results.slice(0, 5)) {
          txt += `*${r.nama || r.title || r.name || 'Unknown'}*\n`;
          if (r.version) txt += T('tools.moddroid.versi', { isi: r.version });
          if (r.download_url || r.url) txt += T('tools.moddroid.link_dl', { isi: r.download_url || r.url });
          txt += '\n';
        }
        await reply(txt.trim());
      } catch (e) {
        await react(mess.reactError);
        await reply(T('tools.moddroid.gagal', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── facebook — Facebook Downloader ──────────────────────────────────────
    case 'facebook':
    case 'fbdl':
    case 'fb': {
      const url = args[0];
      if (!url) {
        await reply(T('tools.facebook.link', { p }));
        return true;
      }
      try {
        const axios = require('axios');
        await react(mess.reactLoading);
        const { data } = await axios.get(`${process.env.BASE_API}api/download/facebook`, {
          params: { url },
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 30000,
        });
        const videos = (data?.result ?? data?.results)?.videos;
        if (!videos || !videos.length) throw new Error(T('tools.err.video_api_kosong'));
        // Prefer HD, fallback ke SD
        const vid = videos.find(v => v.quality === 'hd') || videos[0];
        const dlUrl = vid.url || vid.download_url;
        if (!dlUrl) throw new Error(T('tools.err.url_video_kosong'));
        const res = await axios.get(dlUrl, { responseType: 'arraybuffer', timeout: 90000 });
        await react(mess.reactSuccess);
        const thumb = await genThumbnail(Buffer.from(res.data), 'video/mp4');
        await client.message.send(jid, {
          type: 'video', media: Buffer.from(res.data), mimetype: 'video/mp4',
          caption: T('tools.facebook.caption', { isi: vid.quality || 'unknown' }),
          ...(thumb ? { jpegThumbnail: thumb } : {}),
        });
      } catch (e) {
        await react(mess.reactError);
        await reply(T('tools.facebook.gagal', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── tgsticker — Telegram Sticker Downloader (dikirim sebagai SATU pack) ──
    case 'tgsticker':
    case 'telesticker':
    case 'stele': {
      const url = args[0];
      if (!url) {
        await reply(T('tools.tgsticker.link', { p }));
        return true;
      }
      try {
        const axios = require('axios');
        await react(mess.reactLoading);
        const { data } = await axios.get(`${process.env.BASE_API}api/download/telesticker`, {
          params: { url },
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 30000,
        });
        const hasil = (data?.result ?? data?.results) || {};
        const stickers = hasil.stickers;
        if (!stickers || !stickers.length) throw new Error(T('tools.err.sticker_api_kosong'));

        const webp = stickers.filter(s => !s.format || s.format === 'webp');
        if (!webp.length) throw new Error(T('tools.err.sticker_animasi'));

        const nama = hasil.title || T('tools.tgsticker.nama_default');
        let terkirim = 0;
        for (const s of webp) {
          const sUrl = s.url || s.file_url || s;
          if (!sUrl) continue;
          try {
            const res = await axios.get(sUrl, { responseType: 'arraybuffer', timeout: 30000 });
            const buf = Buffer.from(res.data);
            const exifBuf = await addStickerExif(buf, nama, mess.author).catch(() => buf);
            await client.message.send(jid, { type: 'sticker', media: exifBuf, mimetype: 'image/webp' });
            terkirim++;
            await new Promise(r => setTimeout(r, 250));
          } catch (err) {
            console.error('[stele] Gagal kirim item sticker:', err.message);
          }
        }

        if (!terkirim) throw new Error(T('tools.err.gagal_kirim_stiker'));
        await react(mess.reactSuccess);
        await reply(T('tools.tgsticker.sukses', { n: terkirim, nama }));
      } catch (e) {
        await react(mess.reactError);
        await reply(T('tools.tgsticker.gagal', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── spotifydl — Download lagu dari LINK Spotify
    // Coba spotidown.app dulu; kalau sumber itu mati (reCAPTCHA / session token),
    // otomatis jatuh ke jalur YouTube (artis + judul dari halaman Spotify).
    case 'spotifydl': {
      const url = args[0];
      if (!url) {
        await reply(T('tools.spotifydl.link', { p }));
        return true;
      }
      const axios = require('axios');
      const kirimAudio = async (buf, mime, judul, artis) => {
        await client.message.send(jid, { type: 'audio', media: buf, mimetype: mime || 'audio/mpeg' });
        await reply(T('tools.audio.caption', { judul: judul || 'Spotify', artis: artis ? T('tools.audio.artis', { isi: artis }) : '' }));
      };
      const kueriDariLink = async () => {
        // oEmbed resmi Spotify → judul + artis tanpa API key
        const oe = await axios.get('https://open.spotify.com/oembed', {
          params: { url }, timeout: 15000,
        });
        const t = String(oe.data?.title || '');
        const parts = t.split(' - ').map(s => s.trim()).filter(Boolean);
        return {
          judul : parts.length > 1 ? parts.slice(1).join(' - ') : t,
          artis : parts.length > 1 ? parts[0] : '',
        };
      };
      try {
        await react(mess.reactLoading);
        let terkirim = false;
        try {
          const { data } = await axios.get(`${process.env.BASE_API}api/download/spotify`, {
            params: { url },
            headers: { 'X-API-Key': process.env.KEY_API },
            timeout: 60000,
          });
          const _sp      = data?.result ?? data?.results ?? {};
          const downloads = _sp.downloads;
          if (!downloads || !downloads.length) throw new Error(T('tools.err.api_kosong'));
          const dl = downloads[0];
          const dlUrl = dl.url || dl.download_url;
          if (!dlUrl) throw new Error(T('tools.err.url_download_kosong'));
          const res = await axios.get(dlUrl, { responseType: 'arraybuffer', timeout: 60000 });
          await kirimAudio(Buffer.from(res.data), 'audio/mpeg',
                           _sp.title || _sp.name, _sp.artist || _sp.artists?.[0]?.name);
          terkirim = true;
        } catch (eApi) {
          // Sumber spotidown sedang mati → pakai jalur YouTube
          const { judul, artis } = await kueriDariLink();
          if (!judul) throw eApi;
          const lagu = await ambilAudioLagu(`${judul} ${artis}`.trim());
          if (!lagu.ok) throw eApi;
          await kirimAudio(lagu.buf, lagu.mime, lagu.title || judul, lagu.artist || artis);
          terkirim = true;
        }
        if (!terkirim) throw new Error(T('tools.err.audio_kosong'));
        await react(mess.reactSuccess);
      } catch (e) {
        await react(mess.reactError);
        await reply(T('tools.spotifydl.gagal', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── soundcloud — SoundCloud Downloader ──────────────────────────────────
    case 'soundcloud':
    case 'scdl': {
      const url = args[0];
      if (!url) {
        await reply(T('tools.soundcloud.link', { p }));
        return true;
      }
      try {
        const axios = require('axios');
        await react(mess.reactLoading);
        const { data } = await axios.get(`${process.env.BASE_API}api/download/soundcloud`, {
          params: { url },
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 60000,
        });
        const dlUrl = (data?.result ?? data?.results)?.best_download?.url;
        if (!dlUrl) throw new Error(T('tools.err.url_download_kosong'));
        const res = await axios.get(dlUrl, { responseType: 'arraybuffer', timeout: 60000 });
        await react(mess.reactSuccess);
        const title  = (data?.result ?? data?.results)?.title  || 'SoundCloud';
        const artist = (data?.result ?? data?.results)?.artist || (data?.result ?? data?.results)?.user?.username || '';
        await client.message.send(jid, {
          type: 'audio', media: Buffer.from(res.data), mimetype: 'audio/mpeg',
        });
        await reply(T('tools.audio.caption', { judul: title, artis: artist ? T('tools.audio.artis', { isi: artist }) : '' }));
      } catch (e) {
        await react(mess.reactError);
        await reply(T('tools.soundcloud.gagal', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── sfilemobi — Sfile.mobi Search ────────────────────────────────────────
    case 'sfilemobi':
    case 'sfile': {
      const query = args.join(' ');
      if (!query) {
        await reply(T('tools.sfilemobi.link', { p }));
        return true;
      }
      try {
        const axios = require('axios');
        await react(mess.reactLoading);
        const { data } = await axios.get(`${process.env.BASE_API}api/download/sfilemobi`, {
          params: { query },
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 30000,
        });
        const results = (data?.result ?? data?.results)?.results;
        if (!results || !results.length) throw new Error(T('tools.err.api_kosong'));
        await react(mess.reactSuccess);
        let txt = T('tools.sfilemobi.judul');
        for (const r of results.slice(0, 5)) {
          txt += `*${r.nama || r.title || r.name || 'Unknown'}*\n`;
          if (r.ukuran || r.size) txt += T('tools.sfilemobi.ukuran', { isi: r.ukuran || r.size });
          if (r.url || r.link) txt += T('tools.moddroid.link_dl', { isi: r.url || r.link });
          txt += '\n';
        }
        await reply(txt.trim());
      } catch (e) {
        await react(mess.reactError);
        await reply(T('tools.sfilemobi.gagal', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── sfileco — Sfile.co Downloader ────────────────────────────────────────
    case 'sfileco': {
      const url = args[0];
      if (!url) {
        await reply(T('tools.sfileco.link', { p }));
        return true;
      }
      try {
        const axios = require('axios');
        await react(mess.reactLoading);
        const { data } = await axios.get(`${process.env.BASE_API}api/download/sfile`, {
          params: { url },
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 30000,
        });
        const dlUrl = (data?.result ?? data?.results)?.download_url;
        if (!dlUrl) throw new Error(T('tools.err.url_download_kosong'));
        await react(mess.reactSuccess);
        await reply(T('tools.sfileco.link_dl', { isi: dlUrl }));
      } catch (e) {
        await react(mess.reactError);
        await reply(T('tools.sfileco.gagal', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── reddit — Reddit Downloader ───────────────────────────────────────────
    case 'reddit':
    case 'redditdl': {
      const url = args[0];
      if (!url) {
        await reply(T('tools.reddit.link', { p }));
        return true;
      }
      try {
        const axios = require('axios');
        await react(mess.reactLoading);
        const { data } = await axios.get(`${process.env.BASE_API}api/download/reddit`, {
          params: { url },
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 30000,
        });
        const videos = (data?.result ?? data?.results)?.videos;
        if (!videos || !videos.length) throw new Error(T('tools.err.video_api_kosong'));
        await react(mess.reactSuccess);
        const v = videos[0];
        const dlUrl = v.url || v.download_url || v;
        const res = await axios.get(dlUrl, { responseType: 'arraybuffer', timeout: 90000 });
        const title = (data?.result ?? data?.results)?.title || '';
        const thumb = await genThumbnail(Buffer.from(res.data), 'video/mp4');
        await client.message.send(jid, {
          type: 'video', media: Buffer.from(res.data), mimetype: 'video/mp4',
          caption: T('tools.reddit.caption', { judul: title ? `\n${title}` : '' }),
          ...(thumb ? { jpegThumbnail: thumb } : {}),
        });
      } catch (e) {
        await react(mess.reactError);
        await reply(T('tools.reddit.gagal', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── twitter — Twitter/X Downloader ──────────────────────────────────────
    case 'twitter':
    case 'twit':
    case 'xdl': {
      const url = args[0];
      if (!url) {
        await reply(T('tools.twitter.link', { p }));
        return true;
      }
      try {
        const axios = require('axios');
        await react(mess.reactLoading);
        const { data } = await axios.get(`${process.env.BASE_API}api/download/twitter`, {
          params: { url },
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 30000,
        });
        const videos = (data?.result ?? data?.results)?.videos;
        if (!videos || !videos.length) throw new Error('Tidak ada video dari API');
        await react(mess.reactSuccess);
        // Prefer highest quality
        const v = videos.sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))[0];
        const dlUrl = v.url || v.download_url;
        const res = await axios.get(dlUrl, { responseType: 'arraybuffer', timeout: 90000 });
        const buf = Buffer.from(res.data);

        // video X sering datang tanpa track audio (klip hasil cut, durasi pas
        // 1 detik). WA nolak file kayak gitu walau isinya sehat — muncul "video tidak
        // dapat diputar". Remux passthrough + audio senyap = 0 re-encode, 0 turun kualitas.
        const bersih = await normalVideo(buf);

        const thumb = await genThumbnail(bersih, 'video/mp4');
        await client.message.send(jid, {
          type: 'video', media: bersih, mimetype: 'video/mp4',
          caption: T('tools.twitter.caption'),
          ...(thumb ? { jpegThumbnail: thumb } : {}),
        });
      } catch (e) {
        await react(mess.reactError);
        await reply(T('tools.twitter.gagal', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── tiktok — TikTok Downloader ───────────────────────────────────────────
    case 'tiktok':
    case 'tiktokdl':
    case 'ttdl':
    case 'tt': {
      const url = args[0];
      if (!url) {
        await reply(T('tools.tiktok.link', { p }));
        return true;
      }
      try {
        const axios = require('axios');
        await react(mess.reactLoading);
        // Player API TikTok sering menggantung ~31 dtk lalu upstream balas 503.
        // Bot WA timeout 30 dtk → user cuma lihat "timeout". Lewat batas ini kita
        // lekas pindah ke sumber cadangan (snaptik.app, terukur ~0,6 dtk).
        //
        // Batas 8000 ini DULU lebih pendek dari batas BE sendiri (TIMEOUT 9000 di
        // api/download/tiktok.js) — jadi tiap BE lambat sedikit, BOT yang nyerah
        // duluan padahal BE masih lanjut dan sering berhasil. Terukur (2026-09-28):
        // foto normal 1,7–2,2 dtk, tapi jalur utama bisa nyangkut ke 9 dtk sebelum
        // pindah ke cadangan → link yang SAH kebaca "gagal" di member.
        // Sekarang: batasi 8 dtk. Sejak TikTok di BE rusak (2026-11-25) endpoint itu
        // SELALU gagal untuk TikTok dan baru menyerah di detik ~16 — menunggu selama
        // itu cuma bikin member nunggu. Lewat 8 dtk kita lompat ke cadangan (~2 dtk).
        // Jangan dikembalikan ke 20 dtk selama BE belum benar.
        // validateStatus: BE membalas kegagalannya dengan HTTP 500 (bukan 200).
        // Tanpa ini axios melempar lebih dulu dan blok cadangan di bawah tak pernah
        // jalan — member cuma lihat pesan error BE walau link-nya sehat.
        // TikTok di BE kadang sehat kadang tidak: link yang SEHAT dijawab ~6 dtk,
        // link yang rusak baru menyerah ~16 dtk. Jadi jendela 8 dtk: link sehat tetap
        // dilayani BE (sumber utama), link rusak dilepas cepat. Cadangan (SSR VPS +
        // aio) sudah dijalankan BARENGAN dari detik 0 dan biasanya siap ~2 dtk, jadi
        // begitu BE kalah cepat, hasil cadangan sudah menunggu.
        // Jangan diturunkan ke 3 dtk — link sehat yang butuh 5-6 dtk jadi kepotong
        // dan salah dibaca sebagai slide foto (kejadian 2026-11-25).
        const cadanganPromise = ambilTikTokCadangan(url).catch((e) => {
          console.warn(`[tt] cadangan gagal: ${e.message}`);
          return null;
        });
        let data = null;
        try {
          ({ data } = await axios.get(`${process.env.BASE_API}api/download/tiktok`, {
            params: { url },
            headers: { 'X-API-Key': process.env.KEY_API },
            timeout: 8000,
            // validateStatus: kegagalan BE datang sebagai HTTP 500, bukan 200.
            // Tanpa ini axios melempar dan blok cadangan di bawah tak pernah jalan.
            validateStatus: () => true,
          }));
        } catch (e) {
          console.warn(`[tt] BE tiktok tidak menjawab wajar (${e.message})`);
        }
        let   res     = data?.data || data?.result || (data?.result ?? data?.results) || {};
        // BE udah ngasih alasan yang manusiawi ("linknya udah nggak ada", "ini post
        // foto, bukan video"). Dulu alasan itu dibuang dan diganti kalimat generik,
        // jadi member nggak pernah tahu kenapa gagalnya.
        let   alasanBe = data?.success === false ? (data?.message || '') : '';

        // Endpoint YaPari bisa balas success:false padahal link-nya SAH — yang kena
        // blok adalah scraper TikTok di sisi BE ("ssr retry 0..2: status 200 tanpa
        // api-data"). Cadangan: metadata dari SSR yang diambil VPS ini sendiri +
        // media lewat backend aio, karena CDN TikTok membalas 403 ke IP VPS ini.
        if (!data?.success || !adaMediaTikTok(res)) {
          const cadangan = await cadanganPromise;
          if (cadangan) {
            console.log(`[tt] pakai cadangan: ${cadangan.sumber}`);
            res = cadangan.res;
            alasanBe = '';
          }
        }
        const title   = res.title  || res.description || '';
        const author  = res.author?.nickname || res.author?.uniqueId || '';
        const caption = T('tools.tiktok.caption', { judul: title ? `\n${title}` : '', artis: author ? T('tools.audio.artis', { isi: author }) : '' });

        // ── Header download TikTok (CDN TikTok wajib Referer & User-Agent) ──
        const ttHeaders = {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          'Referer': 'https://www.tiktok.com/',
        };

        // Siapkan kandidat URL video
        const variantUrls = Array.isArray(res.download?.variants)
          ? res.download.variants.map(v => v?.url).filter(Boolean)
          : [];
        const candidateUrls = [
          res.download?.hd,
          res.download?.default,
          ...variantUrls,
          res.download?.wm,
          res.video?.no_watermark,
          ...(Array.isArray(res.video?.list) ? res.video.list : []),
          ...(Array.isArray(res.download) ? res.download : []),
          (typeof res.download === 'string' ? res.download : null),
        ].filter(Boolean);
        const uniqueCandidateUrls = [...new Set(candidateUrls)];

        // Siapkan kandidat gambar (slide foto) — dukung bentuk object { url, thumb } maupun string.
        // Format HEIC tidak didukung libvips/sharp di Linux & ditolak WhatsApp -> utamakan thumb/watermark (WebP) agar di-transcode ke JPEG.
        const extractImgUrl = (item) => {
          if (!item) return '';
          if (typeof item === 'string') return item;
          if (item.format === 'heic' || (item.url && /\.heic(\?|$)/i.test(item.url))) {
            return item.thumb || item.watermark || item.animated || item.url;
          }
          return item.url || item.thumb || item.animated || '';
        };
        const rawImages = Array.isArray(res.download?.photo)
          ? res.download.photo
          : (Array.isArray(res.images) ? res.images : (Array.isArray(res.download) ? res.download : [res.download?.photo].filter(Boolean)));
        const images = rawImages.map(extractImgUrl).filter(Boolean);

        // live_photo & video punya stream mp4 berdurasi -> prioritas kirim video
        const isPhoto = (res.postType === 'photo' || res.type === 'image' || (!uniqueCandidateUrls.length && images.length > 0)) && res.postType !== 'video' && res.postType !== 'live_photo';

        const kirimAudioTt = async () => {
          const audioUrl = res.download?.audio || res.music?.url || res.music?.play_url || res.audio;
          if (!audioUrl) return;
          try {
            const aRes = await axios.get(audioUrl, { headers: ttHeaders, responseType: 'arraybuffer', timeout: 45000 });
            if (aRes.data && aRes.data.length > 500) {
              await client.message.send(jid, {
                type: 'audio',
                media: Buffer.from(aRes.data),
                mimetype: 'audio/mpeg',
              });
            }
          } catch (err) {
            console.error(`[tt audio error]: ${err.message}`);
          }
        };

        // ── Photomode (slide foto) → kirim tiap gambar ────────────────────────
        if (isPhoto && images.length) {
          let terkirim = 0;
          for (let i = 0; i < Math.min(images.length, 10); i++) {
            const imgUrl = images[i];
            try {
              const imgRes = await axios.get(imgUrl, { headers: ttHeaders, responseType: 'arraybuffer', timeout: 60000 });
              const { buf, ct } = await jpegkan(Buffer.from(imgRes.data), imgRes.headers['content-type']);
              const thumb  = await genThumbnail(buf, ct);
              await client.message.send(jid, {
                type: 'image', media: buf, mimetype: ct,
                caption: `${caption}${images.length > 1 ? T('tools.tiktok.foto_progress', { i: i + 1, n: images.length }) : ''}`,
                ...(thumb ? { jpegThumbnail: thumb } : {}),
              });
              terkirim++;
            } catch (err) {
              console.error(`[tt photo error] #${i + 1}: ${err.message}`);
            }
          }
          if (terkirim > 0) {
            await kirimAudioTt();
            await react(mess.reactSuccess);
            return true;
          }
          throw new Error(T('tools.err.slide_foto_gagal'));
        }

        // ── Video (video biasa & live_photo) ──────────────────────────────────
        if (!uniqueCandidateUrls.length) throw new Error(alasanBe || T('tools.err.media_tidak_ada'));

        let vbuf = null;
        let lastErr = null;
        for (const dlUrl of uniqueCandidateUrls) {
          try {
            const vidRes = await axios.get(dlUrl, { headers: ttHeaders, responseType: 'arraybuffer', timeout: 90000 });
            if (vidRes.data && vidRes.data.length > 1000) {
              vbuf = Buffer.from(vidRes.data);
              break;
            }
          } catch (err) {
            lastErr = err;
          }
        }
        if (!vbuf) throw lastErr || new Error(alasanBe || T('tools.err.video_tiktok_gagal'));

        const thumb = await genThumbnail(vbuf, 'video/mp4');
        await client.message.send(jid, {
          type: 'video', media: vbuf, mimetype: 'video/mp4',
          caption,
          ...(thumb ? { jpegThumbnail: thumb } : {}),
        });
        await kirimAudioTt();
        await react(mess.reactSuccess);
      } catch (e) {
        await react(mess.reactError);
        await reply(T('tools.tiktok.gagal', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── ttsearch — Cari Video TikTok ────────────────────────────────────────
    case 'ttsearch': {
      // Region opsional di paling belakang: `.ttsearch mcqueen edit indo id`
      const REGIONS = ['ID','MY','SG','US','GB','JP','KR','TH','VN','PH','IN','BR','MX','TR','SA','AU','CA','DE','FR','IT','ES','NL','RU','CN','TW','HK'];
      let argsTt  = args.slice();
      let argRegion = null;
      const lastTt = String(argsTt[argsTt.length - 1] || '').toLowerCase();
      if (argsTt.length > 1 && REGIONS.includes(lastTt.toUpperCase()) && lastTt.length === 2) {
        argRegion = lastTt.toUpperCase();
        argsTt = argsTt.slice(0, -1);
      }
      const qTt = argsTt.join(' ').trim();
      if (!qTt) {
        await reply(T('tools.ttsearch.pakai1', { p })
          + T('tools.ttsearch.pakai2', { p })
          + T('tools.ttsearch.pakai3', { p })
          + T('tools.ttsearch.pakai4')
          + T('tools.ttsearch.pakai5'));
        return true;
      }
      try {
        const axios = require('axios');
        await react(mess.reactLoading);
        const { data } = await axios.get(`${process.env.BASE_API}api/search/tiktok-search`, {
          params: { q: qTt, ...(argRegion ? { region: argRegion } : {}) },
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 45000,
        });
        const list = Array.isArray((data?.result ?? data?.results)) ? data.results : [];
        if (!list.length) throw new Error(T('tools.err.tidak_ada_cocok'));

        // Hasil API udah urut relevansi, jadi kalau nggak ada satu pun judul
        // yang cocok dengan kata kunci, jangan diacak — pakai peringkat API apa
        // adanya. Kecocokan judul cuma dipakai kalau memang ada yang nyambung.
        const scored  = pickTopVideos(list, qTt, list.length);
        const matched = scored.some(v => keyMatch(v.title, qTt));
        const top     = (matched ? scored : list).slice(0, 3);

        await react(mess.reactSuccess);
        const fs   = require('fs');
        const os   = require('os');
        const path = require('path');

        // CDN hasil search bawaan watermark TikTok. Ambil file asli (watermark-free)
        // lewat yt-dlp pakai link TikTok-nya. Kalau yt-dlp nggak ada/gagal → fallback
        // file CDN, lebih baik ada video daripada tidak.
        const ambilVideo = async v => {
          const link = v.tiktok_url;
          if (link) {
            const tmpl = path.join(os.tmpdir(), `tts_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.%(ext)s`);
            const dl = await runYtDlp(['-f', 'b[format_id!=download]', '-S', 'vcodec:h264',
                                                   '--no-playlist', '--no-warnings',
                                                   '--no-simulate', '--print', 'after_move:filepath', '-o', tmpl, link], 180000);
            const lines = dl.out.split('\n').map(s => s.trim()).filter(Boolean);
            const real  = lines.reverse().find(l => /\.(mp4|webm|mkv)$/i.test(l));
            if (real && fs.existsSync(real)) {
              const buf = fs.readFileSync(real);
              try { fs.unlinkSync(real); } catch {}
              return buf;
            }
          }
          const r = await axios.get(v.play_url, {
            responseType:    'arraybuffer',
            timeout:         90000,
            maxContentLength: 100 * 1024 * 1024,   // 100MB cap — TikTok bisa lebih panjang
          });
          return Buffer.from(r.data);
        };

        for (let n = 0; n < top.length; n++) {
          const v = top[n];
          const cap = T('tools.ttsearch.caption', { i: n + 1, total: top.length, wilayah: argRegion ? ` · 🌏 ${argRegion}` : '', judul: String(v.title || '-').slice(0, 220), artis: v.author || '-', durasi: v.duration ? ` · ⏱️ ${v.duration}` : '' });
          try {
            const vbuf  = await ambilVideo(v);
            const thumb = await genThumbnail(vbuf, 'video/mp4');
            await client.message.send(jid, {
              type: 'video', media: vbuf, mimetype: 'video/mp4',
              caption: cap,
              ...(thumb ? { jpegThumbnail: thumb } : {}),
            });
          } catch {
            // video gagal diunduh → jangan hilangkan hasilnya, kirim link aslinya
            await reply(`${cap}\n🔗 ${v.tiktok_url || v.play_url}`);
          }
        }
      } catch (e) {
        await react(mess.reactError);
        await reply(T('tools.ttsearch.gagal', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── pinterest — Pinterest Downloader ────────────────────────────────────
    case 'pindl': {
      const url = args[0];
      if (!url) {
        await reply(T('tools.pindl.link', { p }));
        return true;
      }
      try {
        await react(mess.reactLoading);
        await kirimMediaPinterest({ client, jid, url, mess, T });
        await react(mess.reactSuccess);
      } catch (e) {
        await react(mess.reactError);
        await reply(T('tools.pindl.gagal', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── threads — Threads Downloader ─────────────────────────────────────────
    case 'threads':
    case 'threadsdl': {
      const url = args[0];
      if (!url) {
        await reply(T('tools.threads.link', { p }));
        return true;
      }
      try {
        const axios = require('axios');
        await react(mess.reactLoading);
        const { data } = await axios.get(`${process.env.BASE_API}api/download/threads`, {
          params: { url },
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 30000,
        });
        const medias = (data?.result ?? data?.results)?.medias;
        if (!medias || !medias.length) throw new Error(T('tools.err.media_api_kosong'));
        await react(mess.reactSuccess);
        for (const m of medias) {
          const dlUrl = m.url || m.download_url || m;
          if (!dlUrl) continue;
          const res = await axios.get(dlUrl, { responseType: 'arraybuffer', timeout: 60000 });
          const ct  = res.headers['content-type'] || 'image/jpeg';
          if (ct.startsWith('video/')) {
            const thumb = await genThumbnail(Buffer.from(res.data), ct);
            await client.message.send(jid, { type: 'video', media: Buffer.from(res.data), mimetype: ct, caption: T('tools.threads.caption'), ...(thumb ? { jpegThumbnail: thumb } : {}) });
          } else {
            const { buf, ct } = await jpegkan(Buffer.from(res.data), ct);
            const thumb = await genThumbnail(buf, ct);
            await client.message.send(jid, { type: 'image', media: buf, mimetype: ct, caption: T('tools.threads.caption'), ...(thumb ? { jpegThumbnail: thumb } : {}) });
          }
        }
      } catch (e) {
        await react(mess.reactError);
        await reply(T('tools.threads.gagal', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── youtube — YouTube Downloader ─────────────────────────────────────────
    case 'ytmp3': {
      const url = args[0];
      if (!url) {
        await reply(T('tools.ytmp3.link', { p }));
        return true;
      }
      try {
        const axios = require('axios');
        await react(mess.reactLoading);
        let judul = 'YouTube', durasi = '';
        try {
          const { data } = await getDgnRetry(() => axios.get(`${process.env.BASE_API}api/download/ytmp3`, {
            params: { url },
            headers: { 'X-API-Key': process.env.KEY_API },
            timeout: 90000,
          }));
          const d = (data?.result ?? data?.results) ?? data?.result;
          const a = (Array.isArray(d?.audios) ? d.audios.find(x => x.format === 'm4a') : null) || d?.audio;
          if (!a?.url) throw new Error(T('tools.err.audio_api_kosong'));
          const dlUrl = `${process.env.BASE_API}api/download/ytfile?url=${encodeURIComponent(a.url)}`;
          const res = await axios.get(dlUrl, { responseType: 'arraybuffer', timeout: 120000, headers: { 'X-API-Key': process.env.KEY_API } });
          judul = d?.title || 'YouTube';
          durasi = d?.duration_str || '';
          await client.message.send(jid, { type: 'audio', media: Buffer.from(res.data), mimetype: a.format === 'm4a' ? 'audio/mp4' : 'audio/ogg; codecs=opus' });
        } catch (eApi) {
          // API rewel (5xx/302 sesaat dari yt-dlp upstream) → unduh langsung pakai yt-dlp lokal.
          console.error(`[YT] ytmp3 API gagal: ${eApi.message} → fallback yt-dlp lokal`);
          const fs = require('fs'), os = require('os'), path = require('path');
          const tmpl = path.join(os.tmpdir(), `ytmp3_${Date.now()}.%(ext)s`);
          const dl = await runYtDlp(['-f', 'bestaudio[ext=m4a]/bestaudio', '--no-playlist', '--no-warnings',
                                     '--print', 'title', '--print', 'after_move:filepath',
                                     '-o', tmpl, url], 240000);
          const lines = (dl.out || '').trim().split('\n').filter(Boolean);
          const filePath = (lines.pop() || '').trim();
          if (!dl.ok || !filePath || !fs.existsSync(filePath)) throw eApi;
          judul = lines[0] || judul;
          const mime = filePath.endsWith('.m4a') ? 'audio/mp4' : (filePath.endsWith('.webm') ? 'audio/webm' : 'audio/mp4');
          await client.message.send(jid, { type: 'audio', media: fs.readFileSync(filePath), mimetype: mime });
          try { fs.unlinkSync(filePath); } catch {}
        }
        await react(mess.reactSuccess);
        await reply(T('tools.ytmp3.caption', { judul, durasi: durasi ? ` (${durasi})` : '' }));
      } catch (e) {
        await react(mess.reactError);
        await reply(T('tools.ytmp3.gagal', { err: rapikanError(e) }));
      }
      return true;
    }

    case 'youtube':
    case 'ytdl':
    case 'ytmp4':
    case 'yt': {
      const url  = args[0];
      if (!url) {
        await reply(T('tools.youtube.link', { p }));
        return true;
      }
      try {
        const axios = require('axios');
        await react(mess.reactLoading);
        let judul = 'YouTube', kualitas = '';
        try {
          const { data } = await getDgnRetry(() => axios.get(`${process.env.BASE_API}api/download/youtube`, {
            params: { url },
            headers: { 'X-API-Key': process.env.KEY_API },
            timeout: 60000,
          }));
          const d = (data?.result ?? data?.results) ?? data?.result;
          judul = d?.title || 'YouTube';
          {
            const videos = d?.videos;
            if (!videos || !videos.length) throw new Error('Tidak ada video dari API');
            // Format video-only (DASH) nggak bisa ditempel di sini tanpa ffmpeg —
            // dan yang dipilih `videos[0]` dulu malah HLS (isinya manifest .m3u8,
            // bukan video). Wajib yang `has_audio`: satu file video+suara.
            const ringan = q => q && (q.includes('360') || q.includes('480'));
            const v = videos.find(x => x.has_audio && ringan(x.quality))
                   || videos.find(x => x.has_audio)
                   || videos.find(x => ringan(x.quality))
                   || videos[0];
            kualitas = v.quality || '';
            const rawUrl = v.url || v.download_url;
            const dlUrl = `${process.env.BASE_API}api/download/ytfile?url=${encodeURIComponent(rawUrl)}`;
            const res = await axios.get(dlUrl, { responseType: 'arraybuffer', timeout: 120000, headers: { 'X-API-Key': process.env.KEY_API } });
            const buf = Buffer.from(res.data);
            if (buf.length < 1000) throw new Error(T('tools.err.file_video_kosong'));
            const thumb = await genThumbnail(buf, 'video/mp4');
            await client.message.send(jid, {
              type: 'video', media: buf, mimetype: 'video/mp4',
              caption: T('tools.youtube.caption', { judul, kualitas: kualitas ? ` [${kualitas}]` : '' }),
              ...(thumb ? { jpegThumbnail: thumb } : {}),
            });
          }
        } catch (eApi) {
          // API rewel (5xx/302 sesaat) → unduh langsung pakai yt-dlp lokal.
          console.error(`[YT] API gagal: ${eApi.message} → fallback yt-dlp lokal`);
          const fs = require('fs'), os = require('os'), path = require('path');
          const tmpl = path.join(os.tmpdir(), `yt_${Date.now()}.%(ext)s`);
          const dl = await runYtDlp(['-f', 'bv*[height<=480][ext=mp4]+ba[ext=m4a]/bv*[height<=480]+ba/b',
                                     '--no-playlist', '--no-warnings', '--merge-output-format', 'mp4',
                                     '--print', 'title', '--print', 'after_move:filepath',
                                     '-o', tmpl, url], 300000);
          const lines = (dl.out || '').trim().split('\n').filter(Boolean);
          const filePath = (lines.pop() || '').trim();
          if (!dl.ok || !filePath || !fs.existsSync(filePath)) throw eApi;
          judul = lines[0] || judul;
          const buf = fs.readFileSync(filePath);
          try { fs.unlinkSync(filePath); } catch {}
          const thumb = await genThumbnail(buf, 'video/mp4');
          await client.message.send(jid, {
            type: 'video', media: buf, mimetype: 'video/mp4',
            caption: T('tools.youtube.caption', { judul, kualitas: '' }),
            ...(thumb ? { jpegThumbnail: thumb } : {}),
          });
        }
        await react(mess.reactSuccess);
      } catch (e) {
        await react(mess.reactError);
        await reply(T('tools.youtube.gagal', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── gdrive — Google Drive Downloader ────────────────────────────────────
    case 'gdrive':
    case 'gdrivedl': {
      const url = args[0];
      if (!url) {
        await reply(T('tools.gdrive.link', { p }));
        return true;
      }
      try {
        const axios = require('axios');
        await react(mess.reactLoading);
        const { data } = await axios.get(`${process.env.BASE_API}api/download/gdrive`, {
          params: { url },
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 30000,
        });
        const dlUrl = (data?.result ?? data?.results)?.download_url;
        if (!dlUrl) throw new Error('URL download tidak ditemukan');
        await react(mess.reactSuccess);
        await reply(T('tools.gdrive.link_dl', { isi: dlUrl }));
      } catch (e) {
        await react(mess.reactError);
        await reply(T('tools.gdrive.gagal', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── instagram — Instagram Downloader ────────────────────────────────────
    case 'instagram':
    case 'igdl':
    case 'ig': {
      const url = args[0];
      if (!url) {
        await reply(T('tools.ig.link', { p }));
        return true;
      }
      try {
        const axios = require('axios');
        await react(mess.reactLoading);
        const { data } = await axios.get(`${process.env.BASE_API}api/download/instagram`, {
          params: { url },
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 30000,
        });
        const r = data?.result ?? data?.results;
        const rd = r?.results || r;
        // 3 bentuk: carousel -> slides[]; reel/video -> video.*/video_url; photo -> thumbnails.full
        const pickVid = v => (v && (v.best || v.hd || v.sd)) || (typeof v === 'string' ? v : null);
        const caption = (rd?.caption || '').trim().slice(0, 700);
        // detail post: author + engagement + tanggal
        const au = rd?.author || {};
        const nfmt = n => (n == null || n === '' ? null : Number(n).toLocaleString('id-ID'));
        const meta = [];
        if (au.username) meta.push(`\u{1F464} *${au.username}*${au.is_verified ? ' \u{2714}\u{FE0F}' : ''}${au.full_name && au.full_name !== au.username ? ' \u{2022} ' + au.full_name : ''}`);
        const eng = [nfmt(rd?.like_count) ? `\u{2764}\u{FE0F} ${nfmt(rd.like_count)}` : null, nfmt(rd?.comment_count) ? `\u{1F4AC} ${nfmt(rd.comment_count)}` : null].filter(Boolean).join('   ');
        if (eng) meta.push(eng);
        if (rd?.posted_at) {
          try { meta.push(`\u{1F4C5} ${new Date(rd.posted_at).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' })}`); } catch {}
        }
        const metaTxt = meta.join('\n');
        let items = [];
        const slides = Array.isArray(rd?.slides) ? rd.slides : null;
        if (slides && slides.length) {
          items = slides.map(s => {
            const isVid = s.media_type === 'video' || !!s.video;
            return { url: (isVid ? (pickVid(s.video) || s.url) : (s.url || s.thumbnails?.full)), isVideo: isVid };
          });
        } else {
          const vid = pickVid(rd?.video) || rd?.video_url;
          const img = rd?.thumbnails?.full || rd?.thumbnail_url;
          if (vid) items.push({ url: vid, isVideo: true });
          else if (img) items.push({ url: img, isVideo: false });
        }
        items = items.filter(it => it.url);
        if (!items.length) throw new Error(T('tools.err.media_api_kosong'));

        // CDN Instagram (scontent) kadang nolak connect sesaat (ETIMEDOUT), dan VPS ini
        // nggak punya rute IPv6 (ENETUNREACH) -> kunci IPv4 + ulang sekali.
        const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
        const unduh = async (url) => {
          let last;
          for (let i = 0; i < 2; i++) {
            try {
              return await axios.get(url, {
                responseType: 'arraybuffer', timeout: 60000, family: 4,
                headers: { 'User-Agent': UA },
              });
            } catch (e) { last = e; await new Promise(r => setTimeout(r, 1000)); }
          }
          throw new Error(String(last?.response?.status || last?.code || last?.message || 'unknown').slice(0, 140));
        };
        let n = 0, terkirim = 0;
        const gagal = [];
        const total = items.length;
        for (const it of items) {
          n++;
          let res;
          try { res = await unduh(it.url); }
          catch (e) { gagal.push(`#${n} unduh ${e.message}`); continue; }
          const ct  = res.headers['content-type'] || (it.isVideo ? 'video/mp4' : 'image/jpeg');
          const isVid = ct.startsWith('video/') || it.isVideo;
          let sendBuf = Buffer.from(res.data);
          let sendCt  = ct;
          if (!isVid) {
            const converted = await jpegkan(sendBuf, ct);
            sendBuf = converted.buf;
            sendCt  = converted.ct;
          }
          const thumb = await genThumbnail(sendBuf, isVid ? 'video/mp4' : sendCt);
          const cap = n === 1
            ? T('tools.ig.caption', { meta: metaTxt ? `\n\n${metaTxt}` : '', slide: total > 1 ? T('tools.ig.slide', { i: 1, n: total }) : '', deskripsi: caption ? `\n\n${caption}` : '' })
            : T('tools.ig.slide', { i: n, n: total });
          try {
            await client.message.send(jid, {
              type: isVid ? 'video' : 'image',
              media: sendBuf,
              mimetype: isVid ? (sendCt.startsWith('video/') ? sendCt : 'video/mp4') : sendCt,
              caption: cap,
              ...(thumb ? { jpegThumbnail: thumb } : {}),
            });
            terkirim++;
          } catch (e) { gagal.push(`#${n} kirim ${e.message}`); }
        }
        console.log(`[ig] ${terkirim}/${total} terkirim${gagal.length ? ' — ' + gagal.join('; ') : ''}`);
        if (terkirim > 0) {
          await react(mess.reactSuccess);
        } else {
          await react(mess.reactError);
          const uniq = [...new Set(gagal.map(g => g.replace(/^#\d+ /, '')))];
          await reply(T('tools.ig.gagal_semua', { n: total, isi: uniq.join('\n') }));
        }
      } catch (e) {
        await react(mess.reactError);
        await reply(T('tools.ig.gagal', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── stalktiktok — Stalk TikTok Profile ──────────────────────────────────
    case 'stalktiktok':
    case 'stalktt':
    case 'tiktokstalk': {
      const username = args[0]?.replace('@', '');
      if (!username) { await reply(T('tools.stalktiktok.pakai', { p })); return true; }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const { data } = await axios.get(`${process.env.BASE_API}api/stalker/tiktok`, {
          params: { username }, headers: { 'X-API-Key': process.env.KEY_API }, timeout: 15000,
        });
        const d = (data?.result ?? data?.results);
        if (!d) throw new Error(T('tools.err.user_tidak_ada'));
        let text = T('tools.stalktiktok.judul');
        text += T('tools.stalktiktok.username', { isi: d.username });
        text += T('tools.stalktiktok.nama', { isi: d.name || '-' });
        text += T('tools.stalktiktok.followers', { isi: d.followers || '-' });
        text += T('tools.stalktiktok.following', { isi: d.following || '-' });
        text += T('tools.stalktiktok.hearts', { isi: d.hearts || '-' });
        text += T('tools.stalktiktok.videos', { isi: d.videos || '-' });
        text += T('tools.stalktiktok.friends', { isi: d.friends || '-' });
        if (d.accountCreated) text += T('tools.stalktiktok.dibuat', { isi: d.accountCreated });
        if (d.photoProfile) {
          const res = await axios.get(d.photoProfile, { responseType: 'arraybuffer', timeout: 15000 });
          await client.message.send(jid, { type: 'image', media: Buffer.from(res.data), mimetype: 'image/jpeg', caption: text.trim() });
        } else {
          await reply(text.trim());
        }
        await react(mess.reactSuccess);
      } catch (e) { await react(mess.reactError); await reply(`${mess.error}
${rapikanError(e)}`); }
      return true;
    }

    // ── roblox — Stalk Roblox Profile ───────────────────────────────────────
    case 'roblox': {
      const username = args[0];
      if (!username) { await reply(T('tools.roblox.pakai', { p })); return true; }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const { data } = await axios.get(`${process.env.BASE_API}api/stalker/roblox`, {
          params: { username }, headers: { 'X-API-Key': process.env.KEY_API }, timeout: 15000,
        });
        const d = (data?.result ?? data?.results);
        if (!d) throw new Error(T('tools.err.user_tidak_ada'));
        let text = T('tools.roblox.judul');
        text += T('tools.stalk.username', { isi: d.username });
        text += T('tools.roblox.display_name', { isi: d.display_name || '-' });
        text += T('tools.stalk.id', { isi: d.id });
        text += T('tools.stalk.followers', { isi: (d.followers_count || 0).toLocaleString() });
        text += T('tools.stalk.following', { isi: (d.following_count || 0).toLocaleString() });
        text += T('tools.roblox.friends', { isi: (d.friends_count || 0).toLocaleString() });
        text += T('tools.roblox.status', { isi: d.presence || '-' });
        text += T('tools.stalk.banned', { isi: d.is_banned ? T('tools.umum.ya') : T('tools.umum.tidak') });
        if (d.created) text += T('tools.stalk.dibuat', { isi: new Date(d.created).toLocaleDateString('id-ID') });
        if (d.profile_url) text += `🔗 ${d.profile_url}\n`;
        const avatarUrl = d.avatar_headshot || d.avatar_full;
        if (avatarUrl) {
          const res = await axios.get(avatarUrl, { responseType: 'arraybuffer', timeout: 15000 });
          await client.message.send(jid, { type: 'image', media: Buffer.from(res.data), mimetype: 'image/png', caption: text.trim() });
        } else {
          await reply(text.trim());
        }
        await react(mess.reactSuccess);
      } catch (e) { await react(mess.reactError); await reply(`${mess.error}
${rapikanError(e)}`); }
      return true;
    }

    // ── minecraft — Stalk Minecraft Profile ─────────────────────────────────
    case 'minecraft':
    case 'mc':
    case 'stalkmc': {
      const username = args[0];
      if (!username) { await reply(T('tools.mc.pakai', { p })); return true; }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const { data } = await axios.get(`${process.env.BASE_API}api/stalker/minecraft`, {
          params: { username }, headers: { 'X-API-Key': process.env.KEY_API }, timeout: 15000,
        });
        const d = (data?.result ?? data?.results);
        if (!d) throw new Error(T('tools.err.user_tidak_ada'));
        let text = T('tools.mc.judul');
        text += T('tools.stalk.username', { isi: d.username });
        text += T('tools.mc.uuid', { isi: d.uuid || '-' });
        text += T('tools.mc.skin_model', { isi: d.skin_model || '-' });
        if (d.body_url) text += T('tools.mc.body', { isi: d.body_url });
        const imgUrl = d.body_url || d.head_url || d.skin_render_url;
        if (imgUrl) {
          const res = await axios.get(imgUrl, { responseType: 'arraybuffer', timeout: 15000 });
          const { buf, ct } = await jpegkan(Buffer.from(res.data), res.headers['content-type']);
          await client.message.send(jid, { type: 'image', media: buf, mimetype: ct, caption: text.trim() });
        } else {
          await reply(text.trim());
        }
        await react(mess.reactSuccess);
      } catch (e) { await react(mess.reactError); await reply(`${mess.error}
${rapikanError(e)}`); }
      return true;
    }

    // ── github — Stalk GitHub Profile ───────────────────────────────────────
    case 'stalkgithub':
    case 'ghstalk': {
      const username = args[0];
      if (!username) { await reply(T('tools.github.pakai', { p })); return true; }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const { data } = await axios.get(`${process.env.BASE_API}api/stalker/github`, {
          params: { username }, headers: { 'X-API-Key': process.env.KEY_API }, timeout: 15000,
        });
        const d = (data?.result ?? data?.results)?.profile;
        if (!d) throw new Error(T('tools.err.user_tidak_ada'));
        const repos = (data?.result ?? data?.results)?.repos || [];
        let text = T('tools.github.judul');
        text += T('tools.stalk.username', { isi: d.login });
        if (d.name) text += T('tools.stalk.nama', { isi: d.name });
        if (d.bio) text += T('tools.stalk.bio', { isi: d.bio });
        if (d.location) text += T('tools.github.lokasi', { isi: d.location });
        text += T('tools.stalk.followers', { isi: d.followersFormatted || d.followers });
        text += T('tools.stalk.following', { isi: d.followingFormatted || d.following });
        text += T('tools.github.repos', { isi: d.publicReposFormatted || d.publicRepos });
        if (d.type) text += T('tools.github.tipe', { isi: d.type });
        if (d.createdAt) text += T('tools.stalk.dibuat', { isi: new Date(d.createdAt).toLocaleDateString('id-ID') });
        if (d.url) text += `🔗 ${d.url}\n`;
        if (repos.length) {
          text += T('tools.github.repo_judul');
          repos.slice(0, 3).forEach(r => {
            text += `• ${r.name}${r.language ? ` (${r.language})` : ''} ⭐${r.stars}\n`;
          });
        }
        if (d.avatar) {
          const res = await axios.get(d.avatar, { responseType: 'arraybuffer', timeout: 15000 });
          await client.message.send(jid, { type: 'image', media: Buffer.from(res.data), mimetype: 'image/png', caption: text.trim() });
        } else {
          await reply(text.trim());
        }
        await react(mess.reactSuccess);
      } catch (e) { await react(mess.reactError); await reply(`${mess.error}
${rapikanError(e)}`); }
      return true;
    }

    // ── genshin — Stalk Genshin Impact ──────────────────────────────────────
    case 'genshin':
    case 'stalkgenshin': {
      const uid = args[0];
      if (!uid) { await reply(T('tools.genshin.pakai', { p })); return true; }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const { data } = await axios.get(`${process.env.BASE_API}api/stalker/genshin`, {
          params: { uid }, headers: { 'X-API-Key': process.env.KEY_API }, timeout: 20000,
        });
        const d = (data?.result ?? data?.results);
        if (!d) throw new Error(T('tools.err.uid_tidak_ada'));
        const p2 = d.profil || {};
        let text = T('tools.genshin.judul');
        text += T('tools.genshin.uid', { isi: d.uid });
        text += T('tools.genshin.nickname', { isi: p2.nickname || '-' });
        text += T('tools.genshin.level', { isi: p2.level || '-' });
        text += T('tools.genshin.world', { isi: p2.world_level || '-' });
        text += T('tools.genshin.achievement', { isi: p2.achievement || '-' });
        text += T('tools.genshin.abyss', { isi: p2.abyss || '-' });
        text += T('tools.genshin.karakter_total', { isi: p2.karakter_total || '-' });
        if (p2.signature) text += T('tools.stalk.bio', { isi: p2.signature });
        const showcase = d.karakter_showcase || [];
        if (showcase.length) {
          text += T('tools.genshin.showcase', { n: showcase.length });
          showcase.slice(0, 4).forEach(k => {
            text += `• ID ${k.avatar_id} | Lv.${k.level} | C${k.constellation} | ❤️${k.friendship}\n`;
          });
        }
        await reply(text.trim());
        await react(mess.reactSuccess);
      } catch (e) { await react(mess.reactError); await reply(`${mess.error}
${rapikanError(e)}`); }
      return true;
    }

    // ── freefire — Stalk Free Fire ───────────────────────────────────────────
    case 'freefire':
    case 'ff':
    case 'stalkff': {
      const uid = args[0];
      if (!uid) { await reply(T('tools.ff.pakai', { p })); return true; }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const { data } = await axios.get(`${process.env.BASE_API}api/stalker/freefire`, {
          params: { uid }, headers: { 'X-API-Key': process.env.KEY_API }, timeout: 20000,
        });
        const d = (data?.result ?? data?.results)?.player;
        if (!d) throw new Error(T('tools.err.uid_tidak_ada'));
        const ban = (data?.result ?? data?.results)?.ban || {};
        const pet = (data?.result ?? data?.results)?.pet || {};
        let text = T('tools.ff.judul');
        text += T('tools.genshin.nickname', { isi: d.nickname || '-' });
        text += T('tools.stalk.id', { isi: d.accountId });
        text += T('tools.ff.region', { isi: d.region || '-' });
        text += T('tools.genshin.level', { isi: d.level || '-' });
        text += T('tools.ff.rank', { isi: d.rank || '-', poin: d.rankingPoints || 0 });
        text += T('tools.ff.liked', { isi: (d.liked || 0).toLocaleString() });
        text += T('tools.stalk.banned', { isi: ban.isBanned ? T('tools.umum.ya_status', { isi: ban.status }) : T('tools.umum.tidak') });
        if (d.equippedCharacter) text += T('tools.ff.karakter', { isi: d.equippedCharacter.name });
        if (pet.name) text += T('tools.ff.pet', { isi: pet.name, spesies: pet.speciesName });
        await reply(text.trim());
        await react(mess.reactSuccess);
      } catch (e) { await react(mess.reactError); await reply(`${mess.error}
${rapikanError(e)}`); }
      return true;
    }

    // ── ml / stalkml — Stalk akun Mobile Legends ─────────────────────────────
    // Gambar utama diambil dari result.poster. Caption hanya ringkasan akun;
    // detail statistik lengkap sudah divisualkan oleh poster API.
    case 'ml':
    case 'stalkml': {
      const mlId = args[0], mlZone = args[1];
      if (!mlId || !mlZone) {
        await reply(`Gunakan: *${p}ml <roleId> <zoneId>*\nContoh: *${p}ml 774592797 12084*`);
        return true;
      }
      if (!/^\d{3,20}$/.test(mlId) || !/^\d{3,10}$/.test(mlZone)) {
        await reply(T('tools.err.format_salah'));
        return true;
      }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const { data } = await axios.get(`${process.env.BASE_API}api/stalk/ml`, {
          params: { roleId: mlId, zoneId: mlZone, battles: '0' },
          headers: { 'X-API-Key': process.env.KEY_API }, timeout: 60000,
          validateStatus: () => true,
        });
        const d = data?.result ?? data?.results;
        const pr = d?.profile;
        if (!data?.success || !pr) throw new Error(data?.message || T('tools.err.user_tidak_ada'));
        const st = d.stats || {};
        const { teksApi } = require('../../engine/htmlText');
        const namaMl = teksApi(pr.name || st.name || '-');
        const rank = teksApi(pr.rank?.fullName || pr.rank?.name || '-');
        const numMl = (v) => Number(v || 0).toLocaleString('id-ID');

        let text = `🎮 *MOBILE LEGENDS*\n\n`;
        text += `👤 *${namaMl}*\n`;
        text += `🆔 ${pr.roleId} (${pr.zoneId}) · ⭐ Level ${pr.level || '-'}\n`;
        text += `🏆 ${rank}${pr.rankPoints !== undefined ? ` · ${numMl(pr.rankPoints)} poin` : ''}\n`;
        if (Array.isArray(pr.location) && pr.location.filter(Boolean).length) {
          text += `🌏 ${teksApi(pr.location.filter(Boolean).join(', '))}\n`;
        }
        text += `\n⚔️ ${numMl(st.totalMatches ?? pr.totalMatches)} match`;
        if (st.winRate !== undefined) text += ` · 📉 ${st.winRate}% winrate`;
        text += `\n`;
        if (st.wins !== undefined || st.losses !== undefined) {
          text += `✅ ${numMl(st.wins)} menang · ❌ ${numMl(st.losses)} kalah\n`;
        }
        if (st.mvp !== undefined) text += `🏅 ${numMl(st.mvp)} MVP`;
        if (st.avg?.kda !== undefined) text += ` · ⚡ KDA ${st.avg.kda}`;
        text += `\n`;
        if (pr.heroCount !== undefined || pr.skinCount !== undefined) {
          text += `🦸 ${numMl(pr.heroCount)} hero · 🎨 ${numMl(pr.skinCount)} skin\n`;
        }
        if (pr.followers !== undefined || pr.battleLikes !== undefined) {
          text += `👥 ${numMl(pr.followers)} followers · 👍 ${numMl(pr.battleLikes ?? pr.likes)} likes\n`;
        }
        if (pr.creditScore !== undefined) text += `💳 Skor kredit: ${pr.creditScore}\n`;
        if (pr.lastLoginPht) text += `🕐 Login terakhir: ${teksApi(pr.lastLoginPht)}`;

        // Unduh gambar dengan dukungan URL langsung maupun halaman tmpfiles.
        const unduhMl = async (urlMl) => {
          if (!urlMl || typeof urlMl !== 'string') return null;
          let resMl = await axios.get(urlMl.replace(/&amp;/g, '&'), {
            responseType: 'arraybuffer', timeout: 30000, maxRedirects: 5,
            headers: { 'User-Agent': 'Mozilla/5.0' }, validateStatus: () => true,
          });
          let ctMl = String(resMl.headers['content-type'] || '');
          let bufMl = Buffer.from(resMl.data || []);
          if (!/^image\//i.test(ctMl) && /tmpfiles\.org/.test(urlMl)) {
            const htmlMl = bufMl.toString('utf8');
            const cocokMl = htmlMl.match(/https:\/\/tmpfiles\.org\/dl\/[^"' <>]+\.(?:png|jpg|jpeg|webp)/i);
            if (cocokMl) {
              resMl = await axios.get(cocokMl[0], {
                responseType: 'arraybuffer', timeout: 30000, maxRedirects: 5,
                headers: { 'User-Agent': 'Mozilla/5.0', Referer: urlMl },
              });
              ctMl = String(resMl.headers['content-type'] || '');
              bufMl = Buffer.from(resMl.data || []);
            }
          }
          return /^image\//i.test(ctMl) && bufMl.length > 1000 ? { buf: bufMl, ct: ctMl } : null;
        };

        let mediaMl = null;
        if (d.poster) {
          try {
            mediaMl = await unduhMl(d.poster);
            if (mediaMl) console.log(`[ml] poster API diterima: ${mediaMl.buf.length} byte`);
            else console.warn('[ml] result.poster tidak menghasilkan gambar');
          } catch (ePosterMl) {
            console.warn('[ml] poster gagal:', ePosterMl.message);
          }
        } else {
          console.warn('[ml] result.poster tidak ada');
        }

        // Cadangan: avatar akun bila poster tidak tersedia.
        if (!mediaMl) {
          const avatarMl = d.avatarUrlHd || d.avatarUrl || pr.faceUrlHd || pr.faceUrl;
          if (avatarMl) {
            try { mediaMl = await unduhMl(avatarMl); } catch { /* fallback teks */ }
          }
        }

        if (mediaMl) {
          const { buf: mediaFixMl, ct: ctFixMl } = await jpegkan(mediaMl.buf, mediaMl.ct);
          const thumbMl = await genThumbnail(mediaFixMl, ctFixMl, 96);
          await client.message.send(jid, {
            type: 'image', media: mediaFixMl, mimetype: ctFixMl, caption: text.trim(),
            ...(thumbMl ? { jpegThumbnail: thumbMl } : {}),
          });
        } else {
          await reply(text.trim());
        }
        await react(mess.reactSuccess);
      } catch (e) {
        await react(mess.reactError);
        await reply(`${mess.error}\n${rapikanError(e)}`);
      }
      return true;
    }

    // ── discord — Stalk Discord User ─────────────────────────────────────────
    case 'discord':
    case 'stalkdiscord': {
      const userid = args[0];
      if (!userid) { await reply(T('tools.discord.pakai', { p })); return true; }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const { data } = await axios.get(`${process.env.BASE_API}api/stalker/discord`, {
          params: { id: userid }, headers: { 'X-API-Key': process.env.KEY_API }, timeout: 15000,
        });
        const d = (data?.result ?? data?.results);
        if (!d) throw new Error(T('tools.err.user_tidak_ada'));
        let text = T('tools.discord.judul');
        text += T('tools.discord.user_id', { isi: d.user_id });
        text += T('tools.stalk.username', { isi: d.global_name || '-' });
        text += T('tools.roblox.display_name', { isi: d.display_name || '-' });
        text += T('tools.discord.badges', { isi: d.badges || '-' });
        if (d.created) text += T('tools.stalk.dibuat', { isi: d.created });
        if (d.avatar) {
          const res = await axios.get(d.avatar, { responseType: 'arraybuffer', timeout: 15000 });
          await client.message.send(jid, { type: 'image', media: Buffer.from(res.data), mimetype: 'image/png', caption: text.trim() });
        } else {
          await reply(text.trim());
        }
        await react(mess.reactSuccess);
      } catch (e) { await react(mess.reactError); await reply(`${mess.error}
${rapikanError(e)}`); }
      return true;
    }

    // ── stalkig / igstalk — Stalk profil Instagram ─────────────────────────
    case 'stalkig':
    case 'igstalk': {
      const usernameIg = String(args[0] || '').trim().replace(/^@/, '');
      const mintaStoriesIg = args.slice(1).some((a) => ['story', 'stories', 'true'].includes(String(a).toLowerCase()));
      if (!usernameIg) {
        await reply(`Gunakan: *${p}stalkig username*\nContoh: *${p}stalkig cristiano*\nTambahkan *story* untuk memeriksa story: *${p}stalkig cristiano story*`);
        return true;
      }
      if (!/^[A-Za-z0-9._]{1,30}$/.test(usernameIg)) {
        await reply('❌ Username Instagram tidak valid.');
        return true;
      }

      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const paramsIg = { username: usernameIg, stories: mintaStoriesIg ? 'true' : 'false' };
        const { data } = await axios.get(`${process.env.BASE_API}api/stalker/instagram`, {
          params: paramsIg,
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: mintaStoriesIg ? 60000 : 30000,
          validateStatus: () => true,
        });
        const d = data?.result ?? data?.results;
        if (!data?.success || !d) {
          throw new Error(data?.message || 'Profil Instagram tidak ditemukan atau akun private.');
        }

        const { teksApi } = require('../../engine/htmlText');
        const numIg = (v) => Number(v || 0).toLocaleString('id-ID');
        const metaIg = d.metadata && typeof d.metadata === 'object' ? d.metadata : {};
        const followersIg = d.followers_formatted || metaIg.followers || numIg(d.followers);
        const followingIg = d.following_formatted || metaIg.following || numIg(d.following);
        const postsIg = d.posts_formatted || metaIg.posts || numIg(d.posts);
        const namaIg = teksApi(d.name || d.username || usernameIg);
        const usernameTampilIg = teksApi(d.username || usernameIg);
        const bioIg = teksApi(d.bio || metaIg.description || '');

        // Caption tetap memuat data penting karena WhatsApp membatasi caption
        // gambar. Poster memuat visual profil dan grid recent posts.
        let captionIg = `📸 *${namaIg}*\n`;
        captionIg += `@${usernameTampilIg}\n`;
        if (bioIg) captionIg += `\n${bioIg.slice(0, 180)}${bioIg.length > 180 ? '…' : ''}\n`;
        captionIg += `\n👥 ${followersIg} followers · ➡️ ${followingIg} following · 🖼️ ${postsIg} posts`;
        captionIg += `\n🔢 ${numIg(d.followers)} / ${numIg(d.following)} / ${numIg(d.posts)}`;
        if (metaIg.is_verified !== undefined) captionIg += `\n🛡️ Terverifikasi: ${metaIg.is_verified ? 'Ya' : 'Tidak'}`;
        const recentIg = Array.isArray(d.recent_posts) ? d.recent_posts : [];
        const jumlahRecentIg = Number(d.recent_posts_count) || recentIg.length;
        if (jumlahRecentIg) captionIg += `\n🆕 ${jumlahRecentIg} post terbaru ada di poster`;
        if (d.profile_url) captionIg += `\n🔗 ${d.profile_url}`;

        let posterIg = null;
        try {
          const { renderIg } = await import('../../igPoster.mjs');
          posterIg = await renderIg(d);
        } catch (ePosterIg) {
          console.warn('[stalkig] poster gagal, pakai avatar/caption:', ePosterIg.message);
        }

        if (posterIg) {
          const thumbPosterIg = await genThumbnail(posterIg, 'image/png', 96);
          await client.message.send(jid, {
            type: 'image', media: posterIg, mimetype: 'image/png', caption: captionIg,
            ...(thumbPosterIg ? { jpegThumbnail: thumbPosterIg } : {}),
          });
        } else {
          // Cadangan bila canvas/gambar bermasalah: avatar bila ada, otherwise teks.
          let avatarIg = null;
          if (d.avatar || metaIg.avatar) {
            try {
              const urlIg = String(d.avatar || metaIg.avatar).replace(/&amp;/g, '&');
              const resAvatarIg = await axios.get(urlIg, {
                responseType: 'arraybuffer', timeout: 15000,
                headers: { 'User-Agent': 'Mozilla/5.0' },
              });
              const buf = Buffer.from(resAvatarIg.data || []);
              if (buf.length > 500) avatarIg = { buf, ct: resAvatarIg.headers['content-type'] || 'image/jpeg' };
            } catch { /* fallback teks */ }
          }
          if (avatarIg) {
            const { buf, ct } = avatarIg;
            const { buf: mediaIg, ct: ctMediaIg } = await jpegkan(buf, ct);
            const thumbIg = await genThumbnail(mediaIg, ctMediaIg);
            await client.message.send(jid, {
              type: 'image', media: mediaIg, mimetype: ctMediaIg, caption: captionIg,
              ...(thumbIg ? { jpegThumbnail: thumbIg } : {}),
            });
          } else {
            await reply(captionIg);
          }
        }

        // Detail teks tetap dikirim sebagai pendamping poster: WhatsApp membatasi
        // caption gambar, sedangkan angka lengkap/metadata/story perlu tetap terbaca.
        let detailIg = `📋 *DETAIL PROFIL*\n\n`;
        detailIg += `👤 *Nama*\n${namaIg}\n\n`;
        detailIg += `🔗 *Username*\n@${usernameTampilIg}\n\n`;
        detailIg += `📝 *Bio*\n${bioIg || '_Tidak ada bio_'}\n\n`;
        detailIg += `┌─ *STATISTIK PROFIL* ─────────────\n`;
        detailIg += `│ 👥 Followers : *${followersIg}*\n`;
        detailIg += `│ ➡️ Following : *${followingIg}*\n`;
        detailIg += `│ 🖼️ Posts     : *${postsIg}*\n`;
        detailIg += `└──────────────────────────\n\n`;
        detailIg += `🔢 *ANGKA LENGKAP*\n`;
        detailIg += `• Followers: ${numIg(d.followers)}\n`;
        detailIg += `• Following: ${numIg(d.following)}\n`;
        detailIg += `• Posts: ${numIg(d.posts)}\n`;
        if (metaIg.is_verified !== undefined) detailIg += `\n🛡️ *INFO AKUN*\n• Terverifikasi: ${metaIg.is_verified ? 'Ya' : 'Tidak'}\n`;
        if (metaIg.has_posts_tab !== undefined) detailIg += `• Tab posts: ${metaIg.has_posts_tab ? 'Ada' : 'Tidak ada'}\n`;
        if (metaIg.has_stories_tab !== undefined) detailIg += `• Tab story: ${metaIg.has_stories_tab ? 'Ada' : 'Tidak ada'}\n`;
        if (metaIg.no_new_stories !== undefined) detailIg += `• Story baru: ${metaIg.no_new_stories ? 'Tidak ada' : 'Ada'}\n`;
        if (metaIg.viewer_profile_url) detailIg += `🔗 Viewer: ${metaIg.viewer_profile_url}\n`;
        if (d.profile_url) detailIg += `\n🔗 *Profil*\n${d.profile_url}\n`;
        detailIg += `\n📡 *Story*\n`;
        if (mintaStoriesIg) {
          detailIg += `Diminta: ya · Jumlah: ${Number(d.story_count) || (Array.isArray(d.stories) ? d.stories.length : 0)} · Status: ${d.stories_status || 'tidak diketahui'}`;
        } else {
          detailIg += `_Tidak diminta. Tambahkan *story* di akhir perintah untuk memeriksa._`;
        }
        await reply(detailIg);

        // Tautan setiap recent post tetap dikirim sebagai teks agar tidak hilang
        // ketika poster digunakan. Maksimal 5 sesuai data API.
        if (recentIg.length) {
          let daftarPostIg = `🆕 *${jumlahRecentIg} POST TERBARU @${usernameTampilIg}*`;
          recentIg.slice(0, 5).forEach((postIg, indexIg) => {
            const jenisIg = postIg?.product_type || postIg?.type || 'post';
            const captionPostIg = teksApi(postIg?.caption || '');
            daftarPostIg += `\n\n*${indexIg + 1}. ${jenisIg}*`;
            if (captionPostIg) daftarPostIg += `\n_${captionPostIg.slice(0, 160)}${captionPostIg.length > 160 ? '…' : ''}_`;
            if (postIg?.url) daftarPostIg += `\n🔗 ${postIg.url}`;
          });
          await reply(daftarPostIg);
        }

        // Story opsional, maksimal 3 media.
        if (mintaStoriesIg) {
          const storiesIg = Array.isArray(d.stories) ? d.stories : [];
          if (!storiesIg.length) {
            const statusIg = d.stories_status || 'unavailable';
            const detailIg = d.stories_error ? ` _(${String(d.stories_error).slice(0, 100)})_` : '';
            await reply(`ℹ️ Story @${usernameTampilIg} tidak tersedia/status: *${statusIg}*.${detailIg}`);
          } else {
            await reply(`📖 Ditemukan *${storiesIg.length}* story @${usernameTampilIg}. Mengirim maksimal 3 media.`);
            let terkirimIg = 0;
            for (const storyIg of storiesIg.slice(0, 3)) {
              const urlStoryIg = storyIg?.url || storyIg?.image || storyIg?.video || storyIg?.media_url || storyIg?.download_url;
              if (!urlStoryIg || typeof urlStoryIg !== 'string') continue;
              const isVideoIg = storyIg?.type === 'video' || storyIg?.is_video || /\.mp4(\?|$)/i.test(urlStoryIg);
              try {
                const resStoryIg = await axios.get(String(urlStoryIg).replace(/&amp;/g, '&'), {
                  responseType: 'arraybuffer', timeout: 20000,
                  headers: { 'User-Agent': 'Mozilla/5.0' },
                });
                const bufStoryIg = Buffer.from(resStoryIg.data || []);
                if (bufStoryIg.length < 500) continue;
                const ctStoryIg = resStoryIg.headers['content-type'] || (isVideoIg ? 'video/mp4' : 'image/jpeg');
                if (isVideoIg || /^video\//i.test(ctStoryIg)) {
                  await client.message.send(jid, { type: 'video', media: bufStoryIg, mimetype: 'video/mp4', caption: `Story @${usernameTampilIg}` });
                } else {
                  const { buf: mediaStoryIg, ct: ctMediaStoryIg } = await jpegkan(bufStoryIg, ctStoryIg);
                  const thumbStoryIg = await genThumbnail(mediaStoryIg, ctMediaStoryIg);
                  await client.message.send(jid, {
                    type: 'image', media: mediaStoryIg, mimetype: ctMediaStoryIg,
                    caption: `Story @${usernameTampilIg}`,
                    ...(thumbStoryIg ? { jpegThumbnail: thumbStoryIg } : {}),
                  });
                }
                terkirimIg++;
              } catch (eStoryIg) {
                console.warn('[stalkig] story dilewati:', eStoryIg.message);
              }
            }
            if (!terkirimIg) await reply('❌ Media story ditemukan, tetapi tidak bisa diunduh.');
          }
        }

        await react(mess.reactSuccess);
      } catch (e) {
        await react(mess.reactError);
        await reply(`${mess.error}\n${rapikanError(e)}`);
      }
      return true;
    }

    // ── chess — Stalk Chess.com Profile ──────────────────────────────────────
    case 'chess':
    case 'stalkchess': {
      const username = args[0];
      if (!username) { await reply(T('tools.chess.pakai', { p })); return true; }
      try {
        await react(mess.reactLoading);
        const axios = require('axios');
        const { data } = await axios.get(`${process.env.BASE_API}api/stalker/chess`, {
          params: { username }, headers: { 'X-API-Key': process.env.KEY_API }, timeout: 15000,
        });
        const d = (data?.result ?? data?.results);
        if (!d) throw new Error(T('tools.err.user_tidak_ada'));
        const r = d.ratings || {};
        let text = T('tools.chess.judul');
        text += T('tools.stalk.username', { isi: d.username });
        if (d.name) text += T('tools.stalk.nama', { isi: d.name });
        if (d.title) text += T('tools.chess.title', { isi: d.title });
        if (d.location) text += T('tools.github.lokasi', { isi: d.location });
        text += T('tools.stalk.followers', { isi: (d.followers || 0).toLocaleString() });
        text += T('tools.chess.joined', { isi: d.joined || '-' });
        text += T('tools.chess.last_online', { isi: d.last_online || '-' });
        if (r.chess_blitz?.last?.rating) text += T('tools.chess.blitz', { isi: r.chess_blitz.last.rating });
        if (r.chess_rapid?.last?.rating) text += T('tools.chess.rapid', { isi: r.chess_rapid.last.rating });
        if (r.chess_bullet?.last?.rating) text += T('tools.chess.bullet', { isi: r.chess_bullet.last.rating });
        if (d.url) text += `🔗 ${d.url}\n`;
        if (d.avatar) {
          const res = await axios.get(d.avatar, { responseType: 'arraybuffer', timeout: 15000 });
          await client.message.send(jid, { type: 'image', media: Buffer.from(res.data), mimetype: 'image/png', caption: text.trim() });
        } else {
          await reply(text.trim());
        }
        await react(mess.reactSuccess);
      } catch (e) { await react(mess.reactError); await reply(`${mess.error}
${rapikanError(e)}`); }
      return true;
    }

    // ── kuaishou — Kuaishou Downloader ───────────────────────────────────────
    case 'kuaishou':
    case 'kwai':
    case 'kuaishoudl': {
      const url = args[0];
      if (!url) {
        await reply(T('tools.kuaishou.link', { p }));
        return true;
      }
      try {
        const axios = require('axios');
        await react(mess.reactLoading);
        const { data } = await axios.get(`${process.env.BASE_API}api/download/kuaishou`, {
          params: { url },
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 30000,
        });
        const videos = (data?.result ?? data?.results)?.videos;
        if (!videos || !videos.length) throw new Error(T('tools.err.video_api_kosong'));
        await react(mess.reactSuccess);
        const v = videos[0];
        const dlUrl = v.url || v.download_url || v;
        const res = await axios.get(dlUrl, { responseType: 'arraybuffer', timeout: 90000 });
        const title = (data?.result ?? data?.results)?.title || '';
        const thumb = await genThumbnail(Buffer.from(res.data), 'video/mp4');
        await client.message.send(jid, {
          type: 'video', media: Buffer.from(res.data), mimetype: 'video/mp4',
          caption: T('tools.kuaishou.caption', { judul: title ? `\n${title}` : '' }),
          ...(thumb ? { jpegThumbnail: thumb } : {}),
        });
      } catch (e) {
        await react(mess.reactError);
        await reply(T('tools.kuaishou.gagal', { err: rapikanError(e) }));
      }
      return true;
    }

    // ════════════════════════════════════════════════════════════════════════
    // RANDOM COMMANDS
    // ════════════════════════════════════════════════════════════════════════

    // ── aceh — Kata Bijak Aceh ───────────────────────────────────────────────
    case 'aceh':
    case 'kataaceh': {
      try {
        const axios = require('axios');
        await react(mess.reactLoading);
        const { data } = await axios.get(`${process.env.BASE_API}api/random/aceh`, {
          headers: { 'X-API-Key': process.env.KEY_API }, timeout: 15000,
        });
        const r = (data?.result ?? data?.results);
        await react(mess.reactSuccess);
        await reply(T('tools.aceh.judul', { kata: r?.kata, arti: r?.arti }));
      } catch (e) {
        await react(mess.reactError);
        await reply(T('tools.aceh.gagal', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── batak — Kata Bijak Batak ─────────────────────────────────────────────
    case 'batak':
    case 'katabatak': {
      try {
        const axios = require('axios');
        await react(mess.reactLoading);
        const { data } = await axios.get(`${process.env.BASE_API}api/random/batak`, {
          headers: { 'X-API-Key': process.env.KEY_API }, timeout: 15000,
        });
        const r = (data?.result ?? data?.results);
        await react(mess.reactSuccess);
        await reply(T('tools.batak.judul', { isi: r }));
      } catch (e) {
        await react(mess.reactError);
        await reply(T('tools.batak.gagal', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── bijak — Kata Bijak ───────────────────────────────────────────────────
    case 'bijak':
    case 'kataBijak': {
      try {
        const axios = require('axios');
        await react(mess.reactLoading);
        const { data } = await axios.get(`${process.env.BASE_API}api/random/bijak`, {
          headers: { 'X-API-Key': process.env.KEY_API }, timeout: 15000,
        });
        const r = (data?.result ?? data?.results);
        await react(mess.reactSuccess);
        await reply(T('tools.bijak.judul', { kata: r?.kata, penulis: r?.penulis ? `\n\n— ${r.penulis}` : '' }));
      } catch (e) {
        await react(mess.reactError);
        await reply(T('tools.bijak.gagal', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── china — Peribahasa China ─────────────────────────────────────────────
    case 'china':
    case 'peribahasa china':
    case 'katachina': {
      try {
        const axios = require('axios');
        await react(mess.reactLoading);
        const { data } = await axios.get(`${process.env.BASE_API}api/random/china`, {
          headers: { 'X-API-Key': process.env.KEY_API }, timeout: 15000,
        });
        const r = (data?.result ?? data?.results);
        await react(mess.reactSuccess);
        await reply(T('tools.china.judul', { china: r?.china, latin: r?.latin, arti: r?.arti }));
      } catch (e) {
        await react(mess.reactError);
        await reply(T('tools.china.gagal', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── dare — Dare/Tantangan ────────────────────────────────────────────────
    case 'dare':
    case 'tantangan': {
      // Tantangan versi digital: bisa dikerjakan lewat chat, tanpa teman offline.
      const { pilih: pilihTod } = require('../../config/tod');
      await reply(`🔥 *DARE*\n\n${pilihTod('dare')}\n\n_Kirim buktinya di chat ya._`);
      return true;
    }

    // ── fakta — Fakta Unik ───────────────────────────────────────────────────
    case 'fakta':
    case 'faktaunik': {
      try {
        const axios = require('axios');
        await react(mess.reactLoading);
        const { data } = await axios.get(`${process.env.BASE_API}api/random/fakta`, {
          headers: { 'X-API-Key': process.env.KEY_API }, timeout: 15000,
        });
        const r = (data?.result ?? data?.results);
        await react(mess.reactSuccess);
        await reply(T('tools.fakta.judul', { isi: r }));
      } catch (e) {
        await react(mess.reactError);
        await reply(T('tools.fakta.gagal', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── fiersa — Quotes Fiersa Besari ────────────────────────────────────────
    case 'fiersa':
    case 'fiersabesari': {
      try {
        const axios = require('axios');
        await react(mess.reactLoading);
        const { data } = await axios.get(`${process.env.BASE_API}api/random/fiersa`, {
          headers: { 'X-API-Key': process.env.KEY_API }, timeout: 15000,
        });
        const r = (data?.result ?? data?.results);
        await react(mess.reactSuccess);
        await reply(T('tools.fiersa.judul', { isi: r }));
      } catch (e) {
        await react(mess.reactError);
        await reply(T('tools.fiersa.gagal', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── jawa — Pepatah Jawa ──────────────────────────────────────────────────
    case 'jawa':
    case 'pepatahjawa':
    case 'katajawa': {
      try {
        const axios = require('axios');
        await react(mess.reactLoading);
        const { data } = await axios.get(`${process.env.BASE_API}api/random/jawa`, {
          headers: { 'X-API-Key': process.env.KEY_API }, timeout: 15000,
        });
        const r = (data?.result ?? data?.results);
        await react(mess.reactSuccess);
        await reply(T('tools.jawa.judul', { jenis: r?.jenis ? ` _(${r.jenis})_` : '', kata: r?.kata, arti: r?.arti }));
      } catch (e) {
        await react(mess.reactError);
        await reply(T('tools.jawa.gagal', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── katabucin — Kata Bucin ───────────────────────────────────────────────
    case 'katabucin':
    case 'bucin': {
      try {
        const axios = require('axios');
        await react(mess.reactLoading);
        const { data } = await axios.get(`${process.env.BASE_API}api/random/katabucin`, {
          headers: { 'X-API-Key': process.env.KEY_API }, timeout: 15000,
        });
        const r = (data?.result ?? data?.results);
        await react(mess.reactSuccess);
        const txt = r?.indonesia
          ? T('tools.bucin.judul', { isi: r.indonesia, jawa: r?.jawa ? `\n\n☕ _${r.jawa}_` : '' })
          : T('tools.bucin.judul_plain', { isi: r });
        await reply(txt);
      } catch (e) {
        await react(mess.reactError);
        await reply(T('tools.bucin.gagal', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── katasore — Kata Sore ─────────────────────────────────────────────────
    case 'katasore':
    case 'sore': {
      try {
        const axios = require('axios');
        await react(mess.reactLoading);
        const { data } = await axios.get(`${process.env.BASE_API}api/random/katasore`, {
          headers: { 'X-API-Key': process.env.KEY_API }, timeout: 15000,
        });
        const r = (data?.result ?? data?.results);
        await react(mess.reactSuccess);
        await reply(T('tools.sore.judul', { isi: r }));
      } catch (e) {
        await react(mess.reactError);
        await reply(T('tools.sore.gagal', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── minangkabau — Kata Minangkabau ───────────────────────────────────────
    case 'minangkabau':
    case 'minang':
    case 'kataminang': {
      try {
        const axios = require('axios');
        await react(mess.reactLoading);
        const { data } = await axios.get(`${process.env.BASE_API}api/random/minangkabau`, {
          headers: { 'X-API-Key': process.env.KEY_API }, timeout: 15000,
        });
        const r = (data?.result ?? data?.results);
        await react(mess.reactSuccess);
        await reply(T('tools.minang.judul', { kata: r?.kata, arti: r?.arti }));
      } catch (e) {
        await react(mess.reactError);
        await reply(T('tools.minang.gagal', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── motivasi — Kata Motivasi ─────────────────────────────────────────────
    case 'motivasi':
    case 'katamotivasi': {
      try {
        const axios = require('axios');
        await react(mess.reactLoading);
        const { data } = await axios.get(`${process.env.BASE_API}api/random/motivasi`, {
          headers: { 'X-API-Key': process.env.KEY_API }, timeout: 15000,
        });
        const r = (data?.result ?? data?.results);
        await react(mess.reactSuccess);
        await reply(T('tools.motivasi.judul', { isi: r }));
      } catch (e) {
        await react(mess.reactError);
        await reply(T('tools.motivasi.gagal', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── ngeles — Kata Ngeles ─────────────────────────────────────────────────
    case 'ngeles':
    case 'alasan': {
      try {
        const axios = require('axios');
        await react(mess.reactLoading);
        const { data } = await axios.get(`${process.env.BASE_API}api/random/ngeles`, {
          headers: { 'X-API-Key': process.env.KEY_API }, timeout: 15000,
        });
        const r = (data?.result ?? data?.results);
        await react(mess.reactSuccess);
        await reply(T('tools.ngeles.judul', { isi: r?.kata || r }));
      } catch (e) {
        await react(mess.reactError);
        await reply(T('tools.ngeles.gagal', { err: rapikanError(e) }));
      }
      return true;
    }

    default:
      return false;
  }
};

// Diekspor biar tesnya pakai logika yang sama, bukan salinan yang bisa melenceng.
module.exports.pickTopVideos = pickTopVideos;
module.exports.keyMatch      = keyMatch;

// Command yang kena limit untuk user biasa
module.exports.limitedCmds = new Set([
  'sticker','s','wm','poll','readmore','base64','kalkulator','removebg','rbg',
  'market','saham','crypto','koin','forex','kurs','emas','gold','xau','silver',
  'pick','tourl','upload','pay','rvo','readviewonce','readvo',
  'tovn','2vo','tomp3','todoc',
  'tanyaimg','chatgpt','gpt','resetgpt','gemini','resetgemini','toghibli','ghibli','ai','deepai','resetdeepai',
  // downloader commands
  'mediafire','mfdl',
  'likee','likeedl',
  'moddroid','moddroiddl',
  'facebook','fbdl','fb',
  'tgsticker','telesticker','stele',
  'spotifydl',
  'soundcloud','scdl',
  'sfilemobi','sfile',
  'sfileco',
  'reddit','redditdl',
  'twitter','twit','xdl',
  'tiktok','tiktokdl','ttdl','tt',
  'pindl',
  'threads','threadsdl',
  'youtube','ytdl','yt','ytmp4','ytmp3',
  'gdrive','gdrivedl',
  'instagram','igdl','ig',
  'kuaishou','kwai','kuaishoudl',
  // RPG: tambang, craft, kejahatan
  'tambang','kebon','tebang','bahan','craft',
  'skill','penjara','bebaskan','copet','rampok',
]);
