'use strict';

/**
 * engine/identitas.js — cari identitas lengkap user dari store zapo (session.db).
 *
 * WhatsApp mengirim user sebagai LID (angka acak 14 digit, mis.
 * `65966889279735@lid`) tanpa nomor telepon. Store zapo menyimpan pasangan
 * nomor ↔ LID ↔ nama untuk kontak yang pernah tersinkron, jadi selama
 * pasangannya ada di situ nomor aslinya bisa dipakai — termasuk kalau user
 * nanti ganti nama tampilan, ganti username, atau berhenti pakai akun bisnis.
 *
 * Username resmi TIDAK disimpan di store (kolomnya kosong), jadi diambil live
 * lewat `client.profile.getUsernames()`.
 */

const fs = require('fs');
const path = require('path');
const { isLid, isPn } = require('./jid');

const SESSIONS_DIR = path.join(__dirname, '..', 'sessions');
const KONEKSI = new Map();

/** Buka session.db readonly, satu koneksi per file (aman dibaca sambil bot jalan). */
function koneksi(botId) {
  const file = path.join(SESSIONS_DIR, `bot_${botId}`, 'session.db');
  if (!fs.existsSync(file)) return null;
  const ada = KONEKSI.get(file);
  if (ada) return ada;
  try {
    const Database = require('better-sqlite3');
    const db = new Database(file, { readonly: true, fileMustExist: true });
    const cari = db.prepare(
      'SELECT jid, lid, phone_number, username, push_name, display_name ' +
      'FROM mailbox_contacts WHERE jid = ? OR lid = ? OR phone_number = ? LIMIT 1'
    );
    const data = { db, cari };
    KONEKSI.set(file, data);
    return data;
  } catch {
    return null; // store belum siap / file terkunci: bukan error fatal
  }
}

/** '628123@x' | '628123' → '628123@s.whatsapp.net' */
function jidNomor(nilai) {
  const teks = String(nilai || '');
  if (!teks) return null;
  if (isPn(teks)) return teks;
  const digit = teks.split('@')[0].split(':')[0].replace(/\D/g, '');
  return digit ? `${digit}@s.whatsapp.net` : null;
}

/**
 * identitas(botId, jid) → { pn, lid, username, nama } | null
 * `pn` = JID nomor asli kalau pasangannya ada di store, kalau tidak `null`.
 */
function identitas(botId, jid) {
  const k = koneksi(botId);
  if (!k) return null;
  const mentah = String(jid || '');
  if (!mentah) return null;
  const pn = jidNomor(mentah);
  try {
    const row = k.cari.get(mentah, mentah, pn);
    if (!row) return null;
    return {
      pn: row.phone_number || (isPn(row.jid) ? row.jid : null) || null,
      lid: row.lid || (isLid(row.jid) ? row.jid : null) || (isLid(mentah) ? mentah : null),
      username: row.username || null,
      nama: row.display_name || row.push_name || null,
    };
  } catch {
    return null;
  }
}

/** Nomor asli (PN) untuk user, kalau WhatsApp pernah kasih pasangannya. */
function nomorAsli(botId, jid) {
  const info = identitas(botId, jid);
  return info?.pn || null;
}

/** Username resmi dari server; null kalau akunnya belum punya / server diam. */
async function usernameServer(client, jid, batasMs = 3000) {
  if (!client?.profile?.getUsernames) return null;
  try {
    const hasil = await Promise.race([
      client.profile.getUsernames([jid]),
      new Promise((res) => {
        const t = setTimeout(() => res(null), batasMs);
        if (t.unref) t.unref();
      }),
    ]);
    const baris = Array.isArray(hasil) ? hasil[0] : null;
    return baris?.username || null;
  } catch {
    return null;
  }
}

/** Cache dedupe biar nggak nulis MySQL tiap pesan. */
const sudahDicatat = new Set();

/**
 * Simpan identitas ke tabel wa_identitas supaya tetap bisa dicari walau
 * nama tampilan / username / akun bisnisnya berubah. Fire-and-forget.
 */
async function catatIdentitas(botId, { jid, lid, username, nama }) {
  const kunci = `${botId}|${jid}|${lid || ''}|${username || ''}`;
  if (!jid || sudahDicatat.has(kunci)) return false;
  sudahDicatat.add(kunci);
  try {
    const { db } = require('./store');
    if (!db?.rpg?.simpanIdentitas) return false;
    return await db.rpg.simpanIdentitas(botId, jid, lid, username, nama);
  } catch {
    return false;
  }
}

/** Baca identitas tersimpan (nomor + LID + username terakhir). */
async function identitasDb(botId, jid) {
  try {
    const { db } = require('./store');
    if (!db?.rpg?.ambilIdentitas) return null;
    return await db.rpg.ambilIdentitas(botId, jid);
  } catch {
    return null;
  }
}

module.exports = { identitas, identitasDb, catatIdentitas, nomorAsli, usernameServer };
