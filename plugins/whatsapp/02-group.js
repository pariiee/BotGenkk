'use strict';

/**
 * plugins/02-group.js
 * Commands: tagall, tagadmin, tagme, hidetag, kick, kickall, promote, demote,
 *           open, close, mute (bisukan bot), unmute, listmute,
 *           setname, setdesc, link,
 *           groupinfo, idgc, leavegc, listadmin, pp/getpp, getppgc, totag,
 *           delete, cekasalmember, absen, mulaiabsen, cekabsen, hapusabsen,
 *           afk, listafk, topchat, acc (setujui permintaan gabung)
 */

const { rapikanError } = require('../../engine/pesanError');
const { daftarOwner } = require('../../engine/owner');
const { randomBytes } = require('crypto');
const { getMuteGrup, setMuteGrup, daftarMuteGrup } = require('../../config/globalSettings');
const mess             = require('../../config/mess');
const proteksi         = require('./06-proteksi');
const { lidToPn, lidToPnAsync, bare, toPn, mentionsForChat } = require('../../engine/jid');
const { genThumbnail } = require('../../engine/thumbnail');
const { catatan } = require('../../engine/template');

// Ambil gambar PP dari url WA (CDN-nya suka balikin HTML kalau link expired).
// Return Buffer kalau beneran gambar, null kalau enggak — biar caller bisa bilang
// "PP nggak ada" daripada ngirim sampah/PP default palsu.
async function fetchImageBuffer(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) return null;
    const type = res.headers.get('content-type') || '';
    if (type && !type.startsWith('image/')) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.length ? buf : null;
  } catch { return null; }
}

// In-memory stores (replace with DB for persistence across restarts)
const absenStore      = new Map(); // groupJid -> { title, members: Set<jid> }
const afkStore        = new Map(); // jid -> { reason, since }
const topchatStore    = new Map(); // groupJid -> Map<jid, count>
const topchatKuota    = new Map(); // "<nomor>|<YYYY-MM-DD>" -> jumlah .topchat hari ini (limit 3/hari)
const topchatNama     = new Map(); // groupJid -> Map<num, pushName> (nama nempel waktu pesan masuk)
const msgStore        = new Map(); // remoteJid|id -> event (untuk antidelete)
const fs              = require('fs');
const path            = require('path');
const os              = require('os');
const { execFileSync } = require('child_process');

// Pesan yang BOT kirim sendiri nggak pernah lewat jalur pesan masuk (engine
// skip `fromMe` di line ~477), jadi store-nya cuma keisi pesan orang lain —
// padahal yang paling sering dihapus justru balasan bot. Sambung ke adapter.
try {
  const { onMessageSent } = require('../../engine/zapo/client');
  if (typeof onMessageSent === 'function') {
    onMessageSent((wam) => {
      const jid = wam?.key?.remoteJid;
      if (jid && jid.endsWith('@g.us')) antideleteRemember(jid, wam.key.id, wam.message, true);
    });
  }
} catch { /* adapter lain (mis. zapo lama) nggak punya hook ini */ }

// Baca antidelete status dari proteksi-settings.json (shared dengan 06-proteksi.js)
const PROTEKSI_FILE = path.join(__dirname, '..', 'sessions', 'proteksi-settings.json');

// Anti-delete gampang kelihatan "rusak" padahal cuma kehabisan bahan: store-nya
// RAM, dan tiap bot restart (deploy/preview/crash) isinya hilang. Yang dihapus
// user belum tentu pesan yang barusan masuk — teks terakhir di grup bisa udah
// ketimbun command. Jadi simpan juga ke disk, tapi cuma kalau antidelete nyala
// di grup mana pun: grup yang nggak pakai fitur nggak bayar apa-apa.
const STORE_FILE  = path.join(__dirname, '..', 'data', 'antidelete-store.json');
const STORE_MAX   = 800;                         // per grup, yang lama dibuang
const STORE_TTL   = 2 * 24 * 60 * 60 * 1000;     // 2 hari
const STORE_SKIP  = new Set(['senderKeyDistributionMessage', 'messageContextInfo', 'protocolMessage', 'reactionMessage']);

// Grup mana pakai antidelete — di-cache, dibaca ulang kalau file setting berubah.
let _adActive = null, _adMtime = 0;
function antideleteActiveCache() {
  try {
    const mt = fs.statSync(PROTEKSI_FILE).mtimeMs;
    if (_adActive === null || mt !== _adMtime) {
      const data = JSON.parse(fs.readFileSync(PROTEKSI_FILE, 'utf8'));
      _adActive = new Set(Object.keys(data).filter((j) => data[j]?.antidelete === true));
      _adMtime = mt;
    }
  } catch { _adActive = new Set(); }
  return _adActive;
}

let _dirty = false;
// fromMe=true = pesan yang BOT sendiri kirim. Ini yang paling sering dihapus
// orang (justru balasan bot), tapi nggak pernah lewat jalur pesan masuk — jadi
// tanpa penanda ini store-nya kosong melompong terus.
function antideleteRemember(remoteJid, id, message, fromMe = false) {
  if (!id || !message) return;
  if (!antideleteActiveCache().size) return;
  const type = Object.keys(message)[0] || '';
  if (STORE_SKIP.has(type)) return;
  const ringkas = ringkasPesan(message);
  if (!ringkas) return;                            // media kegedean, skip
  msgStore.set(remoteJid + '|' + id, { remoteJid, id, message: ringkas, at: Date.now(), fromMe });
  antideleteJadwalkanSimpan();
}

// Siapkan pesan buat disimpen. Balikin `null` = jangan disimpen sama sekali.
//
// 1. BUANG isi BERAT, simpan METADATA-nya saja. Kirim ulang nggak butuh buffer:
//    handler antidelete cuma pakai mediaKey/fileSha256/fileEncSha256 lalu unduh
//    ULANG lewat `client.message.downloadBytes`. Tapi di jalur zapo pesan yang
//    masuk kadang udah bawa buffer hasil unduhan di `.media` — dan `JSON.stringify`
//    bikin Buffer jadi array angka (~4x lipat). Video 16 MB -> 73 MB di disk,
//    nginep 2 hari, nggak pernah dibaca. 5 pesan kayak gitu = 118 MB.
//    Setelah dibuang, ukurannya nggak lagi ikut ukuran video (~200 byte).
// 2. LEWATKAN media di atas STORE_MAX_MEDIA: ngunduh ulang + kirim ulang video
//    segitu lama & gampang gagal, jadi nggak worth disimpen.
const STORE_MAX_MEDIA = 20 * 1024 * 1024;        // 20 MB, ikut ukuran video asli

// Ukuran media apa pun: Buffer asli, atau `{type:'Buffer',data:[…]}` hasil
// JSON.parse (bentuk yang ada di FILE, dipakai jalur migrasi).
function ukuranMedia(v) {
  if (Buffer.isBuffer(v)) return v.length;
  if (v && v.type === 'Buffer' && Array.isArray(v.data)) return v.data.length;
  return 0;
}

function ringkasPesan(message) {
  // ── Bentuk 1: hasil normalisasi zapo — `{type:'video', media:Buffer, …}` ──
  // Ini yang dikirim hook pesan-terkirim (bot sendiri), dan INI biang 134 MB:
  // 72 rekaman, 36,9 MB buffer. Nggak ada mediaKey/url/directPath di bentuk ini,
  // jadi memang nggak bisa dikirim ulang — yang disimpen cuma caption-nya.
  if (typeof message.type === 'string' && 'media' in message) {
    if ((message.fileLength || ukuranMedia(message.media)) > STORE_MAX_MEDIA) return null;
    const { media, jpegThumbnail, ...sisa } = message;
    return sisa;
  }

  // ── Bentuk 2: proto WA — `{videoMessage: {mediaKey, directPath, …}}` ──────
  const jenis = Object.keys(message)[0];
  const isi   = message[jenis];
  if (!isi || typeof isi !== 'object') return message;

  const ukuran = isi.fileLength || ukuranMedia(isi.media);
  if (ukuran > STORE_MAX_MEDIA) return null;

  if (!('media' in isi || 'jpegThumbnail' in isi)) return message;
  const { media, jpegThumbnail, ...sisa } = isi;
  return { [jenis]: sisa };
}

// Teks yang bisa dikutip dari sebuah rekaman. Bentuk lokal zapo
// (`{type:'video', caption}`) bikin `storedContent` = string `'video'`, jadi
// `.caption` di atasnya = undefined — captionnya hilang tanpa ini.
function isiRekaman(stored) {
  const jenis = Object.keys(stored.message)[0];
  const isi   = stored.message[jenis];
  if (jenis === 'type') return String(stored.message.caption || stored.message.text || '');
  if (jenis === 'conversation') return String(isi || '');
  if (jenis === 'extendedTextMessage') return isi?.text || '';
  return isi?.caption || '';
}

function antideleteFlush() {
  if (!_dirty) return;
  _dirty = false;
  try {
    const now = Date.now();
    const perGroup = new Map();
    for (const [k, v] of msgStore) {
      if (now - v.at > STORE_TTL) { msgStore.delete(k); continue; }
      const g = perGroup.get(v.remoteJid) || [];
      g.push(v);
      perGroup.set(v.remoteJid, g);
    }
    const out = [];
    for (const g of perGroup.values()) {
      g.sort((a, b) => a.at - b.at);
      out.push(...g.slice(-STORE_MAX));
    }
    // Store bisa 12 MB: stringify ~180 ms + tulis ~40 ms di thread utama.
    // Dulu dipanggil tiap pesan -> bot terasa lambat saat grup ramai.
    // Sekarang ditulis asinkron lewat berkas sementara lalu di-rename.
    const isi = JSON.stringify(out);
    fs.writeFile(STORE_FILE + '.tmp', isi, (err) => {
      if (err) return;
      fs.rename(STORE_FILE + '.tmp', STORE_FILE, () => {});
    });
  } catch { /* store nggak boleh bikin pesan gagal diproses */ }
}

// Debounce: cukup satu penjadwalan walau pesan datang beruntun.
const ANTIDELETE_SAVE_MS = 5000;
let _simpanTimer = null;
function antideleteJadwalkanSimpan() {
  _dirty = true;
  if (_simpanTimer) return;
  _simpanTimer = setTimeout(() => {
    _simpanTimer = null;
    antideleteFlush();
  }, ANTIDELETE_SAVE_MS);
  if (_simpanTimer.unref) _simpanTimer.unref();
}

function antideleteLoad() {
  try {
    const now = Date.now();
    for (const v of JSON.parse(fs.readFileSync(STORE_FILE, 'utf8'))) {
      if (!v?.id || !v?.message || now - v.at > STORE_TTL) continue;
      msgStore.set(v.remoteJid + '|' + v.id, { ...v, message: reviveBuffers(v.message) });
    }
  } catch { /* nggak ada / rusak = mulai dari kosong */ }
}
antideleteLoad();

// ── Topchat: statistik pesan per member ───────────────────────────────────────
// Dulu RAM doang: tiap restart (deploy/crash — di VPS udah 185x) angkanya balik
// ke nol, jadi `.listtotalpesan` kelihatan "sedikit" padahal grupnya rame.
// Disimpan ke disk, tulis-nya di-debounce biar nggak nge-fsync tiap pesan.
const TOPCHAT_FILE    = path.join(__dirname, '..', 'data', 'topchat-store.json');
const TOPCHAT_NAMA    = path.join(__dirname, '..', 'data', 'topchat-nama.json');
const TOPCHAT_MINGGU  = path.join(__dirname, '..', 'data', 'topchat-minggu.txt');
const TOPCHAT_SAVE_MS = 5000;
let _tcDirty = false, _tcTimer = null;

function topchatSave() {
  _tcDirty = false;
  try {
    const out = {};
    for (const [g, m] of topchatStore) out[g] = Object.fromEntries(m);
    fs.writeFileSync(TOPCHAT_FILE, JSON.stringify(out));
    const nm = {};
    for (const [g, m] of topchatNama) nm[g] = Object.fromEntries(m);
    fs.writeFileSync(TOPCHAT_NAMA, JSON.stringify(nm));
  } catch { /* statistik nggak boleh bikin pesan gagal diproses */ }
}

