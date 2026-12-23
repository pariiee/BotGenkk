'use strict';

/**
 * plugins/whatsapp/0-streak.js — STREAK pasangan di grup.
 *
 *   .streak @user      ajakan (berlaku 24 jam)
 *   .streak terima     hanya oleh yang diajak
 *   .streak pulihkan   hidupkan streak yang putus (3x per pasangan)
 *   .streak top        papan peringkat grup (maks 10)
 *
 * Nama berkas diawali "0-" supaya dimuat SEBELUM "00-game.js" (urutan string:
 * '-' < '0'). 00-game.js menelan semua teks non-perintah saat ada game aktif
 * dan `return true` menghentikan loop plugin — streak harus mencatat aktivitas
 * lebih dulu.
 *
 * Handler ini TIDAK menelan pesan biasa: setelah mencatat aktivitas ia selalu
 * `return false`, jadi fitur lain berjalan seperti sebelumnya.
 *
 * Aturan hari: satu hari dihitung kalau KEDUA anggota mengirim pesan di grup
 * pada tanggal WIB yang sama. Tambah hari lewat `klaimHari` yang bersyarat di
 * WHERE, jadi dua pesan bersamaan tidak bisa menambah dua kali.
 */

// `db.streak` baru tersedia setelah engine/store/local/index.js mendaftarkannya.
// Dibaca ulang tiap dipakai, bukan disimpan di atas, supaya jalur pemuatan
// store apa pun tetap jalan.
function st() {
  return require('../../engine/store').db.streak;
}

const EXP_HARI = 16;
const BATAS_PULIH_HARI = 2;   // pemulihan hanya boleh maks 2 hari setelah putus
const JAM_AJAKAN = 24;
const MAKS_TOP = 10;

const digit = (j) => String(j || '').split('@')[0].split(':')[0].replace(/\D/g, '');

/** Nama user dari pushName untuk yang mengirim; tag untuk yang disebut. */
function sebut(ctx, jid) {
  return '@' + digit(jid);
}

/**
 * Kirim teks dengan mention yang benar-benar bisa diklik.
 *
 * zapo TIDAK membaca `mentions` di level atas — yang dibaca adalah
 * `contextInfo.mentionedJids` (lihat message/context-info.js). Tanpa ini,
 * "@628xxx" cuma tampil sebagai teks biasa dan tidak menandai siapa pun.
 */
async function balas(ctx, teks, mentions = []) {
  const daftar = [...new Set(mentions.filter(Boolean).map(String))];
  if (!daftar.length) return ctx.reply(teks);
  const full = `${teks}\n\n${ctx.botData?.footer_text || ''}`.trim();
  try {
    return await ctx.client.message.send(ctx.jid, {
      text: full,
      contextInfo: { mentionedJids: daftar },
    });
  } catch {
    return ctx.reply(teks);
  }
}

/** Nama pasangan untuk ditampilkan di top/daftar. */
function namaSisi(row, sisi, ctx) {
  const nama = sisi === 'a' ? row.nama_a : row.nama_b;
  const jid = sisi === 'a' ? row.jid_a : row.jid_b;
  if (nama) return nama;
  return String(jid || '').split('@')[0];
}

/**
 * Evaluasi semua pasangan user di grup ini terhadap aktivitas hari ini.
 * Dipanggil setiap ada pesan masuk grup, termasuk pesan biasa.
 */
async function evaluasiPasangan(ctx, botId, groupJid, jid, tanggal) {
  const s = st();
  const daftar = await s.pairs.milik(botId, groupJid, jid);
  if (!daftar.length) return;

  for (const row of daftar) {
    const lain = row.jid_a === jid ? row.jid_b : row.jid_a;

    if (row.status === 'aktif') {
      if (row.tanggal_terakhir === tanggal) continue;   // sudah dihitung hari ini

      const kemarin = s.mundur(tanggal, 1);
      const terakhir = s.tgl(row.tanggal_terakhir);

      // Belum pernah dihitung (pasangan baru) → mulai dari hari ini kalau dua-duanya aktif.
      const boleh = terakhir === null || terakhir === kemarin;
      if (!boleh) {
        // ada tanggal penuh yang terlewat → putus
        const jadi = await s.pairs.putuskan(row.id, tanggal);
        if (jadi) {
          await balas(
            ctx,
            `💔 STREAK PUTUS, sisa ${row.sisa_pulih}x pemulihan\n` +
            `Ketik *.streak pulihkan* untuk menghidupkan lagi.`,
            [row.jid_a, row.jid_b]
          );
        }
        continue;
      }

      // Cek aktivitas HARI INI untuk kedua anggota.
      const aktif = await s.activity.adaBanyak(botId, groupJid, [row.jid_a, row.jid_b], tanggal);
      if (aktif.size < 2) continue;    // tunggu yang lain mengirim pesan

      const hariBaru = Number(row.hari || 0) + 1;
      const menang = await s.pairs.klaimHari(row.id, tanggal, hariBaru);
      if (!menang) continue;           // request lain sudah menang untuk tanggal ini

      // EXP diberikan SETELAH kemenangan klaim, jadi tidak mungkin dobel.
      for (const anggota of [row.jid_a, row.jid_b]) {
        try {
          await require('../../engine/store').db.rpg.tambah(botId, anggota, { xp: EXP_HARI });
        } catch { /* hadiah bonus: jangan gagalkan pencatatan hari */ }
      }

      await balas(
        ctx,
        `🔥 STREAK HARI KE-${hariBaru}! +${EXP_HARI} Streak EXP\n` +
        `${namaSisi(row, 'a', ctx)} × ${namaSisi(row, 'b', ctx)}`,
        [row.jid_a, row.jid_b]
      );
    }
  }
}

