'use strict';

/**
 * engine/store/local/streak.js — operasi tabel streak pasangan.
 *
 * Tiga tabel (lihat scripts/sync-schema.js):
 *   streak_activity  catatan "user X aktif tanggal Y" di satu grup
 *   streak_pairs     pasangan + jumlah hari + sisa pemulihan
 *   streak_ajakan    undangan 24 jam
 *
 * Aturan yang dijaga di sini:
 *  - Semua penambahan hari HARUS lewat `klaimHari` (UPDATE bersyarat), karena
 *    dua pesan yang datang bersamaan tidak boleh menambah hari dua kali.
 *  - `tanggal` selalu string 'YYYY-MM-DD' hasil hitung WIB di pemanggil, bukan
 *    NOW() dari MySQL — MySQL di server ini berjalan UTC, dan itulah yang dulu
 *    membuat cooldown RPG meleset 7 jam.
 */

const { pool } = require('../../../config/database');

const B = (v) => String(v || '');

/**
 * Normalisasi nilai kolom DATE/DATETIME jadi 'YYYY-MM-DD'.
 * MySQL mengembalikan DATE sebagai objek Date, dan `String(date)` menghasilkan
 * "Wed Dec 23" — bukan tanggal. Karena itu selalu lewat toISOString (UTC),
 * cocok dengan tanggal yang kita tulis sendiri dalam UTC.
 */
function tgl(v) {
  if (v === null || v === undefined || v === '') return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const s = String(v);
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? m[0] : null;
}

/** Urutkan dua jid supaya pasangan (A,B) dan (B,A) jadi baris yang sama. */
function urutkanJid(a, b) {
  const x = B(a), y = B(b);
  return x <= y ? [x, y] : [y, x];
}

/** Seragamkan kolom tanggal pada baris pasangan jadi 'YYYY-MM-DD'. */
function rapikan(row) {
  if (!row) return row;
  return {
    ...row,
    tanggal_terakhir: tgl(row.tanggal_terakhir),
    putus_pada: tgl(row.putus_pada),
    ingat_pada: tgl(row.ingat_pada),
    dibuat: tgl(row.dibuat),
  };
}

const activity = {
  /** Catat aktivitas; true kalau baris baru (bukan pengulangan tanggal sama). */
  async catat(botId, groupJid, jid, tanggal) {
    const [r] = await pool.execute(
      `INSERT IGNORE INTO streak_activity (bot_id, group_jid, jid, tanggal)
       VALUES (?, ?, ?, ?)`,
      [botId, groupJid, B(jid), tanggal]
    );
    return r.affectedRows === 1;
  },

  /** true kalau user ini sudah tercatat aktif di tanggal tersebut. */
  async ada(botId, groupJid, jid, tanggal) {
    const [rows] = await pool.execute(
      'SELECT 1 AS x FROM streak_activity WHERE bot_id = ? AND group_jid = ? AND jid = ? AND tanggal = ? LIMIT 1',
      [botId, groupJid, B(jid), tanggal]
    );
    return rows.length > 0;
  },

  async adaBanyak(botId, groupJid, daftarJid, tanggal) {
    if (!daftarJid.length) return new Set();
    const tanda = daftarJid.map(() => '?').join(',');
    const [rows] = await pool.execute(
      `SELECT jid FROM streak_activity
        WHERE bot_id = ? AND group_jid = ? AND tanggal = ? AND jid IN (${tanda})`,
      [botId, groupJid, tanggal, ...daftarJid.map(B)]
    );
    return new Set(rows.map((r) => r.jid));
  },
};