function topchatLoad() {
  try {
    const data = JSON.parse(fs.readFileSync(TOPCHAT_FILE, 'utf8'));
    for (const [g, m] of Object.entries(data)) {
      topchatStore.set(g, new Map(Object.entries(m).map(([j, c]) => [j, Number(c) || 0])));
    }
  } catch { /* belum ada / rusak = mulai dari nol */ }
  try {
    const nm = JSON.parse(fs.readFileSync(TOPCHAT_NAMA, 'utf8'));
    for (const [g, m] of Object.entries(nm)) topchatNama.set(g, new Map(Object.entries(m)));
  } catch { /* belum ada = nama diisi sambil jalan */ }
}

// Hitung 1 pesan buat statistik. Dipanggil untuk SEMUA pesan grup — command juga
// pesan, dan di grup tester aktivitasnya justru command: dulu semuanya nggak
// kehitung, itu sebab kedua angka `.listtotalpesan` kelihatan sedikit.
function topchatCount(grupJid, senderJid, nama) {
  if (!grupJid || !senderJid) return;
  topchatCekMinggu();
  // Simpan nama terakhir yang kelihatan — pushName cuma ikut di event pesan,
  // nggak ada di metadata grup, jadi harus ditangkap sambil jalan.
  if (nama) {
    if (!topchatNama.has(grupJid)) topchatNama.set(grupJid, new Map());
    const cur = topchatNama.get(grupJid).get(senderJid);
    if (cur !== nama) topchatNama.get(grupJid).set(senderJid, nama);
  }
  if (!topchatStore.has(grupJid)) topchatStore.set(grupJid, new Map());
  const tc = topchatStore.get(grupJid);
  tc.set(senderJid, (tc.get(senderJid) || 0) + 1);
  _tcDirty = true;
  if (!_tcTimer) {
    _tcTimer = setTimeout(() => { _tcTimer = null; if (_tcDirty) topchatSave(); }, TOPCHAT_SAVE_MS);
    if (_tcTimer.unref) _tcTimer.unref();
  }
}
// Topchat di-reset tiap Senin 00:00 WIB. Penanda minggu disimpan di disk supaya
// restart di tengah minggu tidak mengosongkan angka yang belum seumur seminggu.
function topchatMingguIni() {
  const wib = new Date(Date.now() + 7 * 3600e3);
  const d = new Date(Date.UTC(wib.getUTCFullYear(), wib.getUTCMonth(), wib.getUTCDate()));
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); // Senin = 0
  return d.toISOString().slice(0, 10);
}

let _tcMinggu = null;
function topchatCekMinggu() {
  const kini = topchatMingguIni();
  if (_tcMinggu === kini) return false;
  let tersimpan = '';
  try { tersimpan = fs.readFileSync(TOPCHAT_MINGGU, 'utf8').trim(); } catch { /* belum ada */ }
  _tcMinggu = kini;
  if (tersimpan === kini) return false;
  // Minggu baru: kosongkan hitungan, nama boleh ikut dibuang (diisi lagi sambil jalan).
  topchatStore.clear();
  topchatNama.clear();
  topchatSave();
  try { fs.writeFileSync(TOPCHAT_MINGGU, kini); } catch { /* statistik, bukan jalur kritis */ }
  return true;
}

topchatLoad();
topchatCekMinggu();

// JSON nggak kenal Buffer: mediaKey/fileSha256 balik jadi {type:'Buffer',data:[…]}
// dan downloadMediaMessage nolak itu. Balikin ke Buffer sebelum dipakai.
function reviveBuffers(obj) {
  if (Buffer.isBuffer(obj)) return obj;
  if (Array.isArray(obj)) return obj.map(reviveBuffers);
  if (obj && typeof obj === 'object') {
    if (obj.type === 'Buffer' && Array.isArray(obj.data)) return Buffer.from(obj.data);
    const out = {};
    for (const k of Object.keys(obj)) out[k] = reviveBuffers(obj[k]);
    return out;
  }
  return obj;
}

// Meta AI. JID-nya `@bot`, bukan nomor — jangan di-strip jadi angka.
const JID_META_AI = '867051314767696@bot';

function isAntideleteActive(groupJid) {
  try {
    if (!fs.existsSync(PROTEKSI_FILE)) return false;
    const data = JSON.parse(fs.readFileSync(PROTEKSI_FILE, 'utf8'));
    return data[groupJid]?.antidelete === true;
  } catch { return false; }
}

