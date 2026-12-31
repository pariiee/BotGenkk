'use strict';

/**
 * engine/sekaliLihat.js
 * Penyimpanan media pesan sekali-lihat (view once).
 *
 * Kenapa perlu: WhatsApp mengosongkan salinan quote pesan sekali-lihat
 * (`contextInfo.quotedMessage` cuma berisi `viewOnce`, `scanLengths`, `annotations` —
 * tanpa `url`/`mediaKey`/`directPath`), dan blob medianya dihapus begitu pesannya
 * dibuka. Jadi media harus diselamatkan SAAT PESANNYA MASUK, bukan nanti saat user
 * mengetik `.rvo`.
 *
 * Batasnya sengaja ketat: RAM bot tidak boleh digemukkan video besar.
 */

const crypto = require('crypto');

const CACHE = new Map();             // <id pesan> -> { buffer, mimetype, tipe, pada }
const MAKS_ENTRI = 10;
const MAKS_BYTE = 6 * 1024 * 1024;
const DBG = process.env.RVO_DEBUG === '1';

const TIPE_MEDIA = ['imageMessage', 'videoMessage', 'audioMessage', 'documentMessage',
  'stickerMessage', 'ptvMessage'];
const BUNGKUS = ['viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension',
  'ephemeralMessage', 'documentWithCaptionMessage', 'spoilerMessage',
  'associatedChildMessage', 'deviceSentMessage', 'editedMessage',
  'groupMentionedMessage', 'limitSharingMessage', 'botInvokeMessage',
  'botForwardedMessage', 'groupStatusMessage', 'groupStatusMessageV2',
  'groupStatusMentionMessage'];
// Bungkus yang menandakan pesan sekali-lihat: sebagian kiriman tidak menyetel
// `viewOnce` di node medianya, jadi bungkusnya juga dipakai sebagai penanda.
const BUNGKUS_SEKALI_LIHAT = ['viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension'];

/** Ada bungkus sekali-lihat di lapisan mana pun (bisa tersarang di wrapper lain). */
function adaBungkusSekaliLihat(konten) {
  let isi = konten;
  for (let i = 0; i < 10 && isi && typeof isi === 'object'; i++) {
    if (BUNGKUS_SEKALI_LIHAT.some((b) => isi?.[b]?.message || isi?.[b])) return true;
    const k = Object.keys(isi).find((x) => BUNGKUS.includes(x));
    if (!k || !isi[k]?.message) break;
    isi = isi[k].message;
  }
  return false;
}

/** Buka bungkus view-once/ephemeral berlapis pada konten pesan. */
function buka(c) {
  let isi = c;
  for (let i = 0; i < 5 && isi; i++) {
    const k = Object.keys(isi).find((x) => BUNGKUS.includes(x));
    if (!k || !isi[k]?.message) break;
    isi = isi[k].message;
  }
  return isi;
}

/**
 * Node media di dalam konten pesan (setelah bungkusnya dibuka).
 * @returns {{tipe: string, node: object, adaBungkus: boolean}|null}
 */
function nodeMedia(konten) {
  const adaBungkus = adaBungkusSekaliLihat(konten);
  const isi = buka(konten);
  const tipe = TIPE_MEDIA.find((t) => isi?.[t]);
  return tipe ? { tipe, node: isi[tipe], adaBungkus } : null;
}

/** True kalau ada tanda sekali-lihat di mana pun (bungkus atau flag `viewOnce`). */
function adaTandaSekaliLihat(konten) {
  if (!konten) return false;
  if (adaBungkusSekaliLihat(konten)) return true;
  const isi = buka(konten) || {};
  return TIPE_MEDIA.some((t) => isi?.[t]?.viewOnce);
}

function panjangMediaKey(node) {
  const mk = node?.mediaKey;
  if (!mk) return 0;
  if (mk instanceof Uint8Array) return mk.length;
  if (typeof mk === 'string') return mk.length;
  if (typeof mk === 'object') return Object.keys(mk).length;
  return -1;
}

/** Ringkasan satu baris bentuk node — buat log, bukan buat logika. */
function ringkas(media) {
  if (!media) return 'tanpa-media';
  const { tipe, node, adaBungkus } = media;
  return [
    tipe,
    `bungkus=${adaBungkus}`,
    `viewOnce=${node?.viewOnce === true}`,
    `directPath=${typeof node?.directPath}${node?.directPath ? `(${String(node.directPath).length})` : ''}`,
    `mediaKey=${node?.mediaKey?.constructor?.name || typeof node?.mediaKey}:${panjangMediaKey(node)}`,
    `fileLength=${node?.fileLength ?? '-'}`,
  ].join(' ');
}

