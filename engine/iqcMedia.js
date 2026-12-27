'use strict';

/**
 * engine/iqcMedia.js — ambil gambar/stiker untuk kartu IQC.
 *
 * Dipakai oleh .iqc, .iqcchat, dan .iqcsw/.isw supaya perilaku medianya sama:
 * pesan langsung maupun reply, imageMessage maupun stickerMessage.
 *
 * Stiker (termasuk animasi) diubah ke frame PNG pertama dan latar transparan
 * dijadikan putih. Gambar biasa tetap dalam format aslinya.
 */

const TIPE_MEDIA = new Set(['imageMessage', 'stickerMessage']);

function perbaikiBiner(isi) {
  const fixed = Object.assign({}, isi);
  for (const f of ['mediaKey', 'fileSha256', 'fileEncSha256']) {
    if (typeof fixed[f] === 'string') fixed[f] = Buffer.from(fixed[f], 'base64');
  }
  return fixed;
}

/**
 * @param {object} ctx konteks plugin
 * @returns {Promise<{buf:Buffer, tipe:string, nama:string, contentType:string}|null>}
 */
async function ambilMediaIqc(ctx) {
  const rawMsg = ctx.msg?.message || {};
  const tipeLangsung = Object.keys(rawMsg)[0] || '';
  const contextInfo = rawMsg?.extendedTextMessage?.contextInfo
    || rawMsg?.imageMessage?.contextInfo
    || rawMsg?.stickerMessage?.contextInfo
    || null;
  const quoted = contextInfo?.quotedMessage;
  const tipeQuoted = quoted ? Object.keys(quoted)[0] : null;

  const tipe = TIPE_MEDIA.has(tipeLangsung)
    ? tipeLangsung
    : (TIPE_MEDIA.has(tipeQuoted) ? tipeQuoted : null);
  if (!tipe) return null;

  const isi = tipe === tipeLangsung ? rawMsg[tipe] : quoted?.[tipe];
  if (!isi) return null;

  const fixed = perbaikiBiner(isi);
  let buf = Buffer.from(await ctx.client.message.downloadBytes({ [tipe]: fixed }));
  if (!buf.length) return null;

  let nama = 'iqc.jpg';
  let contentType = 'image/jpeg';
  if (tipe === 'stickerMessage') {
    const sharp = require('sharp');
    buf = await sharp(buf, { animated: false, page: 0 })
      .flatten({ background: '#FFFFFF' })
      .png()
      .toBuffer();
    nama = 'iqc.png';
    contentType = 'image/png';
  }

  return { buf, tipe, nama, contentType };
}

/** Unggah media ke host gambar API dan kembalikan URL publiknya. */
async function unggahMediaIqc(axios, FormData, media, prefix = 'iqc') {
  const form = new FormData();
  form.append('file', media.buf, {
    filename: `${prefix}_${Date.now()}.${media.contentType === 'image/png' ? 'png' : 'jpg'}`,
    contentType: media.contentType,
  });
  const res = await axios.post(`${process.env.BASE_API}api/upload/tmpfiles`, form, {
    headers: { ...form.getHeaders(), 'X-API-Key': process.env.KEY_API },
    timeout: 30000,
  });
  const hasil = res.data?.result || {};
  return hasil.direct_url || hasil.file_url || hasil.url || null;
}

module.exports = { ambilMediaIqc, unggahMediaIqc };
