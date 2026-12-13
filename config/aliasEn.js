'use strict';

/**
 * config/aliasEn.js
 * Peta perintah bahasa Inggris -> perintah Indonesia yang SUDAH ada.
 *
 * Aturan aman:
 * - Alias HANYA dipakai kalau kata aslinya bukan perintah yang terdaftar.
 *   Contoh: `open` sudah jadi perintah asli (buka grup), jadi `open` TIDAK
 *   diterjemahkan jadi `buka` — lihat engine/whatsappEngine.js.
 * - Perintah Indonesia tetap jalan seperti biasa. Tidak ada yang dihapus.
 */

// Perintah (kata pertama setelah prefix)
const PERINTAH = {
  create:  'buat',
  delete:  'hapus',
  remove:  'hapus',
  add:     'tambah',
  start:   'mulai',
  stop:    'hentikan',
  help:    'bantuan',
  language:'bahasa',
  settings:'atur',
  search:  'cari',
  send:    'kirim',
  enable:  'aktifkan',
  disable: 'matikan',
  users:   'user',
  groups:  'grup',
  balance: 'saldo',
  price:   'harga',
};

// Sub-perintah (kata kedua), mis. `.uc create` -> `.uc buat`
const SUB = {
  open:    'buka',
  close:   'tutup',
  create:  'buat',
  add:     'tambah',
  remove:  'hapus',
  delete:  'hapus',
  list:    'daftar',
  start:   'mulai',
  stop:    'berhenti',
  join:    'gabung',
  leave:   'keluar',
  help:    'bantuan',
  info:    'info',
  reset:   'reset',
  set:     'atur',
  rename:  'ganti',
  kick:    'keluarkan',
  promote: 'naikkan',
  demote:  'turunkan',
};

// Daftar perintah yang benar-benar ada — diisi sekali, dipakai untuk mencegah
// alias menimpa perintah asli (mis. `open`, `close`, `link`).
let DAFTAR_ASLI = null;
function daftarAsli() {
  if (DAFTAR_ASLI) return DAFTAR_ASLI;
  try {
    const info = require('../plugins/whatsapp/01-info');
    DAFTAR_ASLI = new Set((info.ALL_COMMANDS || []).map(k => String(k).toLowerCase()));
  } catch {
    DAFTAR_ASLI = new Set();
  }
  return DAFTAR_ASLI;
}

function perintah(kata) {
  const k = String(kata || '').toLowerCase();
  if (!k) return k;
  if (daftarAsli().has(k)) return k;       // perintah asli menang
  return PERINTAH[k] || k;
}

function sub(kata) {
  const k = String(kata || '').toLowerCase();
  return SUB[k] || k;
}

module.exports = { perintah, sub, PERINTAH, SUB };
