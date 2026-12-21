'use strict';

/**
 * plugins/03-sticker.js
 * Commands: tomp4, topng
 * Convert sticker webp → mp4 atau png via YaPari API
 */

const mess               = require('../../config/mess');
const sharp              = require('sharp');
const { genThumbnail }   = require('../../engine/thumbnail');
const { upload, apiGet } = require('../../engine/api');
const { rapikanError } = require('../../engine/pesanError');

module.exports = async function stickerConvertHandler(ctx) {
  if (!ctx.isCmd) return false;

  const { command, reply, react, client, jid, msg, botData, isGroup } = ctx;

  if (command !== 'tomp4' && command !== 'topng') return false;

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
    // PNG: dikerjakan LOKAL pakai sharp. Endpoint YaPari `webptopng` sekarang
    // sering balas 500 "Unsupported image type" (host upload v1 balikin HTML,
    // bukan file), jadi jalur ini sengaja tidak lewat API.
    // MP4: tetap via API (butuh encoder video), 5xx diulang maksimal 3x.
    const mime = command === 'tomp4' ? 'video/mp4' : 'image/png';
    let resultBuffer;

    if (command === 'topng') {
      resultBuffer = await sharp(buffer, { animated: false }).png().toBuffer();
    } else {
      const fileUrl = await upload(buffer, `sticker_${Date.now()}.webp`, 'image/webp', { v2: true, timeout: 30000 });
      console.log(`[TOMP4/TOPNG] fileUrl: ${fileUrl}`);

      const endpoint = 'api/tools/webptomp4';
      let convertRes;
      for (let attempt = 1; ; attempt++) {
        try {
          convertRes = await apiGet(endpoint, {
            params: { url: fileUrl },
            responseType: 'arraybuffer',
            timeout: 30000,
          });
          break;
        } catch (err) {
          const status = err?.response?.status;
          if (attempt >= 3 || !(status >= 500)) throw err;
          await new Promise((r) => setTimeout(r, 1000));
        }
      }
      resultBuffer = Buffer.from(convertRes.data);
    }

    // ── Generate thumbnail untuk preview ────────────────────────────────────
    const jpegThumbnail = await genThumbnail(resultBuffer, mime);

    if (command === 'tomp4') {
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
    console.warn(`[TOMP4/TOPNG] ${command} gagal: status=${e?.response?.status || '-'} ${String(e.message).slice(0, 160)}`);
    await react(mess.reactError);
    await reply(`${mess.error}
${rapikanError(e)}`);
  }

  return true;
};
