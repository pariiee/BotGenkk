'use strict';

/**
 * engine/store/local/usage.js — pemakaian fitur berbatas per hari WIB.
 *
 * MariaDB 10.11 mendukung INSERT ... ON DUPLICATE KEY UPDATE ... RETURNING.
 * Satu statement mengunci baris unik, menaikkan jumlah hanya jika masih di
 * bawah batas, dan mengembalikan status klaimnya sendiri. Tidak ada pembacaan
 * kedua yang dapat tertukar dengan request bersamaan.
 */

const { pool } = require('../../../config/database');

function tanggalWIB(date = new Date()) {
  const wib = new Date(date.getTime() + 7 * 3600 * 1000);
  return wib.toISOString().slice(0, 10);
}

const usage = {
  tanggalWIB,

  /**
   * Coba memakai satu kuota fitur.
   * @returns {Promise<{ok:boolean, jumlah:number, batas:number, sisa:number}>}
   */
  async klaim(botId, jid, feature, batas, tanggal = tanggalWIB()) {
    const limit = Math.max(0, Number(batas) || 0);
    const [rows] = await pool.execute(
      `INSERT INTO feature_usage (bot_id, jid, feature, tanggal, jumlah, last_allowed)
       VALUES (?, ?, ?, ?, 1, 1)
       ON DUPLICATE KEY UPDATE
         last_allowed = IF(jumlah < ?, 1, 0),
         jumlah = IF(jumlah < ?, jumlah + 1, jumlah)
       RETURNING jumlah, last_allowed`,
      [botId, jid, feature, tanggal, limit, limit]
    );
    const row = rows[0] || { jumlah: 0, last_allowed: 0 };
    const jumlah = Number(row.jumlah) || 0;
    const ok = Number(row.last_allowed) === 1;
    return { ok, jumlah, batas: limit, sisa: Math.max(0, limit - jumlah) };
  },

  /** Lihat pemakaian tanpa mengubahnya (untuk pesan status/uji). */
  async lihat(botId, jid, feature, tanggal = tanggalWIB()) {
    const [rows] = await pool.execute(
      'SELECT jumlah FROM feature_usage WHERE bot_id = ? AND jid = ? AND feature = ? AND tanggal = ? LIMIT 1',
      [botId, jid, feature, tanggal]
    );
    return Number(rows[0]?.jumlah) || 0;
  },

  /** Batalkan satu klaim yang gagal diproses; jumlah tidak boleh jadi negatif. */
  async batal(botId, jid, feature, tanggal = tanggalWIB()) {
    await pool.execute(
      `UPDATE feature_usage
          SET jumlah = jumlah - 1, last_allowed = 1
        WHERE bot_id = ? AND jid = ? AND feature = ? AND tanggal = ? AND jumlah > 0`,
      [botId, jid, feature, tanggal]
    );
    const [rows] = await pool.execute(
      'SELECT jumlah FROM feature_usage WHERE bot_id = ? AND jid = ? AND feature = ? AND tanggal = ? LIMIT 1',
      [botId, jid, feature, tanggal]
    );
    return Number(rows[0]?.jumlah) || 0;
  },

  /** Hapus data uji/fitur tertentu; tidak dipakai pada alur normal. */
  async hapus(botId, jid, feature, tanggal = tanggalWIB()) {
    await pool.execute(
      'DELETE FROM feature_usage WHERE bot_id = ? AND jid = ? AND feature = ? AND tanggal = ?',
      [botId, jid, feature, tanggal]
    );
  },
};

module.exports = usage;