module.exports = async function groupHandler(ctx) {
  // ctx.t terikat ke bahasa user; fallback aman untuk jalur lama tanpa i18n.
  const T = typeof ctx.t === 'function' ? ctx.t : (k, v) => k;

  if (!ctx.isCmd || !ctx.isGroup) {
    if (ctx.isGroup) {
      const rawMsg = ctx.msg;
      const msgType = rawMsg?.message ? Object.keys(rawMsg.message)[0] : null;

      // ── Antidelete: handle delete event ──────────────────────────────────────
      if (msgType === 'protocolMessage' && rawMsg.message.protocolMessage?.type === 0) {
        const deletedKey = rawMsg.message.protocolMessage.key;
        const storeKey   = `${deletedKey.remoteJid}|${deletedKey.id}`;
        // Kalau yang hapus bot/owner/dev, jangan digubris: mereka memang berhak
        // hapus, dan dulu ini bikin bot ngomel tiap kali membereskan chat sendiri.
        const resolveDeleter = ctx.client.contact?.resolveLid;
        const deleterRaw     = rawMsg.key?.participant || rawMsg.key?.participantPn || rawMsg.key?.remoteJid || '';
        let deleterNum = String(deleterRaw).split('@')[0].split(':')[0];
        try { if (resolveDeleter) deleterNum = String(await resolveDeleter(deleterRaw)).split('@')[0].split(':')[0]; } catch { /* pakai yang mentah */ }

        const daftarOwnerBot = [
          ...daftarOwner(ctx.botData),
          String(process.env.OWNER_NUMBER || '').replace(/\D/g, '')
        ].filter(Boolean);

        // fromMe = bot sendiri yang hapus -> skip. Ini yang bikin "ga ada reaksi"
        // pas owner/dev beres-beres chat pakai nomor bot.
        if (rawMsg.key?.fromMe === true) return false;
        // Developer: peran global dari ctx (ctx.isDev), bukan `ctx.sender` —
        // di sini yang dihakimi `deleterNum` (peserta yang hapus), dan biasanya
        // itu = pengirim balasan otomatis bot, jadi ctx.isDev TIDAK kepakai.
        if (deleterNum && ctx.isDev) return false;
        if (deleterNum && daftarOwnerBot.includes(deleterNum)) return false;

        // Admin grup (termasuk owner/dev kalau admin di grup itu) memang berhak
        // hapus — nggak perlu diomelin. Dicek per-nomor karena ctx.isAdmin dihitung
        // dari sender pesan, dan di sini sender-nya bukan yang menghapus.
        try {
          const meta = await ctx.client.group.queryGroupMetadata(ctx.jid).catch(() => null);
          const p = meta?.participants?.find((x) =>
            x.jid?.split('@')[0].split(':')[0] === deleterNum ||
            x.lid?.split('@')[0].split(':')[0] === deleterNum ||
            (x.phoneNumber && x.phoneNumber.replace(/\D/g, '').endsWith(deleterNum)));
          if (p?.isAdmin || p?.isSuperAdmin) return false;
        } catch { /* metadata gagal -> lanjut saja */ }

        if (isAntideleteActive(ctx.jid)) {
          const stored     = msgStore.get(storeKey);
          if (stored) {
            const storedType    = Object.keys(stored.message)[0];
            const storedContent = stored.message[storedType];
            // Dua bentuk rekaman:
            //  - proto WA   : `{videoMessage: {mediaKey, directPath, …}}` (pesan orang lain)
            //  - lokal zapo : `{type:'video', caption, …}` (hook pesan-TERKIRIM, bot sendiri)
            // Bentuk lokal nggak punya mediaKey/url/directPath, jadi unduh ulang
            // nggak mungkin — cuma caption/teksnya yang bisa dibawa. Kalau
            // `storedContent` dibaca sebagai objek (`.caption`), captionnya
            // hilang karena isinya string ('video'/'text').
            const lokal = storedType === 'type';
            const deleterJid = rawMsg.key?.participant || rawMsg.key?.remoteJid || '';
            const deleterPhone = deleterJid.split('@')[0];
            try {
              const headerText = T('group.ad_header', { phone: deleterPhone });
              // Satu pesan berkutip: isi aslinya jadi kutipan, header jadi balasannya.
              // Jadinya jelas "ini lho pesan yang dihapus" — dulu cuma teks mentah.
              const bodyOf = () => isiRekaman(stored);
              const cap = (extra = '') => (bodyOf() ? `${headerText}\n\n> ${bodyOf()}${extra}` : `${headerText}${extra}`);

              if (lokal && ['video', 'image', 'audio', 'ptt', 'document', 'sticker'].includes(stored.message.type)) {
                // Media yang BOT sendiri kirim. Hook pesan-terkirim cuma ngasih
                // konten lokal (satu langkah sebelum upload), jadi nggak ada
                // mediaKey buat unduh ulang. Bilang apa adanya daripada diam-diam
                // cuma nampilin header.
                await ctx.client.message.send(ctx.jid, {
                  type: 'text',
                  text: cap(T('group.ad_media_teks')),
                  mentions: [deleterJid],
                });
              } else if (storedType === 'stickerMessage') {
                const fixed = Object.assign({}, storedContent);
                for (const f of ['mediaKey','fileSha256','fileEncSha256']) {
                  if (typeof fixed[f] === 'string') fixed[f] = Buffer.from(fixed[f], 'base64');
                }
                const buffer = await ctx.client.message.downloadBytes({ stickerMessage: fixed });
                await ctx.client.message.send(ctx.jid, {
                  type: 'sticker', media: buffer, mimetype: storedContent.mimetype || 'image/webp',
                });
                await ctx.client.message.send(ctx.jid, { type: 'text', text: cap(), mentions: [deleterJid] });
              } else if (['imageMessage','videoMessage','audioMessage','documentMessage'].includes(storedType)) {
                const uploadType = storedType === 'imageMessage' ? 'image'
                  : storedType === 'videoMessage' ? 'video'
                  : storedType === 'documentMessage' ? 'document'
                  : (storedContent.ptt ? 'ptt' : 'audio');
                const mime = storedContent.mimetype || 'application/octet-stream';
                // Bentuknya dipertahankan: foto sekali-lihat dikirim sekali-lihat
                // lagi, video note (ptv) tetap video note. (`bodyOf`/`cap` baca
                // `storedContent` langsung, jadi caption TIDAK boleh dihapus.)
                // Catatan: "foto live" (motion photo) = foto + video pendamping,
                // dikirim WA sebagai 2 pesan terpisah — bukan `ptv`.
                const fixed = Object.assign({}, storedContent);
                for (const f of ['mediaKey','fileSha256','fileEncSha256']) {
                  if (typeof fixed[f] === 'string') fixed[f] = Buffer.from(fixed[f], 'base64');
                }
                const isViewOnce = storedContent.viewOnce === true;
                const isPtv = storedContent.ptv === true;

                let buffer;
                try {
                  buffer = await ctx.client.message.downloadBytes({ [storedType]: fixed });
                } catch (dlErr) {
                  console.log(`[Antidelete] media gagal diunduh: ${dlErr.message}`);
                  await ctx.client.message.send(ctx.jid, {
                    type: 'text', text: cap(T('group.ad_media_gagal')),
                    mentions: [deleterJid],
                  }).catch(() => {});
                  return false;
                }
                await ctx.client.message.send(ctx.jid, {
                  type: uploadType, media: buffer, mimetype: mime,
                  ...(uploadType === 'document' && { fileName: storedContent.fileName || 'file' }),
                  ...(isPtv && { ptv: true }),            // video note (bulat)
                  ...(isViewOnce && { viewOnce: true }),  // sekali lihat
                  caption: isViewOnce ? undefined : cap(),
                  mentions: [deleterJid],
                });
                // view-once nggak bisa bawa caption: kirim isinya sebagai pesan
                // kedua biar captionnya nggak hilang.
                if (isViewOnce && bodyOf()) {
                  await ctx.client.message.send(ctx.jid, {
                    type: 'text', text: cap(), mentions: [deleterJid],
                  }).catch(() => {});
                }
              } else {
                await ctx.client.message.send(ctx.jid, {
                  type: 'text', text: cap(), mentions: [deleterJid],
                });
              }
              // Sudah dikirim ulang = rekamannya nggak ada gunanya lagi. Tanpa
              // ini semua pesan grup nginep sampai STORE_TTL (2 hari) padahal
              // yang dihapus cuma sedikit — itu yang bikin file store membengkak.
              msgStore.delete(storeKey);
              antideleteJadwalkanSimpan();
            } catch (e) {
              // Dulu cuma console.log: user nggak dapat apa-apa dan keliatannya
              // "bot nggak respon". Minimal kasih tahu pesannya kehapus tapi gagal dikirim ulang.
              console.log(`[Antidelete] gagal kirim ulang: ${e.message}`);
              try {
                await ctx.client.message.send(ctx.jid, {
                  type: 'text',
                  text: T('group.ad_gagal_kirim', { phone: deleterPhone, error: e.message }),
                  mentions: [deleterJid],
                });
              } catch { /* dua-duanya gagal */ }
            }
          }
        }
        return false;
      }

      // ── Store pesan untuk antidelete ─────────────────────────────────────────
      if (rawMsg?.key && rawMsg?.message && msgType !== 'protocolMessage') {
        antideleteRemember(rawMsg.key.remoteJid, rawMsg.key.id, rawMsg.message, rawMsg.key.fromMe === true);
      }

      // ── AFK check ─────────────────────────────────────────────────────────────
      if (!ctx.isCmd) {
        const key = `${ctx.jid}:${ctx.sender}`;
        if (afkStore.has(key)) {
          const { reason, since } = afkStore.get(key);
          afkStore.delete(key);
          const dur = Math.floor((Date.now() - since) / 1000);
          await ctx.reply(T('group.afk_kembali', {
            nama: ctx.pushName, detik: dur, alasan: reason || '-',
          }));
        }
      }

      // Statistik pesan: SEMUA pesan grup, command ikut. Kuncinya nomor polos
      // (`bare`) — satu orang cuma boleh punya satu baris. Kalau disimpan apa
      // adanya, `ctx.isCmd` yang di-resolve lewat metadata bikin satu nomor
      // terpecah jadi `628xx:12@s.whatsapp.net` dan `628xx@s.whatsapp.net`.
      topchatCount(ctx.jid, bare(ctx.sender), ctx.pushName);
    }
    return false;
  }

  // Command juga pesan. Blok di atas cuma jalan buat pesan non-command (guard
  // `!ctx.isCmd` di baris atas), jadi tanpa baris ini member yang cuma main
  // command nggak pernah kehitung — di grup tester justru itu aktivitas utama.
  if (ctx.isGroup) topchatCount(ctx.jid, bare(ctx.sender), ctx.pushName);

  const { command, args, reply, react, sock, client, jid, sender, botData } = ctx;
  const p = botData.prefix;

  // Helper: get group metadata via client adapter
  async function getMeta() {
    try { return await client.group.queryGroupMetadata(jid); } catch { return null; }
  }

  // Helper: tag untuk teks mention (`@nomor`, bukan `@lid`).
  //
  // Dulu dua cabangnya balikin hal yang sama — `participant.jid.split('@')[0]`
  // — jadi di grup ber-alamat LID (zapo) yang keluar selalu angka LID
  // (`@238487219482668`), nggak ada artinya buat manusia dan nggak bisa di-tap.
  // Isi `mentions`-nya tetap perlu LID (tag biru nempel dari situ), tapi yang
  // DIBACA user harus nomor: `phoneNumber` dari metadata, kalau kosong baru
  // peta LID<->PN yang diisi `cacheLidFromMeta`.
  function resolveMentionTag(participant) {
    const jid = String(participant?.jid || '');
    if (!jid.endsWith('@lid')) return jid.split('@')[0];
    if (participant.phoneNumber) return String(participant.phoneNumber).replace(/\D/g, '');
    const pn = lidToPn(jid);
    return String(pn || jid).split('@')[0];
  }

  // Helper: resolve nomor WA asli untuk display info (bukan mention)
  function resolveNum(participant) {
    if (participant.phoneNumber) return String(participant.phoneNumber).split('@')[0];
    return participant.jid.split('@')[0];
  }

  // Helper: is sender admin?
  async function isAdmin() {
    const meta = await getMeta();
    if (!meta) return false;
    const senderPhone = sender.split('@')[0];
    return meta.participants.some(p => {
      if (!p.isAdmin) return false;
      if (p.jid === sender || p.lid === sender) return true;
      // Match via phoneNumber field (untuk grup LID)
      if (p.phoneNumber) {
        const pPhone = String(p.phoneNumber).replace(/\D/g, '');
        if (pPhone === senderPhone) return true;
      }
      return false;
    });
  }

  // Helper: is bot admin?
  //
  // Versi lama mencocokkan NOMOR dari `botData.bot_number` ke daftar peserta
  // pakai `String.includes()`. Tiga cacat, semuanya senyap (hasilnya `false`,
  // nol error), dan 22 command grup bergantung pada ini:
  //
  //  1. `bot_number` itu kolom isian user yang tidak wajib diisi. Kosong /
  //     beda format = deteksi mati, dan bot dilaporkan "bukan admin" padahal
  //     jelas-jelas admin.
  //  2. `.includes()` bukan pencocokan: `62851859635901@...` ikut cocok dengan
  //     bot `6285185963590` — peserta lain bisa dibaca sebagai bot.
  //  3. Di grup ber-alamat LID, `p.jid` = `@lid` (bukan nomor) sehingga
  //     `jidMatch` mati dan hanya `phoneNumber` yang menyelamatkan — padahal
  //     `phoneNumber` opsional menurut tipe zapo.
  //
  // Sekarang: identitas bot diambil dari KREDENSIAL SESINYA (bot tahu siapa
  // dirinya), lalu dicocokkan PERSIS. Sesi produksi memang menyimpan keduanya
  // (`me_jid` @s.whatsapp.net + `me_lid` @lid), jadi kedua bentuk ditangani.
  // Tidak bergantung pada kolom isian yang bisa kosong, dan tidak bisa salah
  // cocok ke nomor yang kebetulan mirip.
  async function isBotAdmin() {
    const meta = await getMeta();
    if (!meta?.participants) return false;

    const telanjang = (j) => String(j || '').split(':')[0].split('@')[0];
    const creds = client.auth?.getCurrentCredentials?.() || client.getCurrentCredentials?.() || {};
    const aku = [telanjang(creds.meJid), telanjang(creds.meLid)].filter(Boolean);
    if (aku.length === 0) return false;

    return meta.participants.some((p) => {
      const dia = [p.jid, p.lid, p.phoneNumber].map(telanjang).filter(Boolean);
      return dia.some((x) => aku.includes(x)) && p.isAdmin === true;
    });
  }

  // Helper: normalisasi jam jadwal buka/tutup -> 'HH.MM' atau null kalau invalid.
  // Wajib: cron di server.js membandingkan string persis, jadi '7.00' tidak akan
  // pernah cocok dengan '07.00' -> jadwal diam-diam tidak jalan.
  function normalizeJam(input) {
    const m = String(input ?? '').trim().match(/^(\d{1,2})[.:](\d{1,2})$/);
    if (!m) return null;
    const h = Number(m[1]), min = Number(m[2]);
    if (h > 23 || min > 59) return null;
    return `${String(h).padStart(2, '0')}.${String(min).padStart(2, '0')}`;
  }

  switch (command) {
    // ── tagall ──────────────────────────────────────────────────────────────
    case 'tagall': {
      // Hanya admin grup dan owner bot. Member biasa ditolak sebelum work apa pun.
      if (!ctx.isOwner && !await isAdmin()) { await reply(mess.GrupAdmin); return true; }
      const meta = await getMeta();
      if (!meta) { await reply(T('group.gagal_meta')); return true; }
      const text = args.join(' ') || T('group.tagall_default');
      // Kumpulkan semua JID — jid dan lid sekaligus untuk mention
      const mentionJids = [];
      meta.participants.forEach(p => {
        if (p.jid) mentionJids.push(p.jid);
        const pnum = resolveMentionTag(p); if (pnum) mentionJids.push(`${pnum}@s.whatsapp.net`);
        if (p.lid && p.lid !== p.jid) mentionJids.push(p.lid);
      });
      const tags = meta.participants.map(p => `@${resolveMentionTag(p)}`).join('\n');
      await client.message.send(jid, {
        type: 'text',
        text: T('group.tagall_hasil', { teks: text, tags, total: meta.participants.length }),
        mentions: mentionJids,
      });
      return true;
    }

    // ── tagadmin ─────────────────────────────────────────────────────────────
    case 'tagadmin': {
      const meta = await getMeta();
      if (!meta) { await reply(T('group.gagal_meta')); return true; }
      const admins = meta.participants.filter(p => p.isAdmin);
      if (admins.length === 0) { await reply(T('group.listadmin_kosong')); return true; }
      const text = args.join(' ') || T('group.tagadmin_default');
      const mentionJids = [];
      admins.forEach(p => {
        if (p.jid) mentionJids.push(p.jid);
        const pnum = resolveMentionTag(p); if (pnum) mentionJids.push(`${pnum}@s.whatsapp.net`);
        if (p.lid && p.lid !== p.jid) mentionJids.push(p.lid);
      });
      const tags = admins.map(a => `@${resolveMentionTag(a)}`).join('\n');
      await client.message.send(jid, {
        type: 'text',
        text: T('group.tagadmin_hasil', { teks: text, tags }),
        mentions: mentionJids,
      });
      return true;
    }

    // ── tagme ────────────────────────────────────────────────────────────────
    case 'tagme': {
      await client.message.send(jid, {
        type: 'text',
        text: `🔖 @${sender.split('@')[0]}`,
        mentions: [sender],
      });
      return true;
    }

    // ── hidetag ──────────────────────────────────────────────────────────────
    case 'hidetag':
    case 'h': {
      if (!await isBotAdmin()) { await reply(mess.BotAdmin); return true; }
      if (!await isAdmin()) { await reply(mess.GrupAdmin); return true; }
      const meta = await getMeta();
      if (!meta) { await reply(T('group.gagal_meta')); return true; }

      const mentionJids = [];
      meta.participants.forEach(p => {
        if (p.jid) mentionJids.push(p.jid);
        const pnum = resolveMentionTag(p); if (pnum) mentionJids.push(`${pnum}@s.whatsapp.net`);
        if (p.lid && p.lid !== p.jid) mentionJids.push(p.lid);
      });

      const rawMsg     = ctx.msg.message || {};
      const msgType    = Object.keys(rawMsg)[0] || '';
      const quoted     = rawMsg?.extendedTextMessage?.contextInfo?.quotedMessage;
      const quotedType = quoted ? Object.keys(quoted)[0] : null;
      const mediaTypes = ['imageMessage', 'videoMessage', 'audioMessage', 'stickerMessage'];
      const text       = args.join(' ').trim();

      // Kalau ada quoted media — forward dengan mention semua
      if (quotedType && mediaTypes.includes(quotedType)) {
        const content  = quoted[quotedType];
        const fixed    = Object.assign({}, content);
        for (const f of ['mediaKey','fileSha256','fileEncSha256']) {
          if (typeof fixed[f] === 'string') fixed[f] = Buffer.from(fixed[f], 'base64');
        }
        const buffer  = Buffer.from(await client.message.downloadBytes({ [quotedType]: fixed }));
        const mime    = content.mimetype || 'image/jpeg';
        const caption = text || content.caption || '';
        const typeMap = { imageMessage: 'image', videoMessage: 'video', audioMessage: 'audio', stickerMessage: 'sticker' };
        const type    = typeMap[quotedType] || 'image';
        await client.message.send(jid, {
          type, media: buffer, mimetype: mime,
          ...(caption ? { caption } : {}),
          mentions: mentionJids,
        });
      } else if (mediaTypes.includes(msgType)) {
        // Direct media + command
        const content  = rawMsg[msgType];
        const fixed    = Object.assign({}, content);
        for (const f of ['mediaKey','fileSha256','fileEncSha256']) {
          if (typeof fixed[f] === 'string') fixed[f] = Buffer.from(fixed[f], 'base64');
        }
        const buffer  = Buffer.from(await client.message.downloadBytes({ [msgType]: fixed }));
        const mime    = content.mimetype || 'image/jpeg';
        const caption = text || content.caption || '';
        const typeMap = { imageMessage: 'image', videoMessage: 'video', audioMessage: 'audio', stickerMessage: 'sticker' };
        const type    = typeMap[msgType] || 'image';
        await client.message.send(jid, {
          type, media: buffer, mimetype: mime,
          ...(caption ? { caption } : {}),
          mentions: mentionJids,
        });
      } else {
        // Teks biasa
        await client.message.send(jid, {
          type: 'text',
          text: text || '\u200e',
          mentions: mentionJids,
        });
      }
      return true;
    }

    // ── acc — setujui permintaan gabung grup ─────────────────────────────────
    // `.acc` = lihat siapa saja yang menunggu (urut terbaru dulu).
    // `.acc 10` = setujui 10 permintaan TERBARU — bukan yang paling lama
    //   menunggu, supaya yang baru minta gabung tidak ikut mengantre di
    //   belakang tumpukan lama. `.acc all` = setujui semuanya.
    // Wajib admin grup DAN bot harus admin: WhatsApp menolak approve tanpa itu.
    case 'acc':
    case 'accall': {
      if (!await isBotAdmin()) { await reply(mess.BotAdmin); return true; }
      if (!await isAdmin()) { await reply(mess.GrupAdmin); return true; }

      const arg0 = String(args?.[0] || '').toLowerCase();
      const setujuSemua = command === 'accall'
        || ['all', 'semua', 'ya', 'yes'].includes(arg0);
      const minta = /^\d+$/.test(arg0) && Number(arg0) > 0 ? Number(arg0) : 0;
      if (arg0 && !setujuSemua && !minta) {
        await reply(T('group.acc_pakai', { p }));
        return true;
      }

      try {
        const daftar = await client.group.queryMembershipApprovalRequests(jid);
        if (!daftar.length) {
          await reply(T('group.acc_kosong'));
          return true;
        }

        // Terbaru dulu. `waktu` = `request_time` dari WhatsApp; kalau kosong
        // semua (0), daftar WA dianggap urut lama→baru jadi dibalik.
        const adaWaktu = daftar.some((r) => (r.waktu || 0) > 0);
        const urut = adaWaktu
          ? [...daftar].sort((a, b) => (b.waktu || 0) - (a.waktu || 0))
          : [...daftar].reverse();
        const cuplik = urut.slice(0, 30).map((r, i) =>
          `${i + 1}. +${r.nomor || String(r.jid).split('@')[0].split(':')[0]}${r.nama ? ` (${r.nama})` : ''}`);
        const sisaTampil = urut.length > cuplik.length
          ? T('group.acc_sisa', { jumlah: urut.length - cuplik.length }) : '';

        if (!setujuSemua && !minta) {
          await reply(T('group.acc_daftar', {
            jumlah: daftar.length, list: cuplik.join('\n'), sisa: sisaTampil, p,
          }));
          return true;
        }

        const pilih = setujuSemua ? daftar : urut.slice(0, minta);
        await client.group.approveMembershipRequests(jid, pilih.map((r) => r.jid));
        const sisa = daftar.length - pilih.length;
        await reply(
          T('group.acc_setuju', {
            jumlah: pilih.length,
            catatan: setujuSemua ? '' : T('group.acc_setuju_catatan'),
          })
          + (sisa > 0 ? T('group.acc_setuju_sisa', { sisa, p }) : ''));
      } catch (e) {
        await reply(T('group.acc_gagal', { error: rapikanError(e) }));
      }
      return true;
    }

    // ── upswgc ───────────────────────────────────────────────────────────────
    // ── kick ─────────────────────────────────────────────────────────────────
    case 'kick': {
      if (!await isBotAdmin()) { await reply(mess.BotAdmin); return true; }
      if (!await isAdmin()) { await reply(mess.GrupAdmin); return true; }
      const mentioned = ctx.msg.message?.extendedTextMessage?.contextInfo?.mentionedJid || [];
      if (mentioned.length === 0) { await reply(T('group.kick_pakai', { p })); return true; }
      try {
        const results = await client.group.removeParticipants(jid, mentioned);
        const failed = (Array.isArray(results) ? results : []).filter(r => r && r.status !== 'ok');
        if (failed.length > 0) {
          // Tampilkan NOMOR, bukan LID — di grup LID, jid peserta bentuknya '...@lid'
          // dan angka itu nggak ada artinya buat manusia.
          const reasons = (await Promise.all(failed.map(async (r) => {
            const shown = (await lidToPnAsync(client, r.jid)).split('@')[0] || '?';
            return T('group.kick_sebab', { nomor: shown, kode: r.code || 'error' });
          }))).join(', ');
          await reply(T('group.kick_sebagian_gagal', { list: reasons }));
        } else {
          await reply(T('group.kick_ok', { jumlah: mentioned.length }));
        }
      } catch (e) {
        await reply(T('group.kick_gagal', { error: rapikanError(e) }));
      }
      return true;
    }

    // ── add (tambah member via nomor) / addai (tambahin bot AI) ──────────────
    case 'add':
    // `.addai` = tambahin bot AI ke grup. engine lama mau JID-nya, bukan nomor:
    // `.addai` polos -> Meta AI, `.addai <kode>` -> dari tabel AI_JID,
    // `.addai 628xx@bot` -> JID mentah. Gate `isAdmin()` tetap; `isBotAdmin()`
    // tetap (bot harus admin biar WA nggak nolak diem-diem).
    case 'addai': {
      if (!await isBotAdmin()) { await reply(mess.BotAdmin); return true; }
      if (!await isAdmin()) { await reply(mess.GrupAdmin); return true; }
      const isAi   = command === 'addai';
      const numArg = args[0];
      let target;
      if (!isAi) {
        if (!numArg) {
          await reply(T('group.add_pakai', { p }));
          return true;
        }
        // Normalisasi nomor: hapus +, spasi, dash
        target = { jid: `${numArg.replace(/[^0-9]/g, '')}@s.whatsapp.net`, nama: numArg.replace(/[^0-9]/g, '') };
      } else {
        target = { jid: JID_META_AI, nama: 'Meta AI' };
      }
      const { jid: targetJid, nama } = target;
      try {
        const results = await client.group.addParticipants(jid, [targetJid]);
        // client adapter return array hasil per-jid: { jid, status: 'ok'|'error', code }
        const res = (Array.isArray(results) ? results : [])[0];
        if (!res) {
          await reply(T('group.add_tanpa_respon', { nama }));
        } else if (res.status === 'ok') {
          await reply(T('group.add_ok', { nama }));
        } else {
          const reason = {
            403: T('group.add_alasan_403'),
            404: T('group.add_alasan_404'),
            408: T('group.add_alasan_408'),
            409: T('group.add_alasan_409'),
            429: T('group.add_alasan_429'),
          }[res.code] || T('group.add_alasan_kode', { kode: res.code });
          await reply(T('group.add_gagal', { nama, alasan: reason }));
        }
      } catch (e) {
        await reply(T('group.add_gagal', { nama, alasan: rapikanError(e) }));
      }
      return true;
    }

    // ── kickall ──────────────────────────────────────────────────────────────
    case 'kickall': {
      if (!await isBotAdmin()) { await reply(mess.BotAdmin); return true; }
      if (!await isAdmin()) { await reply(mess.GrupAdmin); return true; }
      const meta    = await getMeta();
      const botJid  = client.auth?.getCurrentCredentials?.()?.meJid
        ?.replace(/:.*@/, '@') || '';
      const members = meta.participants
        .filter(p => !p.isAdmin)
        .map(p => p.jid || p.lid)
        .filter(m => m && m !== sender && m !== botJid);
      if (members.length === 0) { await reply(T('group.kickall_kosong')); return true; }
      try {
        const results = await client.group.removeParticipants(jid, members);
        const failed = (Array.isArray(results) ? results : []).filter(r => r && r.status !== 'ok');
        const okCount = members.length - failed.length;
        if (failed.length > 0) {
          await reply(T('group.kickall_sebagian', {
            ok: okCount, gagal: failed.length, kode: failed[0]?.code || 'error',
          }));
        } else {
          await reply(T('group.kickall_ok', { jumlah: members.length }));
        }
      } catch (e) {
        await reply(T('group.kickall_gagal', { error: rapikanError(e) }));
      }
      return true;
    }

    // ── promote ──────────────────────────────────────────────────────────────
    case 'promote': {
      if (!await isBotAdmin()) { await reply(mess.BotAdmin); return true; }
      if (!await isAdmin()) { await reply(mess.GrupAdmin); return true; }
      // Ambil target dari mention atau reply
      const mentionedPromote = ctx.msg.message?.extendedTextMessage?.contextInfo?.mentionedJid || [];
      const quotedSenderPromote = ctx.msg.message?.extendedTextMessage?.contextInfo?.participant;
      const targetsPromote = mentionedPromote.length > 0 ? mentionedPromote : (quotedSenderPromote ? [quotedSenderPromote] : []);
      if (targetsPromote.length === 0) { await reply(T('group.promote_pakai', { p })); return true; }
      await client.group.promoteParticipants(jid, targetsPromote);
      await reply(T('group.promote_ok', { jumlah: targetsPromote.length }));
      return true;
    }

    // ── demote ───────────────────────────────────────────────────────────────
    case 'demote': {
      if (!await isBotAdmin()) { await reply(mess.BotAdmin); return true; }
      if (!await isAdmin()) { await reply(mess.GrupAdmin); return true; }
      const mentionedDemote = ctx.msg.message?.extendedTextMessage?.contextInfo?.mentionedJid || [];
      const quotedSenderDemote = ctx.msg.message?.extendedTextMessage?.contextInfo?.participant;
      const targetsDemote = mentionedDemote.length > 0 ? mentionedDemote : (quotedSenderDemote ? [quotedSenderDemote] : []);
      if (targetsDemote.length === 0) { await reply(T('group.demote_pakai', { p })); return true; }
      await client.group.demoteParticipants(jid, targetsDemote);
      await reply(T('group.demote_ok', { jumlah: targetsDemote.length }));
      return true;
    }

    // ── grupopen / grupclose / gcopen / gcclose / linkgc / setnamegc — alias ──
    case 'grupopen':
    case 'gcopen':
      return module.exports({ ...ctx, command: 'open' });
    case 'grupclose':
    case 'gcclose':
      return module.exports({ ...ctx, command: 'close' });
    case 'linkgc':
      return module.exports({ ...ctx, command: 'link' });
    case 'setnamegc':
      return module.exports({ ...ctx, command: 'setname' });

    // ── open / close — kalau grupnya UDAH di posisi yang diminta, jangan
    // kirim tag-nya lagi (percuma + WA ngirim notif "grup dibuka/ditutup" ke
    // semua member). Cukup tengok `meta.announce` (engine lama: `!!<announcement>`
    // = announce ON = grup TUTUP).
    case 'open': {
      if (!await isAdmin()) { await reply(mess.GrupAdmin); return true; }
      if (!await isBotAdmin()) { await reply(mess.BotAdmin); return true; }
      const sudahBuka = (await getMeta())?.announce === false;
      await client.group.setSetting(jid, 'open');
      await reply(sudahBuka ? T('group.open_sudah') : T('group.open_ok'));
      return true;
    }
    case 'close': {
      if (!await isAdmin()) { await reply(mess.GrupAdmin); return true; }
      if (!await isBotAdmin()) { await reply(mess.BotAdmin); return true; }
      const sudahTutup = (await getMeta())?.announce === true;
      await client.group.setSetting(jid, 'close');
      await reply(sudahTutup ? T('group.close_sudah') : T('group.close_ok'));
      return true;
    }

    // ── mute / unmute — bisukan BOT di grup ini ──────────────────────────────
    // Ini BUKAN setting grup WhatsApp. Grup tetap normal: semua member (termasuk
    // admin) tetap bisa ngobrol. Yang diem botnya — nggak ngebalas command
    // maupun obrolan di grup ini. Buat ngunci grup pakai `.close`/`.open`.
    //
    // Dulu case ini nyetel setting grup WA lewat adapter dan di adapter itu
    // jatuh ke tag `announcement` — SAMA PERSIS kayak `.close`. Jadi
    // `.mute` diam-diam nge-lock grup: admin masih kelihatan tombol kirim, tapi
    // WA nolak di server dan pesannya gagal (tanda merah). Itu bukan mute.
    case 'mute': {
      if (!await isAdmin()) { await reply(mess.GrupAdmin); return true; }
      if (getMuteGrup(botData.id, jid)) {
        await reply(T('group.mute_sudah'));
        return true;
      }
      setMuteGrup(botData.id, jid, true);
      await reply(T('group.mute_ok', { p }));
      return true;
    }
    case 'unmute': {
      if (!await isAdmin()) { await reply(mess.GrupAdmin); return true; }
      if (!getMuteGrup(botData.id, jid)) {
        await reply(T('group.unmute_sudah'));
        return true;
      }
      setMuteGrup(botData.id, jid, false);
      await reply(T('group.unmute_ok'));
      return true;
    }
    case 'listmute': {
      if (!ctx.isOwner) { await reply(mess.ownerOnly); return true; }
      const grupMute = daftarMuteGrup(botData.id);
      if (!grupMute.length) { await reply(T('group.listmute_kosong')); return true; }
      // Nama grup diambil dari metadata — bot masih "kenal" grup walau lagi
      // dibisukan, karena guard mute cuma nahan dispatch plugin, bukan koneksi.
      const nama = await Promise.all(grupMute.map(async (g) => {
        try {
          const meta = await client.group.queryGroupMetadata(g);
          return meta?.subject || null;
        } catch { return null; }
      }));
      const baris = grupMute.map((g, i) => T('group.listmute_baris', {
        no: i + 1, nama: nama[i] || T('group.listmute_tanpa_nama'), jid: g,
      })).join('\n');
      await reply(T('group.listmute_hasil', { list: baris, total: grupMute.length }));
      return true;
    }

    // ── setname ───────────────────────────────────────────────────────────────
    case 'setname': {
      if (!await isAdmin()) { await reply(mess.GrupAdmin); return true; }
      if (!await isBotAdmin()) { await reply(mess.BotAdmin); return true; }
      const name = args.join(' ');
      if (!name) { await reply(T('group.setname_pakai', { p })); return true; }
      if (name.length > 25) { await reply(T('group.setname_maks')); return true; }
      await client.group.setSubject(jid, name);
      await reply(T('group.setname_ok', { nama: name }));
      return true;
    }

    // ── setdesc ───────────────────────────────────────────────────────────────
    case 'setdesc': {
      if (!await isAdmin()) { await reply(mess.GrupAdmin); return true; }
      if (!await isBotAdmin()) { await reply(mess.BotAdmin); return true; }
      const desc = args.join(' ');
      if (!desc) { await reply(T('group.setdesc_pakai', { p })); return true; }
      const meta = await getMeta();
      await client.group.setDescription(jid, desc, meta?.descId);
      await reply(T('group.setdesc_ok'));
      return true;
    }

    // ── link ──────────────────────────────────────────────────────────────────
    case 'link': {
      if (!await isAdmin()) { await reply(mess.GrupAdmin); return true; }
      if (!await isBotAdmin()) { await reply(mess.BotAdmin); return true; }
      const inviteCode = await client.group.queryInviteCode(jid);
      await reply(T('group.link_hasil', { link: `https://chat.whatsapp.com/${inviteCode}` }));
      return true;
    }

    // ── groupinfo / infogc ────────────────────────────────────────────────────
    case 'groupinfo':
    case 'infogc': {
      const meta = await getMeta();
      if (!meta) { await reply(T('group.gagal_meta')); return true; }
      const admins  = meta.participants.filter(p => p.isAdmin).length;
      const members = meta.participants.length;
      const status  = await proteksi.statusGrup(botData.id, jid, botData.main_groups, T);
      const hdr =
        T('group.info_header', {
          nama: meta.subject,
          jid,
          status,
          member: members,
          admin: admins,
          dibuat: new Date(meta.creation * 1000).toLocaleDateString('id-ID'),
          deskripsi: meta.desc || T('group.info_desc_kosong'),
        }) +
        await proteksi.statusFitur(botData.id, jid, T);

      // PP grup dikirim sebagai gambar, caption-nya info + status di atas.
      // Gagal ambil PP = kirim teks aja, jangan bikin command-nya mati.
      const ppUrl = await client.profile.getProfilePicture(jid, 'image').catch(() => null);
      const buf   = ppUrl ? await fetchImageBuffer(ppUrl) : null;

      if (buf) {
        const thumb = await genThumbnail(buf, 'image/jpeg');
        await client.message.send(jid, {
          type: 'image',
          media: buf,
          mimetype: 'image/jpeg',
          caption: hdr,
          ...(thumb ? { jpegThumbnail: thumb } : {}),
        });
      } else {
        await reply(hdr);
      }
      return true;
    }

    // ── idgc — ID grup dengan tombol copy ────────────────────────────────────
    case 'idgc': {
      const meta    = await getMeta();
      const nama    = meta?.subject || T('group.idgc_nama_default');
      const invCode = await client.group.queryInviteCode(jid).catch(() => null);
      const link    = invCode ? `https://chat.whatsapp.com/${invCode}` : '-';
      const admins  = meta?.participants.filter(p => p.isAdmin || p.isSuperAdmin).length || 0;
      const members = meta?.participants.length || 0;
      await reply(T('group.idgc_hasil', {
        nama, jid, member: members, admin: admins, link,
      }));
      return true;
    }

    // ── leavegc ───────────────────────────────────────────────────────────────
    case 'leavegc': {
      if (!await isAdmin()) { await reply(mess.GrupAdmin); return true; }
      await reply(T('group.leavegc_ok'));
      await client.group.leaveGroup([jid]);
      return true;
    }

    // ── listadmin ─────────────────────────────────────────────────────────────
    case 'listadmin': {
      const meta   = await getMeta();
      if (!meta) { await reply(T('group.gagal_meta')); return true; }
      const admins = meta.participants.filter(p => p.isAdmin);
      if (admins.length === 0) { await reply(T('group.listadmin_kosong')); return true; }
      const list   = admins.map((a, i) => `${i + 1}. @${resolveMentionTag(a)}`).join('\n');
      const mentionJids = admins.flatMap(a => [a.jid, a.lid].filter(Boolean));
      await client.message.send(jid, {
        type: 'text',
        text: T('group.listadmin_hasil', { list }),
        mentions: mentionJids,
      });
      return true;
    }

    // ── pp / getpp ─────────────────────────────────────────────────────────────
    case 'getpp':
    case 'pp': {
      // Sumber target, urutan: mention > reply > (fallback) diri sendiri.
      // Reply dibaca dari contextInfo message itu sendiri + SEMUA jenis pesan
      // (dulu cuma `extendedTextMessage`/`imageMessage`/`conversation`, jadi
      // reply ke video/stiker/dokumen dianggap "nggak ada target").
      const ci = ctx.msg?.message?.extendedTextMessage?.contextInfo
              || ctx.msg?.message?.imageMessage?.contextInfo
              || ctx.msg?.message?.videoMessage?.contextInfo
              || ctx.msg?.message?.documentMessage?.contextInfo
              || ctx.msg?.message?.audioMessage?.contextInfo
              || ctx.msg?.message?.stickerMessage?.contextInfo
              || ctx.msg?.message?.contactMessage?.contextInfo
              || {};
      const mentioned = ctx.mentioned?.length ? ctx.mentioned : (ci.mentionedJid || []);

      // Target WAJIB eksplisit: tag atau reply. `.pp` polos nggak nampilin PP
      // siapa pun (termasuk pengirim) — kasih instruksi aja.
      // Command ini grup-only karena 02-group early-return buat chat pribadi,
      // jadi `sender` selalu ada dan cabang `!target` di bawah praktis mati.
      // Target WAJIB eksplisit: tag, reply, atau nomor HP (`.pp 628xxx`).
      // Nomor dicoba setelah tag/reply — tag menang kalau dua-duanya ada.
      const nomorArg = args.find(a => /^\+?\d{8,15}$/.test(a.replace(/[\s-]/g, '')));
      let target = mentioned[0] || ci.participant
        || (nomorArg ? nomorArg.replace(/[\s-]/g, '').replace(/^\+/, '') + '@s.whatsapp.net' : null);
      if (!target) {
        await reply(T('group.pp_pakai', { p }));
        return true;
      }
      // Nomor HP mentah: jangan di-resolve LID (toLid nolak nomor non-member)
      // dan jangan dipaksa cari di metadata grup — langsung pakai JID-nya.
      const dariNomor = !mentioned[0] && !ci.participant && /^[^@]+@s\.whatsapp\.net$/.test(target);
      // Jalur reply: `ci.participant` masih LID mentah — engine cuma resolve
      // `ctx.mentioned`, bukan participant pesan yang di-quote. Akibatnya teks
      // `@628...` nggak match `mentionedJid` (isinya `...@lid`) → WA nampilin
      // angka polos, bukan mention. Samakan bentuknya kayak jalur @tag.
      if (!dariNomor) target = await lidToPnAsync(client, target);
      let phoneNum = String(target).split('@')[0];

      // Resolve LID ke phone JID lewat metadata grup
      const meta = await getMeta();
      const participant = meta?.participants?.find(p =>
        p.jid === target || p.lid === target
      );
      if (!dariNomor && participant?.phoneNumber) {
        // `phoneNumber` bisa ada tapi null → `String(null)` = "null" (JID sampah).
        phoneNum = String(participant.phoneNumber).replace(/\D/g, '');
      } else if (target.endsWith('@lid') && participant?.jid && !participant.jid.endsWith('@lid')) {
        phoneNum = String(participant.jid).split('@')[0];
      }

      // Adapter balikin string url (bukan {url}) — lihat normalizeProfilePicture.
      let ppUrl = null;
      try {
        ppUrl = await client.profile.getProfilePicture(target, 'image');
      } catch { /* coba nomor */ }
      if (!ppUrl) {
        try { ppUrl = await client.profile.getProfilePicture(phoneNum + '@s.whatsapp.net', 'image'); } catch { /* kosong */ }
      }

      const imgBuffer = ppUrl ? await fetchImageBuffer(ppUrl) : null;

      // `.split('@')` di sini yang dulu bikin "Cannot read properties of
      // undefined" waktu `.pp` tanpa tag — `mentioned` bisa kosong karena
      // target datang dari reply, jadi jangan baca `mentioned[0]`.
      const tagNum = phoneNum || String(target).split('@')[0];

      if (imgBuffer) {
        const thumb = await genThumbnail(imgBuffer, 'image/jpeg');
        await client.message.send(jid, {
          type: 'image',
          media: imgBuffer,
          mimetype: 'image/jpeg',
          // Non-member: mention-nya nggak bakal ke-render, jadi tulis nomor polos.
          caption: dariNomor
            ? T('group.pp_caption_nomor', { nomor: tagNum })
            : T('group.pp_caption_tag', { nomor: tagNum }),
          ...(dariNomor ? {} : { mentions: [target] }),
          ...(thumb ? { jpegThumbnail: thumb } : {}),
        });
      } else {
        await reply(T('group.pp_kosong', { nomor: tagNum }));
      }
      return true;
    }

    // ── getppgc ───────────────────────────────────────────────────────────────
    case 'getppgc':
    case 'ppgc':
    case 'ppgroup': {
      const ppGcUrl = await client.profile.getProfilePicture(jid, 'image');
      const gcImgBuffer = ppGcUrl ? await fetchImageBuffer(ppGcUrl) : null;

      if (gcImgBuffer) {
        const thumb = await genThumbnail(gcImgBuffer, 'image/jpeg');
        await client.message.send(jid, {
          type: 'image',
          media: gcImgBuffer,
          mimetype: 'image/jpeg',
          caption: T('group.ppgc_caption'),
          ...(thumb ? { jpegThumbnail: thumb } : {}),
        });
      } else {
        await reply(T('group.ppgc_kosong'));
      }
      return true;
    }

    // ── totag ─────────────────────────────────────────────────────────────────
    case 'totag': {
      if (!await isAdmin()) { await reply(mess.GrupAdmin); return true; }
      const quotedCtxInfo = ctx.msg.message?.extendedTextMessage?.contextInfo;
      const quoted = quotedCtxInfo?.quotedMessage;
      if (!quoted) { await reply(T('group.totag_reply_dulu')); return true; }
      const meta    = await getMeta();
      const members = meta?.participants.map(p => p.jid || p.lid).filter(Boolean) || [];
      const fwdCtx  = { forwardingScore: 1, isForwarded: true, mentionedJids: members };

      try {
        // Ambil field binary dari media message, convert base64 -> Buffer
        function fixMediaFields(mediaMsg) {
          const fixed = Object.assign({}, mediaMsg);
          for (const field of ['mediaKey', 'fileSha256', 'fileEncSha256']) {
            if (typeof fixed[field] === 'string') fixed[field] = Buffer.from(fixed[field], 'base64');
          }
          return fixed;
        }

        if (quoted.imageMessage || quoted.videoMessage || quoted.stickerMessage || quoted.audioMessage) {
          const mediaType = quoted.imageMessage ? 'imageMessage'
            : quoted.videoMessage ? 'videoMessage'
            : quoted.stickerMessage ? 'stickerMessage'
            : 'audioMessage';
          const uploadType = quoted.imageMessage ? 'image'
            : quoted.videoMessage ? 'video'
            : quoted.stickerMessage ? 'sticker'
            : (quoted.audioMessage?.ptt ? 'ptt' : 'audio');
          const mediaContent = quoted[mediaType];
          const mimetype = mediaContent.mimetype || (uploadType === 'image' ? 'image/jpeg' : uploadType === 'video' ? 'video/mp4' : uploadType === 'sticker' ? 'image/webp' : 'audio/mpeg');

          const mediaObj = { [mediaType]: fixMediaFields(mediaContent) };
          const buffer = await client.message.downloadBytes(mediaObj);

          const thumb = uploadType === 'image' || uploadType === 'video'
            ? await genThumbnail(buffer, mimetype)
            : null;
          const sendContent = uploadType === 'image'
            ? { type: 'image', media: buffer, mimetype, caption: mediaContent.caption || '', mentions: members, contextInfo: fwdCtx, ...(thumb ? { jpegThumbnail: thumb } : {}) }
            : uploadType === 'video'
            ? { type: 'video', media: buffer, mimetype, caption: mediaContent.caption || '', mentions: members, contextInfo: fwdCtx, ...(thumb ? { jpegThumbnail: thumb } : {}) }
            : uploadType === 'sticker'
            ? { type: 'sticker', media: buffer, mimetype, contextInfo: fwdCtx }
            : { type: 'audio', media: buffer, mimetype, ptt: mediaContent.ptt || false, contextInfo: fwdCtx };
          await client.message.send(jid, sendContent);
        } else {
          const text = quoted.conversation || quoted.extendedTextMessage?.text || '';
          await client.message.send(jid, { text, mentions: members, contextInfo: fwdCtx });
        }
      } catch (e) {
        await reply(T('group.totag_error', { error: rapikanError(e) }));
      }
      return true;
    }

    // ── delete ────────────────────────────────────────────────────────────────
    case 'delete': {
      if (!await isAdmin()) { await reply(mess.GrupAdmin); return true; }
      const quotedCtx = ctx.msg.message?.extendedTextMessage?.contextInfo;
      if (!quotedCtx?.stanzaId) { await reply(T('group.delete_reply_dulu')); return true; }
      const botJid = client.authState?.creds?.me?.id || '';
      const fromMe = quotedCtx.participant === botJid || quotedCtx.participant?.split(':')[0] === botJid.split(':')[0];
      const target = {
        id:          quotedCtx.stanzaId,
        remoteJid:   jid,
        fromMe:      fromMe,
        participant: quotedCtx.participant,
      };
      await client.message.send(jid, { type: 'revoke', target });
      return true;
    }

    // ── cekasalmember ────────────────────────────────────────────────────────
    case 'cekasalmember': {
      const COUNTRY_MAP = [
        { prefix: '1',    flag: '🇺🇸', kunci: 'group.negara.us' },
        { prefix: '7',    flag: '🇷🇺', kunci: 'group.negara.ru' },
        { prefix: '20',   flag: '🇪🇬', kunci: 'group.negara.eg' },
        { prefix: '27',   flag: '🇿🇦', kunci: 'group.negara.za' },
        { prefix: '30',   flag: '🇬🇷', kunci: 'group.negara.gr' },
        { prefix: '31',   flag: '🇳🇱', kunci: 'group.negara.nl' },
        { prefix: '32',   flag: '🇧🇪', kunci: 'group.negara.be' },
        { prefix: '33',   flag: '🇫🇷', kunci: 'group.negara.fr' },
        { prefix: '34',   flag: '🇪🇸', kunci: 'group.negara.es' },
        { prefix: '36',   flag: '🇭🇺', kunci: 'group.negara.hu' },
        { prefix: '39',   flag: '🇮🇹', kunci: 'group.negara.it' },
        { prefix: '40',   flag: '🇷🇴', kunci: 'group.negara.ro' },
        { prefix: '41',   flag: '🇨🇭', kunci: 'group.negara.ch' },
        { prefix: '43',   flag: '🇦🇹', kunci: 'group.negara.at' },
        { prefix: '44',   flag: '🇬🇧', kunci: 'group.negara.gb' },
        { prefix: '45',   flag: '🇩🇰', kunci: 'group.negara.dk' },
        { prefix: '46',   flag: '🇸🇪', kunci: 'group.negara.se' },
        { prefix: '47',   flag: '🇳🇴', kunci: 'group.negara.no' },
        { prefix: '48',   flag: '🇵🇱', kunci: 'group.negara.pl' },
        { prefix: '49',   flag: '🇩🇪', kunci: 'group.negara.de' },
        { prefix: '51',   flag: '🇵🇪', kunci: 'group.negara.pe' },
        { prefix: '52',   flag: '🇲🇽', kunci: 'group.negara.mx' },
        { prefix: '54',   flag: '🇦🇷', kunci: 'group.negara.ar' },
        { prefix: '55',   flag: '🇧🇷', kunci: 'group.negara.br' },
        { prefix: '56',   flag: '🇨🇱', kunci: 'group.negara.cl' },
        { prefix: '57',   flag: '🇨🇴', kunci: 'group.negara.co' },
        { prefix: '58',   flag: '🇻🇪', kunci: 'group.negara.ve' },
        { prefix: '60',   flag: '🇲🇾', kunci: 'group.negara.my' },
        { prefix: '61',   flag: '🇦🇺', kunci: 'group.negara.au' },
        { prefix: '62',   flag: '🇮🇩', kunci: 'group.negara.id' },
        { prefix: '63',   flag: '🇵🇭', kunci: 'group.negara.ph' },
        { prefix: '64',   flag: '🇳🇿', kunci: 'group.negara.nz' },
        { prefix: '65',   flag: '🇸🇬', kunci: 'group.negara.sg' },
        { prefix: '66',   flag: '🇹🇭', kunci: 'group.negara.th' },
        { prefix: '81',   flag: '🇯🇵', kunci: 'group.negara.jp' },
        { prefix: '82',   flag: '🇰🇷', kunci: 'group.negara.kr' },
        { prefix: '84',   flag: '🇻🇳', kunci: 'group.negara.vn' },
        { prefix: '86',   flag: '🇨🇳', kunci: 'group.negara.cn' },
        { prefix: '90',   flag: '🇹🇷', kunci: 'group.negara.tr' },
        { prefix: '91',   flag: '🇮🇳', kunci: 'group.negara.in' },
        { prefix: '92',   flag: '🇵🇰', kunci: 'group.negara.pk' },
        { prefix: '93',   flag: '🇦🇫', kunci: 'group.negara.af' },
        { prefix: '94',   flag: '🇱🇰', kunci: 'group.negara.lk' },
        { prefix: '95',   flag: '🇲🇲', kunci: 'group.negara.mm' },
        { prefix: '98',   flag: '🇮🇷', kunci: 'group.negara.ir' },
        { prefix: '212',  flag: '🇲🇦', kunci: 'group.negara.ma' },
        { prefix: '213',  flag: '🇩🇿', kunci: 'group.negara.dz' },
        { prefix: '216',  flag: '🇹🇳', kunci: 'group.negara.tn' },
        { prefix: '218',  flag: '🇱🇾', kunci: 'group.negara.ly' },
        { prefix: '220',  flag: '🇬🇲', kunci: 'group.negara.gm' },
        { prefix: '221',  flag: '🇸🇳', kunci: 'group.negara.sn' },
        { prefix: '234',  flag: '🇳🇬', kunci: 'group.negara.ng' },
        { prefix: '251',  flag: '🇪🇹', kunci: 'group.negara.et' },
        { prefix: '254',  flag: '🇰🇪', kunci: 'group.negara.ke' },
        { prefix: '255',  flag: '🇹🇿', kunci: 'group.negara.tz' },
        { prefix: '256',  flag: '🇺🇬', kunci: 'group.negara.ug' },
        { prefix: '260',  flag: '🇿🇲', kunci: 'group.negara.zm' },
        { prefix: '263',  flag: '🇿🇼', kunci: 'group.negara.zw' },
        { prefix: '966',  flag: '🇸🇦', kunci: 'group.negara.sa' },
        { prefix: '967',  flag: '🇾🇪', kunci: 'group.negara.ye' },
        { prefix: '968',  flag: '🇴🇲', kunci: 'group.negara.om' },
        { prefix: '971',  flag: '🇦🇪', kunci: 'group.negara.ae' },
        { prefix: '972',  flag: '🇮🇱', kunci: 'group.negara.il' },
        { prefix: '973',  flag: '🇧🇭', kunci: 'group.negara.bh' },
        { prefix: '974',  flag: '🇶🇦', kunci: 'group.negara.qa' },
        { prefix: '975',  flag: '🇧🇹', kunci: 'group.negara.bt' },
        { prefix: '976',  flag: '🇲🇳', kunci: 'group.negara.mn' },
        { prefix: '977',  flag: '🇳🇵', kunci: 'group.negara.np' },
        { prefix: '992',  flag: '🇹🇯', kunci: 'group.negara.tj' },
        { prefix: '993',  flag: '🇹🇲', kunci: 'group.negara.tm' },
        { prefix: '994',  flag: '🇦🇿', kunci: 'group.negara.az' },
        { prefix: '995',  flag: '🇬🇪', kunci: 'group.negara.ge' },
        { prefix: '996',  flag: '🇰🇬', kunci: 'group.negara.kg' },
        { prefix: '998',  flag: '🇺🇿', kunci: 'group.negara.uz' },
      ];

      function getCountry(num) {
        // sort by prefix length descending untuk match paling spesifik duluan
        const sorted = [...COUNTRY_MAP].sort((a, b) => b.prefix.length - a.prefix.length);
        for (const c of sorted) {
          if (num.startsWith(c.prefix)) return `${c.flag} ${T(c.kunci)}`;
        }
        return T('group.negara_tidak_diketahui');
      }

      const meta    = await getMeta();
      const members = meta?.participants || [];
      const counts  = {};

      for (const p of members) {
        // engine return JID sebagai @lid, gunakan phoneNumber field langsung
        const rawJid = p.jid || p.lid || '';
        const isPhone = rawJid.endsWith('@s.whatsapp.net') || rawJid.endsWith('@c.us');
        const num = isPhone
          ? rawJid.split('@')[0]
          : (p.phoneNumber ? p.phoneNumber.replace(/\D/g, '') : null);
        const country = num ? getCountry(num) : T('group.negara_tidak_diketahui');
        counts[country] = (counts[country] || 0) + 1;
      }

      const sorted = Object.entries(counts).sort((a, b) => b[1] - a[1]);
      const lines  = sorted.map(([country, count]) => `${country}: ${count}`).join('\n');
      await reply(T('group.asal_header', { list: lines, total: members.length }));
      return true;
    }

    // ── mulaiabsen ───────────────────────────────────────────────────────────
    case 'mulaiabsen': {
      if (!await isAdmin()) { await reply(mess.GrupAdmin); return true; }
      const title = args.join(' ') || T('group.absen_judul_default');
      absenStore.set(jid, { title, members: new Set() });
      await reply(T('group.absen_mulai', { judul: title, p }));
      return true;
    }

    // ── absen ─────────────────────────────────────────────────────────────────
    case 'absen': {
      if (!absenStore.has(jid)) { await reply(T('group.absen_belum_aktif', { p })); return true; }
      const session = absenStore.get(jid);
      if (session.members.has(sender)) {
        await reply(T('group.absen_sudah', { nama: ctx.pushName }));
      } else {
        session.members.add(sender);
        // Resolve phone number dari metadata untuk display
        const meta = await getMeta();
        const participant = meta?.participants.find(p => p.jid === sender || p.lid === sender);
        const phoneNum = participant?.phoneNumber
          ? String(participant.phoneNumber).replace(/\D/g, '')
          : sender.split('@')[0];
        await reply(T('group.absen_ok', {
          nama: ctx.pushName, nomor: phoneNum, total: session.members.size,
        }));
      }
      return true;
    }

    // ── cekabsen ──────────────────────────────────────────────────────────────
    case 'cekabsen': {
      if (!absenStore.has(jid)) { await reply(T('group.cekabsen_kosong')); return true; }
      const session = absenStore.get(jid);
      const meta    = await getMeta();
      const memberList = [...session.members];
      const mentionJids = memberList.map(m => {
        const p = meta?.participants.find(p => p.jid === m || p.lid === m);
        return p?.jid || m;
      });
      const list = memberList.map((m, i) => {
        const p = meta?.participants.find(p => p.jid === m || p.lid === m);
        const tag = p?.jid ? p.jid.split('@')[0] : m.split('@')[0];
        return `${i + 1}. @${tag}`;
      }).join('\n');
      await client.message.send(jid, {
        type: 'text',
        text: T('group.cekabsen_hasil', {
          judul: session.title,
          total: session.members.size,
          list: list || T('group.cekabsen_belum_ada'),
        }),
        mentions: mentionJids,
      });
      return true;
    }

    // ── hapusabsen ────────────────────────────────────────────────────────────
    case 'hapusabsen': {
      if (!await isAdmin()) { await reply(mess.GrupAdmin); return true; }
      absenStore.delete(jid);
      await reply(T('group.hapusabsen_ok'));
      return true;
    }

    // ── afk ───────────────────────────────────────────────────────────────────
    case 'afk': {
      const reason = args.join(' ') || T('group.afk_alasan_default');
      afkStore.set(`${jid}:${sender}`, { reason, since: Date.now() });
      await reply(T('group.afk_ok', { nama: ctx.pushName, alasan: reason }));
      return true;
    }

    // ── listafk ───────────────────────────────────────────────────────────────
    case 'listafk': {
      const afkList = [...afkStore.entries()]
        .filter(([k]) => k.startsWith(jid))
        .map(([k, v]) => `• @${k.split(':')[1].split('@')[0]} — ${v.reason}`);
      if (afkList.length === 0) { await reply(T('group.listafk_kosong')); return true; }
      const mentions = [...afkStore.keys()]
        .filter(k => k.startsWith(jid))
        .map(k => k.split(':')[1]);
      await client.message.send(jid, {
        type: 'text', text: T('group.listafk_hasil', { list: afkList.join('\n') }), mentions,
      });
      return true;
    }

    // ── topchat ───────────────────────────────────────────────────────────────
    case 'topchat': {
      // Limit 3x sehari per user (tanggal pakai WIB, biar reset-nya jam 00:00 WIB).
      const hariIni = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
      const kunciKuota = `${bare(ctx.sender)}|${hariIni}`;
      const sudahPakai = topchatKuota.get(kunciKuota) || 0;
      if (sudahPakai >= 3) { await reply(T('group.topchat_limit')); return true; }

      const tc = topchatStore.get(jid);
      if (!tc || tc.size === 0) { await reply(T('group.topchat_kosong')); return true; }

      const sorted = [...tc.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10);
      const mauTag = true; // selalu mention

      topchatKuota.set(kunciKuota, sudahPakai + 1);
      if (topchatKuota.size > 2000) {
        for (const k of topchatKuota.keys()) if (!k.endsWith(hariIni)) topchatKuota.delete(k);
      }

      // Nama: metadata grup dulu, lalu store kontak zapo (displayName/pushName/username).
      const meta = mauTag ? null : await getMeta().catch(() => null);
      const namaOrang = async (num) => {
        const p = meta?.participants?.find(x => {
          const j = String(x.jid || '').split('@')[0];
          const l = String(x.lid || '').split('@')[0];
          const n = String(x.phoneNumber || '').split('@')[0];
          return j === num || l === num || n === num;
        });
        let rec = null;
        try { rec = await client.stores?.contacts?.getByPhoneNumber?.(num) || null; } catch { /* diamkan */ }
        if (!rec) { try { rec = await client.stores?.contacts?.getByJid?.(num + '@s.whatsapp.net') || null; } catch { /* diamkan */ } }
        const live = topchatNama.get(jid)?.get(num);
        const nama = live || p?.displayName || p?.name || p?.notify || p?.pushName || rec?.displayName || rec?.pushName;
        const user = String(p?.username || rec?.username || '').replace(/^@/, '');
        if (nama && user) return `${nama} (@${user})`;
        if (nama) return nama;
        if (user) return `@${user}`;
        return num;
      };
      const labels = mauTag ? sorted.map(([num]) => '@' + num) : await Promise.all(sorted.map(([num]) => namaOrang(num)));

      const list = sorted
        .map(([ , count ], i) => T('group.baris_pesan', { no: i + 1, nama: labels[i], jumlah: count }))
        .join('\n');

      // mentionsForChat nyertain bentuk LID-nya — di grup LID, tag cuma nyantol
      // kalau `mentionedJid` bawa LID, bukan cuma nomor polos.
      await client.message.send(jid, {
        type: 'text',
        text: T('group.topchat_hasil', { list }),
        mentions: mentionsForChat(jid, sorted.map(([num]) => toPn(num))),
      });
      return true;
    }

    // ── setwelcome ────────────────────────────────────────────────────────────
    case 'setwelcome':
    case 'setleft':
    case 'setbye': {
      if (!await isAdmin()) { await reply(mess.GrupAdmin); return true; }
      const { db } = require('../../engine/store');
      const isWelcome = command === 'setwelcome';
      // welcome/left = sepasang: kolom teks + kolom saklarnya.
      const [colMsg, colOn] = isWelcome
        ? ['welcome_msg', 'welcome_on']
        : ['bye_msg',     'bye_on'];
      const teks = args.join(' ').trim();
      if (!teks) {
        await reply(isWelcome
          ? T('group.setwelcome_pakai', { p, cmd: command })
          : T('group.setbye_pakai', { p, cmd: command }));
        return true;
      }
      // Sekalian nyalain — admin yang barusan nulis pesannya nggak mungkin niat matiin.
      await db.groupSettings.setPesan(botData.id, jid, isWelcome ? 'welcome' : 'bye', teks);
      await reply(isWelcome
        ? T('group.setwelcome_ok', { p })
        : T('group.setbye_ok', { p }));
      return true;
    }

    // ── delwelcome ────────────────────────────────────────────────────────────
    case 'delwelcome': {
      if (!await isAdmin()) { await reply(mess.GrupAdmin); return true; }
      const { db } = require('../../engine/store');
      // Saklarnya sekalian dimatiin: kalau cuma di-NULL, engine jatuh balik ke
      // teks default .env dan sambutan tetep kekirim — padahal niatnya berhenti.
      await db.groupSettings.hapusPesan(botData.id, jid, 'welcome');
      await reply(T('group.delwelcome_ok', { p }));
      return true;
    }

    // ── delbye ────────────────────────────────────────────────────────────────
    case 'delbye': {
      if (!await isAdmin()) { await reply(mess.GrupAdmin); return true; }
      const { db } = require('../../engine/store');
      await db.groupSettings.hapusPesan(botData.id, jid, 'bye');
      await reply(T('group.delbye_ok', { p }));
      return true;
    }

    // ── banmember (ban lokal grup — kick + catat di group_ban) ──────────────────
    case 'banmember': {
      if (!await isBotAdmin()) { await reply(mess.BotAdmin); return true; }
      if (!await isAdmin()) { await reply(mess.GrupAdmin); return true; }
      const mentionedBan = ctx.msg.message?.extendedTextMessage?.contextInfo?.mentionedJid
        || ctx.mentioned || [];
      if (!mentionedBan[0]) {
        await reply(T('group.banmember_pakai', { p }));
        return true;
      }
      const { db } = require('../../engine/store');

      const banned = [];
      for (const target of mentionedBan) {
        try { await client.group.removeParticipants(jid, [target]); } catch {}
        await db.groupBan.tambah(botData.id, jid, target).catch(() => {});
        banned.push(`@${target.split('@')[0]}`);
      }
      await client.message.send(jid, {
        type: 'text',
        text: T('group.banmember_ok', { list: banned.join(', ') }),
        mentions: mentionedBan,
      });
      return true;
    }

    // ── unbanmember (hapus dari ban lokal grup) ───────────────────────────────
    case 'unbanmember': {
      if (!await isAdmin()) { await reply(mess.GrupAdmin); return true; }
      const mentionedUnban = ctx.msg.message?.extendedTextMessage?.contextInfo?.mentionedJid
        || ctx.mentioned || [];
      if (!mentionedUnban[0]) {
        await reply(T('group.unbanmember_pakai', { p }));
        return true;
      }
      const { db } = require('../../engine/store');
      const unbanned = [];
      for (const target of mentionedUnban) {
        await db.groupBan.hapusSatu(botData.id, jid, target).catch(() => {});
        unbanned.push(`@${target.split('@')[0]}`);
      }
      await client.message.send(jid, {
        type: 'text',
        text: T('group.unbanmember_ok', { list: unbanned.join(', ') }),
        mentions: mentionedUnban,
      });
      return true;
    }

    // ── setppgc ───────────────────────────────────────────────────────────────
    // Ganti foto profil grup (reply gambar)
    // Client signature: setProfilePicture(jid, buffer) — arg-nya JANGAN dibalik,
    // kalau kebalik engine lama nge-`in`-in string jid dan error
    // "Cannot use 'in' operator to search for 'stream' in <jid>".
    case 'setppgc': {
      if (!await isBotAdmin()) { await reply(mess.BotAdmin); return true; }
      if (!await isAdmin()) { await reply(mess.GrupAdmin); return true; }

      const quotedMsg = ctx.msg?.message?.extendedTextMessage?.contextInfo?.quotedMessage;
      const imgMsg    = quotedMsg?.imageMessage || ctx.msg?.message?.imageMessage;
      if (!imgMsg) {
        await reply(T('group.setppgc_pakai', { p }));
        return true;
      }
      try {
        const buffer = await client.message.downloadBytes(
          quotedMsg ? { imageMessage: imgMsg } : ctx.msg.message
        );
        await client.profile.setProfilePicture(jid, buffer);
        await reply(T('group.setppgc_ok'));
      } catch (e) { await reply(T('group.setppgc_gagal', { error: rapikanError(e) })); }
      return true;
    }

    // ── sider (cek member pasif) ──────────────────────────────────────────────
    case 'sider': {
      const tc = topchatStore.get(jid);
      const meta = await getMeta();
      if (!meta) { await reply(T('group.sider_gagal_meta')); return true; }

      if (!tc || tc.size === 0) {
        await reply(T('group.sider_kosong'));
        return true;
      }

      // Member yang ada di grup tapi tidak ada di topchat = pasif.
      // Wajib LID -> nomor dulu: `bare()` cuma motong '@…', jadi buat peserta
      // ber-LID hasilnya angka LID (123…) — nggak akan pernah sama dengan kunci
      // topchat yang nomor asli (628…), dan semua orang kelihatan pasif.
      const peserta = meta.participants.map(p => p.lid || p.jid).filter(Boolean);
      const nomor   = await Promise.all(peserta.map(l => lidToPnAsync(sock, l)));
      const aktif   = new Set(tc.keys());
      const semua   = [...new Set(nomor.map(bare).filter(Boolean))];
      const pasif   = semua.filter(m => !aktif.has(m));

      if (pasif.length === 0) {
        await reply(T('group.sider_semua_aktif'));
        return true;
      }

      const CHUNK = 20;
      const lines = pasif.map((m, i) => `${i + 1}. @${m}`);
      for (let i = 0; i < lines.length; i += CHUNK) {
        const header = i === 0
          ? T('group.sider_header', { pasif: pasif.length, total: semua.length })
          : T('group.sider_lanjutan');
        await client.message.send(jid, {
          type: 'text',
          text: header + lines.slice(i, i + CHUNK).join('\n'),
          // mentionsForChat nyertain bentuk LID-nya; nomor polos doang nggak nyantol di grup LID.
          mentions: mentionsForChat(jid, pasif.slice(i, i + CHUNK).map(toPn)),
        });
      }
      return true;
    }

    // ── listtotalpesan ────────────────────────────────────────────────────────
    case 'listtotalpesan': {
      const tc = topchatStore.get(jid);
      if (!tc || tc.size === 0) {
        await reply(T('group.totalpesan_kosong'));
        return true;
      }
      const sorted = [...tc.entries()].sort((a, b) => b[1] - a[1]);
      const CHUNK  = 25;
      const total  = sorted.reduce((s, [, c]) => s + c, 0);
      const lines  = sorted.map(([ num, count ], i) =>
        T('group.baris_pesan', { no: i + 1, nama: `@${num}`, jumlah: count }));
      for (let i = 0; i < lines.length; i += CHUNK) {
        const header = i === 0
          ? T('group.totalpesan_header', { member: sorted.length, pesan: total })
          : T('group.totalpesan_lanjutan');
        const potong = sorted.slice(i, i + CHUNK);
        await client.message.send(jid, {
          type: 'text',
          text: header + lines.slice(i, i + CHUNK).join('\n'),
          mentions: mentionsForChat(jid, potong.map(([num]) => toPn(num))),
        });
      }
      return true;
    }

    // ── setopen / setclose ────────────────────────────────────────────────────
    // Jadwal buka-tutup otomatis per grup (cron di server.js), plus teks
    // pengumuman yang dikirim ke grup saat jadwalnya jalan.
    // Format: `.setopen 07.00 <teks>` — teks opsional (default dari .env).
    case 'setopen':
    case 'setclose': {
      if (!await isAdmin()) { await reply(mess.GrupAdmin); return true; }
      const isOpen = command === 'setopen';

      // Arg pertama jam (HH.MM) = set jadwalnya; sisa argumen = teks pengumuman.
      // Tanpa jam = argumennya murni teks pengumuman:
      //   .setclose Selamat tinggal @user dari @namegc
      const jam  = normalizeJam(args[0]);
      const teks = (jam ? args.slice(1) : args).join(' ').trim();

      if (!jam && !teks) {
        await reply(
          (isOpen
            ? T('group.setopen_kosong', { p, cmd: command })
            : T('group.setclose_kosong', { p, cmd: command })) +
          catatan(command)
        );
        return true;
      }

      const kolomJam  = isOpen ? 'open_time' : 'close_time';
      const kolomTeks = isOpen ? 'open_msg' : 'close_msg';

      const { db } = require('../../engine/store');
      // COALESCE: cuma ganti teks = jadwal lama jangan kehapus (dan sebaliknya).
      await db.groupSettings.setJam(botData.id, jid, kolomJam, kolomTeks, jam, teks || null);

      await reply(
        (isOpen ? T('group.setopen_ok_judul') : T('group.setclose_ok_judul')) +
        (jam ? T('group.setjam_jadwal', { jam }) : '') +
        (teks ? T('group.setjam_teks', { teks }) : T('group.setjam_teks_bawaan'))
      );
      return true;
    }

    // ── catatan — daftar variable template ────────────────────────────────────
    // `.catatan <topik>` buat lihat variable yang didukung di satu topik.
    case 'catatan': {
      const topik = (args[0] || command.slice('catatan'.length) || '')
        .toLowerCase().replace(/^\./, '');
      const label = { setwelcome: 'setwelcome', setbye: 'setbye', setleft: 'setbye',
        setproses: 'setproses', setdone: 'setdone', setlist: 'setlist',
        setopen: 'setopen', setopen2: 'setopen', setclose: 'setclose',
        '': 'template' }[topik] || (topik || null);
      await reply(T('group.catatan_header', { p }) + catatan(label));
      return true;
    }

    // ── swgc (kirim status/story ke grup) ────────────────────────────────────
    case 'swgc':
    case 'upswgc': {
      // Gate: cuma ADMIN GRUP, OWNER, atau DEV yang boleh menyuruh.
      //
      // Dan bot TIDAK perlu jadi admin — cuma perlu ikut jadi anggota grup.
      // (Yang salah tadi: pesan ⚠️ di bawah menyuruh "bot harus admin"; itu
      // salah baca catatan referensi. Batasannya ada di SIAPA YANG MENYURUH.)
      //
      // Owner/dev dilewatkan lebih dulu supaya mereka tetap bisa nembak ke grup
      // lain lewat `idgc|caption` (di situ mereka bukan anggota grup tujuan,
      // jadi `isAdmin()` pasti gagal).
      if (!ctx.isOwner && !ctx.isDev && !await isAdmin()) {
        await reply(mess.GrupAdmin);
        return true;
      }

      const teks = args.join(' ').trim();

      // Owner boleh nembak ke grup lain: `.swgc <idgc>@g.us|caption`
      // (persis `refrensi-botz/plugins/owner-upswtag.js`).
      let targetGc = jid;
      let caption = teks;
      if (ctx.isOwner) {
        const [idgc, ...sisa] = teks.split('|');
        if (sisa.length && idgc.trim().endsWith('@g.us')) {
          targetGc = idgc.trim();
          caption = sisa.join('|').trim();
        }
      }

      // Ambil media dari quoted message atau pesan saat ini.
      // PENTING: `.swgc test` di grup HARUS tetap jadi teks status — jalur teks
      // referensi juga gitu. Dulu `hasMedia` ikut ngitung `quotedMessage` yang
      // cuma cursor/mention (SELALU ada di reply), jadi `.swgc test` nyasar ke
      // jalur media, `downloadBytes` gagal, dan hasilnya video KOSONG yang
      // diterima WA tanpa error.
      const quotedMsg = ctx.msg?.message?.extendedTextMessage?.contextInfo?.quotedMessage;
      const imgMsg    = quotedMsg?.imageMessage  || ctx.msg?.message?.imageMessage;
      const vidMsg    = quotedMsg?.videoMessage  || ctx.msg?.message?.videoMessage;
      const audMsg    = quotedMsg?.audioMessage  || ctx.msg?.message?.audioMessage;

      try {
        let content;

        if (imgMsg) {
          const buffer = await client.message.downloadBytes({ imageMessage: imgMsg });
          const { imageMessage } = await client.message.prepareMedia(buffer, { type: 'image', mimetype: imgMsg.mimetype || 'image/jpeg' });
          content = { imageMessage: { ...imageMessage, ...(caption && { caption }) } };
        } else if (vidMsg) {
          const buffer = await client.message.downloadBytes({ videoMessage: vidMsg });
          const { videoMessage } = await client.message.prepareMedia(buffer, { type: 'video', mimetype: vidMsg.mimetype || 'video/mp4' });
          content = {
            videoMessage: {
              ...videoMessage,
              seconds: videoMessage.seconds || vidMsg.seconds || 1,
              ...(caption && { caption }),
            },
          };
        } else if (audMsg) {
          const rawBuf = await client.message.downloadBytes({ audioMessage: audMsg });
          // WhatsApp status HANYA mendukung voice status: format wajib OGG Opus VOIP, mono 48kHz, max 30 detik
          const ext = (audMsg.mimetype || '').includes('ogg') ? 'ogg' : ((audMsg.mimetype || '').includes('mp4') ? 'm4a' : 'mp3');
          const tmpIn = path.join(os.tmpdir(), `swgc_in_${Date.now()}.${ext}`);
          const tmpOut = path.join(os.tmpdir(), `swgc_out_${Date.now()}.ogg`);
          fs.writeFileSync(tmpIn, rawBuf);
          let duration = audMsg.seconds || 30;
          try {
            execFileSync('ffmpeg', [
              '-y', '-i', tmpIn,
              '-vn',
              '-c:a', 'libopus',
              '-b:a', '24k',
              '-vbr', 'on',
              '-compression_level', '10',
              '-application', 'voip',
              '-ac', '1',
              '-ar', '48000',
              '-avoid_negative_ts', 'make_zero',
              '-map_metadata', '-1',
              tmpOut,
            ], { stdio: 'ignore' });
            try {
              const durStr = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', tmpOut]).toString().trim();
              if (durStr && !isNaN(durStr)) duration = Math.round(parseFloat(durStr));
            } catch {}
          } catch (e) {
            console.error('[swgc] konversi audio ke opus gagal:', e.message);
          }
          const buf = fs.existsSync(tmpOut) ? fs.readFileSync(tmpOut) : rawBuf;
          try { fs.unlinkSync(tmpIn); } catch {}
          try { fs.unlinkSync(tmpOut); } catch {}

          const { audioMessage } = await client.message.prepareMedia(buf, { type: 'ptt', mimetype: 'audio/ogg; codecs=opus' });
          const waveform = audMsg.waveform || Buffer.from(new Uint8Array(64).map((_, i) => Math.floor(Math.sin((i / 64) * Math.PI) * 70 + Math.random() * 20)));

          content = {
            audioMessage: {
              ...audioMessage,
              seconds: duration,
              ptt: true,
              waveform,
            },
          };
        } else if (caption) {
          // Proto mentah, bukan shorthand `{ text }` — lihat catatan di
          // engine/zapo/client.js `relayStatusGrup`.
          content = { extendedTextMessage: { text: caption } };
        } else {
          await reply(
            T('group.swgc_pakai', { p }) +
            (ctx.isOwner ? T('group.swgc_pakai_owner', { p }) : '')
          );
          return true;
        }

        // Kirim sebagai status grup.
        //
        // `client.message.relayStatusGrup()` (adapter) yang membungkus:
        // `groupStatusMessageV2` + `messageSecret` di DUA lapis, persis bentuk
        // yang terbukti jalan di `refrensi-botz/plugins/owner-upswtag.js`.
        //
        // Hasilnya dilaporkan APA ADANYA: WA bisa membalas ack berisi `error`
        // walaupun promise-nya resolve. Tanpa mencetak `ack.error`, "sukses"
        // tidak bisa dibedakan dari "diterima lalu ditolak" — dan itu yang dulu
        // bikin centang ✅ terkirim padahal statusnya tidak pernah jadi.
        try {
          const hasil = await client.message.relayStatusGrup(targetGc, content);
          const ack = hasil?.ack || {};
          if (ack.error) {
            console.error(`[swgc] WA menolak status grup: error=${ack.error} id=${hasil?.id || '-'}`);
            await react('⚠️');
            // `ack.error` = kode protokol WA (mis. "negative publish ack") — tetap di log,
            // jangan dikirim ke chat: user nggak bisa ngapa-ngapain dengan kode itu.
            await reply(T('group.swgc_ditolak'));
          } else {
            await react('✅');
          }
        } catch (e) {
          const pesan = String(e?.message || e);
          console.error(`[swgc] gagal kirim status grup: ${pesan}`);
          // `negative publish ack`/400 polos = WA menolak di level policy.
          // Selain itu (mis. 479 SMAX_INVALID) = jalurnya memang belum didukung,
          // jadi beri tahu apa adanya alih-alih centang palsu.
          const policyWA = /\b400\b/.test(pesan) && !/\b479\b/.test(pesan);
          await reply(policyWA
            ? T('group.swgc_policy')
            : T('group.swgc_gagal', { error: rapikanError(e) }));
        }
      } catch (e) {
        // CATAT DULU, baru dirapikan. `rapikanError()` menyamarkan pesan teknis
        // untuk user; kalau hasil samarannya jadi satu-satunya jejak, siapa pun
        // yang men-debug jadi buta. Ini yang bikin bug media di atas tidak
        // meninggalkan satu baris pun di log.
        console.error(`[swgc] gagal (unduh/unggah media?):`, e?.stack || e?.message || e);
        await reply(T('group.swgc_gagal_umum', { error: rapikanError(e) }));
      }
      return true;
    }

    // ── default ───────────────────────────────────────────────────────────────
    default:
      return false;
  }
};

// Command yang kena limit untuk user biasa
module.exports.ringkasPesan = ringkasPesan;   // dipakai test/antidelete-strip.js
module.exports.isiRekaman   = isiRekaman;     // idem
module.exports.limitedCmds = new Set([
  'tagall','tagadmin','tagme','hidetag','h',
  'kick','kickall','promote','demote','add','addai',
  'open','close','mute','unmute','setname','setdesc',
  'grupopen','grupclose','gcopen','gcclose','linkgc','setnamegc',
  'link','groupinfo','idgc','leavegc','listadmin',
  'getpp','pp','totag','delete','cekasalmember',
  'mulaiabsen','absen','cekabsen','hapusabsen',
  'afk','listafk','topchat','swgc','upswgc','acc','accall',
]);
