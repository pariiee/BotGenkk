require('dotenv').config();
const { pool } = require('/var/www/jadibot/config/database');
const s = require('/var/www/jadibot/engine/store/local/streak');

const BOT = 999999;
const GRUP = 'uji-streak@g.us';
const A = '628111111111@s.whatsapp.net';
const B = '628222222222@s.whatsapp.net';
const C = '628333333333@s.whatsapp.net';

let lulus = 0, gagal = 0;
function cek(nama, kondisi, info = '') {
  if (kondisi) { lulus++; console.log('✅', nama); }
  else { gagal++; console.log('❌', nama, info); }
}

async function bersih() {
  for (const t of ['streak_activity', 'streak_pairs', 'streak_ajakan']) {
    await pool.execute(`DELETE FROM ${t} WHERE bot_id = ?`, [BOT]);
  }
}

(async () => {
  await bersih();
  const hariIni = s.tanggalWIB();
  const kemarin = s.mundur(hariIni, 1);
  const duaHari = s.mundur(hariIni, 2);

  console.log('\n=== 1. AJAKAN ===');
  const idAjak = await s.ajakan.buat(BOT, GRUP, A, B, 'Andi');
  cek('ajakan dibuat', idAjak > 0);
  const dobel = await s.ajakan.buat(BOT, GRUP, A, B, 'Andi');
  cek('ajakan dobel ditolak', dobel === null);

  const menungguB = await s.ajakan.menungguUntuk(BOT, GRUP, B);
  cek('B melihat ajakan', menungguB.length === 1, 'dapat ' + menungguB.length);
  const menungguC = await s.ajakan.menungguUntuk(BOT, GRUP, C);
  cek('C tidak melihat ajakan', menungguC.length === 0);

  // kedaluwarsa
  await pool.execute('UPDATE streak_ajakan SET kedaluwarsa = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 HOUR) WHERE id = ?', [idAjak]);
  const basi = await s.ajakan.menungguUntuk(BOT, GRUP, B);
  cek('ajakan lewat 24 jam tidak dihitung', basi.length === 0);

  // terima yang basi harus gagal
  const terimaBasi = await s.ajakan.terima(idAjak);
  cek('terima ajakan kedaluwarsa ditolak', terimaBasi === false);

  // buat ulang untuk lanjut
  await bersih();
  const id2 = await s.ajakan.buat(BOT, GRUP, A, B, 'Andi');
  const terimaOk = await s.ajakan.terima(id2);
  cek('terima ajakan berhasil', terimaOk === true);

  console.log('\n=== 2. PASANGAN & HARI ===');
  const pas = await s.pairs.buat(BOT, GRUP, A, B, hariIni, 'Andi', 'Budi');
  cek('pasangan terbentuk', !!pas && pas.hari === 0);
  const pasLagi = await s.pairs.antara(BOT, GRUP, B, A);
  cek('urutan jid tidak bikin pasangan ganda', !!pasLagi && pasLagi.id === pas.id);

  // hari baru: hanya A aktif → belum naik
  await s.activity.catat(BOT, GRUP, A, hariIni);
  let aktif = await s.activity.adaBanyak(BOT, GRUP, [A, B], hariIni);
  cek('baru satu yang aktif', aktif.size === 1);

  // B aktif → dua-duanya aktif
  await s.activity.catat(BOT, GRUP, B, hariIni);
  aktif = await s.activity.adaBanyak(BOT, GRUP, [A, B], hariIni);
  cek('kedua anggota aktif', aktif.size === 2);

  const naik1 = await s.pairs.klaimHari(pas.id, hariIni, 1);
  cek('hari naik jadi 1', naik1 === true);
  const naikDobel = await s.pairs.klaimHari(pas.id, hariIni, 2);
  cek('tanggal sama tidak naik dua kali', naikDobel === false);

  let now = await s.pairs.milikId(pas.id);
  cek('hari tersimpan = 1', Number(now.hari) === 1, 'dapat ' + now.hari);

  console.log('\n=== 3. PUTUS ===');
  // majukan tanggal: tanggal_terakhir = dua hari lalu, sekarang hari ini
  await pool.execute('UPDATE streak_pairs SET hari = 5, tanggal_terakhir = ? WHERE id = ?', [duaHari, pas.id]);
  now = await s.pairs.milikId(pas.id);
  const terakhir = String(now.tanggal_terakhir).slice(0, 10);
  cek('ada tanggal terlewat', s.selisihHari(hariIni, terakhir) > 1);

  const putus = await s.pairs.putuskan(pas.id, hariIni);
  cek('streak ditandai putus', putus === true);
  now = await s.pairs.milikId(pas.id);
  cek('hari jadi 0', Number(now.hari) === 0);
  cek('angka lama disimpan', Number(now.hari_sebelum_putus) === 5, 'dapat ' + now.hari_sebelum_putus);
  cek('status putus', now.status === 'putus');

  const putusLagi = await s.pairs.putuskan(pas.id, hariIni);
  cek('putus tidak terjadi dua kali', putusLagi === false);

  console.log('\n=== 4. PEMULIHAN ===');
  let pulih = await s.pairs.pulihkan(pas.id, now.hari_sebelum_putus, hariIni);
  cek('pulih berhasil', pulih === true);
  now = await s.pairs.milikId(pas.id);
  cek('hari kembali ke 5', Number(now.hari) === 5, 'dapat ' + now.hari);
  cek('sisa pulih 3 -> 2', Number(now.sisa_pulih) === 2, 'dapat ' + now.sisa_pulih);
  cek('status aktif lagi', now.status === 'aktif');

  // habiskan jatah
  for (let i = 0; i < 2; i++) {
    await s.pairs.putuskan(pas.id, hariIni);
    await s.pairs.pulihkan(pas.id, 5, hariIni);
  }
  await s.pairs.putuskan(pas.id, hariIni);
  const habis = await s.pairs.pulihkan(pas.id, 5, hariIni);
  cek('pulih ditolak saat jatah habis', habis === false);
  now = await s.pairs.milikId(pas.id);
  cek('jatah jadi 0', Number(now.sisa_pulih) === 0, 'dapat ' + now.sisa_pulih);

  console.log('\n=== 5. BATAS 2 HARI SETELAH PUTUS ===');
  const tigaHari = s.mundur(hariIni, 3);
  cek('selisih 3 hari melebihi batas', s.selisihHari(hariIni, tigaHari) > 2);
  cek('selisih 2 hari masih boleh', s.selisihHari(hariIni, duaHari) === 2);

  console.log('\n=== 6. TOP ===');
  await bersih();
  const p2 = await s.pairs.buat(BOT, GRUP, A, C, hariIni, 'Andi', 'Cici');
  await pool.execute('UPDATE streak_pairs SET hari = 7 WHERE id = ?', [p2.id]);
  const p3 = await s.pairs.buat(BOT, GRUP, B, C, hariIni, 'Budi', 'Cici');
  await pool.execute('UPDATE streak_pairs SET hari = 3 WHERE id = ?', [p3.id]);
  const top = await s.pairs.top(BOT, GRUP, 10);
  cek('top urut hari terbanyak', top.length === 2 && Number(top[0].hari) === 7, JSON.stringify(top.map(t => t.hari)));
  cek('top maksimal 10', top.length <= 10);

  console.log('\n=== 7. TERPISAH PER GRUP ===');
  const lainGrup = await s.pairs.antara(BOT, 'grup-lain@g.us', A, C);
  cek('grup lain tidak melihat pasangan ini', lainGrup === null);

  console.log('\n=== 8. BERTAHAN SETELAH RESTART (baca ulang dari DB) ===');
  const [rows] = await pool.execute('SELECT COUNT(*) AS n FROM streak_pairs WHERE bot_id = ?', [BOT]);
  cek('data ada di DB (bukan memori)', rows[0].n === 2, 'dapat ' + rows[0].n);

  await bersih();
  console.log(`\n${gagal === 0 ? 'SEMUA LULUS' : 'ADA GAGAL'}: ${lulus} lulus, ${gagal} gagal`);
  process.exit(gagal === 0 ? 0 : 1);
})().catch(async (e) => {
  console.error('ERROR:', e.message);
  try { await bersih(); } catch { /* abaikan */ }
  process.exit(1);
});