const pairs = {
  /** Semua pasangan yang melibatkan user ini di satu grup (aktif maupun putus). */
  async milik(botId, groupJid, jid) {
    const [rows] = await pool.execute(
      `SELECT * FROM streak_pairs
        WHERE bot_id = ? AND group_jid = ? AND (jid_a = ? OR jid_b = ?)
        ORDER BY status ASC, hari DESC`,
      [botId, groupJid, B(jid), B(jid)]
    );
    return rows.map(rapikan);
  },

  /** Pasangan antara dua user, apa pun statusnya. */
  async antara(botId, groupJid, jid1, jid2) {
    const [a, b] = urutkanJid(jid1, jid2);
    const [rows] = await pool.execute(
      `SELECT * FROM streak_pairs
        WHERE bot_id = ? AND group_jid = ? AND jid_a = ? AND jid_b = ? LIMIT 1`,
      [botId, groupJid, a, b]
    );
    return rows[0] ? rapikan(rows[0]) : null;
  },

  /** Buat pasangan baru. unique key menahan duplikat. */
  async buat(botId, groupJid, jid1, jid2, tanggal, nama1, nama2) {
    const [a, b] = urutkanJid(jid1, jid2);
    // nama mengikuti urutan jid supaya konsisten dengan kolomnya
    const namaA = a === B(jid1) ? B(nama1) : B(nama2);
    const namaB = b === B(jid2) ? B(nama2) : B(nama1);
    try {
      await pool.execute(
        `INSERT INTO streak_pairs (bot_id, group_jid, jid_a, jid_b, nama_a, nama_b, hari, tanggal_terakhir, dibuat)
         VALUES (?, ?, ?, ?, ?, ?, 0, NULL, ?)`,
        [botId, groupJid, a, b, namaA || null, namaB || null, tanggal]
      );
    } catch (e) {
      if (e.code !== 'ER_DUP_ENTRY') throw e;
      return null;
    }
    return this.antara(botId, groupJid, jid1, jid2);
  },

  /**
   * Tambah satu hari, atomik.
   * Syarat di WHERE memastikan hanya satu request yang menang untuk tanggal
   * yang sama, dan hari hanya boleh naik dari tanggal yang berurutan.
   * @returns {boolean} true kalau request ini yang menang
   */
  async klaimHari(id, tanggal, hariBaru) {
    const [r] = await pool.execute(
      `UPDATE streak_pairs
          SET hari = ?, tanggal_terakhir = ?
        WHERE id = ? AND status = 'aktif'
          AND (tanggal_terakhir IS NULL OR tanggal_terakhir < ?)`,
      [hariBaru, tanggal, id, tanggal]
    );
    return r.affectedRows === 1;
  },

  /** Tandai putus; hari direset, angka lama disimpan untuk pemulihan. */
  async putuskan(id, tanggal) {
    const [r] = await pool.execute(
      `UPDATE streak_pairs
          SET hari_sebelum_putus = hari, hari = 0, status = 'putus', putus_pada = ?
        WHERE id = ? AND status = 'aktif'`,
      [tanggal, id]
    );
    return r.affectedRows === 1;
  },

  /**
   * Hidupkan lagi pasangan yang putus. `sisa_pulih > 0` jadi syarat di WHERE,
   * jadi dua permintaan bersamaan tidak bisa memakai jatah yang sama.
   */
  async pulihkan(id, hariSemula, tanggal) {
    const [r] = await pool.execute(
      `UPDATE streak_pairs
          SET status = 'aktif', hari = ?, putus_pada = NULL,
              sisa_pulih = sisa_pulih - 1, tanggal_terakhir = ?
        WHERE id = ? AND status = 'putus' AND sisa_pulih > 0`,
      [hariSemula, tanggal, id]
    );
    return r.affectedRows === 1;
  },

  /** Papan peringkat: pasangan aktif, hari terbanyak. */
  async top(botId, groupJid, batas = 10) {
    const [rows] = await pool.execute(
      `SELECT * FROM streak_pairs
        WHERE bot_id = ? AND group_jid = ? AND status = 'aktif' AND hari > 0
        ORDER BY hari DESC, updated_at ASC
        LIMIT ${Number(batas) || 10}`,
      [botId, groupJid]
    );
    return rows.map(rapikan);
  },

  async milikId(id) {
    const [rows] = await pool.execute('SELECT * FROM streak_pairs WHERE id = ? LIMIT 1', [id]);
    return rows[0] ? rapikan(rows[0]) : null;
  },
};

