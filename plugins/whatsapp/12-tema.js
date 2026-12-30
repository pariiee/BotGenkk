'use strict';

/**
 * plugins/whatsapp/12-tema.js
 * Commands: tema, settema, theme, temagc
 *
 * Ganti tema (warna latar) grup WhatsApp lewat stanza `chat_theme`.
 *
 * Asalnya dari referensi Baileys yang dikasih Pak: WhatsApp menerima pengaturan
 * tema sebagai pesan grup terenkripsi `skmsg` bermediatype `chat_theme`, dengan
 * isi proto:
 *
 *     Message.protocolMessage(98) { type(16) = 34, 242: ChatThemeSetting }
 *
 * zapo 1.12.1 belum punya API resmi untuk ini, jadi pengirimannya lewat
 * `client.message.kirimPesanGrupMentah()` — jalur bagian-dalam zapo yang sudah
 * diverifikasi ada di versi terpasang (lihat komentar di engine/zapo/client.js
 * dan references/porting-baileys-features.md).
 *
 * Wallpaper foto (eksperimen 2026-11-26): payload `ChatThemeSetting.customImage`
 * ADA di proto zapo, tapi tipe unggah `chat-wallpaper-image` TIDAK ada di tabel
 * zapo 1.12.1 — plugin ini menambal tabelnya saat runtime (fallback ke
 * `/mms/image` kalau gagal). Belum terbukti diterima semua klien WhatsApp.
 *
 * Gerbang akses: cuma di grup, dan cuma admin grup (atau owner/dev bot).
 */

const { proto } = require('zapo-js');
const mess = require('../../config/mess');

const COMMANDS = new Set(['tema', 'settema', 'theme', 'temagc', 'temafoto', 'temagambar', 'wallpaper']);

const WARNA_CEPAT = {
  pink: 'ff69b4',
  biru: '1e90ff',
  ungu: '9b59b6',
  hitam: '121212',
  hijau: '2ecc71',
  merah: 'e74c3c',
  kuning: 'f1c40f',
  oren: 'e67e22',
  putih: 'f5f6fa',
};

// Daftar tema siap pakai (nomor -> id). Dipakai `.tema list` dan `.tema <nomor>`.
const TEMA_LIST = [
  'default', 'whatsapp-green', 'pearl-indigo', 'tyrian-purple', 'sunset-orange',
  'merino-teal', 'royal-blue', 'dark-cerulean', 'charcoal-green', 'persian-plum',
  'dune-mono', 'default-blue', 'default-mono', 'sky-blue', 'brown', 'cream',
  'emerald', 'lemon', 'lime', 'pink', 'red', 'sunrise-orange', 'warm-yellow',
  'aurora', 'gradient', 'iridescent', 'lava-lamp',
  'wallpaper_bloom_001', 'wallpaper_sunset_001', 'wallpaper_night_001',
  'wallpaper_space_001', 'wallpaper_violet_001', 'wallpaper_lilac_001',
];

// Tipe proto ChatThemeSetting ada di bundel zapo (verified lewat encode).
// Kalau hilang (versi lain), command ini bilang terus terang daripada kirim
// payload kosong.
const ADA_PROTO_TEMA = typeof proto?.Message?.ChatThemeSetting?.encode === 'function';
if (!ADA_PROTO_TEMA) {
  console.warn('[TEMA] proto.Message.ChatThemeSetting tidak ada di zapo ini — command tema dilewati');
}

// ── Penulis protobuf kecil ───────────────────────────────────────────────────
// Cuma butuh varint + field length-delimited; nggak perlu protobufjs.
const varint = (n) => {
  const out = [];
  let v = Number(n) >>> 0;
  while (v > 127) { out.push((v & 127) | 128); v >>>= 7; }
  out.push(v);
  return Buffer.from(out);
};
const tag = (field, wire) => varint((field << 3) | wire);
const fBytes = (field, buf) => Buffer.concat([tag(field, 2), varint(buf.length), Buffer.from(buf)]);
const fVarint = (field, n) => Buffer.concat([tag(field, 0), varint(n)]);

