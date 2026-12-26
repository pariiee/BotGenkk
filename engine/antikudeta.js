'use strict';

/**
 * engine/antikudeta.js — pemulihan owner grup yang di-demote atau dikeluarkan.
 *
 * Aktivasi hanya boleh dilakukan oleh superadmin/owner grup. Identitas owner
 * disimpan sebagai PN dan LID (bila tersedia) supaya event WhatsApp yang memakai
 * format berbeda tetap dikenali. Aksi bot sendiri dan event duplikat diabaikan.
 */

const { db } = require('./store');
const { identitas } = require('./identitas');

const bare = (jid) => String(jid || '').split('@')[0].split(':')[0];
const Domain = (jid) => String(jid || '').split('@')[1] || '';
const sebagaiJid = (jid) => String(jid || '').includes('@') ? String(jid) : `${jid}@s.whatsapp.net`;

function kandidatIdentitas(botId, jid) {
  const out = new Set();
  const tambah = (v) => { if (v) out.add(bare(v)); };
  tambah(jid);
  try {
    const id = identitas(botId, jid);
    tambah(id?.pn);
    tambah(id?.lid);
  } catch { /* identitas opsional */ }
  return out;
}

function sama(botId, a, b) {
  if (!a || !b) return false;
  const ka = kandidatIdentitas(botId, a);
  const kb = kandidatIdentitas(botId, b);
  for (const x of ka) if (kb.has(x)) return true;
  return false;
}

// Dedupe singkat karena adapter dan listener mentah dapat meneruskan event yang
// sama. Key memakai aksi+target+author; jendela 10 detik cukup untuk echo langsung.
const terakhir = new Map();
function duplikat(botId, jid, action, target, author) {
  const kunci = `${botId}:${jid}:${action}:${bare(target)}:${bare(author)}`;
  const sekarang = Date.now();
  const sebelumnya = terakhir.get(kunci) || 0;
  if (sekarang - sebelumnya < 10000) return true;
  terakhir.set(kunci, sekarang);
  if (terakhir.size > 500) {
    for (const [k, t] of terakhir) if (sekarang - t > 60000) terakhir.delete(k);
  }
  return false;
}

async function tangani({ botId, client, event, logBot }) {
  const jid = event?.jid || event?.id || event?.groupJid;
  const action = String(event?.action || '');
  const participants = (Array.isArray(event?.participants) ? event.participants : [])
    .map((p) => typeof p === 'object' ? (p.phoneJid || p.jid || p.lidJid || p.id) : p)
    .filter(Boolean);
  if (!jid || !participants.length || !['demote', 'remove'].includes(action)) return false;

  let settings;
  try {
    settings = await db.groupSettings.get(botId, jid);
  } catch (e) {
    console.error(`[Bot ${botId}] antikudeta gagal membaca setting: ${e.message}`);
    return false;
  }
  if (!settings?.antikudeta || !settings?.antikudeta_owner) return false;

  const owner = settings.antikudeta_owner;
  const target = participants.find((p) => sama(botId, p, owner));
  if (!target) return false;

  const author = event.author || event.authorJid || '';
  const kred = client?.getCredentials?.() || {};
  const botNumber = kred.meLid || kred.meId || client?.user?.id || client?.user?.jid || '';
  if (author && sama(botId, author, botNumber)) return false;

  // Owner keluar sendiri bukan kudeta; jangan masukkan kembali tanpa diminta.
  if (action === 'remove' && sama(botId, author, target)) return false;
  if (duplikat(botId, jid, action, target, author)) return false;

  try {
    if (action === 'demote') {
      await client.group.promoteParticipants(jid, [sebagaiJid(target)]);
      await client.message.send(jid,
        `🛡️ *Anti-kudeta aktif*\n@${bare(target)} dikembalikan sebagai admin karena diturunkan oleh @${bare(author) || 'admin lain'}.`,
        { mentions: [sebagaiJid(target), ...(author ? [sebagaiJid(author)] : [])] }
      );
    } else {
      await client.group.addParticipants(jid, [sebagaiJid(target)]);
      await client.message.send(jid,
        `🛡️ *Anti-kudeta aktif*\n@${bare(target)} dikeluarkan oleh @${bare(author) || 'admin lain'}, lalu dimasukkan kembali oleh bot.`,
        { mentions: [sebagaiJid(target), ...(author ? [sebagaiJid(author)] : [])] }
      );
    }
    if (logBot) await logBot(botId, 'info', `Anti-kudeta: memulihkan ${bare(target)} di ${jid} (${action})`);
    return true;
  } catch (e) {
    console.error(`[Bot ${botId}] antikudeta gagal memulihkan ${bare(target)}: ${e.message}`);
    try {
      await client.message.send(jid,
        `⚠️ Anti-kudeta mendeteksi @${bare(target)} ${action === 'demote' ? 'diturunkan' : 'dikeluarkan'}, tetapi bot gagal memulihkan. Pastikan bot masih admin dan punya izin mengelola peserta.`,
        { mentions: [sebagaiJid(target)] }
      );
    } catch { /* grup mungkin sudah tidak dapat diakses */ }
    return false;
  }
}

module.exports = { tangani, bare, sama, kandidatIdentitas };
