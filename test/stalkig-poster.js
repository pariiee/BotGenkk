require('dotenv').config();
process.env.TZ = process.env.TZ || 'Asia/Jakarta';

const fs = require('fs');
const handler = require('/var/www/jadibot/plugins/whatsapp/04-tools.js');

let ok = 0, gagal = 0;
const cek = (n, k, i = '') => { if (k) { ok++; console.log('✅', n); } else { gagal++; console.log('❌', n, i); } };

const terkirim = [];
const client = {
  message: {
    send: async (jid, isi) => {
      terkirim.push({
        tipe: isi?.type || 'text', ukuran: isi?.media?.length || 0,
        caption: isi?.caption || (typeof isi === 'string' ? isi : isi?.text || ''),
        magic: isi?.media ? isi.media.subarray(0, 8).toString('hex') : '',
        thumb: !!isi?.jpegThumbnail,
      });
      if (isi?.media && isi.media.length > 500000) fs.writeFileSync('/tmp/stalkig-poster-sent.png', isi.media);
      return { id: 'x' };
    },
  },
  profile: { getProfilePicture: async () => null },
  group: { queryGroupMetadata: async () => ({ participants: [] }) },
};

const buatCtx = (command, args) => ({
  isCmd: true, command, args,
  sender: '628111119978@s.whatsapp.net', jid: 'uji-poster@g.us', pushName: 'T',
  botData: { id: 6, prefix: '.' }, client,
  msg: { message: { extendedTextMessage: { text: '.' + command } }, key: { id: 'k' } },
  t: require('/var/www/jadibot/engine/i18n').tr('id'),
  reply: async (t) => { terkirim.push({ tipe: 'text', caption: t }); return { id: 'y' }; },
  react: async () => ({}),
});

(async () => {
  console.log('=== 1. stalkig mengirim poster ===');
  terkirim.length = 0;
  const mulai = Date.now();
  await handler(buatCtx('stalkig', ['cristiano']));
  const img = terkirim.find((t) => t.tipe === 'image');
  cek('poster dikirim sebagai gambar', !!img, JSON.stringify(terkirim.map((t) => t.tipe)));
  cek('PNG poster valid', img?.magic.startsWith('89504e47'), img?.magic);
  cek('ukuran poster wajar', (img?.ukuran || 0) > 100000, (img?.ukuran || 0) + ' byte');
  cek('caption memuat nama dan statistik', /Cristiano Ronaldo/.test(img?.caption || '') && /followers/.test(img?.caption || ''));
  cek('caption memuat recent posts', /post terbaru/.test(img?.caption || ''));
  cek('poster ada thumbnail', !!img?.thumb);
  cek('daftar recent post tetap dikirim', terkirim.some((t) => /POST TERBARU/.test(t.caption || '') && /instagram\.com\/p\//.test(t.caption || '')));
  console.log('   durasi:', Date.now() - mulai, 'ms');

  console.log('\n=== 2. Alias igstalk ===');
  terkirim.length = 0;
  await handler(buatCtx('igstalk', ['natgeo']));
  cek('alias mengirim gambar', terkirim.some((t) => t.tipe === 'image' && /National Geographic/.test(t.caption || '')));

  console.log('\n=== 3. Fallback saat modul poster rusak ===');
  const posterPath = '/var/www/jadibot/igPoster.mjs';
  const posterAsli = fs.readFileSync(posterPath);
  // Ganti nama modul sementara agar import gagal; pulihkan setelahnya.
  fs.renameSync(posterPath, posterPath + '.bak-test');
  try {
    terkirim.length = 0;
    await handler(buatCtx('stalkig', ['cristiano']));
    const fallback = terkirim.find((t) => t.tipe === 'image' || t.tipe === 'text');
    cek('fallback tetap memberi hasil', !!fallback, JSON.stringify(terkirim.map((t) => t.tipe)));
    cek('fallback tetap memuat profil', /Cristiano Ronaldo/.test(fallback?.caption || ''));
    cek('recent posts tetap dikirim saat poster gagal', terkirim.some((t) => /POST TERBARU/.test(t.caption || '')));
  } finally {
    fs.renameSync(posterPath + '.bak-test', posterPath);
  }

  console.log(`\n${gagal === 0 ? 'SEMUA LULUS' : 'ADA GAGAL'}: ${ok} lulus, ${gagal} gagal`);
  process.exit(gagal === 0 ? 0 : 1);
})().catch((e) => { console.error('ERROR:', e.message); process.exit(1); });
