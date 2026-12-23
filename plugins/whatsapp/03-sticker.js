'use strict';

/**
 * plugins/03-sticker.js
 * Commands: tomp4 (alias: tovid), topng
 * Convert sticker webp → mp4 atau png via YaPari API
 */

const mess               = require('../../config/mess');
const sharp              = require('sharp');
const { genThumbnail }   = require('../../engine/thumbnail');
const { upload, apiGet } = require('../../engine/api');
const { rapikanError } = require('../../engine/pesanError');
const axios              = require('axios');
const FormData           = require('form-data');

module.exports = async function stickerConvertHandler(ctx) {
  if (!ctx.isCmd) return false;

  const { command, reply, react, client, jid, msg, botData, isGroup } = ctx;

  // .tovid = alias .tomp4 (stiker -> video)
  const CMD = command === 'tovid' ? 'tomp4' : command;
  if (CMD !== 'tomp4' && CMD !== 'topng') return false;

  const rawMsg     = msg.message || {};
  const msgType    = Object.keys(rawMsg)[0] || '';
  const quoted     = rawMsg?.extendedTextMessage?.contextInfo?.quotedMessage;
  const quotedType = quoted ? Object.keys(quoted)[0] : null;

  const isDirectSticker = msgType === 'stickerMessage';
  const isQuotedSticker = quotedType === 'stickerMessage';

  const T = typeof ctx.t === 'function' ? ctx.t : (k, v) => k;

  if (!isDirectSticker && !isQuotedSticker) {
    await reply(T('conv.balas_stiker', { p: botData.prefix, cmd: command }));
    return true;
  }

  try {
    await react(mess.reactLoading);

    // ── Download buffer stiker ───────────────────────────────────────────────
    let buffer;
    if (isDirectSticker) {
      const content = rawMsg.stickerMessage;
      const fixed   = Object.assign({}, content);
      for (const f of ['mediaKey', 'fileSha256', 'fileEncSha256']) {
        if (typeof fixed[f] === 'string') fixed[f] = Buffer.from(fixed[f], 'base64');
      }
      buffer = Buffer.from(await client.message.downloadBytes({ stickerMessage: fixed }));
    } else {
      const content = quoted.stickerMessage;
      const fixed   = Object.assign({}, content);
      for (const f of ['mediaKey', 'fileSha256', 'fileEncSha256']) {
        if (typeof fixed[f] === 'string') fixed[f] = Buffer.from(fixed[f], 'base64');
      }
      buffer = Buffer.from(await client.message.downloadBytes({ stickerMessage: fixed }));
    }

    // ── Konversi ─────────────────────────────────────────────────────────────
    // PNG: dikerjakan LOKAL pakai sharp (endpoint webptopng tidak dipakai).
    const mime = CMD === 'tomp4' ? 'video/mp4' : 'image/png';
    let resultBuffer;

    if (CMD === 'topng') {
      resultBuffer = await sharp(buffer, { animated: false }).png().toBuffer();
    } else {
      // WebP -> MP4 lewat API (POST multipart, kirim berkasnya langsung).
      // Bentuk lama yang pakai `?url=` sudah tidak dipakai; versi ini diuji
      // 2026-12-23 berhasil untuk stiker statis maupun animasi.
      // Kalau API sedang gangguan, jatuh ke konversi lokal supaya fitur tetap
      // jalan: sharp mengekstrak frame, ffmpeg menggabungkannya jadi MP4.
      let dariApi = null;
      try {
        const form = new FormData();
        form.append('file', buffer, { filename: 'stiker.webp', contentType: 'image/webp' });
        const res = await axios.post(`${process.env.BASE_API}api/tools/webptomp4`, form, {
          headers: { ...form.getHeaders(), 'X-API-Key': process.env.KEY_API },
          timeout: 60000,
          responseType: 'arraybuffer',
          maxContentLength: 30 * 1024 * 1024,
          validateStatus: () => true,
        });
        const ct = String(res.headers['content-type'] || '');
        const isi = Buffer.from(res.data || []);
        // API bisa membalas JSON walau statusnya 200.
        if (res.status === 200 && !/json/i.test(ct) && isi.length > 1000
            && isi.subarray(4, 8).toString('ascii') === 'ftyp') {
          dariApi = isi;
        } else {
          const pesan = /json/i.test(ct) ? isi.toString('utf8').slice(0, 120) : `status ${res.status}`;
          console.warn(`[TOMP4] API tidak dipakai: ${pesan}`);
        }
      } catch (e) {
        console.warn(`[TOMP4] API gagal: ${String(e.message).slice(0, 120)}`);
      }

      if (dariApi) {
        resultBuffer = dariApi;
        console.log(`[TOMP4] lewat API: ${resultBuffer.length} byte`);
      } else {
        const { stickerKeMp4 } = require('../../engine/stickerKeVideo');
        resultBuffer = await stickerKeMp4(buffer);
        console.log(`[TOMP4] lewat konversi lokal: ${resultBuffer.length} byte`);
      }
    }

    // ── Generate thumbnail untuk preview ────────────────────────────────────
    const jpegThumbnail = await genThumbnail(resultBuffer, mime);

    if (CMD === 'tomp4') {
      await client.message.send(jid, {
        type: 'video',
        media: resultBuffer,
        mimetype: 'video/mp4',
        caption: '',
        ...(jpegThumbnail ? { jpegThumbnail } : {}),
      });
    } else {
      await client.message.send(jid, {
        type: 'image',
        media: resultBuffer,
        mimetype: 'image/png',
        caption: '',
        ...(jpegThumbnail ? { jpegThumbnail } : {}),
      });
    }

    await react(mess.reactSuccess);
  } catch (e) {
    console.warn(`[TOMP4/TOPNG] ${CMD} gagal: status=${e?.response?.status || '-'} ${String(e.message).slice(0, 160)}`);
    await react(mess.reactError);
    await reply(`${mess.error}
${rapikanError(e)}`);
  }

  return true;
};
