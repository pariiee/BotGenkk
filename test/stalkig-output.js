require('dotenv').config();
process.env.TZ = process.env.TZ || 'Asia/Jakarta';

const handler = require('/var/www/jadibot/plugins/whatsapp/04-tools.js');

let ok = 0, gagal = 0;
const cek = (n, k, i = '') => { if (k) { ok++; console.log('✅', n); } else { gagal++; console.log('❌', n, i); } };

const terkirim = [];
const client = {
  message: {
    send: async (jid, isi) => {
      terkirim.push({
        tipe: isi?.type || 'text',
        caption: isi?.caption || (typeof isi === 'string' ? isi : isi?.text || ''),
      });
      return { id: 'x' };
    },
  },
  profile: { getProfilePicture: async () => null },
  group: { queryGroupMetadata: async () => ({ participants: [] }) },
};

const buatCtx = (args) => ({
  isCmd: true, command: 'stalkig', args,
  sender: '628111119980@s.whatsapp.net', jid: 'uji-stalkig-output@g.us', pushName: 'T',
  botData: { id: 6, prefix: '.' }, client,
  msg: { message: { extendedTextMessage: { text: '.stalkig' } }, key: { id: 'k' } },
  t: require('/var/www/jadibot/engine/i18n').tr('id'),
  reply: async (t) => { terkirim.push({ tipe: 'text', caption: t }); return { id: 'y' }; },
  react: async () => ({}),
});

(async () => {
  for (const [label, args, bioDiharapkan] of [
    ['akun dengan bio', ['natgeo'], true],
    ['akun tanpa bio', ['cristiano'], false],
  ]) {
    console.log(`\n=== ${label} ===`);
    terkirim.length = 0;
    await handler(buatCtx(args));
    const teks = terkirim.map((t) => t.caption).join('\n');
    console.log(teks.slice(0, 1400));
    cek('nama dan username tampil', /\*Nama\*/.test(teks) && /\*Username\*/.test(teks));
    cek('bagian bio tampil', /\*Bio\*/.test(teks) && (bioDiharapkan ? !/Tidak ada bio/.test(teks) : /Tidak ada bio/.test(teks)));
    cek('statistik lengkap', /Followers/.test(teks) && /Following/.test(teks) && /Posts/.test(teks));
    cek('angka lengkap tampil', /\*ANGKA LENGKAP\*/.test(teks) && /• Followers:/.test(teks));
    cek('link profil tampil', /instagram\.com\//.test(teks));
    cek('status story dijelaskan', /\*Story\*/.test(teks) && /Tidak diminta/.test(teks));
    cek('panjang output lebih informatif', teks.length > 500, teks.length + ' karakter');
  }

  console.log('\n=== story diminta ===');
  terkirim.length = 0;
  await handler(buatCtx(['cristiano', 'story']));
  const teksStory = terkirim.map((t) => t.caption).join('\n');
  cek('status permintaan story tampil', /Diminta: ya/.test(teksStory) && /Status:/.test(teksStory), teksStory.slice(-350));
  cek('pesan ketersediaan story terpisah', terkirim.some((t) => /Story @cristiano tidak tersedia/.test(t.caption || '')));

  console.log(`\n${gagal === 0 ? 'SEMUA LULUS' : 'ADA GAGAL'}: ${ok} lulus, ${gagal} gagal`);
  process.exit(gagal === 0 ? 0 : 1);
})().catch((e) => { console.error('ERROR:', e.message); process.exit(1); });
