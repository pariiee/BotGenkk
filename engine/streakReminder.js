'use strict';

/**
 * engine/streakReminder.js — pengingat streak yang hampir putus.
 *
 * Dipanggil cron sekali sehari (default 20.00 WIB). Untuk tiap pasangan AKTIF
 * yang tanggal_terakhir-nya belum hari ini, cek apakah kedua anggota sudah
 * mengirim pesan hari ini:
 *
 *   - dua-duanya sudah  → tidak perlu diingatkan (nanti naik sendiri)
 *   - belum dua-duanya  → kirim pengingat ke grup, tag yang belum kirim
 *
 * Dijalankan setelah jam 20.00 supaya masih ada waktu 4 jam sebelum reset
 * tengah malam, dan tidak mengganggu pagi/siang.
 *
 * Pengingat hanya dikirim SEKALI per pasangan per tanggal (kolom `ingat_pada`
 * di streak_pairs), jadi cron yang terpanggil dua kali tidak bikin spam.
 */

const { pool } = require('../config/database');
const strike = require('./store/local/streak');

const batas = (n) => (Number(n) || 0).toLocaleString('id-ID');

/**
 * Kirim pengingat untuk semua pasangan yang belum lengkap aktivitasnya.
 * @param {object} [opsi]
 * @param {Date}   [opsi.sekarang]  untuk pengujian
 * @returns {Promise<{dicek:number, terkirim:number, gagal:number}>}
 */
async function jalankan(opsi = {}) {
  const { getClient } = require('./runtime');
  const sekarang = opsi.sekarang || new Date();
  const tanggal = strike.tanggalWIB(sekarang);
  const hasil = { dicek: 0, terkirim: 0, gagal: 0 };

  const [pasangan] = await pool.execute(
    `SELECT * FROM streak_pairs
      WHERE status = 'aktif'
        AND (tanggal_terakhir IS NULL OR tanggal_terakhir < ?)
        AND (ingat_pada IS NULL OR ingat_pada < ?)`,
    [tanggal, tanggal]
  );
  hasil.dicek = pasangan.length;
  if (!pasangan.length) return hasil;

  for (const p of pasangan) {
    const client = getClient(Number(p.bot_id));
    if (!client) { hasil.gagal++; continue; }

    try {
      const aktif = await strike.activity.adaBanyak(
        p.bot_id, p.group_jid, [p.jid_a, p.jid_b], tanggal
      );
      const belum = [];
      if (!aktif.has(p.jid_a)) belum.push(p.jid_a);
      if (!aktif.has(p.jid_b)) belum.push(p.jid_b);

      // Dua-duanya sudah aktif: tidak perlu diingatkan, tapi tandai supaya
      // baris ini tidak dicek lagi hari ini.
      if (!belum.length) {
        await tandaiIngat(p.id, tanggal);
        continue;
      }

      const belumTeks = belum.map((j) => '@' + String(j).split('@')[0]).join(' ');
      const teks =
        `⏰ *STREAK HAMPIR PUTUS!*\n\n` +
        `Streak ${p.nama_a || String(p.jid_a).split('@')[0]} × ` +
        `${p.nama_b || String(p.jid_b).split('@')[0]} sudah *${p.hari} hari*.\n` +
        `Hari ini belum lengkap — tinggal kirim pesan sebelum tengah malam!\n\n` +
        `Yang belum aktif: ${belumTeks}`;

      // zapo membaca `contextInfo.mentionedJids`, bukan `mentions` di level atas.
      await client.message.send(p.group_jid, {
        text: teks,
        contextInfo: { mentionedJids: belum },
      });

      await tandaiIngat(p.id, tanggal);
      hasil.terkirim++;
    } catch (e) {
      // Grup mungkin sudah tidak ada / bot dikeluarkan. Jangan hentikan sisanya.
      console.warn(`[Streak] pengingat pair ${p.id} gagal:`, e.message);
      await tandaiIngat(p.id, tanggal).catch(() => {});
      hasil.gagal++;
    }
  }

  return hasil;
}

async function tandaiIngat(id, tanggal) {
  await pool.execute('UPDATE streak_pairs SET ingat_pada = ? WHERE id = ?', [tanggal, id]);
}

module.exports = { jalankan };
