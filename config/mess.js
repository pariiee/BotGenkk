'use strict';

/**
 * config/mess.js
 * Pesan standar bot yang bisa dikustomisasi via .env
 *
 * Pesan umum diterjemahkan lewat engine/i18n (kamus mess.*), mengikuti bahasa
 * user terakhir yang chat (lihat setBahasa). Kalau env diisi, env yang menang.
 */

const i18n = require('../engine/i18n');

let bahasa = 'id';
const T = (k, v) => i18n.tr(bahasa)(k, v);
const env = (nama, kunci) => process.env[nama] || T(kunci);

const mess = {
  // Sticker
  packname: process.env.STICKER_PACK_NAME || 'BotGenk',
  author:   process.env.STICKER_AUTHOR    || 'botgenk.biz.id',

  // Footer global
  footer: process.env.FOOTER_TEXT || 'Powered by BotGenk',

  // Pesan umum
  get loading()  { return env('MSG_LOADING', 'mess.loading'); },
  get error()    { return env('MSG_ERROR', 'mess.error'); },
  get invLink()  { return env('MSG_INVALID_LINK', 'mess.inv_link'); },
  get call()     { return env('MSG_CALL', 'mess.call'); },
  get timeout()  { return env('MSG_TIMEOUT', 'mess.timeout'); },

  // React emoji (dipakai sebagai react pada pesan, bukan teks reply)
  reactLoading: process.env.REACT_LOADING || '⏳',
  reactSuccess: process.env.REACT_SUCCESS || '✅',
  reactError:   process.env.REACT_ERROR   || '❌',

  // Pembatasan akses
  get OnlyGroup()     { return env('MSG_ONLY_GROUP', 'mess.only_group'); },
  get OnlyPM()        { return env('MSG_ONLY_PM', 'mess.only_pm'); },
  get GrupAdmin()     { return env('MSG_ONLY_ADMIN', 'mess.only_admin'); },
  get BotAdmin()      { return env('MSG_BOT_MUST_ADMIN', 'mess.bot_admin'); },
  get ownerOnly()     { return env('MSG_ONLY_OWNER', 'mess.only_owner'); },
  get devOnly()       { return env('MSG_ONLY_DEV', 'mess.only_dev'); },
  get limitExceeded() { return env('MSG_LIMIT_EXCEEDED', 'mess.limit_exceeded'); },
  get onlyPremium()   { return env('MSG_ONLY_PREMIUM', 'mess.only_premium'); },
  get onlySewa()      { return env('MSG_ONLY_SEWA', 'mess.only_sewa'); },

  // Label peran, urut dari yang paling sakti. Kuncinya = `ctx.role`
  // (dihitung di engine/whatsappEngine.js). Dipakai `.menu`, `.limit`, `.bot`.
  // Cuma 4: admin grup bukan role, itu hak per grup (ctx.isAdmin).
  roleLabel: {
    dev:     'Developer',
    owner:   'Owner',
    premium: 'Unreal',
    user:    'Basic',
  },

  // QRIS
  qrisDefault:  process.env.QRIS_DEFAULT        || '',

  // ── Teks default jadwal buka/tutup grup (dipakai kalau .setopen/.setclose
  //    diset tanpa teks pengumuman) ─────────────────────────────────────────
  openDefault:  process.env.DEFAULT_SETOPEN  || '',
  closeDefault: process.env.DEFAULT_SETCLOSE || '',

  // ── Teks template welcome/bye (dipakai kalau .setwelcome/.setbye belum diset)
  //    Placeholder: @user @namegc @desc @jam
  //    @menit @detik @hari @tanggal @bulan @tahun @namabulan
  welcomeDefault: process.env.DEFAULT_WELCOME || '',
  byeDefault:     process.env.DEFAULT_SETBYE  || '',
};

mess.setBahasa = (k) => { bahasa = String(k || 'id'); };

module.exports = mess;
