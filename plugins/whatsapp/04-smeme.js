'use strict';

/**
 * plugins/whatsapp/04-smeme.js — .smeme (sticker meme dari gambar ATAU stiker).
 *
 *   .smeme atas | bawah        (kirim/reply gambar/stiker sekaligus caption)
 *   (reply gambar/stiker) .smeme atas | bawah
 *
 * Sumber bisa:
 *   imageMessage   — foto biasa
 *   stickerMessage — stiker (statis maupun animasi; diambil frame pertama,
 *                    karena API meme menerima gambar, bukan WebP animasi)
 *
 * Teks dipisah "|": kiri atas, kanan bawah. Tanpa "|", semua jadi baris atas.
 *
 * API (yapari) mengembalikan WebP siap pakai; EXIF pack ditambahkan di sini
 * supaya nama pack-nya seragam dengan stiker lain.
 */

const axios = require('axios');
const FormData = require('form-data');
const sharp = require('sharp');

const mess = require('../../config/mess');
const { rapikanError } = require('../../engine/pesanError');
const { addStickerExif } = require('../../engine/sticker');

const TIPE_MEDIA = new Set(['imageMessage', 'stickerMessage']);

/** Normalisasi field biner WA (kadang string base64) supaya downloadBytes mau. */
function perbaikiBiner(isi) {
  const fixed = Object.assign({}, isi);
  for (const f of ['mediaKey', 'fileSha256', 'fileEncSha256']) {
    if (typeof fixed[f] === 'string') fixed[f] = Buffer.from(fixed[f], 'base64');
  }
  return fixed;
}

/**
 * Ambil gambar dari pesan langsung atau pesan yang dibalas.
 * @returns {Promise<{buf:Buffer, dariStiker:boolean}|null>}
 */
async function ambilSumber(ctx) {
  const rawMsg = ctx.msg?.message || {};
  const tipeLangsung = Object.keys(rawMsg)[0] || '';
  const ctxInfo = rawMsg?.extendedTextMessage?.contextInfo
    || rawMsg?.imageMessage?.contextInfo
    || rawMsg?.stickerMessage?.contextInfo
    || null;
  const quoted = ctxInfo?.quotedMessage;
  const tipeQuoted = quoted ? Object.keys(quoted)[0] : null;

  const pilih = (tipe, isi) =>
    TIPE_MEDIA.has(tipe) ? { tipe, isi } : null;

  const sumber = pilih(tipeLangsung, rawMsg[tipeLangsung])
    || (quoted ? pilih(tipeQuoted, quoted[tipeQuoted]) : null);
  if (!sumber) return null;

  const fixed = perbaikiBiner(sumber.isi);
  const buf = Buffer.from(
    await ctx.client.message.downloadBytes({ [sumber.tipe]: fixed })
  );
  if (!buf.length) return null;

  return { buf, dariStiker: sumber.tipe === 'stickerMessage' };
}

/**
 * Stiker bisa WebP animasi. API meme butuh satu gambar diam, jadi ambil
 * frame pertama lewat sharp. Stiker statis juga lewat sini — hasilnya PNG
 * yang pasti diterima API (dan latar transparan jadi putih, lebih terbaca).
 */
async function siapkanUntukApi({ buf, dariStiker }) {
  if (!dariStiker) return { buf, nama: 'smeme.jpg', ct: 'image/jpeg' };
  try {
    const png = await sharp(buf, { animated: false, page: 0 })
      .flatten({ background: '#FFFFFF' })
      .png()
      .toBuffer();
    return { buf: png, nama: 'smeme.png', ct: 'image/png' };
  } catch {
    // sharp menolak (webp rusak/format aneh): serahkan apa adanya ke API.
    return { buf, nama: 'smeme.webp', ct: 'image/webp' };
  }
}

module.exports = async function smemeHandler(ctx) {
  if (!ctx.isCmd) return false;
  if (String(ctx.command || '').toLowerCase() !== 'smeme') return false;

  const { client, jid, reply, react, botData } = ctx;
  const p = botData?.prefix || '.';
  const T = typeof ctx.t === 'function' ? ctx.t : (k) => k;

  const teks = String((ctx.args || []).join(' ') || '').trim();
  if (!teks) {
    await reply(`Gunakan: *${p}smeme atas | bawah*\nBalas/kirim gambar atau stiker dengan caption perintah ini.`);
    return true;
  }

  try {
    const sumber = await ambilSumber(ctx);
    if (!sumber) {
      await reply(`Balas sebuah *gambar* atau *stiker* (atau kirim salah satunya dengan caption *${p}smeme atas | bawah*).`);
      return true;
    }

    await react(mess.reactLoading);

    const siap = await siapkanUntukApi(sumber);
    const form = new FormData();
    form.append('file', siap.buf, { filename: siap.nama, contentType: siap.ct });
    form.append('text', teks.slice(0, 200));

    const res = await axios.post(`${process.env.BASE_API}api/maker/smeme`, form, {
      headers: { ...form.getHeaders(), 'X-API-Key': process.env.KEY_API },
      timeout: 60000,
      responseType: 'arraybuffer',
      maxContentLength: 20 * 1024 * 1024,
    });

    let hasil = Buffer.from(res.data);
    const ct = String(res.headers['content-type'] || '');

    // API bisa membalas JSON error meski status 200.
    if (/json/i.test(ct)) {
      const isi = JSON.parse(hasil.toString('utf8'));
      throw new Error(isi?.message || T('tools.umum.coba_lagi'));
    }
    if (hasil.length < 1000) throw new Error(T('tools.umum.coba_lagi'));

    // Stiker WhatsApp wajib WebP. API sudah mengirim WebP; kalau bukan,
    // konversi lokal supaya tidak gagal kirim.
    if (hasil.subarray(0, 4).toString('ascii') !== 'RIFF') {
      hasil = await sharp(hasil).webp({ quality: 90 }).toBuffer();
    }

    const berExif = await addStickerExif(hasil, mess.packname, mess.author).catch(() => hasil);

    await client.message.send(jid, {
      type: 'sticker',
      media: berExif,
      mimetype: 'image/webp',
    });

    await react(mess.reactSuccess);
  } catch (e) {
    await react(mess.reactError);
    await reply(`${mess.error}\n${rapikanError(e)}`);
  }
  return true;
};