// ─── Dekripsi media langsung (port dari plugin RVO Baileys) ──────────────────
// Sebagian pesan sekali-lihat ditolak jalur unduh zapo (mis. bungkus view-once
// ber-caption), padahal node medianya masih membawa mediaKey + directPath.
// Jalur ini mengunduh sendiri dari CDN WhatsApp lalu mendekripsi tanpa bantuan
// zapo, jadi tidak tergantung bentuk bungkus pesan.
const MEDIA_CDN_ORIGIN = 'https://mmg.whatsapp.net';
const HKDF_INFO_MEDIA = {
  imageMessage: 'WhatsApp Image Keys',
  videoMessage: 'WhatsApp Video Keys',
  audioMessage: 'WhatsApp Audio Keys',
  ptvMessage: 'WhatsApp Video Keys',
  documentMessage: 'WhatsApp Document Keys',
  stickerMessage: 'WhatsApp Image Keys',
};

function keBuffer(nilai) {
  if (!nilai) return null;
  if (Buffer.isBuffer(nilai)) return nilai;
  if (nilai instanceof Uint8Array) return Buffer.from(nilai);
  if (Array.isArray(nilai)) return Buffer.from(nilai);
  if (typeof nilai === 'string') {
    try { return Buffer.from(nilai, 'base64'); } catch (_) { return null; }
  }
  if (nilai?.type === 'Buffer') {
    if (typeof nilai.data === 'string') return Buffer.from(nilai.data, 'base64');
    if (Array.isArray(nilai.data)) return Buffer.from(nilai.data);
  }
  if (typeof nilai === 'object') {
    const kunci = Object.keys(nilai);
    if (kunci.length > 0 && kunci.every((k) => /^\d+$/.test(k))) {
      return Buffer.from(kunci.sort((a, b) => Number(a) - Number(b)).map((k) => Number(nilai[k])));
    }
  }
  return null;
}

/** Dekripsi payload terenkripsi WhatsApp: 10 byte terakhir = HMAC-SHA256. */
function dekripsiPayload(encPayload, mediaKey, tipe) {
  const info = HKDF_INFO_MEDIA[tipe] || HKDF_INFO_MEDIA.imageMessage;
  const expanded = Buffer.from(crypto.hkdfSync(
    'sha256', mediaKey, Buffer.alloc(0), Buffer.from(info, 'utf8'), 112
  ));
  const iv = expanded.subarray(0, 16);
  const cipherKey = expanded.subarray(16, 48);
  const macKey = expanded.subarray(48, 80);

  if (!encPayload || encPayload.length <= 10) throw new Error('payload terenkripsi kosong');
  const body = encPayload.subarray(0, encPayload.length - 10);
  const mac = encPayload.subarray(encPayload.length - 10);
  const expected = crypto.createHmac('sha256', macKey).update(iv).update(body).digest().subarray(0, 10);
  if (mac.length !== 10 || !crypto.timingSafeEqual(mac, expected)) throw new Error('MAC tidak cocok');

  const d = crypto.createDecipheriv('aes-256-cbc', cipherKey, iv);
  return Buffer.concat([d.update(body), d.final()]);
}

