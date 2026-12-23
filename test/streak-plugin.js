require('dotenv').config();
const { pool } = require('/var/www/jadibot/config/database');
const s = require('/var/www/jadibot/engine/store/local/streak');
const handler = require('/var/www/jadibot/plugins/whatsapp/0-streak.js');

const BOT = 999998;
const GRUP = 'uji-plugin-streak@g.us';
const A = '628111111111@s.whatsapp.net';
const B = '628222222222@s.whatsapp.net';

let lulus = 0, gagal = 0;
const cek = (n, k, i = '') => { if (k) { lulus++; console.log('✅', n); } else { gagal++; console.log('❌', n, i); } };

async function bersih() {
  for (const t of ['streak_activity', 'streak_pairs', 'streak_ajakan'])
    await pool.execute(`DELETE FROM ${t} WHERE bot_id = ?`, [BOT]);
}

/** ctx tiruan: balasan direkam, tidak dikirim ke WhatsApp. */
function ctx({ sender, args = [], mentioned = [], isCmd = true, pushName = 'Tester' }) {
  const balasan = [];
  return {
    balasan,
    ctx: {
      isGroup: true,
      isCmd,
      command: isCmd ? 'streak' : '',
      args,
      mentioned,
      sender,
      jid: GRUP,
      pushName,
      botData: { id: BOT, prefix: '.', bot_number: '628999999999', footer_text: '' },
      client: {
        message: {
          send: async (_jid, isi) => {
            balasan.push({
              teks: isi.text || isi.extendedTextMessage?.text || '',
              mentions: isi.contextInfo?.mentionedJids || isi.mentions || [],
            });
            return { id: 'x' };
          },
        },
      },
      reply: async (t) => { balasan.push({ teks: t, mentions: [] }); return { id: 'y' }; },
    },
  };
}