module.exports = async function streakHandler(ctx) {
  try {
    if (!ctx.isGroup) return false;

    const botId = Number(ctx.botData?.id || 0);
    if (!botId) return false;
    const groupJid = ctx.jid;
    const jid = ctx.sender;
    const p = ctx.botData?.prefix || '.';
    const s = st();
    const tanggal = s.tanggalWIB();

    // ── 1. Catat aktivitas hari ini (semua pesan, bukan cuma perintah) ──────
    try {
      await s.activity.catat(botId, groupJid, jid, tanggal);
    } catch (e) {
      console.warn('[streak] gagal catat aktivitas:', e.message);
    }

    // ── 2. Evaluasi pasangan user ini ──────────────────────────────────────
    try {
      await evaluasiPasangan(ctx, botId, groupJid, jid, tanggal);
    } catch (e) {
      console.warn('[streak] gagal evaluasi:', e.message);
    }

    // ── 3. Perintah ────────────────────────────────────────────────────────
    if (!ctx.isCmd) return false;
    if (String(ctx.command || '').toLowerCase() !== 'streak') return false;

    const sub = String(ctx.args?.[0] || '').toLowerCase();
    const tagPertama = (ctx.mentioned || [])[0] || null;

    // .streak @user — ajakan
    if (!sub || tagPertama) {
      const target = tagPertama;
      if (!target) {
        await balas(ctx, `Gunakan: *${p}streak @user* untuk mengajak, atau *${p}streak terima / pulihkan / top*.`);
        return true;
      }
      if (String(target) === String(jid)) {
        await balas(ctx, '❌ Tidak bisa mengajak diri sendiri.');
        return true;
      }
      // jangan ajak bot sendiri
      const nomorTarget = digit(target);
      const nomorBot = String(ctx.botData?.bot_number || '').replace(/\D/g, '');
      if (nomorBot && nomorTarget === nomorBot) {
        await balas(ctx, '❌ Tidak bisa mengajak bot.');
        return true;
      }
      if ((ctx.mentioned || []).length > 1) {
        await balas(ctx, '❌ Satu ajakan untuk satu orang saja.');
        return true;
      }

      const sudah = await s.pairs.antara(botId, groupJid, jid, target);
      if (sudah) {
        await balas(ctx, `❌ Kalian sudah punya streak (${sudah.hari} hari).`, [target]);
        return true;
      }
      const id = await s.ajakan.buat(botId, groupJid, jid, target, ctx.pushName, JAM_AJAKAN);
      if (!id) {
        await balas(ctx, '❌ Masih ada ajakan yang belum dijawab.', [target]);
        return true;
      }
      await balas(ctx, `🔥 Ajakan streak buat ${sebut(ctx, target)}! Ketik .streak terima`, [target]);
      return true;
    }

    // .streak terima [@user]
    if (sub === 'terima' || sub === 'accept') {
      let menunggu = await s.ajakan.menungguUntuk(botId, groupJid, jid);
      if (!menunggu.length) {
        await balas(ctx, `❌ Tidak ada ajakan streak untukmu. Ketik *${p}streak @user* untuk mengajak orang lain.`);
        return true;
      }
      if (menunggu.length > 1) {
        if (!tagPertama) {
          await balas(ctx, `Kamu punya ${menunggu.length} ajakan. Ketik *${p}streak terima @user* untuk memilih.`);
          return true;
        }
        const cocok = menunggu.find((a) => String(a.dari_jid) === String(tagPertama));
        if (!cocok) {
          await balas(ctx, '❌ Tidak ada ajakan dari orang itu.');
          return true;
        }
        menunggu = [cocok];
      }

      const ajakanRow = menunggu[0];
      const lawan = String(ajakanRow.dari_jid);

      if (String(lawan) === String(jid)) {
        await balas(ctx, '❌ Tidak bisa menerima ajakan sendiri.');
        return true;
      }
      const sudah = await s.pairs.antara(botId, groupJid, jid, lawan);
      if (sudah) {
        await s.ajakan.batalAntara(botId, groupJid, jid, lawan);
        await balas(ctx, '❌ Kalian sudah punya streak.', [lawan]);
        return true;
      }

      const diterima = await s.ajakan.terima(ajakanRow.id);
      if (!diterima) {
        await balas(ctx, '❌ Ajakan sudah kedaluwarsa atau dibatalkan.');
        return true;
      }
      await s.pairs.buat(botId, groupJid, lawan, jid, tanggal, ajakanRow.nama_dari, ctx.pushName);
      await s.ajakan.batalAntara(botId, groupJid, jid, lawan);
      await balas(ctx, '✅ STREAK DIMULAI!', [lawan]);
      return true;
    }

    // .streak pulihkan [@user]
    if (sub === 'pulihkan' || sub === 'restore') {
      let putus = (await s.pairs.milik(botId, groupJid, jid)).filter((r) => r.status === 'putus');
      if (!putus.length) {
        await balas(ctx, `❌ Tidak ada streak yang putus.`);
        return true;
      }
      // hanya yang masih dalam masa pemulihan
      putus = putus.filter((r) => {
        const sejak = s.tgl(r.putus_pada);
        return sejak && s.selisihHari(tanggal, sejak) <= BATAS_PULIH_HARI && Number(r.sisa_pulih) > 0;
      });
      if (!putus.length) {
        await balas(ctx, '❌ Tidak ada streak yang bisa dipulihkan (jatah habis atau lewat 2 hari).');
        return true;
      }
      if (putus.length > 1) {
        if (!tagPertama) {
          await balas(ctx, `Kamu punya ${putus.length} streak putus. Ketik *${p}streak pulihkan @user* untuk memilih.`);
          return true;
        }
        const cocok = putus.find((r) => String(r.jid_a) === String(tagPertama) || String(r.jid_b) === String(tagPertama));
        if (!cocok) {
          await balas(ctx, '❌ Tidak ada streak putus dengan orang itu.');
          return true;
        }
        putus = [cocok];
      }

      const row = putus[0];
      const hariSemula = Number(row.hari_sebelum_putus || 0);
      const ok = await s.pairs.pulihkan(row.id, hariSemula, tanggal);
      if (!ok) {
        await balas(ctx, '❌ Gagal memulihkan. Jatah mungkin sudah habis.');
        return true;
      }
      const sesudah = await s.pairs.milikId(row.id);
      await balas(
        ctx,
        `✨ STREAK DIPULIHKAN! sisa ${sesudah?.sisa_pulih ?? 0}x pemulihan\n` +
        `Streak kembali ke ${hariSemula} hari.`,
        [row.jid_a, row.jid_b]
      );
      return true;
    }

    // .streak top
    if (sub === 'top' || sub === 'lb' || sub === 'peringkat') {
      const daftar = await s.pairs.top(botId, groupJid, MAKS_TOP);
      if (!daftar.length) {
        await balas(ctx, '📊 Belum ada streak aktif di grup ini.');
        return true;
      }
      let teks = `🏆 *TOP ${daftar.length} STREAK GRUP INI*\n\n`;
      daftar.forEach((r, i) => {
        const tanda = ['🥇', '🥈', '🥉'][i] || `${i + 1}.`;
        teks += `${tanda} ${namaSisi(r, 'a', ctx)} × ${namaSisi(r, 'b', ctx)} — *${r.hari} hari*\n`;
      });
      await balas(ctx, teks.trim());
      return true;
    }

    // .streak (tanpa sub) — status milik user
    if (sub === 'status' || sub === 'cek' || sub === 'saya') {
      const daftar = await s.pairs.milik(botId, groupJid, jid);
      if (!daftar.length) {
        await balas(ctx, `📊 Kamu belum punya streak di grup ini. Ketik *${p}streak @user* untuk mulai.`);
        return true;
      }
      let teks = `📊 *STREAK KAMU DI GRUP INI*\n\n`;
      daftar.forEach((r) => {
        const lain = r.jid_a === jid ? r.jid_b : r.jid_a;
        const lawan = namaSisi(r, r.jid_a === jid ? 'b' : 'a', ctx) || digit(lain);
        const status = r.status === 'aktif' ? `${r.hari} hari` : 'PUTUS';
        teks += `• ${lawan} — ${status} · sisa pulih ${r.sisa_pulih}x\n`;
      });
      await balas(ctx, teks.trim());
      return true;
    }

    await balas(ctx,
      `*STREAK*\n\n` +
      `• ${p}streak @user — ajak streak\n` +
      `• ${p}streak terima — terima ajakan\n` +
      `• ${p}streak pulihkan — hidupkan lagi\n` +
      `• ${p}streak top — peringkat grup`);
    return true;
  } catch (e) {
    console.error('[streak] error:', e.message);
    return false;
  }
};
