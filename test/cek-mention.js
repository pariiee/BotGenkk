require('dotenv').config();
const { applyContextInfo } = require('/var/www/jadibot/node_modules/zapo-js/dist/message/context-info.js');

const JID = '628111111111@s.whatsapp.net';

// Simulasi pesan teks yang dibangun zapo, lalu contextInfo diterapkan.
let pesan = { conversation: '⏰ STREAK HAMPIR PUTUS!\n\nYang belum aktif: @628111111111' };
pesan = applyContextInfo(pesan, { mentionedJids: [JID] });

const hasil = pesan.extendedTextMessage?.contextInfo?.mentionedJid;
console.log('muncul sebagai extendedTextMessage :', !!pesan.extendedTextMessage);
console.log('mentionedJid terisi               :', JSON.stringify(hasil));
console.log('teks tetap utuh                   :', pesan.extendedTextMessage?.text?.includes('@628111111111'));

const ok = Array.isArray(hasil) && hasil.length === 1 && hasil[0] === JID && pesan.extendedTextMessage.text.includes('@628111111111');
console.log(ok ? '\n✅ MENTION BERFUNGSI' : '\n❌ MENTION GAGAL');
process.exit(ok ? 0 : 1);