const ajakan = {
  /** Buat undangan baru; hanya satu undangan menunggu per arah. */
  async buat(botId, groupJid, dariJid, keJid, namaDari, jamBerlaku = 24) {
    const [adaLama] = await pool.execute(
      `SELECT id FROM streak_ajakan
        WHERE bot_id = ? AND group_jid = ? AND dari_jid = ? AND ke_jid = ? AND status = 'menunggu'
          AND kedaluwarsa > UTC_TIMESTAMP() LIMIT 1`,
      [botId, groupJid, B(dariJid), B(keJid)]
    );
    if (adaLama.length) return null;

    const [r] = await pool.execute(
      `INSERT INTO streak_ajakan (bot_id, group_jid, dari_jid, ke_jid, nama_dari, kedaluwarsa)
       VALUES (?, ?, ?, ?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? MINUTE))`,
      [botId, groupJid, B(dariJid), B(keJid), B(namaDari) || null, jamBerlaku * 60]
    );
    return r.insertId;
  },

  /** Undangan menunggu yang masih berlaku untuk user ini. */
  async menungguUntuk(botId, groupJid, keJid) {
    const [rows] = await pool.execute(
      `SELECT * FROM streak_ajakan
        WHERE bot_id = ? AND group_jid = ? AND ke_jid = ? AND status = 'menunggu'
          AND kedaluwarsa > UTC_TIMESTAMP()
        ORDER BY id DESC`,
      [botId, groupJid, B(keJid)]
    );
    return rows;
  },

  /** Undangan menunggu yang DIBUAT user ini (untuk cek dobel). */
  async menungguDari(botId, groupJid, dariJid) {
    const [rows] = await pool.execute(
      `SELECT * FROM streak_ajakan
        WHERE bot_id = ? AND group_jid = ? AND dari_jid = ? AND status = 'menunggu'
          AND kedaluwarsa > UTC_TIMESTAMP()`,
      [botId, groupJid, B(dariJid)]
    );
    return rows;
  },

  /** Tandai satu undangan diterima (atomik, hanya yang masih menunggu). */
  async terima(id) {
    const [r] = await pool.execute(
      `UPDATE streak_ajakan SET status = 'diterima'
        WHERE id = ? AND status = 'menunggu' AND kedaluwarsa > UTC_TIMESTAMP()`,
      [id]
    );
    return r.affectedRows === 1;
  },

  /** Batalkan undangan lain yang melibatkan dua user ini (dua arah). */
  async batalAntara(botId, groupJid, jid1, jid2) {
    await pool.execute(
      `UPDATE streak_ajakan SET status = 'batal'
        WHERE bot_id = ? AND group_jid = ? AND status = 'menunggu'
          AND ((dari_jid = ? AND ke_jid = ?) OR (dari_jid = ? AND ke_jid = ?))`,
      [botId, groupJid, B(jid1), B(jid2), B(jid2), B(jid1)]
    );
  },
};

/**
 * Tanggal WIB 'YYYY-MM-DD'. Dipakai untuk semua perbandingan tanggal.
 * @param {Date} [now]
 */
function tanggalWIB(now = new Date()) {
  const wib = new Date(now.getTime() + 7 * 3600 * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return `${wib.getUTCFullYear()}-${p(wib.getUTCMonth() + 1)}-${p(wib.getUTCDate())}`;
}

/** Selisih hari antara dua 'YYYY-MM-DD' (a - b). */
function selisihHari(a, b) {
  const ubah = (s) => {
    const [y, m, d] = String(s).split('-').map(Number);
    return Date.UTC(y, (m || 1) - 1, d || 1);
  };
  return Math.round((ubah(a) - ubah(b)) / 86400000);
}

/** 'YYYY-MM-DD' mundur n hari. */
function mundur(tanggal, n) {
  const [y, m, d] = String(tanggal).split('-').map(Number);
  const t = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) - n));
  const p = (x) => String(x).padStart(2, '0');
  return `${t.getUTCFullYear()}-${p(t.getUTCMonth() + 1)}-${p(t.getUTCDate())}`;
}

module.exports = {
  activity,
  pairs,
  ajakan,
  tgl,
  tanggalWIB,
  selisihHari,
  mundur,
  urutkanJid,
};