(async () => {
  await bersih();

  console.log('\n=== A. AJAK DIRI SENDIRI ===');
  let r = ctx({ sender: A, mentioned: [A] });
  await handler(r.ctx);
  cek('ditolak', r.balasan[0]?.teks.includes('diri sendiri'), JSON.stringify(r.balasan));

  console.log('\n=== B. AJAK BOT ===');
  r = ctx({ sender: A, mentioned: ['628999999999@s.whatsapp.net'] });
  await handler(r.ctx);
  cek('ditolak', r.balasan[0]?.teks.includes('bot'), JSON.stringify(r.balasan));

  console.log('\n=== C. AJAK BERHASIL ===');
  r = ctx({ sender: A, mentioned: [B], pushName: 'Andi' });
  await handler(r.ctx);
  cek('balasan ajakan benar', /Ajakan streak buat .*Ketik \.streak terima/.test(r.balasan[0]?.teks || ''), JSON.stringify(r.balasan));
  cek('ada mention', (r.balasan[0]?.mentions || []).includes(B));

  console.log('\n=== D. AJAK DOBEL ===');
  r = ctx({ sender: A, mentioned: [B], pushName: 'Andi' });
  await handler(r.ctx);
  cek('ditolak', (r.balasan[0]?.teks || '').includes('belum dijawab'), JSON.stringify(r.balasan));

  console.log('\n=== E. TERIMA ===');
  r = ctx({ sender: B, args: ['terima'], pushName: 'Budi' });
  await handler(r.ctx);
  cek('streak dimulai', (r.balasan[0]?.teks || '').includes('STREAK DIMULAI'), JSON.stringify(r.balasan));
  const pas = await s.pairs.antara(BOT, GRUP, A, B);
  cek('pasangan ada di DB', !!pas && Number(pas.hari) === 0);

  console.log('\n=== F. TERIMA TANPA AJAKAN ===');
  // Catatan: perintah juga terhitung pesan, jadi pengirimnya bisa lebih dulu
  // memicu naik hari. Yang diuji di sini: penolakan tetap dikirim.
  r = ctx({ sender: A, args: ['terima'] });
  await handler(r.ctx);
  cek('ditolak', r.balasan.some((b) => b.teks.includes('Tidak ada ajakan')), JSON.stringify(r.balasan));

  console.log('\n=== F2. TERIMA LANGSUNG NAIK HARI (ajakan & terima hari sama) ===');
  const pasAwal = await s.pairs.milikId(pas.id);
  cek('sudah naik 1 hari karena keduanya kirim pesan hari ini', Number(pasAwal.hari) === 1, 'dapat ' + pasAwal.hari);

  console.log('\n=== G. PESAN BIASA TIDAK DITELAN & TIDAK NAIK LAGI ===');
  r = ctx({ sender: A, isCmd: false, pushName: 'Andi' });
  const ret1 = await handler(r.ctx);
  cek('pesan biasa tidak ditelan', ret1 === false);
  cek('hari tidak naik lagi di tanggal sama', Number((await s.pairs.milikId(pas.id)).hari) === 1);
  cek('tidak ada balasan berulang', r.balasan.length === 0, JSON.stringify(r.balasan));

  console.log('\n=== H. PESAN BERUNTUN TIDAK NAIK DUA KALI ===');
  r = ctx({ sender: B, isCmd: false });
  await handler(r.ctx);
  r = ctx({ sender: A, isCmd: false });
  await handler(r.ctx);
  const tetap = await s.pairs.milikId(pas.id);
  cek('tetap 1 hari', Number(tetap.hari) === 1, 'dapat ' + tetap.hari);

  console.log('\n=== I. PUTUS ===');
  const duaHari = s.mundur(s.tanggalWIB(), 2);
  await pool.execute('UPDATE streak_pairs SET hari = 9, tanggal_terakhir = ? WHERE id = ?', [duaHari, pas.id]);
  // hapus aktivitas hari ini supaya evaluasi melihat pasangan macet
  await pool.execute('DELETE FROM streak_activity WHERE bot_id = ? AND tanggal = ?', [BOT, s.tanggalWIB()]);
  r = ctx({ sender: A, isCmd: false });
  await handler(r.ctx);
  const putus = await s.pairs.milikId(pas.id);
  cek('status putus', putus.status === 'putus');
  cek('hari jadi 0', Number(putus.hari) === 0);
  cek('angka lama 9 disimpan', Number(putus.hari_sebelum_putus) === 9);
  cek('balasan putus', r.balasan.some((b) => /STREAK PUTUS, sisa 3x pemulihan/.test(b.teks)), JSON.stringify(r.balasan));

  console.log('\n=== J. PULIHKAN ===');
  r = ctx({ sender: A, args: ['pulihkan'] });
  await handler(r.ctx);
  cek('balasan pulih', r.balasan.some((b) => /STREAK DIPULIHKAN! sisa 2x pemulihan/.test(b.teks)), JSON.stringify(r.balasan));
  const pulih = await s.pairs.milikId(pas.id);
  cek('hari kembali 9', Number(pulih.hari) === 9, 'dapat ' + pulih.hari);

  console.log('\n=== K. PULIHKAN SAAT TIDAK PUTUS ===');
  r = ctx({ sender: A, args: ['pulihkan'] });
  await handler(r.ctx);
  cek('ditolak', (r.balasan[0]?.teks || '').includes('Tidak ada streak yang putus'), JSON.stringify(r.balasan));

  console.log('\n=== L. TOP ===');
  r = ctx({ sender: A, args: ['top'] });
  await handler(r.ctx);
  cek('top menampilkan pasangan', /Andi|Budi/.test(r.balasan[0]?.teks || ''), JSON.stringify(r.balasan));

  console.log('\n=== M. BUKAN GRUP ===');
  r = ctx({ sender: A });
  r.ctx.isGroup = false;
  const retGrup = await handler(r.ctx);
  cek('diabaikan di DM', retGrup === false && r.balasan.length === 0);

  await bersih();
  console.log(`\n${gagal === 0 ? 'SEMUA LULUS' : 'ADA GAGAL'}: ${lulus} lulus, ${gagal} gagal`);
  process.exit(gagal === 0 ? 0 : 1);
})().catch(async (e) => {
  console.error('ERROR:', e.message, e.stack?.split('\n')[1]);
  try { await bersih(); } catch { /* abaikan */ }
  process.exit(1);
});
