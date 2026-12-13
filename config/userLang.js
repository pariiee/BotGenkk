'use strict';

/**
 * config/userLang.js
 * Menyimpan pilihan bahasa per pengguna (per bot + per JID).
 *
 * Kenapa cache di memori: context pesan dirakit SINKRON (buildContext), jadi
 * tidak boleh `await` DB di sana. Pola yang dipakai:
 *   - cepat()  -> baca cache; kalau belum ada, kembalikan 'id' dan picu muat
 *                 di latar belakang. Pesan pertama pakai default, pesan
 *                 berikutnya sudah benar.
 *   - ambil()  -> versi async untuk perintah yang memang perlu nilai pasti.
 *   - simpan() -> tulis DB + perbarui cache.
 */

const { pool } = require('./database');
const { normal } = require('../engine/i18n');

const CACHE = new Map();     // "botId:jid" -> kode bahasa
const SEDANG_MUAT = new Set(); // kunci yang sedang di-query
let tabelSiap = false;

const NAMA_TABEL = 'user_lang';

async function pastikanTabel() {
  if (tabelSiap) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS ${NAMA_TABEL} (
      bot_id      VARCHAR(64)  NOT NULL,
      jid         VARCHAR(120) NOT NULL,
      lang        CHAR(2)      NOT NULL DEFAULT 'id',
      updated_at  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (bot_id, jid)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);
  tabelSiap = true;
}

function kunci(botId, jid) {
  return `${botId}:${jid}`;
}

async function ambil(botId, jid) {
  const k = kunci(botId, jid);
  if (CACHE.has(k)) return CACHE.get(k);
  try {
    await pastikanTabel();
    const [baris] = await pool.query(
      `SELECT lang FROM ${NAMA_TABEL} WHERE bot_id = ? AND jid = ? LIMIT 1`,
      [String(botId), String(jid)]
    );
    const kode = normal(baris?.[0]?.lang);
    CACHE.set(k, kode);
    return kode;
  } catch {
    return 'id';
  }
}

/**
 * Versi sinkron untuk buildContext. Tidak pernah melempar error.
 */
function cepat(botId, jid) {
  const k = kunci(botId, jid);
  if (CACHE.has(k)) return CACHE.get(k);
  if (!SEDANG_MUAT.has(k)) {
    SEDANG_MUAT.add(k);
    ambil(botId, jid).catch(() => {}).finally(() => SEDANG_MUAT.delete(k));
  }
  return 'id';
}

async function simpan(botId, jid, kode) {
  const bahasa = normal(kode);
  CACHE.set(kunci(botId, jid), bahasa);
  await pastikanTabel();
  await pool.query(
    `INSERT INTO ${NAMA_TABEL} (bot_id, jid, lang) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE lang = VALUES(lang)`,
    [String(botId), String(jid), bahasa]
  );
  return bahasa;
}

module.exports = { ambil, cepat, simpan, pastikanTabel, CACHE };
