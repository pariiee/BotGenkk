require('dotenv').config();
const { pool } = require('/var/www/jadibot/config/database');
const strike = require('/var/www/jadibot/engine/store/local/streak');
const runtime = require('/var/www/jadibot/engine/runtime');
const reminder = require('/var/www/jadibot/engine/streakReminder');

const BOT = 999997;
const GRUP = 'uji-reminder@g.us';
const A = '628111111111@s.whatsapp.net';
const B = '628222222222@s.whatsapp.net';
const C = '628333333333@s.whatsapp.net';

let lulus = 0, gagal = 0;
const cek = (n, k, i = '') => { if (k) { lulus++; console.log('✅', n); } else { gagal++; console.log('❌', n, i); } };

const terkirim = [];
runtime.activeBots.set(BOT, {
  message: {
    send: async (jid, isi) => {
      terkirim.push({ jid, teks: isi.text || '', mentions: isi.contextInfo?.mentionedJids || isi.mentions || [] });
      return { id: 'x' };
    },
  },
});

async function bersih() {
  for (const t of ['streak_activity', 'streak_pairs', 'streak_ajakan'])
    await pool.execute(`DELETE FROM ${t} WHERE bot_id = ?`, [BOT]);
}

(async () => {
  await bersih();
  const hariIni = strike.tanggalWIB();
  const duaHari = strike.mundur(hariIni, 2);

  // pasangan aktif, belum dihitung hari ini, baru A yang aktif
  const p1 = await strike.pairs.buat(BOT, GRUP, A, B, duaHari, 'Andi', 'Budi');
  await pool.execute('UPDATE streak_pairs SET hari = 5, tanggal_terakhir = ? WHERE id = ?', [strike.mundur(hariIni, 1), p1.id]);
  await strike.activity.catat(BOT, GRUP, A, hariIni);

  console.log('\n=== 1. KEDUA BELUM LENGKAP ===');
  terkirim.length = 0;
  let r = await reminder.jalankan();
  cek('ada yang dicek', r.dicek >= 1, JSON.stringify(r));
  cek('pengingat terkirim', terkirim.length === 1, 'dapat ' + terkirim.length);
  const isi = terkirim[0] || {};
  cek('menyebut streak hampir putus', /STREAK HAMPIR PUTUS/.test(isi.teks || ''), isi.teks);
  cek('menyebut hari ke-5', /5 hari/.test(isi.teks || ''), isi.teks);
  cek('hanya men-tag yang belum aktif', (isi.mentions || []).length === 1 && isi.mentions[0] === B, JSON.stringify(isi.mentions));

  console.log('\n=== 2. TIDAK DIKIRIM DUA KALI DI HARI YANG SAMA ===');
  terkirim.length = 0;
  r = await reminder.jalankan();
  cek('tidak terkirim lagi', terkirim.length === 0, 'dapat ' + terkirim.length);

  console.log('\n=== 3. KEDUA SUDAH AKTIF -> TIDAK DIINGATKAN ===');
  await bersih();
  const p2 = await strike.pairs.buat(BOT, GRUP, A, C, duaHari, 'Andi', 'Cici');
  await pool.execute('UPDATE streak_pairs SET hari = 3, tanggal_terakhir = ? WHERE id = ?', [strike.mundur(hariIni, 1), p2.id]);
  await strike.activity.catat(BOT, GRUP, A, hariIni);
  await strike.activity.catat(BOT, GRUP, C, hariIni);
  terkirim.length = 0;
  await reminder.jalankan();
  cek('tidak ada pengingat', terkirim.length === 0, 'dapat ' + terkirim.length);
  const p2now = await strike.pairs.milikId(p2.id);
  cek('tetap ditandai sudah diingat', p2now.ingat_pada === hariIni, String(p2now.ingat_pada));

  console.log('\n=== 4. PASANGAN PUTUS TIDAK DIINGATKAN ===');
  await bersih();
  const p3 = await strike.pairs.buat(BOT, GRUP, A, B, duaHari, 'Andi', 'Budi');
  await pool.execute("UPDATE streak_pairs SET hari = 0, hari_sebelum_putus = 4, status = 'putus', putus_pada = ? WHERE id = ?", [hariIni, p3.id]);
  terkirim.length = 0;
  await reminder.jalankan();
  cek('tidak ada pengingat untuk yang putus', terkirim.length === 0, 'dapat ' + terkirim.length);

  console.log('\n=== 5. TANPA KLIEN (BOT MATI) TIDAK CRASH ===');
  await bersih();
  const p4 = await strike.pairs.buat(BOT, GRUP, A, B, duaHari, 'Andi', 'Budi');
  await pool.execute('UPDATE streak_pairs SET hari = 2, tanggal_terakhir = ? WHERE id = ?', [strike.mundur(hariIni, 1), p4.id]);
  runtime.activeBots.delete(BOT);
  terkirim.length = 0;
  r = await reminder.jalankan();
  cek('dihitung gagal, tidak melempar error', r.gagal >= 1, JSON.stringify(r));
  runtime.activeBots.set(BOT, {
    message: { send: async (jid, isi) => { terkirim.push({ jid, teks: isi.text || '' }); return { id: 'x' }; } },
  });

  await bersih();
  runtime.activeBots.delete(BOT);
  console.log(`\n${gagal === 0 ? 'SEMUA LULUS' : 'ADA GAGAL'}: ${lulus} lulus, ${gagal} gagal`);
  process.exit(gagal === 0 ? 0 : 1);
})().catch(async (e) => {
  console.error('ERROR:', e.message);
  try { await bersih(); runtime.activeBots.delete(BOT); } catch { /* abaikan */ }
  process.exit(1);
});
