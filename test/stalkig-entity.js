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
      });
      if (isi?.media?.length > 500000) fs.writeFileSync('/tmp/ig-lucky-poster.png', isi.media);
      return { id: 'x' };
    },
  },
  profile: { getProfilePicture: async () => null },
  group: { queryGroupMetadata: async () => ({ participants: [] }) },
};

const ctx = {
  isCmd: true, command: 'stalkig', args: ['luckyputraaa_'], mentioned: [],
  sender: '628111119977@s.whatsapp.net', jid: 'uji-entity@g.us', pushName: 'T',
  botData: { id: 6, prefix: '.' }, client,
  msg: { message: { extendedTextMessage: { text: '.stalkig luckyputraaa_' } }, key: { id: 'k' } },
  t: require('/var/www/jadibot/engine/i18n').tr('id'),
  reply: async (t) => { terkirim.push({ tipe: 'text', caption: t }); return { id: 'y' }; },
  react: async () => ({}),
};

(async () => {
  await handler(ctx);
  const teks = terkirim.map((t) => t.caption).join('\n');
  console.log(teks.slice(0, 1200));
  cek('entity nama tidak tampil mentah', !/&#x[0-9a-f]+;/i.test(teks), teks.slice(0, 200));
  cek('nama hasil decode tampil', /𝓵𝓾𝓬𝓴𝔂/.test(teks), teks.slice(0, 200));
  cek('username tetap benar', /@luckyputraaa_/.test(teks));
  cek('poster tetap dikirim', terkirim.some((t) => t.tipe === 'image' && t.ukuran > 20000));

  console.log(`\n${gagal === 0 ? 'SEMUA LULUS' : 'ADA GAGAL'}: ${ok} lulus, ${gagal} gagal`);
  process.exit(gagal === 0 ? 0 : 1);
})().catch((e) => { console.error('ERROR:', e.message); process.exit(1); });
