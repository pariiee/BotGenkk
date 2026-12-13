'use strict';

/**
 * engine/i18n.js
 * Satu pintu terjemahan untuk bot DAN web.
 *
 * Pemakaian:
 *   const { t, tr } = require('./i18n');
 *   t('en', 'mess.onlyGroup')            -> "This feature can only be used in a group!"
 *   const T = tr(ctx.lang);              -> T('lang.diubah', { bahasa: 'English' })
 *
 * Aturan:
 * - Kunci selalu ada di config/lang/id.js (acuan). Kalau kunci belum ada di
 *   en.js, otomatis jatuh ke id lalu ke kunci itu sendiri — jadi halaman/bot
 *   tidak pernah kosong walau terjemahan menyusul.
 * - Placeholder pakai {nama}. Nilai yang tidak diisi dibiarkan apa adanya.
 */

const id = require('../config/lang/id');
const en = require('../config/lang/en');

const KAMUS = { id, en };
const DAFTAR = ['id', 'en'];
const BAWAAN = 'id';

function normal(kode) {
  const s = String(kode || '').toLowerCase().trim().slice(0, 2);
  return DAFTAR.includes(s) ? s : BAWAAN;
}

function isi(template, vars) {
  if (!vars) return template;
  return String(template).replace(/\{(\w+)\}/g, (cocok, nama) =>
    Object.prototype.hasOwnProperty.call(vars, nama) ? String(vars[nama]) : cocok
  );
}

function t(kode, kunci, vars) {
  const bahasa = normal(kode);
  const kamus = KAMUS[bahasa] || KAMUS[BAWAAN];
  let teks = kamus[kunci];
  if (teks === undefined) teks = KAMUS[BAWAAN][kunci];
  if (teks === undefined) return kunci;
  return isi(teks, vars);
}

// Fungsi terikat bahasa — dipakai di dalam handler plugin:
//   const T = ctx.t;  await ctx.reply(T('mess.onlyGroup'));
function tr(kode) {
  const bahasa = normal(kode);
  return (kunci, vars) => t(bahasa, kunci, vars);
}

// Daftar kunci untuk satu bahasa (dipakai endpoint web /api/i18n/:lang).
function kamus(kode) {
  const bahasa = normal(kode);
  return { bahasa, entri: { ...KAMUS[BAWAAN], ...(KAMUS[bahasa] || {}) } };
}

module.exports = { t, tr, normal, kamus, KAMUS, DAFTAR, BAWAAN };