/**
 * Bungkus payload tema jadi pesan yang dibaca WhatsApp:
 *
 *   Message.protocolMessage (tag 98 = field 12) {
 *     type (tag 16 = field 2)   = 34   // ProtocolMessage.Type.CHAT_THEME_SETTING
 *     theme (tag 242 = field 30) = <ChatThemeSetting>
 *   }
 *
 * Angka di komentar itu TAG protobuf, persis seperti referensi.
 * `34` bukan karangan: di proto zapo enum-nya `t[e[34]] = "CHAT_THEME_SETTING"`.
 */
const bungkusTema = (payload) => fBytes(12, Buffer.concat([fVarint(2, 34), fBytes(30, payload)]));

const ANIMATED_WALLPAPERS = new Set(['gradient', 'iridescent', 'aurora', 'lava-lamp', 'lavalamp']);

/** Payload `ChatThemeSetting`: warna solid, theme id, wallpaper, animated, atau reset. */
const payloadTema = (mode) => {
  const isi = { settingTimestampMs: Date.now() };
  if (mode.reset) {
    isi.clearTheme = true;
  } else if (mode.hex) {
    const argb = (0xff000000 | parseInt(mode.hex, 16)) >>> 0;
    isi.wallpaper = 'solidColor';
    isi.solidColor = {
      backgroundLightArgb: argb,
      backgroundDarkArgb: argb,
      isDoodleEnabled: true,
    };
  } else if (mode.animated) {
    isi.wallpaper = 'animatedWallpaper';
    isi.animatedWallpaper = { animatedWallpaperId: mode.value, dimLevel: 0.2 };
  } else if (mode.wallpaper) {
    isi.wallpaper = 'stockImage';
    isi.stockImage = { stockImageId: mode.value, dimLevel: 0 };
  } else if (mode.themeId) {
    isi.colorSchemeId = mode.value;
  }
  return Buffer.from(proto.Message.ChatThemeSetting.encode(isi).finish());
};

// ── Wallpaper foto ───────────────────────────────────────────────────────────
// zapo 1.12.1 belum punya tipe unggah `chat-wallpaper-image`, dan menambal
// MEDIA_UPLOAD_PATHS saja TIDAK cukup: prepareMedia tetap memakai jalur
// /mms/image, sehingga WhatsApp tidak mengenali file sebagai wallpaper dan
// tema foto gagal diterapkan. Jalur yang benar: enkripsi sendiri (AES-256-CBC
// + HMAC sesuai spesifikasi wallpaper), lalu unggah ke /mms/chat-wallpaper-image.
const cryptoWp = require('crypto');

/** Enkripsi media wallpaper sesuai spesifikasi WhatsApp chat wallpaper. */
function enkripsiWallpaper(buffer) {
  const mediaKey = cryptoWp.randomBytes(32);
  const expanded = Buffer.from(cryptoWp.hkdfSync(
    'sha256', mediaKey, Buffer.alloc(32), Buffer.from('WhatsApp Chat Wallpaper Keys'), 112
  ));
  const iv = expanded.subarray(0, 16);
  const cipherKey = expanded.subarray(16, 48);
  const macKey = expanded.subarray(48, 80);
  const cipher = cryptoWp.createCipheriv('aes-256-cbc', cipherKey, iv);
  const enc = Buffer.concat([cipher.update(buffer), cipher.final()]);
  const mac = cryptoWp.createHmac('sha256', macKey).update(Buffer.concat([iv, enc])).digest().subarray(0, 10);
  const encFile = Buffer.concat([enc, mac]);
  return {
    encFile,
    mediaKey,
    fileSha256: cryptoWp.createHash('sha256').update(buffer).digest(),
    fileEncSha256: cryptoWp.createHash('sha256').update(encFile).digest(),
  };
}

