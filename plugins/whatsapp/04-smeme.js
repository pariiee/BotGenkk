'use strict';

/**
 * plugins/whatsapp/04-smeme.js — .smeme (sticker meme dari gambar).
 *
 *   .smeme atas | bawah        (kirim/reply gambar sekaligus caption)
 *   (reply gambar) .smeme atas | bawah
 *
 * Gambar diambil dari pesan yang dibalas atau gambar yang dikirim bersama
 * caption. Teks dipisah dengan "|": kiri atas, kanan bawah. Kalau tanpa "|",
 * seluruh teks jadi baris atas.
 *
 * API (yapari) mengembalikan WebP yang sudah siap jadi stiker; EXIF pack
 * ditambahkan di sini supaya nama pack-nya seragam dengan stiker lain.
 */

const axios = require('axios');
const FormData = require('form-data');

const mess = require('../../config/mess');
const { rapikanError } = require('../../engine/pesanError');
const { addStickerExif } = require('../../engine/sticker');

/** Ambil buffer gambar dari pesan langsung atau pesan yang dibalas. */
async function ambilGambar(ctx) {
  const rawMsg = ctx.msg?.message || {};
  const tipeLangsung = Object.keys(rawMsg)[0] || '';
  const quoted = rawMsg?.extendedTextMessage?.contextInfo?.quotedMessage;
  const tipeQuoted = quoted ? Object.keys(quoted)[0] : null;

  const sumber = tipeLangsung === 'imageMessage'
    ? { isi: rawMsg.imageMessage }
    : (tipeQuoted === 'imageMessage' ? { isi: quoted.imageMessage } : null);

  if (!sumber) return null;

  // Field biner dari WA bisa berupa string base64; downloadBytes menolaknya.
  const fixed = Object.assign({}, sumber.isi);
  for (const f of ['mediaKey', 'fileSha256', 'fileEncSha256']) {
    if (typeof fixed[f] === 'string') fixed[f] = Buffer.from(fixed[f], 'base64');
  }
  const buf = Buffer.from(await ctx.client.message.downloadBytes({ imageMessage: fixed }));
  return buf.length ? buf : null;
}

module.exports = async function smemeHandler(ctx) {
  if (!ctx.isCmd) return false;
  if (String(ctx.command || '').toLowerCase() !== 'smeme') return false;

  const { client, jid, reply, react, botData } = ctx;
  const p = botData?.prefix || '.';
  const T = typeof ctx.t === 'function' ? ctx.t : (k) => k;

  const teks = String((ctx.args || []).join(' ') || '').trim();
  if (!teks) {
    await reply(`Gunakan: *${p}smeme atas | bawah*\nBalas/kirim gambar dengan caption perintah ini.`);
    return true;
  }

  try {
    const gambar = await ambilGambar(ctx);
    if (!gambar) {
      await reply(`Balas sebuah gambar (atau kirim gambar dengan caption *${p}smeme atas | bawah*).`);
      return true;
    }

    await react(mess.reactLoading);

    const form = new FormData();
    form.append('file', gambar, { filename: `smeme_${Date.now()}.jpg`, contentType: 'image/jpeg' });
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
      const sharp = require('sharp');
      hasil = await sharp(hasil).webp({ quality: 90 }).toBuffer();
    }

    // Beri EXIF pack (opsional — kalau gagal, stiker tetap dikirim).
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
