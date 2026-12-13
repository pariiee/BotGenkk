'use strict';

/**
 * engine/pesanI18n.js — terjemahan pesan-konstan di lapisan kirim.
 *
 * Masalah: ±200 tempat di plugin memanggil `ctx.reply(mess.ownerOnly)` dan
 * sejenisnya. Mengubah semuanya satu per satu berisiko dan makan waktu.
 *
 * Solusi: peta "teks Indonesia persis" -> "teks Inggris". Peta dibangun dari
 * nilai `config/mess.js` saat boot, jadi kalau env mengganti teks Indonesia,
 * peta ikut menyesuaikan (tidak ada teks yang disalin dobel di kode).
 *
 * Hanya cocok PERSIS (setelah trim). Pesan dinamis tidak tersentuh.
 */

const i18n = require('./i18n');
const mess = require('../config/mess');

// kunci properti di mess.js -> kunci kamus
const PASANGAN = [
  ['loading', 'mess.loading'],
  ['error', 'mess.error'],
  ['timeout', 'mess.timeout'],
  ['OnlyGroup', 'mess.onlyGroup'],
  ['OnlyPM', 'mess.onlyPm'],
  ['GrupAdmin', 'mess.grupAdmin'],
  ['BotAdmin', 'mess.botAdmin'],
  ['ownerOnly', 'mess.ownerOnly'],
  ['devOnly', 'mess.devOnly'],
  ['limitExceeded', 'mess.limitExceeded'],
  ['onlyPremium', 'mess.onlyPremium'],
  ['onlySewa', 'mess.onlySewa'],
];

// PETA[lang] = Map(teksIndonesia -> teksTerjemahan)
const PETA = { en: new Map() };

for (const [prop, kunci] of PASANGAN) {
  const asli = mess[prop];
  if (typeof asli !== 'string') continue;
  const rapi = asli.trim();
  if (!rapi) continue;
  PETA.en.set(rapi, i18n.t('en', kunci));
}

/**
 * Kembalikan teks yang sudah diterjemahkan bila teks itu persis salah satu
 * pesan-konstan; selain itu teks asli dikembalikan apa adanya.
 *
 * @param {string} teks
 * @param {string} lang 'id' | 'en'
 * @returns {string}
 */
function normalisasi(teks, lang) {
  if (lang !== 'en' || typeof teks !== 'string') return teks;
  const kunci = teks.trim();
  const ganti = PETA.en.get(kunci);
  if (ganti === undefined) return teks;
  return ganti;
}

module.exports = { normalisasi, PETA };
