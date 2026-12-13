'use strict';

/**
 * plugins/whatsapp/01-lang.js
 * Perintah: .lang / .bahasa / .language
 *
 *   .lang          -> lihat bahasa sekarang
 *   .lang id       -> ganti ke Indonesia
 *   .lang en       -> ganti ke English
 *
 * Pilihan disimpan per pengguna (bot + JID) di tabel user_lang. Perintah ini
 * sendiri selalu menjawab dengan teks dari kamus, jadi bisa dipakai walaupun
 * pengguna belum bisa membaca bahasa yang sedang aktif.
 */

const i18n = require('../../engine/i18n');
const userLang = require('../../config/userLang');

module.exports = async function langHandler(ctx) {
  const cmd = ctx.command;
  if (cmd !== 'lang' && cmd !== 'bahasa' && cmd !== 'language' && cmd !== 'setlang') return false;

  const botId = ctx.botData?.id ?? 'default';
  const target = String(ctx.args?.[0] || '').toLowerCase().replace(/[^a-z]/g, '');

  if (!target) {
    const sekarang = i18n.normal(await userLang.ambil(botId, ctx.sender));
    const T = i18n.tr(sekarang);
    const nama = T(`lang.nama.${sekarang}`);
    await ctx.reply(
      `${T('lang.judul')}\n\n` +
      `${T('lang.sekarang', { bahasa: nama })}\n` +
      `${T('lang.bantuan')}`
    );
    return true;
  }

  if (!i18n.DAFTAR.includes(target.slice(0, 2))) {
    const T = i18n.tr(await userLang.ambil(botId, ctx.sender));
    await ctx.reply(T('lang.tidak_dikenal', { kode: target }));
    return true;
  }

  const kode = target.slice(0, 2);
  await userLang.simpan(botId, ctx.sender, kode);
  const T = i18n.tr(kode);
  await ctx.reply(T('lang.diubah', { bahasa: T(`lang.nama.${kode}`) }));
  return true;
};

module.exports.limitedCmds = new Set();