/** Ambil auth + daftar host unggah media dari server WhatsApp. */
async function koneksiMedia(client) {
  const mentah = client.raw || client;
  const cache = mentah?.message?.mediaUploadOptions?.getMediaConnCache?.();
  if (cache?.auth && cache?.hosts?.length) return cache;

  const iq = await mentah.queryWithContext('media_conn', {
    tag: 'iq',
    attrs: { to: 's.whatsapp.net', type: 'set', xmlns: 'w:m' },
    content: [{ tag: 'media_conn', attrs: {} }],
  });
  const path = require('path');
  const akar = path.dirname(require.resolve('zapo-js'));
  const { parseMediaConnResponse } = require(path.join(akar, 'media', 'index.js'));
  return parseMediaConnResponse(iq, Date.now());
}

/** Unggah wallpaper terenkripsi ke host media WhatsApp. */
async function unggahWallpaper(client, buffer) {
  const { encFile, mediaKey, fileSha256, fileEncSha256 } = enkripsiWallpaper(buffer);
  const conn = await koneksiMedia(client);
  const token = fileEncSha256.toString('base64url');
  const auth = encodeURIComponent(conn.auth);
  const hosts = (conn.hosts || [])
    .map((h) => (typeof h === 'string' ? h : h?.hostname))
    .filter(Boolean);
  if (!hosts.length) throw new Error('host unggah media tidak tersedia');

  const galat = [];
  for (const host of hosts) {
    const url = `https://${host}/mms/chat-wallpaper-image/${encodeURIComponent(token)}?auth=${auth}&token=${encodeURIComponent(token)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', Origin: 'https://web.whatsapp.com' },
      body: encFile,
    }).catch((e) => ({ ok: false, statusText: e.message }));
    if (!res?.ok) { galat.push(`${host}: ${res?.status || res?.statusText || 'gagal'}`); continue; }
    const json = await res.json().catch(() => null);
    const directPath = json?.direct_path || json?.directPath;
    if (!directPath) { galat.push(`${host}: direct_path kosong`); continue; }
    return { directPath, mediaKey, fileEncSha256, fileSha256 };
  }
  throw new Error(`unggah wallpaper ditolak semua host (${galat.join('; ')})`);
}

/** Isi media dari hasil `prepareMedia` (key-nya ikut jenis upload). */
const ambilMedia = (hasil) => hasil?.imageMessage
  || (hasil && Object.values(hasil).find((v) => v && v.directPath))
  || null;

/** Foto dari pesan ini atau dari pesan yang di-reply. */
async function gambarDariPesan(ctx) {
  const raw = ctx.msg?.message || {};
  const kutip = raw.extendedTextMessage?.contextInfo?.quotedMessage
    || raw.imageMessage?.contextInfo?.quotedMessage
    || raw.videoMessage?.contextInfo?.quotedMessage
    || null;
  for (const wadah of [raw, kutip].filter(Boolean)) {
    for (const tipe of ['imageMessage', 'stickerMessage']) {
      const isi = wadah[tipe];
      if (!isi) continue;
      try {
        const buf = Buffer.from(await ctx.client.message.downloadBytes({ [tipe]: isi }));
        if (buf?.length) return buf;
      } catch (e) {
        console.warn(`[TEMA] gagal unduh ${tipe}: ${e?.message || e}`);
      }
    }
  }
  return null;
}

/** Foto dari link (dipakai `.temafoto <url>`). */
async function gambarDariUrl(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`link gambar balas HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (!buf.length) throw new Error('gambar dari link kosong');
  if (buf.length > 8 * 1024 * 1024) throw new Error('gambar terlalu besar (maks 8 MB)');
  return buf;
}

/** Wallpaper sebaiknya JPEG, bukan WebP/sticker. */
async function jadikanJpeg(buf) {
  const sharp = require('sharp');
  return sharp(buf).resize({ width: 1080, height: 1920, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 88 }).toBuffer();
}

/** Payload ChatThemeSetting berisi wallpaper foto. */
function payloadWallpaper(media) {
  return Buffer.from(proto.Message.ChatThemeSetting.encode({
    settingTimestampMs: Date.now(),
    wallpaper: 'customImage',
    customImage: {
      directPath: media.directPath,
      mediaKey: media.mediaKey,
      fileSha256: media.fileSha256,
      fileEncSha256: media.fileEncSha256,
      dimLevel: 0,
    },
  }).finish());
}

const telanjang = (j) => String(j || '').split(':')[0].split('@')[0];

/** Peserta grup yang cocok dengan salah satu identitas (nomor/LID). */
const cariPeserta = (meta, kandidat) => {
  const k = (kandidat || []).map(telanjang).filter(Boolean);
  if (k.length === 0) return null;
  return (meta?.participants || []).find((p) => {
    const dia = [p.jid, p.lid, p.phoneNumber].map(telanjang).filter(Boolean);
    return dia.some((x) => k.includes(x));
  }) || null;
};

const caraPakai = (p, T) =>
  T('tema.cara_judul') + '\n\n'
  + T('tema.cara_warna', { p }) + '\n'
  + T('tema.cara_warna_list') + '\n'
  + T('tema.cara_hex', { p }) + '\n'
  + T('tema.cara_id', { p }) + '\n'
  + T('tema.cara_reset', { p }) + '\n'
  + T('tema.cara_foto', { p }) + '\n\n'
  + T('tema.cara_catatan');

module.exports = async function (ctx) {
  const { client, botData, jid, isGroup, body, command, args, reply, react, isOwner, isDev, isAdmin } = ctx;
  const T = typeof ctx.t === 'function' ? ctx.t : (k, v) => k;

  if (!COMMANDS.has(String(command || '').toLowerCase())) return false;

  if (!isGroup) {
    await reply(T('tema.only_group'));
    return true;
  }

  const p = botData?.prefix ?? '.';

  if (!ADA_PROTO_TEMA) {
    await reply(T('tema.unsupported'));
    return true;
  }

  const meta = await client.group?.queryGroupMetadata?.(jid).catch(() => null);
  if (!meta) {
    await reply(T('tema.gagal_grup'));
    return true;
  }

  // Identitas bot (buat cek bot admin). Kredensial bisa sinkron atau promise.
  const credsMentah = client.auth?.getCurrentCredentials?.() ?? {};
  const creds = (credsMentah && typeof credsMentah.then === 'function') ? await credsMentah : credsMentah;
  const aku = [creds?.meJid, creds?.meLid].map(telanjang).filter(Boolean);

  // Cuma admin grup / owner / dev.
  if (!isAdmin && !isOwner && !isDev) {
    await reply(T('tema.only_admin'));
    return true;
  }

  // Grup mode "cuma admin yang bisa ngomong" -> bot wajib admin dulu.
  if (meta.restrict === true) {
    const botAdmin = cariPeserta(meta, aku)?.isAdmin === true;
    if (!botAdmin) {
      await reply(T('tema.bot_admin'));
      return true;
    }
  }

  const q = args.join(' ').trim();

  // `.tema list` -> tampilkan daftar bernomor
  if (/^list$/i.test(q)) {
    const baris = TEMA_LIST.map((t, i) => `${i + 1}. ${t}`).join('\n');
    await reply(T('tema.daftar', { baris, p }));
    return true;
  }

  // `.tema <nomor>` -> pilih dari daftar
  let qResolved = q;
  if (/^\d+$/.test(q)) {
    const idx = parseInt(q, 10) - 1;
    if (idx < 0 || idx >= TEMA_LIST.length) {
      await reply(T('tema.nomor_invalid', { p }));
      return true;
    }
    qResolved = TEMA_LIST[idx];
  }

  // ── Wallpaper foto ────────────────────────────────────────────────────────
  const urlFoto = /^https?:\/\/\S+$/i.test(qResolved) ? qResolved : null;
  const mauWallpaper = ['temafoto', 'temagambar', 'wallpaper'].includes(String(command || '').toLowerCase())
    || Boolean(urlFoto);

  if (mauWallpaper) {
    await react(mess.reactLoading).catch(() => {});
    try {
      const mentah = urlFoto ? await gambarDariUrl(urlFoto) : await gambarDariPesan(ctx);
      if (!mentah) {
        await react(mess.reactError).catch(() => {});
        await reply(T('tema.foto_kosong'));
        return true;
      }
      const jpeg = await jadikanJpeg(mentah);

      // Jalur benar: enkripsi + unggah manual ke tipe `chat-wallpaper-image`.
      // prepareMedia tidak dipakai karena selalu memakai /mms/image.
      const media = await unggahWallpaper(client, jpeg);
      const jalur = 'chat-wallpaper-image';
      if (!media?.directPath) throw new Error('unggah wallpaper gagal (directPath kosong)');

      await client.message.kirimPesanGrupMentah(jid, bungkusTema(payloadWallpaper(media)), { mediatype: 'chat_theme' });
      console.log(`[TEMA] wallpaper foto terkirim (jalur unggah: ${jalur}, ${(jpeg.length / 1024).toFixed(0)} KB)`);

      await react(mess.reactSuccess).catch(() => {});
      await reply(T('tema.wallpaper_ok'));
    } catch (e) {
      console.error('[TEMA] gagal wallpaper:', e?.stack || e?.message || e);
      await react(mess.reactError).catch(() => {});
      await reply(T('tema.wallpaper_gagal', { e: e?.message || e }));
    }
    return true;
  }

  const preset = WARNA_CEPAT[qResolved.toLowerCase()];
  const hex = preset || (/^#?[0-9a-f]{6}$/i.test(qResolved) ? qResolved.replace('#', '').toLowerCase() : null);
  const reset = /^(reset|hapus|clear|bawaan|default)$/i.test(qResolved);
  const qLow = qResolved.toLowerCase();
  const animated = ANIMATED_WALLPAPERS.has(qLow) || ANIMATED_WALLPAPERS.has(qLow.replace('lavalamp', 'lava-lamp'));
  const wallpaper = !hex && !reset && !animated && /^wallpaper[-_]/i.test(qResolved);
  const themeId = !hex && !reset && !animated && !wallpaper && qResolved.length > 0;

  if (!hex && !reset && !animated && !wallpaper && !themeId) {
    await reply(caraPakai(p, T));
    return true;
  }

  let mode;
  let label;
  if (reset) { mode = { reset: true }; label = T('tema.label_reset'); }
  else if (hex) { mode = { hex }; label = T('tema.label_hex', { hex: String(hex).toUpperCase() }); }
  else if (animated) { const v = qLow.replace('lavalamp', 'lava-lamp'); mode = { animated: true, value: v }; label = T('tema.label_animated', { v }); }
  else if (wallpaper) { mode = { wallpaper: true, value: qResolved }; label = T('tema.label_wallpaper', { v: qResolved }); }
  else { mode = { themeId: true, value: qResolved }; label = T('tema.label_tema', { v: qResolved }); }

  await react(mess.reactLoading).catch(() => {});

  try {
    const bytes = bungkusTema(payloadTema(mode));
    const hasil = await client.message.kirimPesanGrupMentah(jid, bytes, { mediatype: 'chat_theme' });

    await react(mess.reactSuccess).catch(() => {});
    await reply(T('tema.sukses', { label }));

    if (hasil?.kunciBaru) {
      console.warn('[TEMA] kunci grup baru dibuat (SKDM belum terkirim) — peserta bisa belum bisa membaca');
    }
    return true;
  } catch (e) {
    console.error('[TEMA] gagal:', e?.stack || e?.message || e);
    await react(mess.reactError).catch(() => {});
    await reply(T('tema.gagal', { e: e?.message || e }));
    return true;
  }
};

module.exports.limitedCmds = new Set();