/** Unduh media dari CDN WhatsApp lalu dekripsi langsung ke Buffer. */
async function dekripsiMediaLangsung(node, tipe) {
  const mediaKey = keBuffer(node?.mediaKey);
  if (!mediaKey || mediaKey.length === 0) throw new Error('mediaKey tidak tersedia');

  const urls = [];
  if (typeof node?.url === 'string' && /^https?:\/\//i.test(node.url)) urls.push(node.url);
  if (typeof node?.directPath === 'string' && node.directPath.trim()) {
    const dp = node.directPath.trim();
    const u = dp.startsWith('http') ? dp : `${MEDIA_CDN_ORIGIN}${dp.startsWith('/') ? '' : '/'}${dp}`;
    if (!urls.includes(u)) urls.push(u);
  }
  if (!urls.length) throw new Error('directPath/url kosong');

  const galat = [];
  for (const u of urls) {
    try {
      const res = await fetch(u, {
        signal: AbortSignal.timeout(30000),
        headers: { Origin: 'https://web.whatsapp.com' },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const enc = Buffer.from(await res.arrayBuffer());
      if (enc.length > MAKS_BYTE + 64) throw new Error('melebihi batas ukuran');
      return dekripsiPayload(enc, mediaKey, tipe);
    } catch (e) {
      galat.push(`${String(u).slice(0, 60)}: ${e?.message || e}`);
    }
  }
  throw new Error(galat.join(' | ') || 'gagal unduh langsung');
}

/**
 * Unduh + simpan media sekali-lihat. `pesan` = objek bergaya pesan masuk
 * (`{ key: { id }, message }`). Aman dipanggil untuk pesan apa pun: pesan biasa
 * langsung diabaikan. Tidak pernah melempar.
 *
 * @returns {Promise<boolean>} true kalau medianya berhasil disimpan.
 */
async function tangkap(adapter, pesan, log = console) {
  const id = pesan?.key?.id;
  if (!id) return false;

  const konten = pesan?.message;
  let media = null;
  try {
    if (process.env.RVO_DUMP === '1') {
      let j = '';
      try { j = JSON.stringify(konten); } catch { j = '<tak-bisa-dijson>'; }
      log.log?.(`[rvo:dump] id=${id} fromMe=${pesan?.key?.fromMe === true} keys=${Object.keys(konten || {}).join(',')} len=${j.length} json=${j.slice(0, 700)}`);
    }
    media = nodeMedia(konten);

    if (DBG && (media || adaTandaSekaliLihat(konten))) {
      log.log?.(`[rvo:dbg] masuk id=${id} kunci=${Object.keys(konten || {}).join(',')} ${ringkas(media)}`);
    }

    if (!media) return false;
    if (!(media.node?.viewOnce || media.adaBungkus)) return false;
    if (CACHE.has(id)) return false;
    // fileLength boleh kosong di sebagian kiriman; kalau ada dan jelas kegedean, skip.
    if (Number(media.node.fileLength || 0) > MAKS_BYTE) {
      log.log?.(`[rvo] skip id=${id}: ${(Number(media.node.fileLength) / 1024 / 1024).toFixed(1)}MB di atas batas`);
      return false;
    }

    // Kirim HANYA node medianya yang sudah dibuka bungkusnya. zapo menyelesaikan
    // sendiri pembungkusan pesan masuk, tapi daftar bungkusnya tidak punya
    // `viewOnceMessageV2Extension` — pesan sekali-lihat ber-caption berhenti di
    // situ dan zapo melempar "message has no downloadable media". Bentuk ini juga
    // tidak membawa `rawNode`, jadi jalur unduh zapo memakai `message` apa adanya.
    const permintaan = { message: { [media.tipe]: media.node } };
    let buf = null;
    try {
      buf = await adapter?.message?.downloadBytes?.(permintaan);
    } catch (e) {
      if (DBG) log.warn?.(`[rvo] downloadBytes gagal: ${e?.message || e}`);
    }
    if (!buf?.length) {
      // Fallback: unduh + dekripsi langsung dari directPath/url tanpa jalur
      // media zapo. Menutup kasus zapo menolak bentuk node (bungkus view-once
      // ber-caption) saat node masih membawa mediaKey & directPath.
      try {
        buf = await dekripsiMediaLangsung(media.node, media.tipe);
        if (buf?.length) log.log?.(`[rvo] media diselamatkan via dekripsi langsung (${media.tipe})`);
      } catch (e) {
        log.warn?.(`[rvo] gagal menyelamatkan id=${id}: unduh & dekripsi langsung gagal: ${e?.message || e} | ${ringkas(media)}`);
        return false;
      }
    }
    if (!buf?.length) {
      log.warn?.(`[rvo] gagal menyelamatkan id=${id}: hasil unduh kosong | ${ringkas(media)}`);
      return false;
    }
    if (buf.length > MAKS_BYTE) {
      log.warn?.(`[rvo] gagal menyelamatkan id=${id}: ${(buf.length / 1024 / 1024).toFixed(1)}MB di atas batas`);
      return false;
    }

    CACHE.set(id, {
      buffer: buf,
      mimetype: media.node.mimetype || '',
      tipe: media.tipe,
      pada: Date.now(),
    });
    while (CACHE.size > MAKS_ENTRI) CACHE.delete(CACHE.keys().next().value);
    log.log?.(`[rvo] media sekali-lihat diselamatkan (${media.tipe}, ${(buf.length / 1024).toFixed(0)}KB, id ${String(id).slice(-6)})`);
    return true;
  } catch (e) {
    log.warn?.(`[rvo] gagal menyelamatkan id=${id}: ${e?.message || e} | ${ringkas(media)}`);
    return false;
  }
}

/**
 * Simpan dari konten yang sudah didekripsi tapi tidak pernah dipancarkan zapo
 * sebagai event `message`. `id` = stanza id pesan asli (bukan id event), karena
 * itulah yang dipakai `contextInfo.stanzaId` saat `.rvo` membalas.
 */
async function tangkapMentah(adapter, konten, id, log = console) {
  return tangkap(adapter, { key: { id }, message: konten }, log);
}

/** Simpan manual hasil ekstraksi (mis. hasil minta ulang placeholder dari WhatsApp). */
function simpan(id, data) {
  if (!id || !data?.buffer?.length) return;
  CACHE.set(id, {
    buffer: data.buffer,
    mimetype: data.mimetype || '',
    tipe: data.tipe || 'imageMessage',
    pada: Date.now(),
  });
  while (CACHE.size > MAKS_ENTRI) CACHE.delete(CACHE.keys().next().value);
}

/** Media tersimpan untuk id pesan tertentu, atau null. */
function ambil(id) {
  return (id && CACHE.get(id)) || null;
}

/** Id yang sedang tersimpan — dipakai saat `.rvo` meleset, biar kelihatan bedanya. */
function daftarId() {
  return Array.from(CACHE.keys());
}

module.exports = { tangkap, tangkapMentah, simpan, ambil, daftarId, buka, nodeMedia, CACHE, TIPE_MEDIA,
  adaTandaSekaliLihat, dekripsiMediaLangsung, dekripsiPayload };
