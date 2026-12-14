// Cache referensi audio stiker bersuara (sound sticker).
//
// Kenapa perlu: salinan pesan di `contextInfo.quotedMessage` dari WhatsApp TIDAK
// membawa `audioMessage` (terbukti di produksi 2026-12-14 — quoted sticker cuma
// punya url/mediaKey/fileSha256, tanpa audio). Jadi `.wm` yang di-reply ke
// stiker bersuara kehilangan audionya. Solusinya: setiap stiker bersuara yang
// kita lihat (masuk, atau kita kirim sendiri lewat `.sa`) dicatat audio ref-nya
// di sini.
//
// Kuncinya sidik jari stiker (`fileSha256`), BUKAN id pesan: id berbeda antar
// perangkat/salinan quote, sedangkan bytes stikernya selalu sama.
const fs   = require('fs');
const path = require('path');

const FILE = path.resolve(__dirname, '../plugins/data/stiker-audio.json');
const MAKS = 300;               // entri
const UMUR = 14 * 86400 * 1000; // 14 hari

const b64   = (v) => (v ? Buffer.from(v).toString('base64') : undefined);
const keBuf = (v) => (typeof v === 'string' ? Buffer.from(v, 'base64') : v);

function muat() {
  try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return {}; }
}

function kunci(sticker) {
  const sha = sticker?.fileSha256 || sticker?.fileEncSha256;
  return sha ? Buffer.from(sha).toString('base64') : null;
}

/** Ambil `stickerMessage` yang punya audio, dari wadah atau polos. */
function dariKonten(m) {
  const bungkus = m?.audioStickerMessage;
  const dalam   = bungkus ? (bungkus.message || bungkus) : m;
  const st      = dalam?.stickerMessage;
  return st && st.audioMessage ? st : null;
}

function simpan(sticker, audio) {
  try {
    const k = kunci(sticker);
    if (!k || !audio?.directPath || !audio?.mediaKey) return false;
    const db = muat();
    db[k] = {
      at: Date.now(),
      mimetype: audio.mimetype || 'audio/ogg; codecs=opus',
      ptt: audio.ptt === true,
      seconds: Number(audio.seconds) || undefined,
      streamingSidecar: audio.streamingSidecar ? b64(audio.streamingSidecar) : undefined,
      waveform: audio.waveform ? b64(audio.waveform) : undefined,
      audio: {
        url: audio.url,
        directPath: audio.directPath,
        mediaKey: b64(audio.mediaKey),
        fileEncSha256: b64(audio.fileEncSha256),
        fileSha256: b64(audio.fileSha256),
        fileLength: Number(audio.fileLength) || 0,
        mediaKeyTimestamp: Number(audio.mediaKeyTimestamp) || undefined,
      },
    };
    const ids = Object.keys(db);
    if (ids.length > MAKS) for (const x of ids.slice(0, ids.length - MAKS)) delete db[x];
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify(db));
    return true;
  } catch { return false; }
}

/** Balikin referensi audio siap-download (field `audioMessage`), atau null. */
function ambil(sticker) {
  try {
    const k = kunci(sticker);
    if (!k) return null;
    const e = muat()[k];
    if (!e || Date.now() - e.at > UMUR) return null;
    return {
      url: e.audio.url,
      directPath: e.audio.directPath,
      mediaKey: keBuf(e.audio.mediaKey),
      fileEncSha256: keBuf(e.audio.fileEncSha256),
      fileSha256: keBuf(e.audio.fileSha256),
      fileLength: e.audio.fileLength,
      mediaKeyTimestamp: e.audio.mediaKeyTimestamp,
      mimetype: e.mimetype,
      ptt: e.ptt === true,
      seconds: e.seconds,
      ...(e.streamingSidecar ? { streamingSidecar: keBuf(e.streamingSidecar) } : {}),
      ...(e.waveform ? { waveform: keBuf(e.waveform) } : {}),
    };
  } catch { return null; }
}

module.exports = { simpan, ambil, dariKonten, kunci, FILE };
