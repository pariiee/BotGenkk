'use strict';

/**
 * plugins/05-owner.js
 * Commands: ban, unban, block, unblock, broadcast, bcgc, on, off,
 *           backup, restore, clearsession, cleartmp, listblacklist, listblock,
 *           warn, unwarn, delwarn, resetwarn, setwarnlimit
 *
 * Owner-only commands require the sender to be the bot owner number.
 */

const { rapikanError } = require('../../engine/pesanError');
const { daftarOwner } = require('../../engine/owner');
const path = require('path');
const fs   = require('fs');
const os   = require('os');
const { execFileSync } = require('child_process');
const axios = require('axios');
const { db } = require('../../engine/store');
const mess = require('../../config/mess');
const { addStickerExif } = require('../../engine/sticker');
const { markPendingSewa } = require('../../engine/pendingSewa');
const { uploadInfo } = require('../../engine/api');
const { genThumbnail } = require('../../engine/thumbnail');
const { participantPhones, participantJids, isLid, lidToPn, lidToPnAsync, pnToLid, pnToLidAsync } = require('../../engine/jid');
const { identitasDb } = require('../../engine/identitas');
const { proto } = require('zapo-js');
const { getRankByLevel } = require('./03-fun-rpg');
const { ALL_COMMANDS, CATS, CAT_KEYS, catLabel } = require('./01-info');

// In-memory stores
const blockedUsers  = new Map(); // botId -> Set<jid>
const blockedLoaded = new Set(); // botId yang sudah di-load dari DB
const warnData      = new Map(); // `${botId}:${groupJid}:${jid}` -> { count, limit }
const warnLoaded    = new Set(); // botId yang warnData-nya sudah di-load dari DB
const sewaIndexMap  = new Map(); // `${botId}` -> [groupJid, ...] — index dari .listsewa terakhir

function getMentionedFromCtx(ctx) {
  const m  = ctx.msg?.message || {};
  const ci = m.extendedTextMessage?.contextInfo
          || m.imageMessage?.contextInfo
          || m.videoMessage?.contextInfo
          || m.documentMessage?.contextInfo
          || m.stickerMessage?.contextInfo
          || m.audioMessage?.contextInfo
          || null;

  const list = (ci?.mentionedJid?.length ? ci.mentionedJid : null)
            || (ctx.mentioned?.length ? ctx.mentioned : null);
  if (list && list.length) return list;

  // Tidak ada tag → pakai pengirim pesan yang di-reply.
  // Biar `.addlimit 100` sambil balas pesan user tetap jalan.
  const q = ci?.participant || ctx.msg?.quoted?.sender || ctx.quoted?.sender || null;
  if (q) return [isLid(q) ? (lidToPn(q) || q) : q];

  // Tidak ada tag & tidak reply → cek nomor telepon di argumen.
  // Contoh: `.addlimit 628123456789 100` / `.addxp 081234567890 50`
  // Token nomor dibuang dari ctx.args supaya parse jumlah tetap benar.
  const args = Array.isArray(ctx.args) ? ctx.args : [];
  const idxNomor = args.findIndex((a) => /^(\+?62|0)\d{7,14}$/.test(String(a).replace(/[-\s.]/g, '')));
  if (idxNomor >= 0 && idxNomor < args.length - 1) {
    let nomor = String(args[idxNomor]).replace(/\D/g, '');
    if (nomor.startsWith('0')) nomor = '62' + nomor.slice(1);
    ctx.args = args.filter((_, i) => i !== idxNomor);
    return [`${nomor}@s.whatsapp.net`];
  }
  return [];
}

// ─── Helper: parse durasi string ke milliseconds ──────────────────────────────
// Format: 1d, 7d, 1mo, 3mo, 1y, 2y
function parseDurasi(str) {
  if (!str) return null;
  const match = str.toLowerCase().match(/^(\d+)(d|mo|y)$/);
  if (!match) return null;
  const n = parseInt(match[1], 10);
  switch (match[2]) {
    case 'd':  return n * 86400000;
    case 'mo': return n * 30 * 86400000;
    case 'y':  return n * 365 * 86400000;
    default:   return null;
  }
}

// ─── Helper: format sisa waktu ────────────────────────────────────────────────
function formatSisa(ms, T) {
  if (ms <= 0) return T('owner.habis');
  const d = Math.floor(ms / 86400000);
  const h = Math.floor((ms % 86400000) / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  if (d > 0) return T('owner.sisa_hari_jam', { hari: d, jam: h });
  if (h > 0) return T('owner.sisa_jam_menit', { jam: h, menit: m });
  return T('owner.sisa_menit', { menit: m });
}

async function isOwner(ctx) {
  const daftar = daftarOwner(ctx.botData);
  if (!daftar.length) return false;
  const senderRaw = ctx.sender.split('@')[0].split(':')[0];

  // Grup biasa: sender = 628xxx@s.whatsapp.net → cocok dengan owner mana pun
  if (daftar.includes(senderRaw)) return true;

  // Grup LID: sender = 238xxx@lid → resolve via participants
  if (ctx.isGroup && ctx.client) {
    try {
      const meta = await ctx.client.group.queryGroupMetadata(ctx.jid).catch(() => null);
      if (meta) {
        const p = meta.participants.find(
          pt => pt.jid === ctx.sender || pt.lid === ctx.sender
        );
        if (p?.phoneNumber) {
          const pNum = String(p.phoneNumber).replace(/\D/g, '');
          if (daftar.includes(pNum)) return true;
        }
      }
    } catch { /* skip */ }
  }
  return false;
}

function getBotId(ctx) {
  return ctx.botData.id;
}

/**
 * Jalankan operasi DB yang menyimpan KEADAAN yang harus bertahan lintas
 * restart. Mengembalikan { ok, err } — TIDAK pernah melempar, dan TIDAK pernah
 * diam.
 *
 * Kenapa ini ada: dulu tempat-tempat ini pakai `catch {}` kosong. Akibatnya
 * nyata, bukan teoretis:
 *
 *   - `.ban` hanya menulis blacklist ke MEMORI saat query-nya gagal, lalu tetap
 *     membalas "🚫 telah di-ban". Bot restart (dan bot ini sudah restart 324
 *     kali) → orang yang di-ban bisa chat lagi, dan owner tidak pernah tahu.
 *   - `.setwarnlimit` menulis limit ke DB dalam `catch {}`; komentarnya sendiri
 *     mengakui "kalau tidak, tiap restart balik ke default 3" — lalu error-nya
 *     tetap dibuang, jadi memang balik ke default 3 tanpa ada yang sadar.
 *
 * Aturannya: error yang MENGHILANGKAN efek sebuah command tidak boleh hilang.
 * Minimal harus muncul di log dengan nama command-nya.
 *
 * @param {string} aksi   nama pendek untuk log, mis. 'ban'
 * @param {Function} fn   fungsi yang menjalankan query
 */
async function simpanTetap(aksi, fn) {
  try {
    await fn();
    return { ok: true, err: null };
  } catch (e) {
    // `console.error` sengaja, bukan `logBot`: logBot butuh `client` dan
    // menulis ke DB — kalau DB-nya sendiri yang sedang bermasalah (penyebab
    // paling umum error di sini), logBot ikut gagal dan pesannya hilang lagi.
    console.error(`[Owner] gagal simpan "${aksi}": ${e.message}`);
    return { ok: false, err: e };
  }
}

/**
 * Balasan untuk operasi yang GAGAL disimpan.
 *
 * Sengaja TIDAK menyamarkan kegagalan jadi sukses. Owner memegang command ini;
 * dia satu-satunya orang yang bisa memperbaiki keadaannya, dan dia tidak bisa
 * memperbaiki apa yang tidak dia ketahui.
 */
function pesanGagalSimpan(apa, T) {
  return T('owner.gagal_simpan', { apa });
}

function getBlockedSet(botId) {
  if (!blockedUsers.has(botId)) blockedUsers.set(botId, new Set());
  return blockedUsers.get(botId);
}

// Load blacklist dari DB saat pertama kali dibutuhkan per botId
async function ensureBlockedLoaded(botId) {
  if (blockedLoaded.has(botId)) return;
  blockedLoaded.add(botId);
  try {
    const rows = await db.blacklist.daftarJid(botId);
    const set = getBlockedSet(botId);
    for (const row of rows) set.add(row.jid);
  } catch { /* non-critical */ }
}

// Load warn dari DB saat pertama kali dibutuhkan per botId.
// Tanpa ini, warnData selalu mulai dari 0 tiap restart -> member yang sudah
// dikumpulin warn-nya lolos begitu bot restart.
// muat semua grup sekaligus (bukan per-grup); pecah per-grup kalau
// warn_records sudah puluhan ribu baris.
async function ensureWarnLoaded(botId) {
  if (warnLoaded.has(botId)) return;
  warnLoaded.add(botId);
  try {
    const rows = await db.warn.muat(botId);
    for (const r of rows) {
      warnData.set(getWarnKey(botId, r.group_jid, r.member_jid), {
        count: Number(r.warn_count) || 0,
        limit: Number(r.warn_limit) || 3,
      });
    }
  } catch { /* non-critical */ }
}

function getWarnKey(botId, groupJid, memberJid) {
  return `${botId}:${groupJid}:${memberJid}`;
}

function getWarn(botId, groupJid, memberJid) {
  const key = getWarnKey(botId, groupJid, memberJid);
  if (!warnData.has(key)) warnData.set(key, { count: 0, limit: 3 });
  return warnData.get(key);
}

/**
 * Cari baris RPG tanpa peduli bentuk JID-nya. Tag di grup bisa datang sebagai
 * `...@lid` walau pendaftarannya tersimpan sebagai nomor (atau sebaliknya),
 * jadi cek bentuk aslinya dulu lalu bentuk pasangannya. Kalau ketemu, kembalikan
 * barisnya — kolom `jid`-nya yang dipakai buat UPDATE.
 */
async function cariRpg(botId, client, jid) {
  const langsung = await db.rpg.find(botId, jid);
  // Baris yang ketemu tapi BELUM TERDAFTAR jangan langsung dipakai: di grup
  // ber-LID sering ada dua baris untuk orang yang sama — baris LID sampah
  // (registered=0) dan baris nomor asli (registered=1). Mengembalikan yang
  // sampah membuat perintah owner bilang "belum terdaftar" padahal membernya
  // ada. Karena itu baris terdaftar diutamakan.
  if (langsung && Number(langsung.registered) === 1) return langsung;

  const calon = new Set();
  const tambahCalon = (j) => { if (j && String(j) !== String(jid)) calon.add(String(j)); };
  tambahCalon(lidToPn(jid));
  tambahCalon(pnToLid(jid));
  try { tambahCalon(await lidToPnAsync(client, jid)); } catch { /* cukup cache */ }
  try { tambahCalon(await pnToLidAsync(client, jid)); } catch { /* cukup cache */ }

  // Pemetaan LID<->nomor yang tersimpan di wa_identitas. Ini jalur paling andal
  // saat WhatsApp mengirim tag sebagai LID (`@171189427265596`) sementara baris
  // rpg_members disimpan dengan nomor telepon. Aceh/`ambilIdentitas` mencocokkan
  // kolom jid MAUPUN lid sekaligus.
  try {
    const info = await identitasDb(botId, jid);
    tambahCalon(info?.jid);
    tambahCalon(info?.lid);
    if (info?.jid && info.jid !== jid) {
      // Kalau baris identitas menyimpan nomor, coba juga bentuk LID-nya.
      tambahCalon(pnToLid(info.jid));
    }
  } catch { /* tabel identitas opsional */ }

  let cadangan = langsung || null;
  for (const j of calon) {
    const row = await db.rpg.find(botId, j);
    if (!row) continue;
    if (Number(row.registered) === 1) return row;   // menang: baris terdaftar
    cadangan = cadangan || row;
  }
  return cadangan;
}

module.exports = async function ownerHandler(ctx) {
  if (!ctx.isCmd) return false;

  const { command, args, reply, react, sock, client, jid, sender, botData, isGroup } = ctx;
  const conn = ctx.conn || client || sock;
  const m    = ctx.m || { chat: jid, ...ctx.msg };
  const botId = getBotId(ctx);
  const p     = botData.prefix;
  // ctx.t terikat ke bahasa user; fallback aman untuk jalur lama tanpa i18n.
  const T     = typeof ctx.t === 'function' ? ctx.t : (k) => k;

  // ── Load blacklist dari DB kalau belum (lazy, sekali per botId per session) ─
  await ensureBlockedLoaded(botId);
  await ensureWarnLoaded(botId);

  // ── Blacklist / block gate on every message ─────────────────────────────
  const blocked = getBlockedSet(botId);
  if (blocked.has(sender) && command !== 'unban') {
    return true; // silently ignore
  }

  switch (command) {

    // ─── BAN / UNBAN (blacklist from using bot) ─────────────────────────
    case 'ban': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }
      const mentioned = ctx.mentioned || [];
      if (!mentioned[0]) { await reply(T('owner.pakai_ban', { p })); return true; }
      const target = mentioned[0];
      // Ambil alasan dari teks setelah mention (strip bagian @mention dari body)
      const reasonRaw = ctx.body.replace(/^\.ban\s*/i, '').replace(/@\S+/g, '').trim();
      const reason = reasonRaw || 'Banned by owner';
      const alreadyBanned = getBlockedSet(botId).has(target);
      if (alreadyBanned) {
        await client.message.send(jid, {
          type: 'text',
          text: T('owner.ban_sudah', { target: target.split('@')[0] }),
          mentions: [target],
        });
        return true;
      }
      // Simpan ke DB DULU. Ini yang paling penting dari semuanya: ban hanya di
      // memori = hilang saat restart, dan bot ini sudah restart 324 kali.
      //
      // `INSERT IGNORE` sengaja dipertahankan (target yang sudah ada = bukan
      // error), tapi ERROR LAINNYA tidak boleh lagi hilang.
      const simpan = await simpanTetap('ban', () => db.blacklist.tambah(botId, target, reason));
      getBlockedSet(botId).add(target);
      await client.message.send(jid, {
        type: 'text',
        text: simpan.ok
          ? T('owner.ban_berhasil', { target: target.split('@')[0], alasan: reason })
          // Tetap di-ban di memori supaya sesi ini aman, TAPI owner diberi tahu
          // bahwa ban-nya belum permanen. Diam di sini = owner mengira sudah
          // beres padahal orangnya bisa masuk lagi begitu bot restart.
          : pesanGagalSimpan(T('owner.aksi_ban', { target: target.split('@')[0] }), T),
        mentions: [target],
      });
      return true;
    }

    case 'unban': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }
      const mentioned = ctx.mentioned || [];
      if (!mentioned[0]) { await reply(T('owner.pakai_unban', { p })); return true; }
      const target = mentioned[0];
      // Kebalikan dari `.ban`: kalau DELETE-nya gagal, JANGAN hapus dari memori.
      // Kalau dihapus juga, orangnya bebas sekarang TAPI ter-ban lagi setelah
      // restart — dan owner sudah dikasih tahu "berhasil", jadi dia bingung
      // kenapa orangnya balik ter-ban sendiri.
      const simpan = await simpanTetap('unban', () => db.blacklist.hapus(botId, target));
      if (simpan.ok) getBlockedSet(botId).delete(target);
      await client.message.send(jid, {
        type: 'text',
        text: simpan.ok
          ? T('owner.unban_berhasil', { target: target.split('@')[0] })
          : pesanGagalSimpan(T('owner.aksi_unban', { target: target.split('@')[0] }), T),
        mentions: [target],
      });
      return true;
    }

    case 'listban':
    case 'listblacklist': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }
      try {
        const rows = await db.blacklist.daftar(botId);
        if (rows.length === 0) { await reply(T('owner.ban_kosong')); return true; }
        const mentions = rows.map(r => r.jid);
        const list = rows.map((r, i) => `${i + 1}. @${r.jid.split('@')[0]} — ${r.reason}`).join('\n');
        await client.message.send(jid, {
          type: 'text',
          text: T('owner.daftar_ban', { list }),
          mentions: mentions,
        });
      } catch {
        await reply(T('owner.gagal_ambil_ban'));
      }
      return true;
    }

    // ─── BLOCK / UNBLOCK (WhatsApp native block) ────────────────────────
    case 'block': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }
      const mentioned = ctx.mentioned || [];
      if (!mentioned[0]) { await reply(T('owner.pakai_block', { p })); return true; }
      try {
        await client.privacy.blockUser(mentioned[0]);
        await client.message.send(jid, {
          type: 'text',
          text: T('owner.block_berhasil', { target: mentioned[0].split('@')[0] }),
          mentions: [mentioned[0]],
        });
      } catch {
        await reply(T('owner.gagal_block'));
      }
      return true;
    }

    case 'unblock': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }
      const mentioned = ctx.mentioned || [];
      if (!mentioned[0]) { await reply(T('owner.pakai_unblock', { p })); return true; }
      try {
        await client.privacy.unblockUser(mentioned[0]);
        await client.message.send(jid, {
          type: 'text',
          text: T('owner.unblock_berhasil', { target: mentioned[0].split('@')[0] }),
          mentions: [mentioned[0]],
        });
      } catch {
        await reply(T('owner.gagal_unblock'));
      }
      return true;
    }

    case 'listblock': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }
      const list = [...getBlockedSet(botId)];
      if (list.length === 0) { await reply(T('owner.block_kosong')); return true; }
      await reply(T('owner.daftar_block', { list: list.map((j, i) => `${i + 1}. ${j.split('@')[0]}`).join('\n') }));
      return true;
    }

    // ─── BROADCAST ──────────────────────────────────────────────────────
    case 'broadcast':
    case 'bc': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }
      const activeGroups = ctx.activeGroups || new Map();
      const channelJid   = botData.channel_id?.trim() || null;
      const totalTargets = activeGroups.size + (channelJid ? 1 : 0);
      if (totalTargets === 0) { await reply(T('owner.broadcast_tanpa_target')); return true; }

      const text = args.join(' ');
      const footer = botData.footer_text ? `\n\n${botData.footer_text}` : '';

      // Detect media — bisa dari pesan langsung (kirim gambar + caption .broadcast)
      // atau dari quoted message (reply ke gambar + .broadcast)
      const rawMsg   = ctx.msg?.message || {};
      const msgType  = Object.keys(rawMsg)[0] || '';
      const quotedCtx = rawMsg?.extendedTextMessage?.contextInfo?.quotedMessage;
      const quotedType = quotedCtx ? Object.keys(quotedCtx)[0] : null;

      const mediaTypes = ['imageMessage', 'videoMessage', 'audioMessage', 'stickerMessage'];
      const isDirectMedia  = mediaTypes.includes(msgType);
      const isQuotedMedia  = quotedType && mediaTypes.includes(quotedType);

      const groupLabel   = activeGroups.size > 0 ? T('owner.label_grup', { jumlah: activeGroups.size }) : '';
      const channelLabel = channelJid ? T('owner.label_channel') : '';
      const targetLabel  = [groupLabel, channelLabel].filter(Boolean).join(' + ');
      await reply(T('owner.broadcast_mulai', { target: targetLabel }));
      let sent = 0;
      const sentList = []; // untuk laporan

      // Gabung target: semua grup aktif + channel jika ada
      const targets = [
        ...activeGroups.entries(),
        ...(channelJid ? [[channelJid, 'Channel']] : [])
      ];

      for (const [cJid, cName] of targets) {
        try {
          if (isDirectMedia) {
            const content = rawMsg[msgType];
            const fixed   = Object.assign({}, content);
            for (const f of ['mediaKey','fileSha256','fileEncSha256']) {
              if (typeof fixed[f] === 'string') fixed[f] = Buffer.from(fixed[f], 'base64');
            }
            const buffer   = await client.message.downloadBytes({ [msgType]: fixed });
            const mime     = content.mimetype || 'application/octet-stream';
            const uploadType = msgType === 'imageMessage' ? 'image'
              : msgType === 'videoMessage' ? 'video'
              : msgType === 'stickerMessage' ? 'sticker'
              : (content.ptt ? 'ptt' : 'audio');
            const caption = T('owner.broadcast_caption', { isi: text || content.caption || '', footer }).trim();
            await client.message.send(cJid, { type: uploadType, media: buffer, mimetype: mime, caption, ...(content.seconds ? { seconds: content.seconds } : {}) });
          } else if (isQuotedMedia) {
            const content = quotedCtx[quotedType];
            const fixed   = Object.assign({}, content);
            for (const f of ['mediaKey','fileSha256','fileEncSha256']) {
              if (typeof fixed[f] === 'string') fixed[f] = Buffer.from(fixed[f], 'base64');
            }
            const buffer   = await client.message.downloadBytes({ [quotedType]: fixed });
            const mime     = content.mimetype || 'application/octet-stream';
            const uploadType = quotedType === 'imageMessage' ? 'image'
              : quotedType === 'videoMessage' ? 'video'
              : quotedType === 'stickerMessage' ? 'sticker'
              : (content.ptt ? 'ptt' : 'audio');
            const caption = T('owner.broadcast_caption', { isi: text || content.caption || '', footer }).trim();
            await client.message.send(cJid, { type: uploadType, media: buffer, mimetype: mime, caption, ...(content.seconds ? { seconds: content.seconds } : {}) });
          } else {
            if (!text) { await reply(T('owner.pakai_bc', { p })); return true; }
            await client.message.send(cJid, {
              type: 'text',
              text: T('owner.broadcast_caption', { isi: text, footer }).trim(),
            });
          }
          sent++;
          sentList.push(`• ${cName} : ${cJid}`);
          await new Promise(r => setTimeout(r, 1500));
        } catch { /* skip failed */ }
      }
      const report = sentList.length > 0 ? `\n${sentList.join('\n')}` : '';
      await reply(T('owner.broadcast_selesai', { terkirim: sent, total: totalTargets, report }));
      return true;
    }

    case 'bcgc': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }
      const text = args.join(' ');
      if (!text) { await reply(T('owner.pakai_bcgc', { p })); return true; }
      const activeGroups = ctx.activeGroups || new Map();
      if (activeGroups.size === 0) { await reply(T('owner.tanpa_grup_aktif')); return true; }
      const footer = botData.footer_text ? `\n\n${botData.footer_text}` : '';
      let sent = 0;
      for (const [gJid] of activeGroups) {
        try {
          await client.message.send(gJid, { type: 'text', text: T('owner.broadcast_grup_caption', { isi: text, footer }).trim() });
          sent++;
          await new Promise(r => setTimeout(r, 1200));
        } catch { /* skip */ }
      }
      await reply(T('owner.bcgc_selesai', { terkirim: sent, total: activeGroups.size }));
      return true;
    }

    // ─── BCGCHT — Broadcast semua grup + hidetag semua member ────────────────
    case 'bcgcht': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }
      const text = args.join(' ');
      if (!text) { await reply(T('owner.pakai_bcgcht', { p })); return true; }
      const activeGroups = ctx.activeGroups || new Map();
      if (activeGroups.size === 0) { await reply(T('owner.tanpa_grup_aktif')); return true; }
      const footer = botData.footer_text ? `\n\n${botData.footer_text}` : '';
      let sent = 0;
      for (const [gJid] of activeGroups) {
        try {
          // Ambil metadata grup untuk dapat daftar member
          const meta = await client.group.queryGroupMetadata(gJid).catch(() => null);
          const mentionJids = [];
          if (meta?.participants) {
            meta.participants.forEach(p => {
              if (p.jid) mentionJids.push(p.jid);
              if (p.lid && p.lid !== p.jid) mentionJids.push(p.lid);
            });
          }
          await client.message.send(gJid, {
            text: T('owner.broadcast_grup_caption', { isi: text, footer }).trim(),
            mentions: mentionJids,
          });
          sent++;
          await new Promise(r => setTimeout(r, 1500));
        } catch { /* skip */ }
      }
      await reply(T('owner.bcgcht_selesai', { terkirim: sent, total: activeGroups.size }));
      return true;
    }

    // ─── RESTORE ─────────────────────────────────────────────────────────
    // `.backup` TIDAK di sini: handler-nya ada di plugins/11-backup.js yang
    // mengirim dump JSON per-bot sebagai DOKUMEN. Dulu ada `case 'backup'` di
    // sini yang cuma menyalin file session — dan karena 05 dimuat lebih dulu
    // dari 11, dia selalu menang, jadi pemilik dapat teks "✅ Backup berhasil"
    // tanpa file. Satu command, satu handler.

    case 'restore': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }
      await reply(T('owner.restore_info'));
      return true;
    }

    // ─── CLEARSESSION / CLEARTMP ─────────────────────────────────────────
    case 'clearsession': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }
      await reply(T('owner.clearsession_info'));
      return true;
    }

    case 'cleartmp': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }
      const tmpDir = path.join(process.cwd(), 'tmp');
      if (fs.existsSync(tmpDir)) {
        const files = fs.readdirSync(tmpDir);
        files.forEach(f => {
          try { fs.unlinkSync(path.join(tmpDir, f)); } catch {}
        });
        await reply(T('owner.cleartmp_berhasil', { jumlah: files.length }));
      } else {
        await reply(T('owner.tmp_kosong'));
      }
      return true;
    }

    // ─── WARN SYSTEM ─────────────────────────────────────────────────────
    case 'warn': {
      if (!isGroup) { await reply(mess.OnlyGroup); return true; }
      const mentioned = ctx.msg.message?.extendedTextMessage?.contextInfo?.mentionedJid || [];
      if (!mentioned[0]) { await reply(T('owner.pakai_warn', { p })); return true; }
      const target  = mentioned[0];
      const reason  = args.filter(a => !a.startsWith('@')).join(' ') || T('owner.alasan_default');
      const warnObj = getWarn(botId, jid, target);
      warnObj.count++;

      // Persist ke DB DULU, baru naikkan hitungan di memori.
      // Urutan ini penting: kalau simpan gagal, hitungan di memori tidak
      // terlanjur naik. Dulu urutannya terbalik DAN error-nya dibuang, jadi
      // warning bisa "kelihatan" naik di grup padahal hilang saat restart —
      // member yang seharusnya sudah di-kick justru aman.
      const simpan = await simpanTetap('warn', () =>
        db.warn.naikkan(botId, jid, target, warnObj.count + 1, warnObj.limit));
      warnObj.count++;
      if (!simpan.ok) await reply(pesanGagalSimpan(T('owner.aksi_warn', { target: target.split('@')[0] }), T));

      const msg = T('owner.warn_info', { target: target.split('@')[0], alasan: reason, jumlah: warnObj.count, batas: warnObj.limit });

      if (warnObj.count >= warnObj.limit) {
        await client.message.send(jid, { text: msg + T('owner.warn_batas'), mentions: [target] });
        // Notif DM ke target
        try { await client.message.send(target, T('owner.warn_kick_dm', { alasan: reason })); } catch {}
        try { await client.group.removeParticipants(jid, [target]); } catch {}
        warnObj.count = 0;
      } else {
        await client.message.send(jid, { text: msg, mentions: [target] });
        // Notif DM ke target
        try { await client.message.send(target, T('owner.warn_dm', { alasan: reason, jumlah: warnObj.count, batas: warnObj.limit })); } catch {}
      }
      return true;
    }

    case 'unwarn': {
      if (!isGroup) { await reply(mess.OnlyGroup); return true; }
      const mentioned = ctx.msg.message?.extendedTextMessage?.contextInfo?.mentionedJid || [];
      if (!mentioned[0]) { await reply(T('owner.pakai_unwarn', { p })); return true; }
      const target  = mentioned[0];
      const warnObj = getWarn(botId, jid, target);
      const baru  = Math.max(0, warnObj.count - 1);
      const simpan = await simpanTetap('unwarn', () => db.warn.set(botId, jid, target, baru));
      if (simpan.ok) warnObj.count = baru;
      await client.message.send(jid, {
        text: simpan.ok
          ? T('owner.unwarn_berhasil', { target: target.split('@')[0], jumlah: warnObj.count, batas: warnObj.limit })
          : pesanGagalSimpan(T('owner.aksi_unwarn', { target: target.split('@')[0] }), T),
        mentions: [target],
      });
      return true;
    }

    case 'delwarn': {
      if (!isGroup) { await reply(mess.OnlyGroup); return true; }
      const mentioned = ctx.msg.message?.extendedTextMessage?.contextInfo?.mentionedJid || [];
      if (!mentioned[0]) { await reply(T('owner.pakai_delwarn', { p })); return true; }
      const target = mentioned[0];
      const key    = getWarnKey(botId, jid, target);
      const simpan = await simpanTetap('delwarn', () => db.warn.hapus(botId, jid, target));
      // Memori baru dihapus kalau DB benar-benar sudah terhapus. Kalau dibalik,
      // warn yang gagal dihapus dari DB akan MUNCUL LAGI setelah restart.
      if (simpan.ok) warnData.delete(key);
      await client.message.send(jid, {
        text: simpan.ok
          ? T('owner.delwarn_berhasil', { target: target.split('@')[0] })
          : pesanGagalSimpan(T('owner.aksi_delwarn', { target: target.split('@')[0] }), T),
        mentions: [target],
      });
      return true;
    }

    case 'resetwarn': {
      if (!isGroup) { await reply(mess.OnlyGroup); return true; }
      // Reset semua warn di grup ini
      const keysToDelete = [...warnData.keys()].filter(k => k.startsWith(`${botId}:${jid}:`));
      const simpan = await simpanTetap('resetwarn', () => db.warn.hapusGrup(botId, jid));
      if (simpan.ok) keysToDelete.forEach(k => warnData.delete(k));
      await reply(simpan.ok
        ? T('owner.resetwarn_berhasil')
        : pesanGagalSimpan(T('owner.aksi_resetwarn'), T));
      return true;
    }

    case 'setwarnlimit': {
      if (!isGroup) { await reply(mess.OnlyGroup); return true; }
      const limit = parseInt(args[0], 10);
      if (!limit || limit < 1 || limit > 10) {
        await reply(T('owner.pakai_setwarnlimit', { p }));
        return true;
      }
      // Persist limit ke DB, kalau tidak tiap restart balik ke default 3.
      // Komentar ini dulu menuliskan akibatnya dengan tepat, tapi tetap memakai
      // `catch {}` — jadi akibat yang dituliskan itu memang terjadi, tanpa ada
      // yang tahu. Sekarang kegagalannya dilaporkan.
      const prefix    = `${botId}:${jid}:`;
      const entriGrup = [...warnData.entries()].filter(([k]) => k.startsWith(prefix));
      const simpan    = await simpanTetap('setwarnlimit', () => db.warn.setLimit(botId, jid, limit));
      if (!simpan.ok) {
        // Memori sengaja TIDAK diubah: yang tampil harus sama dengan yang
        // tersimpan, jadi owner melihat "gagal" dan mengulang — bukan melihat
        // angka baru yang akan hilang sendiri saat bot restart.
        await reply(pesanGagalSimpan(T('owner.aksi_batas_warn', { jumlah: limit }), T));
        return true;
      }
      for (const [, val] of entriGrup) val.limit = limit;
      await reply(T('owner.batas_warn_diubah', { jumlah: limit }));
      return true;
    }

    // ── listwarn ──────────────────────────────────────────────────────────────
    case 'listwarn': {
      if (!isGroup) { await reply(mess.OnlyGroup); return true; }

      // Kumpulkan dari in-memory dulu
      const prefix  = `${botId}:${jid}:`;
      const entries = [...warnData.entries()]
        .filter(([k, v]) => k.startsWith(prefix) && v.count > 0)
        .map(([k, v]) => ({ jid: k.replace(prefix, ''), count: v.count, limit: v.limit }));

      // Fallback ke DB kalau memory kosong
      let rows = entries;
      if (!rows.length) {
        try {
          const dbRows = await db.warn.daftarGrup(botId, jid);
          rows = dbRows.map(r => ({ jid: r.member_jid, count: r.warn_count, limit: r.warn_limit }));
        } catch {}
      }

      if (!rows.length) {
        await reply(T('owner.listwarn_kosong'));
        return true;
      }

      const mentionedJids = rows.map(r => r.jid);
      let txt = T('owner.listwarn_header', { jumlah: rows.length });
      rows.forEach((r, i) => {
        txt += `${i + 1}. @${r.jid.split('@')[0]} — ${r.count}/${r.limit} warn\n`;
      });

      await client.message.send(jid, { text: txt, mentions: mentionedJids });
      return true;
    }

    // ── addprem ──────────────────────────────────────────────────────────
    case 'addprem': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }
      const mentioned = ctx.mentioned?.length ? ctx.mentioned : getMentionedFromCtx(ctx);
      const target = mentioned[0] || (args[0] ? args[0].replace(/\D/g, '') + '@s.whatsapp.net' : null);
      if (!target) { await reply(T('owner.pakai_addprem', { p })); return true; }

      // Cek apakah target sudah daftar
      const regCheck = [await cariRpg(botId, ctx.client, target)];
      if (!regCheck[0] || regCheck[0].registered !== 1) {
        await ctx.client.message.send(ctx.jid,
          T('owner.belum_daftar_uptname', { target: target.split('@')[0], p }),
          { mentions: [target] }
        );
        return true;
      }

      // Hari opsional (default: permanent)
      const days = parseInt(args[args.length - 1], 10);
      const expired = (!isNaN(days) && days > 0)
        ? new Date(Date.now() + days * 86400000)
        : null;

      try {
        await db.rpg.ubah(botId, regCheck[0].jid, { premium: 1, premium_expired: expired });
        const expStr = expired ? expired.toLocaleDateString('id-ID') : T('owner.permanen');
        const nama   = regCheck[0].name || target.split('@')[0];
        await ctx.client.message.send(ctx.jid,
          T('owner.addprem_berhasil', { target: target.split('@')[0], nama, expired: expStr }),
          { mentions: [target] }
        );
      } catch (e) { await reply(T('owner.gagal', { err: rapikanError(e) })); }
      return true;
    }

    // ── delprem ──────────────────────────────────────────────────────────
    case 'delprem': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }
      const mentioned = ctx.mentioned?.length ? ctx.mentioned : getMentionedFromCtx(ctx);
      const target = mentioned[0] || (args[0] ? args[0].replace(/\D/g, '') + '@s.whatsapp.net' : null);
      if (!target) { await reply(T('owner.pakai_delprem', { p })); return true; }

      try {
        const checkRows = [await cariRpg(botId, ctx.client, target)];
        if (!checkRows[0] || checkRows[0].registered !== 1) {
          await ctx.client.message.send(ctx.jid,
            T('owner.belum_daftar', { target: target.split('@')[0] }),
            { mentions: [target] }
          );
          return true;
        }
        const nama = checkRows[0].name || target.split('@')[0];
        await db.rpg.ubah(botId, checkRows[0].jid, { premium: 0, premium_expired: null });
        await ctx.client.message.send(ctx.jid,
          T('owner.delprem_berhasil', { target: target.split('@')[0], nama }),
          { mentions: [target] }
        );
      } catch (e) { await reply(T('owner.gagal', { err: rapikanError(e) })); }
      return true;
    }

    // ── listprem ─────────────────────────────────────────────────────────
    case 'listprem': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }
      try {
        const rows = await db.rpg.daftarPremiumExpired(botId);
        if (rows.length === 0) { await reply(T('owner.tidak_ada_premium')); return true; }
        const fmtDate = (d) => d ? new Date(d).toLocaleDateString('id-ID') : T('owner.permanen');
        const list = rows.map((r, i) =>
          `${i + 1}. @${r.jid.split('@')[0]} — ${fmtDate(r.premium_expired)}`
        ).join('\n');
        const mentions = rows.map(r => r.jid);
        await client.message.send(jid,
          T('owner.daftar_premium', { list, total: rows.length }),
          { mentions: mentions }
        );
      } catch (e) { await reply(T('owner.gagal', { err: rapikanError(e) })); }
      return true;
    }

    // ── addsewa ──────────────────────────────────────────────────────────
    // addsewa <durasi>          → aktifkan sewa di grup saat ini
    // addsewa <link_wa> <durasi> → bot join via link lalu aktifkan sewa
    case 'addsewa': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }

      // Parse args: cek apakah arg[0] adalah link WA atau group JID
      let linkArg  = null;
      let jidArg   = null;
      let durStr   = null;
      const waLinkRegex = /https?:\/\/chat\.whatsapp\.com\/([A-Za-z0-9]+)/;
      const groupJidRegex = /^\d+@g\.us$/;

      for (const arg of args) {
        const m = arg.match(waLinkRegex);
        if (m) linkArg = m[1]; // invite code
        else if (groupJidRegex.test(arg)) jidArg = arg; // group JID langsung
        else if (/^\d{15,}$/.test(arg)) jidArg = arg + "@g.us"; // bare JID tanpa @g.us

        else if (!durStr) durStr = arg;
      }

      // Mode 3: input group JID langsung → simpan pending sewa
      if (jidArg) {
        if (!durStr) {
          await reply(T('owner.addsewa_usage_jid', { p }));
          return true;
        }
        const ms = parseDurasi(durStr);
        if (!ms) { await reply(T('owner.durasi_invalid')); return true; }

        try {
          await db.sewa.simpanPending(botId, jidArg, jidArg.split('@')[0], ms);
          await reply(T('owner.addsewa_pending', { jid: jidArg, durasi: durStr }));
        } catch (e) {
          await reply(T('owner.gagal_simpan_sewa', { err: rapikanError(e) }));
        }
        return true;
      }

      // Mode 1: ada link → bot join dulu
      if (linkArg) {
        if (!durStr) {
          await reply(T('owner.addsewa_usage_link', { p }));
          return true;
        }
        const ms = parseDurasi(durStr);
        if (!ms) { await reply(T('owner.durasi_invalid')); return true; }

        try {
          await reply(T('owner.join_mencoba'));

          // Join via invite code
          const joinResult = await client.group.joinGroupViaInvite(linkArg);

          // joinGroupViaInvite biasanya return object dengan gid/jid
          const groupJid = joinResult?.gid || joinResult?.jid || joinResult;
          if (!groupJid || typeof groupJid !== 'string') {
            await reply(T('owner.join_tanpa_jid'));
            return true;
          }

          // Mark sebagai pending sewa SEGERA setelah dapat JID
          // Ini cegah engine leave grup sebelum DB sempat diupdate
          markPendingSewa(botId, groupJid);

          // Tunggu sebentar agar metadata tersedia
          await new Promise(r => setTimeout(r, 3000));

          // Ambil nama grup
          let groupName = groupJid.split('@')[0];
          try {
            const meta = await client.group.queryGroupMetadata(groupJid);
            if (meta?.subject) groupName = meta.subject;
          } catch {}

          await db.sewa.aktivasi(botId, groupJid, groupName, ms);

          const row = await db.sewa.get(botId, groupJid);
          const expDate = new Date(Number(row.expired_at));

          // Kirim pesan selamat datang ke grup
          await client.message.send(groupJid, T('owner.join_selamat_datang', {
            grup: groupName, durasi: durStr, expired: expDate.toLocaleString('id-ID'), p,
          }));

          await reply(T('owner.join_berhasil', {
            grup: groupName, durasi: durStr, expired: expDate.toLocaleString('id-ID'),
          }));
        } catch (e) {
          const msg = String(e?.message || e);
          if (msg.includes("expected <group> node")) {
            await reply(T('owner.join_perlu_acc', { p, durasi: durStr }));
            return true;
          }
          await reply(T('owner.join_gagal', { err: rapikanError(e) }));
        }
        return true;
      }

      // Mode 2: tidak ada link → aktifkan sewa di grup saat ini
      if (!isGroup) {
        await reply(T('owner.addsewa_usage', { p }));
        return true;
      }

      if (!durStr) {
        await reply(T('owner.pakai_addsewa', { p }));
        return true;
      }
      const ms = parseDurasi(durStr);
      if (!ms) { await reply(T('owner.durasi_invalid')); return true; }

      try {
        let groupName = jid.split('@')[0];
        try {
          const meta = await client.group.queryGroupMetadata(jid);
          if (meta?.subject) groupName = meta.subject;
        } catch {}

        await db.sewa.aktivasi(botId, jid, groupName, ms);

        const row = await db.sewa.get(botId, jid);
        const expDate = new Date(Number(row.expired_at));
        await reply(T('owner.sewa_aktif', {
          grup: groupName, durasi: durStr, expired: expDate.toLocaleString('id-ID'),
        }));
      } catch (e) { await reply(T('owner.gagal', { err: rapikanError(e) })); }
      return true;
    }

    // ── delsewa ──────────────────────────────────────────────────────────
    case 'delsewa': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }

      // Bisa dari dalam grup (tanpa arg) atau dari DM/grup lain (dengan arg JID/nomor index)
      let targetJid = isGroup ? jid : null;

      if (args[0]) {
        const arg = args[0];
        // Cek apakah arg adalah nomor index dari .listsewa
        const idx = parseInt(arg);
        if (!isNaN(idx) && idx > 0) {
          const indexList = sewaIndexMap.get(botId);
          if (!indexList || !indexList[idx - 1]) {
            await reply(T('owner.delsewa_nomor_invalid', { p }));
            return true;
          }
          targetJid = indexList[idx - 1];
        } else {
          // Interpret sebagai JID langsung
          targetJid = arg.includes('@') ? arg : `${arg}@g.us`;
        }
      }

      if (!targetJid) {
        await reply(T('owner.delsewa_usage', { p }));
        return true;
      }

      try {
        const res = await db.sewa.hapus(botId, targetJid);
        if (res.affectedRows === 0) {
          await reply(T('owner.sewa_tidak_terdaftar'));
        } else {
          await reply(T('owner.delsewa_berhasil', { jid: targetJid }));
          // Bot leave grup setelah sewa dihapus
          try {
            await client.message.send(targetJid, T('owner.sewa_berakhir'));
            await new Promise(r => setTimeout(r, 2000));
            await client.group.leaveGroup([targetJid]);
          } catch { /* non-critical */ }
        }
      } catch (e) { await reply(T('owner.gagal', { err: rapikanError(e) })); }
      return true;
    }

    // ── setsewa ──────────────────────────────────────────────────────────
    // Set ulang expired date (override, bukan extend)
    case 'setsewa': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }
      if (!isGroup) { await reply(mess.OnlyGroup); return true; }

      const durStr = args[0];
      if (!durStr) {
        await reply(T('owner.pakai_setsewa', { p }));
        return true;
      }
      const ms = parseDurasi(durStr);
      if (!ms) { await reply(T('owner.durasi_invalid_singkat')); return true; }

      try {
        let groupName = jid.split('@')[0];
        try {
          const meta = await client.group.queryGroupMetadata(jid);
          if (meta?.subject) groupName = meta.subject;
        } catch {}

        const expiredAt = Date.now() + ms;
        await db.sewa.setExpired(botId, jid, groupName, expiredAt);
        const expDate = new Date(expiredAt);
        await reply(T('owner.setsewa_berhasil', { expired: expDate.toLocaleString('id-ID') }));
      } catch (e) { await reply(T('owner.gagal', { err: rapikanError(e) })); }
      return true;
    }

    // ── ceksewa ──────────────────────────────────────────────────────────
    case 'ceksewa': {
      if (!isGroup) { await reply(mess.OnlyGroup); return true; }
      try {
        const row = await db.sewa.get(botId, jid);
        if (!row) {
          await reply(T('owner.ceksewa_belum'));
          return true;
        }
        const now       = Date.now();
        const expiredAt = Number(row.expired_at);
        const sisa      = expiredAt - now;
        const expDate   = new Date(expiredAt);
        const status    = sisa > 0 ? T('owner.status_aktif') : T('owner.status_expired');
        const sisaStr   = sisa > 0 ? formatSisa(sisa, T) : T('owner.sudah_habis');
        await reply(T('owner.info_sewa', {
          grup: row.group_name || jid.split('@')[0],
          status,
          expired: expDate.toLocaleString('id-ID'),
          sisa: sisaStr,
        }));
      } catch (e) { await reply(T('owner.gagal', { err: rapikanError(e) })); }
      return true;
    }

    // ── listsewa ─────────────────────────────────────────────────────────
    case 'listsewa': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }
      try {
        const rows = await db.sewa.daftar(botId);
        if (rows.length === 0) { await reply(T('owner.listsewa_kosong')); return true; }

        // Simpan index → JID untuk .delsewa <nomor>
        sewaIndexMap.set(botId, rows.map(r => r.group_jid));

        const now  = Date.now();
        const list = rows.map((r, i) => {
          // Row pending: expired_at NULL, belum dimulai
          if (r.expired_at === null) {
            return T('owner.listsewa_pending', { nomor: i + 1, grup: r.group_name || r.group_jid.split('@')[0] });
          }
          const exp    = Number(r.expired_at);
          const status = exp > now ? '✅' : '❌';
          const sisa   = exp > now ? formatSisa(exp - now, T) : T('owner.status_expired');
          return T('owner.listsewa_item', { nomor: i + 1, status, grup: r.group_name || r.group_jid.split('@')[0], sisa });
        }).join('\n');
        await reply(T('owner.listsewa_header', { total: rows.length, list, p }));
      } catch (e) { await reply(T('owner.gagal', { err: rapikanError(e) })); }
      return true;
    }

    // ── get — Fetch URL & kirim ke WA ────────────────────────────────────────
    case 'get': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }
      const fetchUrl = args[0];
      if (!fetchUrl) {
        await reply(T('owner.pakai_get', { p }));
        return true;
      }
      try {
        await react(mess.reactLoading);

        const res = await axios.get(fetchUrl, {
          responseType: 'arraybuffer',
          timeout:      30000,
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          },
          maxContentLength: 50 * 1024 * 1024,
        });

        const contentType = res.headers['content-type'] || '';
        const buf         = Buffer.from(res.data);

        await react(mess.reactSuccess);

        if (contentType.includes('image/webp')) {
          // Stiker WA (webp statis/animasi) — dikirim sebagai imageMessage = cuma kebaca di desktop.
          // Kirim type 'sticker' biar tampil di mobile juga, packname/author dari .env.
          await client.message.send(jid, {
            type:     'sticker',
            media:    await addStickerExif(buf, mess.packname, mess.author),
            mimetype: 'image/webp',
          });
        } else if (contentType.includes('image/')) {
          // Gambar
          await client.message.send(jid, {
            type:     'image',
            media:    buf,
            mimetype: contentType.split(';')[0].trim(),
            caption:  `📎 ${fetchUrl}`,
          });
        } else if (contentType.includes('video/')) {
          // Video
          await client.message.send(jid, {
            type:     'video',
            media:    buf,
            mimetype: contentType.split(';')[0].trim(),
            caption:  `📎 ${fetchUrl}`,
          });
        } else if (contentType.includes('audio/')) {
          // Audio
          await client.message.send(jid, {
            type:     'audio',
            media:    buf,
            mimetype: contentType.split(';')[0].trim(),
          });
        } else if (contentType.includes('application/json') || contentType.includes('text/')) {
          // JSON / teks
          const text = buf.toString('utf-8');
          let display = text;
          // Format JSON kalau bisa
          try {
            const parsed = JSON.parse(text);
            display = JSON.stringify(parsed, null, 2);
          } catch {}
          // Potong kalau terlalu panjang
          if (display.length > 3000) display = display.slice(0, 3000) + T('owner.terpotong');
          await reply(`📎 *${fetchUrl}*\n\n\`\`\`\n${display}\n\`\`\``);
        } else {
          // File lain — kirim sebagai dokumen
          const ext      = fetchUrl.split('.').pop()?.split('?')[0] || 'bin';
          const filename = `file.${ext}`;
          await client.message.send(jid, {
            type:     'document',
            media:    buf,
            mimetype: contentType.split(';')[0].trim() || 'application/octet-stream',
            fileName: filename,
          });
        }
      } catch (e) {
        await react(mess.reactError);
        await reply(T('owner.gagal_fetch', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── test2 — teks "sekali lihat" (view once) lewat proto mentah ─────────
    // `viewOnceMessage` nggak bisa lewat sendMessage; key-nya udah masuk
    // RAW_PROTO_KEYS di engine/zapo/client.js → otomatis jalur relayMessage.
    case 'test2': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }
      try {
        await react(mess.reactLoading);
        await sock.message.send(jid, {
          viewOnceMessage: {
            message: {
              extendedTextMessage: {
                text: 'Welcome to Gboard clipboard, any text you copy will be saved here.',
                viewOnce: true,
              },
            },
          },
        }, { quoted: ctx.msg });
        await react(mess.reactSuccess);
      } catch (e) {
        await react(mess.reactError);
        await reply(T('owner.gagal_umum', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── test5 — kartu geser (carousel) ───────────────────────────────────────
    // Bentuk proto: `interactiveMessage.carouselMessage.cards[]` — tiap kartu =
    // InteractiveMessage penuh (header + body + footer + nativeFlowMessage),
    // jadi BUKAN bentuk flat `{image, title, body, buttons}` ala helper bot lain.
    // Media kartu TIDAK auto-upload (resolveMediaPayload cuma lihat media di root
    // pesan) → upload sendiri lewat `client.message.prepareMedia`, lalu taruh di
    // `header.imageMessage`/`header.videoMessage` + `hasMediaAttachment: true`.
    // Node `<biz><interactive>` wajib; `buttonNodes()` di adapter sekarang
    // ngenalin `carouselMessage` (tanpa itu WA drop bubble-nya diem-diem: reaksi
    // ✅ jalan, nol error, nol output).
    // Pakai: `.test5 [gambar] [video]` — default gambar = banner, default video =
    // klip 3 detik hasil ffmpeg dari gambar itu (biar sekali tes, dua kartu).
    case 'test5': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }
      try {
        await react(mess.reactLoading);

        const ambil = async (src) => /^https?:\/\//i.test(src)
          ? Buffer.from((await axios.get(src, { responseType: 'arraybuffer', timeout: 60000 })).data)
          : fs.readFileSync(path.resolve(src));

        const unggah = async (buf, type, mimetype) =>
          (await client.message.prepareMedia(buf, { type, mimetype }))[`${type}Message`];

        const gambarSrc = args[0] || botData.banner_url || process.env.BANNER_DEFAULT;
        const gambarBuf = await ambil(gambarSrc);

        // Video default: dipin dari gambar + ffmpeg. Kalau ffmpeg nggak ada,
        // kartu video di-skip — kartu gambar tetap terkirim.
        let videoBuf = null;
        try {
          if (args[1]) {
            videoBuf = await ambil(args[1]);
          } else {
            const masuk = path.join(os.tmpdir(), `test5_in_${Date.now()}.jpg`);
            const keluar = path.join(os.tmpdir(), `test5_out_${Date.now()}.mp4`);
            fs.writeFileSync(masuk, gambarBuf);
            execFileSync('ffmpeg', ['-y', '-loop', '1', '-i', masuk, '-t', '3',
              '-pix_fmt', 'yuv420p', '-vf', 'scale=720:-2', keluar], { stdio: 'ignore' });
            videoBuf = fs.readFileSync(keluar);
            fs.rmSync(masuk, { force: true });
            fs.rmSync(keluar, { force: true });
          }
        } catch (e) {
          console.error('[test5] klip video gagal:', e.message);
        }

        // Tombol = PERSIS contoh Pak (quick_reply + cta_url).
        const tombol = [
          { name: 'quick_reply', buttonParamsJson: JSON.stringify({ display_text: 'Display Button', id: 'ID' }) },
          { name: 'cta_url', buttonParamsJson: JSON.stringify({ display_text: 'Display Button', url: 'https://www.example.com' }) },
        ];

        const kartu = (media, judul, isi, kaki) => ({
          header: { title: judul, hasMediaAttachment: true, ...media },
          body: { text: isi },
          footer: { text: kaki },
          nativeFlowMessage: { buttons: tombol, messageParamsJson: '{}' },
        });

        const cards = [kartu({ imageMessage: await unggah(gambarBuf, 'image', 'image/jpeg') },
          'Title Cards', 'Body Cards', 'Footer Cards')];

        if (videoBuf) {
          cards.push(kartu({ videoMessage: await unggah(videoBuf, 'video', 'video/mp4') },
            'Title Cards', 'Body Cards', 'Footer Cards'));
        }

        await sock.message.send(jid, {
          interactiveMessage: {
            header: { title: 'Title Message', subtitle: 'Subtitle Message', hasMediaAttachment: false },
            body: { text: 'Body Message' },
            footer: { text: 'Footer Message' },
            carouselMessage: { cards, messageVersion: 1 },
          },
        });

        await react(mess.reactSuccess);
      } catch (e) {
        await react(mess.reactError);
        await reply(T('owner.gagal_umum', { err: rapikanError(e) }));
      }
      return true;
    }

    case 'test4': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }
      try {
        await react(mess.reactLoading);
        await conn.relayMessage(m.chat, {
          interactiveMessage: {
            body: {
              text: T('owner.test4_contoh')
            },
            nativeFlowMessage: {
              buttons: [{
                  name: "galaxy_message",
                  buttonParamsJson: "{\"flow_message_version\":\"3\",\"flow_token\":\"179103497960019790|6285876902820|Prepaid|Freedom Internet Harian|ID\",\"flow_id\":\"1835937950898063\",\"flow_cta\":\"Pilih Paket\",\"flow_action\":\"data_exchange\",\"mode\":\"published\",\"flow_metadata\":{\"flow_json_version\":700,\"data_api_protocol\":\"PUBLIC_KEY\",\"flow_name\":\"Core_Journey_PROD_v2_1790520765758\",\"data_api_version\":300,\"www_proxy_secret\":\"Q5r2BAJ0x_xlM8UdXHLC887Wbvb6O2yQPtQu7em298UZQnE40AThidDfJbLPBX5EjnpdJDtzWKjNJSITlQ\",\"flow_token_signature\":\"eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpYXQiOjE3OTEwMzQ5ODAsImV4cCI6MTgyMjU3MDk4MCwiZmxvd190b2tlbiI6IjE3OTEwMzQ5Nzk2MDAxOTc5MHw2Mjg1ODc2OTAyODIwfFByZXBhaWR8RnJlZWRvbSBJbnRlcm5ldCBIYXJpYW58SUQifQ.Tf6dJe0FKQVYO6g2mpfXRx62kqMnz3sBsJQFn3oW468\",\"categories\":[]}}"
                }],
              messageParamsJson: ""
            }
          }
        }, {});
        await react(mess.reactSuccess);
      } catch (e) {
        await react(mess.reactError);
        await reply(T('owner.gagal_umum', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── test3 — salinan `.test2` + tombol sebaris (quick_reply semua) ───────
    // Pak minta: `[📂] [Owner]` **kanan-kiri**, bukan atas-bawah. `single_select`
    // nggak bisa sebaris (tombolnya WA selalu penuh sendiri), jadi tombol 📂 di
    // sini `quick_reply` id `cmd:.menu` → diklik tetap buka daftar kategori
    // sebagai teks. Klik row `.menu <cat>` ditangani `handleRowId` di 07-button.
    case 'test3': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }
      try {
        await react(mess.reactLoading);

        const banner = fs.readFileSync(
          path.resolve(botData.banner_url || process.env.BANNER_DEFAULT),
        );
        const thumb = await genThumbnail(banner, 'image/jpeg', 300) || banner;

        const pnJid = String(sender).split(':')[0].split('@')[0];
        const nama  = ctx.pushName || pnJid;
        const role  = mess.roleLabel[ctx.role] || mess.roleLabel.user;
        const botNm = botData.bot_name || 'BotGenk';
        const now = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Jakarta' }));
        const pad = (n) => String(n).padStart(2, '0');
        const hari = ['Minggu','Senin','Selasa','Rabu','Kamis','Jumat','Sabtu'][now.getDay()];
        const tgl  = `${pad(now.getDate())}/${pad(now.getMonth() + 1)}/${now.getFullYear()}`;
        const jam  = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;

        const head = T('owner.menu_head', {
          hari, tanggal: tgl, jam, nama, bot: botNm, role, fitur: ALL_COMMANDS.length,
        });

        const tail = [
          T('owner.menu_tail_header'),
          ...CAT_KEYS.map(k => [k, CATS[k]]).map(([k, v]) =>
            T('owner.menu_tail_row', { kategori: catLabel(k), jumlah: v.length })),
          T('owner.menu_tail_footer', { p }),
        ].join('\n');

        const body = head +
          '\u200e'.repeat(Math.max(0, 1024 - head.length - tail.length - 1)) +
          '\n' + tail;

        await sock.message.send(jid, {
          // Sama seperti `.test4` — `buttonsMessage` + `nativeFlowInfo.single_select`,
          // tombol dirender sebaris. ✅ Terbukti di HP Pak pakai `.test4`
          // (`type: 1` + `nativeFlowInfo`): sebaris DAN tombolnya kepencet.
          // `.test3` beda teks/footer saja, disimpan buat pembanding.
          buttonsMessage: {
            buttons: [
              {
                buttonId: 'btn_cat',
                buttonText: { displayText: '📂' },
                type: 1,
                nativeFlowInfo: {
                  name: 'single_select',
                  paramsJson: JSON.stringify({
                    title: '📂',
                    sections: [{
                      title: T('owner.kategori'),
                      highlight_label: 'BotGenk Menu',
                      rows: CAT_KEYS.map(k => [k, CATS[k]]).map(([k, v]) => ({
                        header: '',
                        title: catLabel(k),
                        description: T('owner.menu_row_desc', { jumlah: v.length }),
                        id: `.menu ${k}`,
                      })),
                    }],
                  }),
                },
              },
              {
                buttonId: 'btn_owner',
                buttonText: { displayText: 'Owner' },
                type: 1,
              },
            ],
            locationMessage: {
              degreesLatitude: 0,
              degreesLongitude: 0,
              name: botNm,
              address: 'Website: botgenk.biz.id',
              jpegThumbnail: thumb,
            },
            contentText: body,
            footerText: botData.footer_text || 'Powered by BotGenk',
            headerType: 6,
          },
        });
        await react(mess.reactSuccess);
      } catch (e) {
        await react(mess.reactError);
        await reply(T('owner.gagal_umum', { err: rapikanError(e) }));
      }
      return true;
    }

    case 'setqris': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }

      const rawMsg     = ctx.msg.message || {};
      const msgType    = Object.keys(rawMsg)[0] || '';
      const quoted     = rawMsg?.extendedTextMessage?.contextInfo?.quotedMessage;
      const quotedType = quoted ? Object.keys(quoted)[0] : null;
      const imgTypes   = ['imageMessage'];

      const isDirectImg = imgTypes.includes(msgType);
      const isQuotedImg = quotedType && imgTypes.includes(quotedType);

      // Mode 1: reply/kirim gambar → upload
      if (isDirectImg || isQuotedImg) {
        try {
          await react(mess.reactLoading);

          let buffer, mime, filename;
          if (isDirectImg) {
            const content = rawMsg[msgType];
            const fixed   = Object.assign({}, content);
            for (const f of ['mediaKey','fileSha256','fileEncSha256']) {
              if (typeof fixed[f] === 'string') fixed[f] = Buffer.from(fixed[f], 'base64');
            }
            buffer   = Buffer.from(await client.message.downloadBytes({ [msgType]: fixed }));
            mime     = content.mimetype || 'image/png';
          } else {
            const content = quoted[quotedType];
            const fixed   = Object.assign({}, content);
            for (const f of ['mediaKey','fileSha256','fileEncSha256']) {
              if (typeof fixed[f] === 'string') fixed[f] = Buffer.from(fixed[f], 'base64');
            }
            buffer   = Buffer.from(await client.message.downloadBytes({ [quotedType]: fixed }));
            mime     = content.mimetype || 'image/png';
          }

          // Deteksi ekstensi dari mimetype
          const extMap = { 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
          const ext      = extMap[mime] || 'png';
          filename       = `qris_${botId}_${Date.now()}.${ext}`;

          // v2 = URL PERMANEN — wajib, karena URL-nya disimpan di DB & dipakai terus
          // oleh .pay dan halaman web (URL v1 cuma hidup 24 jam).
          const { url, expires } = await uploadInfo(buffer, filename, mime, { v2: true, timeout: 30000 });

          // Simpan ke DB dan update botData
          await db.bot.setQris(botId, url);
          botData.qris_url = url;

          await reply(T('owner.setqris_upload_berhasil', { url, expired: expires || T('owner.permanen'), p }));
        } catch (e) {
          await reply(T('owner.gagal_upload_qris', { err: rapikanError(e) }));
        }
        return true;
      }

      // Mode 2: .setqris <url> langsung
      const url = args[0];
      if (url && url.startsWith('http')) {
        try {
          await db.bot.setQris(botId, url);
          botData.qris_url = url;
          await reply(T('owner.setqris_simpan_berhasil', { url, p }));
        } catch (e) { await reply(T('owner.gagal', { err: rapikanError(e) })); }
        return true;
      }

      // Tidak ada gambar dan tidak ada URL
      await reply(T('owner.setqris_cara', { p }));
      return true;
    }

    // ── bansos (owner/dev): bagikan ke SEMUA member terdaftar di bot ini ──────
    case 'bansos': {
      if (!ctx.isOwner && !ctx.isDev) { await reply(mess.ownerOnly); return true; }
      const botId = ctx.botData.id;
      const ALIAS = {
        money: 'money', uang: 'money', duit: 'money',
        xp: 'xp', exp: 'xp',
        energi: 'energi', energy: 'energi',
        limit: 'lim', lim: 'lim',
        health: 'healt', healt: 'healt', hp: 'healt',
      };
      const LABEL = { money: 'Money', xp: 'XP', energi: 'Energi', lim: 'Limit', healt: 'Health' };
      const jenis = ALIAS[String(ctx.args?.[0] || '').toLowerCase()];
      const jumlah = parseInt(String(ctx.args?.[1] || '').replace(/[.,]/g, ''), 10);

      if (!jenis || !Number.isFinite(jumlah) || jumlah <= 0 || jumlah > 1e12) {
        await reply(T('owner.pakai_bansos', { p, daftar: 'money, xp, energi, limit, health' }));
        return true;
      }

      try {
        const hasil = await db.rpg.bansos(botId, jenis, jumlah);
        await reply(T('owner.bansos_berhasil', {
          item: LABEL[jenis] || jenis,
          jumlah: Number(jumlah).toLocaleString('id-ID'),
          penerima: Number(hasil?.penerima || 0).toLocaleString('id-ID'),
        }));
      } catch (e) {
        console.error('[Owner] bansos gagal:', e?.message || e);
        await reply(T('owner.gagal_simpan', { apa: 'bansos' }));
      }
      return true;
    }

    // ── addxp ─────────────────────────────────────────────────────────────────
    case 'addxp': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }
      const botId     = ctx.botData.id;
      const mentioned = getMentionedFromCtx(ctx);
      const target    = mentioned[0];
      const jumlah    = parseInt(ctx.args.filter(a => !a.startsWith('@')).join(''), 10);

      if (!target || !jumlah || isNaN(jumlah)) {
        await reply(T('owner.pakai_addxp', { p }));
        return true;
      }

      const rows = [await cariRpg(botId, ctx.client, target)];
      if (!rows[0] || rows[0].registered !== 1) {
        await ctx.client.message.send(ctx.jid,
          T('owner.belum_daftar', { target: target.split('@')[0] }),
          { mentions: [target] }
        );
        return true;
      }

      let newXp    = (Number(rows[0].xp) || 0) + jumlah;
      let newLevel = rows[0].level || 1;

      // Inline xpForLevel since it's in 03-fun-rpg.js
      const xpForLvl = (lv) => lv <= 0 ? 1 : lv * 100;
      while (newXp >= xpForLvl(newLevel)) {
        newXp   -= xpForLvl(newLevel);
        newLevel++;
      }

      await db.rpg.ubah(botId, rows[0].jid, { xp: newXp, level: newLevel });

      const mention = target.split('@')[0];
      await ctx.client.message.send(ctx.jid,
        T('owner.addxp_berhasil', { user: mention, jumlah, level: newLevel, xp: newXp }),
        { mentions: [target] }
      );
      return true;
    }

    // ── addmoney ──────────────────────────────────────────────────────────────
    case 'addmoney': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }
      const botId     = ctx.botData.id;
      const mentioned = getMentionedFromCtx(ctx);
      const target    = mentioned[0];
      const jumlah    = parseInt(ctx.args.filter(a => !a.startsWith('@')).join(''), 10);

      if (!target || !jumlah || isNaN(jumlah)) {
        await reply(T('owner.pakai_addmoney', { p }));
        return true;
      }

      const row = await cariRpg(botId, ctx.client, target);
      if (!row || row.registered !== 1) {
        await ctx.client.message.send(ctx.jid,
          T('owner.belum_daftar', { target: target.split('@')[0] }),
          { mentions: [target] }
        );
        return true;
      }

      const newMoney = (Number(row.money) || 0) + jumlah;
      await db.rpg.tambah(botId, row.jid, { money: jumlah });

      const mention = target.split('@')[0];
      await ctx.client.message.send(ctx.jid,
        T('owner.addmoney_berhasil', { user: mention, jumlah: Number(jumlah).toLocaleString('id-ID'), total: newMoney.toLocaleString('id-ID') }),
        { mentions: [target] }
      );
      return true;
    }

    // ── addlimit ──────────────────────────────────────────────────────────────
    case 'addlimit': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }
      const botId     = ctx.botData.id;
      const mentioned = getMentionedFromCtx(ctx);
      const target    = mentioned[0];
      const jumlah    = parseInt(ctx.args.filter(a => !a.startsWith('@')).join(''), 10);

      if (!target || !jumlah || isNaN(jumlah)) {
        await reply(T('owner.pakai_addlimit', { p }));
        return true;
      }

      const row = await cariRpg(botId, ctx.client, target);
      if (!row || row.registered !== 1) {
        await ctx.client.message.send(ctx.jid,
          T('owner.belum_daftar', { target: target.split('@')[0] }),
          { mentions: [target] }
        );
        return true;
      }

      const newLim = (Number(row.lim) || 0) + jumlah;
      await db.rpg.tambah(botId, row.jid, { lim: jumlah });

      await ctx.client.message.send(ctx.jid,
        T('owner.addlimit_berhasil', { user: target.split('@')[0], jumlah, total: newLim }),
        { mentions: [target] }
      );
      return true;
    }

    // ── addhp ─────────────────────────────────────────────────────────────────
    case 'addhp': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }
      const botId     = ctx.botData.id;
      const mentioned = getMentionedFromCtx(ctx);
      const target    = mentioned[0];
      const jumlah    = parseInt(ctx.args.filter(a => !a.startsWith('@')).join(''), 10);

      if (!target || !jumlah || isNaN(jumlah)) {
        await reply(T('owner.pakai_addhp', { p }));
        return true;
      }

      const rows = [await cariRpg(botId, ctx.client, target)];
      if (!rows[0] || rows[0].registered !== 1) {
        await ctx.client.message.send(ctx.jid,
          T('owner.belum_daftar', { target: target.split('@')[0] }),
          { mentions: [target] }
        );
        return true;
      }

      const newHp = (Number(rows[0].healt) || 0) + jumlah;
      await db.rpg.tambah(botId, rows[0].jid, { healt: jumlah });

      await ctx.client.message.send(ctx.jid,
        T('owner.addhp_berhasil', { user: target.split('@')[0], jumlah, total: newHp }),
        { mentions: [target] }
      );
      return true;
    }

    // ── resetlimit ────────────────────────────────────────────────────────────
    case 'resetlimit': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }
      const botId    = ctx.botData.id;
      const defLimit = Number(ctx.botData.daily_limit) || parseInt(process.env.DEFAULT_LIMIT || '20', 10);
      const argAngka = ctx.args.find(a => /^\d+$/.test(String(a)));
      const limitReset = argAngka !== undefined ? parseInt(argAngka, 10) : defLimit;

      // Siapa yang direset:
      //  - disebut (@user)   -> cuma dia
      //  - owner di chat grup -> cuma member grup itu (bukan 59 user sebot)
      //  - owner di chat pribadi -> semua user bot ini
      const mentioned = getMentionedFromCtx(ctx);
      const grup       = ctx.isGroup;
      let anggota = [], gagalBaca = false;
      if (!mentioned.length && grup) {
        try {
          const meta = await ctx.client.group.queryGroupMetadata(ctx.jid);
          // Profil user bisa tersimpan sebagai LID atau nomor, sesuai bentuk
          // pengirim saat dia memakai bot. Reset lewat dua-duanya agar grup LID
          // tetap bisa direset walau metadata belum menyertakan phoneNumber.
          anggota = [...new Set([
            ...participantJids(meta?.participants),
            ...participantPhones(meta?.participants),
          ])];
        } catch (e) {
          gagalBaca = true;
          console.error(`[Bot ${botId}] resetlimit: gagal baca member grup:`, e.message);
        }
      }
      if (mentioned.length > 0) {
        // Reset limit user tertentu
        const results = [];
        for (const t of mentioned) {
          await db.rpg.setLimit(botId, t, limitReset);
          results.push(`@${t.split('@')[0]}`);
        }
        await ctx.client.message.send(ctx.jid,
          T('owner.resetlimit_user', { limit: limitReset, list: results.join('\n') }),
          { mentions: mentioned }
        );
      } else if (grup && anggota.length) {
        // Reset member grup ini aja
        const res = await db.rpg.setLimitBanyak(botId, anggota, limitReset);
        await reply(T('owner.resetlimit_grup', { limit: limitReset, total: res.affectedRows }));
      } else if (gagalBaca) {
        await reply(T('owner.resetlimit_gagal_baca'));
      } else if (grup && !anggota.length) {
        // Metadata kebaca tapi nggak ada nomor yang bisa dipetakan: grup mode LID
        // dan anggotanya belum pernah kirim pesan sejak bot nyala. Jujur bilang,
        // jangan diam-diam reset semua user se-bot.
        await reply(T('owner.resetlimit_tanpa_nomor'));
      } else {
        // Chat pribadi -> semua user bot ini
        const res = await db.rpg.setLimitSemua(botId, limitReset);
        await reply(T('owner.resetlimit_semua', { limit: limitReset, total: res.affectedRows }));
      }
      return true;
    }

    // ── listuser ──────────────────────────────────────────────────────────────
    case 'listuser': {
      if (!ctx.isOwner) { await reply(mess.ownerOnly); return true; }

      const rows = await db.rpg.daftarMember(botId);

      if (!rows.length) {
        await reply(T('owner.listuser_kosong'));
        return true;
      }

      const daftarNomor = daftarOwner(botData);
      const lines = rows.map((r, i) => {
        const phone  = r.jid.split('@')[0];
        const isOwner = daftarNomor.includes(phone);
        const isPrem  = r.premium === 1 && (!r.premium_expired || new Date(r.premium_expired) > new Date());
        const badge   = isOwner ? ' (owner)' : isPrem ? ' (premium)' : ' (user)';
        return `${i + 1}. ${r.name || phone}${badge}`;
      });

      // Kirim per 50 baris kalau banyak
      const CHUNK = 50;
      for (let i = 0; i < lines.length; i += CHUNK) {
        const chunk = lines.slice(i, i + CHUNK);
        const header = i === 0
          ? T('owner.listuser_header', { total: rows.length })
          : T('owner.lanjutan');
        await reply(header + chunk.join('\n'));
      }
      return true;
    }

    // ── dellevel ─────────────────────────────────────────────────────────────
    case 'dellevel': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }
      const mentioned = getMentionedFromCtx(ctx);
      const target    = mentioned[0];
      const jumlah    = parseInt(ctx.args.filter(a => !a.startsWith('@')).join(''), 10);
      if (!target || !jumlah || isNaN(jumlah) || jumlah <= 0) {
        await reply(T('owner.pakai_dellevel', { p }));
        return true;
      }
      const rows = [await cariRpg(botId, ctx.client, target)];
      if (!rows[0] || rows[0].registered !== 1) {
        await ctx.client.message.send(ctx.jid,
          T('owner.belum_daftar_pendek', { target: target.split('@')[0] }), { mentions: [target] }
        );
        return true;
      }
      const newLevel = Math.max(1, (Number(rows[0].level) || 1) - jumlah);
      await db.rpg.ubah(botId, rows[0].jid, { level: newLevel });
      await ctx.client.message.send(ctx.jid,
        T('owner.dellevel_berhasil', { user: target.split('@')[0], jumlah, level: newLevel }),
        { mentions: [target] }
      );
      return true;
    }

    // ── addlevel ──────────────────────────────────────────────────────────────
    case 'addlevel': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }
      const mentioned = getMentionedFromCtx(ctx);
      const target    = mentioned[0];
      const jumlah    = parseInt(ctx.args.filter(a => !a.startsWith('@')).join(''), 10);
      if (!target || !jumlah || isNaN(jumlah) || jumlah <= 0) {
        await reply(T('owner.pakai_addlevel', { p }));
        return true;
      }
      const rows = [await cariRpg(botId, ctx.client, target)];
      if (!rows[0] || rows[0].registered !== 1) {
        await ctx.client.message.send(ctx.jid,
          T('owner.belum_daftar_pendek', { target: target.split('@')[0] }), { mentions: [target] }
        );
        return true;
      }
      let newLevel = (Number(rows[0].level) || 1) + jumlah;
      // Naikin level tanpa nyisa XP di bawah threshold — kalau XP sudah lewat
      // batas level baru, buang kelebihannya (pakai helper level-loop engine).
      let newXp = Number(rows[0].xp) || 0;
      const xpForLvl = (lv) => lv <= 0 ? 1 : lv * 100;
      while (newXp >= xpForLvl(newLevel)) newXp -= xpForLvl(newLevel);

      await db.rpg.ubah(botId, rows[0].jid, { xp: newXp, level: newLevel });
      await ctx.client.message.send(ctx.jid,
        T('owner.addlevel_berhasil', { user: target.split('@')[0], jumlah, level: newLevel, xp: newXp }),
        { mentions: [target] }
      );
      return true;
    }

    // ── tarikbank [jumlah|all] [@user] ───────────────────────────────────────
    // Owner MENGHAPUS uang dari bank user sebesar nominal (atau semua).
    // Sebelumnya perintah ini memindahkan bank -> kantong; itu keliru untuk
    // alat owner karena uang yang seharusnya dihapus tetap bisa dipakai.
    case 'tarikbank': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }
      const mentioned = getMentionedFromCtx(ctx);
      const target    = mentioned[0] || sender;
      const kata      = ctx.args.filter(a => !a.startsWith('@')).join('').toLowerCase();
      const semua     = kata === 'all' || kata === 'semua';
      const row       = await cariRpg(botId, ctx.client, target);
      if (!row || row.registered !== 1) {
        await ctx.client.message.send(ctx.jid,
          T('owner.belum_daftar_pendek', { target: String(target).split('@')[0] }), { mentions: [target] }
        );
        return true;
      }
      const bank   = Number(row.bank_money) || 0;
      const wallet = Number(row.money) || 0;
      const n      = semua ? bank : parseInt(kata, 10);
      if (!n || isNaN(n) || n <= 0) {
        await reply(T('owner.pakai_tarikbank', { p, bank: bank.toLocaleString('id-ID') }));
        return true;
      }
      if (bank < n) {
        await reply(T('owner.bank_kurang', { bank: bank.toLocaleString('id-ID') }));
        return true;
      }
      // Uang di bank DIHAPUS, tidak dipindah ke kantong. Mengembalikan uang ke
      // kantong adalah urusan perintah bank milik user (`.bank tarik`), bukan
      // alat owner — kalau digabung, saldo yang seharusnya hangus malah bisa
      // dipakai lagi oleh user.
      await db.rpg.ubah(botId, row.jid, { bank_money: bank - n });
      await ctx.client.message.send(ctx.jid,
        T('owner.tarikbank_berhasil', {
          jumlah: n.toLocaleString('id-ID'),
          kantong: wallet.toLocaleString('id-ID'),
          bank: (bank - n).toLocaleString('id-ID'),
        }),
        mentioned.length ? { mentions: [target] } : undefined
      );
      return true;
    }

    // ── delmoney ─────────────────────────────────────────────────────────────
    case 'delmoney': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }
      const mentioned = getMentionedFromCtx(ctx);
      const target    = mentioned[0];
      const jumlah    = parseInt(ctx.args.filter(a => !a.startsWith('@')).join(''), 10);
      if (!target || !jumlah || isNaN(jumlah) || jumlah <= 0) {
        await reply(T('owner.pakai_delmoney', { p }));
        return true;
      }
      const rows = [await cariRpg(botId, ctx.client, target)];
      if (!rows[0] || rows[0].registered !== 1) {
        await ctx.client.message.send(ctx.jid,
          T('owner.belum_daftar_pendek', { target: target.split('@')[0] }), { mentions: [target] }
        );
        return true;
      }
      const newMoney = Math.max(0, (Number(rows[0].money) || 0) - jumlah);
      await db.rpg.ubah(botId, rows[0].jid, { money: newMoney });
      await ctx.client.message.send(ctx.jid,
        T('owner.delmoney_berhasil', {
          user: target.split('@')[0],
          jumlah: jumlah.toLocaleString('id-ID'),
          sisa: newMoney.toLocaleString('id-ID'),
        }),
        { mentions: [target] }
      );
      return true;
    }

    // ── delxp ─────────────────────────────────────────────────────────────────
    case 'delxp': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }
      const mentioned = getMentionedFromCtx(ctx);
      const target    = mentioned[0];
      const jumlah    = parseInt(ctx.args.filter(a => !a.startsWith('@')).join(''), 10);
      if (!target || !jumlah || isNaN(jumlah) || jumlah <= 0) {
        await reply(T('owner.pakai_delxp', { p }));
        return true;
      }
      const rows = [await cariRpg(botId, ctx.client, target)];
      if (!rows[0] || rows[0].registered !== 1) {
        await ctx.client.message.send(ctx.jid,
          T('owner.belum_daftar_pendek', { target: target.split('@')[0] }), { mentions: [target] }
        );
        return true;
      }
      const newXp = Math.max(0, (Number(rows[0].xp) || 0) - jumlah);
      await db.rpg.ubah(botId, rows[0].jid, { xp: newXp });
      await ctx.client.message.send(ctx.jid,
        T('owner.delxp_berhasil', { user: target.split('@')[0], jumlah, sisa: newXp }),
        { mentions: [target] }
      );
      return true;
    }

    // ── dellimit ─────────────────────────────────────────────────────────────
    case 'dellimit': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }
      const mentioned = getMentionedFromCtx(ctx);
      const target    = mentioned[0];
      const jumlah    = parseInt(ctx.args.filter(a => !a.startsWith('@')).join(''), 10);
      if (!target || !jumlah || isNaN(jumlah) || jumlah <= 0) {
        await reply(T('owner.pakai_dellimit', { p }));
        return true;
      }
      const rows = [await cariRpg(botId, ctx.client, target)];
      if (!rows[0] || rows[0].registered !== 1) {
        await ctx.client.message.send(ctx.jid,
          T('owner.belum_daftar_pendek', { target: target.split('@')[0] }), { mentions: [target] }
        );
        return true;
      }
      const newLim = Math.max(0, (Number(rows[0].lim) || 0) - jumlah);
      await db.rpg.ubah(botId, rows[0].jid, { lim: newLim });
      await ctx.client.message.send(ctx.jid,
        T('owner.dellimit_berhasil', { user: target.split('@')[0], jumlah, sisa: newLim }),
        { mentions: [target] }
      );
      return true;
    }


    // ── cekprofil (owner lihat profil user lain) ──────────────────────────────
    case 'cekprofil': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }
      const mentioned = getMentionedFromCtx(ctx);
      const target    = mentioned[0];
      if (!target) {
        await reply(T('owner.pakai_cekprofil', { p }));
        return true;
      }
      const rows = [await cariRpg(botId, ctx.client, target)];
      if (!rows[0] || rows[0].registered !== 1) {
        await ctx.client.message.send(ctx.jid,
          T('owner.belum_daftar_pendek', { target: target.split('@')[0] }), { mentions: [target] }
        );
        return true;
      }
      const r = rows[0];
      const rank = getRankByLevel(Number(r.level) || 1);
      const isPrem = r.premium === 1;
      const premExp = r.premium_expired ? new Date(r.premium_expired).toLocaleDateString('id-ID') : '-';
      await ctx.client.message.send(ctx.jid,
        T('owner.profil', {
          user: target.split('@')[0],
          nama: r.name || '-',
          rank,
          level: r.level || 1,
          xp: r.xp || 0,
          uang: (r.money || 0).toLocaleString('id-ID'),
          bank: (r.bank_money || 0).toLocaleString('id-ID'),
          health: r.healt || 0,
          limit: r.lim || 0,
          premium: isPrem ? T('owner.premium_ya', { expired: premExp }) : '❌',
          job: r.job || '-',
        }),
        { mentions: [target] }
      );
      return true;
    }

    // ── resetprofil ───────────────────────────────────────────────────────────
    case 'resetprofil': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }
      const mentioned = getMentionedFromCtx(ctx);
      const target    = mentioned[0];
      if (!target) {
        await reply(T('owner.pakai_resetprofil', { p }));
        return true;
      }
      const rows = [await cariRpg(botId, ctx.client, target)];
      if (!rows[0] || rows[0].registered !== 1) {
        await ctx.client.message.send(ctx.jid,
          T('owner.belum_daftar_pendek', { target: target.split('@')[0] }), { mentions: [target] }
        );
        return true;
      }
      const defLim = parseInt(process.env.DEFAULT_LIMIT || '20', 10);
      await db.rpg.resetProfil(botId, rows[0].jid, defLim);
      await ctx.client.message.send(ctx.jid,
        T('owner.resetprofil_berhasil', { user: target.split('@')[0] }),
        { mentions: [target] }
      );
      return true;
    }

    // ── listrank ─────────────────────────────────────────────────────────────
    case 'listrank': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }
      const rows = await db.rpg.topRank(botId);
      if (!rows.length) { await reply(T('owner.listrank_kosong')); return true; }
      const lines = rows.map((r, i) => {
        const medal = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `${i + 1}.`;
        return `${medal} ${r.name || r.jid.split('@')[0]} — Lv.${r.level} (${r.xp} XP)`;
      });
      await reply(T('owner.toprank_header', { list: lines.join('\n') }));
      return true;
    }

    // ── leaveall ─────────────────────────────────────────────────────────────
    case 'leaveall': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }
      try {
        const groups = await ctx.client.group.queryAllGroups().catch(() => null);
        if (!groups || !groups.length) { await reply(T('owner.tanpa_grup')); return true; }
        await reply(T('owner.leaveall_mulai', { jumlah: groups.length }));
        let sukses = 0;
        for (const g of groups) {
          const gJid = g.jid || g.id;
          if (!gJid) continue;
          try { await ctx.client.group.leaveGroup([gJid]); sukses++; } catch {}
          await new Promise(r => setTimeout(r, 1000));
        }
        await reply(T('owner.leaveall_selesai', { keluar: sukses, total: groups.length }));
      } catch (e) {
        await reply(T('owner.gagal_leaveall', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── listgroup ─────────────────────────────────────────────────────────────
    case 'listgroup':
    case 'listgc': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }
      try {
        const groups = await ctx.client.group.queryAllGroups().catch(() => null);
        if (!groups || !groups.length) { await reply(T('owner.tanpa_grup')); return true; }

        // Ambil data sewa dan main_groups
        const sewaRows = await db.sewa.ringkas(botId);
        const sewaMap = new Map(sewaRows.map(r => [r.group_jid, r.expired_at]));

        const mainGroupsRaw = ctx.botData.main_groups || '';
        const mainGroups = new Set(
          mainGroupsRaw.split(/[,\n]/).map(s => s.trim()).filter(Boolean)
        );

        const now = Date.now();
        const CHUNK = 25;
        const lines = groups.map((g, i) => {
          const gJid = g.jid || g.id || '';
          const nama  = g.subject || g.name || '-';
          const short = gJid.split('@')[0];

          let status = T('owner.status_grup_biasa');
          if (mainGroups.has(gJid)) {
            status = T('owner.status_grup_utama');
          } else if (sewaMap.has(gJid)) {
            const exp = Number(sewaMap.get(gJid));
            const sisa = exp - now;
            if (sisa > 0) {
              const d = Math.floor(sisa / 86400000);
              const h = Math.floor((sisa % 86400000) / 3600000);
              status = T('owner.status_grup_sewa', {
                sisa: d > 0
                  ? T('owner.sisa_ringkas_hari', { hari: d, jam: h })
                  : T('owner.sisa_ringkas_jam', { jam: h })
              });
            } else {
              status = T('owner.status_grup_expired');
            }
          }

          return `${i + 1}. *${nama}*\n    ${short} — ${status}`;
        });

        for (let i = 0; i < lines.length; i += CHUNK) {
          const header = i === 0
            ? T('owner.listgroup_header', { total: groups.length })
            : T('owner.lanjutan');
          await reply(header + lines.slice(i, i + CHUNK).join('\n'));
        }
      } catch (e) {
        await reply(T('owner.gagal_listgrup', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── gcutama ───────────────────────────────────────────────────────────────
    // Alternatif kolom "Grup Utama" di bot-detail: jalanin di grupnya, ID grup
    // langsung keisi ke kolom main_groups (kebaca di botdetail/konfigurasi) dan
    // langsung kepake tanpa restart (objek botData-nya sama dengan yang dipakai
    // gate di engine).
    case 'gcutama': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }
      if (!ctx.isGroup) { await reply(mess.OnlyGroup); return true; }

      const list = (botData.main_groups || '').split(/[,\n]/).map(s => s.trim()).filter(Boolean);
      const off  = ['off', 'hapus', 'del', 'remove', 'unset'].includes((args[0] || '').toLowerCase());
      const next = off ? list.filter(g => g !== jid) : [...new Set([...list, jid])];

      if (next.length === list.length) {
        await reply(off
          ? T('owner.gcutama_bukan')
          : T('owner.gcutama_sudah'));
        return true;
      }

      const val = next.join(',') || null;
      await db.bot.setMainGroups(botId, val);
      botData.main_groups = val; // objek yang sama dengan gate grup di engine

      let nama = jid.split('@')[0];
      try {
        const meta = await ctx.client.group.queryGroupMetadata(jid);
        if (meta?.subject) nama = meta.subject;
      } catch {}

      if (off) {
        await reply(T('owner.gcutama_dicabut', { nama }));
        await reply(next.length
          ? T('owner.gcutama_sisa', { jumlah: next.length, list: next.map(g => `• ${g}`).join('\n') })
          : T('owner.gcutama_kosong'));
      } else {
        await reply(T('owner.gcutama_jadi', { nama }));
        await reply(T('owner.gcutama_info', { jid, jumlah: next.length }));
      }
      return true;
    }

    // ── setlimitgc ────────────────────────────────────────────────────────────
    // Set daily limit khusus untuk grup ini (override daily_limit bot)
    case 'setlimitgc': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }
      if (!ctx.isGroup) { await reply(mess.OnlyGroup); return true; }
      const jumlah = parseInt(args[0], 10);
      if (isNaN(jumlah) || jumlah < 0) {
        await reply(T('owner.pakai_setlimitgc', { p }));
        return true;
      }
      // Simpan ke group_settings — tambahkan kolom limit_daily jika belum ada
      await db.groupSettings.pastikan(botId, jid);
      try {
        await db.groupSettings.set(botId, jid, { limit_daily: jumlah });
        await reply(jumlah === 0
          ? T('owner.limitgc_dihapus')
          : T('owner.limitgc_diset', { jumlah })
        );
      } catch (e) {
        await reply(T('owner.gagal_simpan_limit', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── addpremgrup ───────────────────────────────────────────────────────────
    // Aktifkan premium untuk semua member di grup ini
    case 'addpremgrup': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }
      if (!ctx.isGroup) { await reply(mess.OnlyGroup); return true; }
      const durStr = args[0];
      if (!durStr) {
        await reply(T('owner.pakai_addpremgrup', { p }));
        return true;
      }
      const ms = parseDurasi(durStr);
      if (!ms) { await reply(T('owner.durasi_invalid')); return true; }
      const expiredAt = new Date(Date.now() + ms).toISOString().slice(0, 19).replace('T', ' ');
      await db.rpg.ubahSemua(botId, { premium: 1, premium_expired: expiredAt }, { terdaftarSaja: true });
      const res2 = await db.rpg.ubahSemua(botId, { premium: 1, premium_expired: expiredAt }, { terdaftarSaja: true });
      await reply(T('owner.addpremgrup_berhasil', {
        total: res2.affectedRows, durasi: durStr, expired: expiredAt,
      }));
      return true;
    }

    // ── delpremgrup ───────────────────────────────────────────────────────────
    // Cabut premium semua member di grup ini
    case 'delpremgrup': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }
      if (!ctx.isGroup) { await reply(mess.OnlyGroup); return true; }
      const res = await db.rpg.ubahSemua(botId, { premium: 0, premium_expired: null }, { terdaftarSaja: true });
      await reply(T('owner.delpremgrup_berhasil', { total: res.affectedRows }));
      return true;
    }

    // ── tambahsewa ────────────────────────────────────────────────────────────
    // Extend durasi sewa grup saat ini (hanya grup sewa, bukan grup utama)
    case 'tambahsewa': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }
      if (!ctx.isGroup) { await reply(T('owner.hanya_grup_sewa')); return true; }

      const durStr = args[0];
      if (!durStr) {
        await reply(T('owner.pakai_tambahsewa', { p }));
        return true;
      }
      const ms = parseDurasi(durStr);
      if (!ms) { await reply(T('owner.durasi_invalid')); return true; }

      try {
        // Cek apakah grup ini adalah grup sewa (bukan grup utama)
        const sewaRows = [await db.sewa.get(botId, jid)];
        if (!sewaRows[0]) {
          await reply(T('owner.bukan_grup_sewa'));
          return true;
        }

        // Extend: jika masih aktif, tambah dari expired_at; jika sudah habis, tambah dari sekarang
        const now = Date.now();
        const currentExp = Number(sewaRows[0].expired_at);
        const baseTime   = currentExp > now ? currentExp : now;
        const newExpired = baseTime + ms;

        await db.sewa.perpanjangHingga(botId, jid, newExpired);

        const expDate = new Date(newExpired);
        const sisaLama = currentExp > now
          ? T('owner.sebelumnya', { tanggal: new Date(currentExp).toLocaleDateString('id-ID') })
          : T('owner.sudah_habis_paren');

        await reply(T('owner.tambahsewa_berhasil', {
          grup: jid.split('@')[0], durasi: durStr, expired: expDate.toLocaleString('id-ID'), catatan: sisaLama,
        }));
      } catch (e) { await reply(T('owner.gagal_perpanjang', { err: rapikanError(e) })); }
      return true;
    }

    // ── addrespon ─────────────────────────────────────────────────────────────
    // Format: .addrespon key|respon
    case 'addrespon': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }

      const rawText = ctx.args.join(' ').trim();
      const sepIdx  = rawText.indexOf('|');
      if (sepIdx === -1) {
        await reply(T('owner.pakai_addrespon', { p }));
        return true;
      }
      const triggerKey = rawText.slice(0, sepIdx).trim().toLowerCase();
      const response   = rawText.slice(sepIdx + 1).trim();
      if (!triggerKey || !response) {
        await reply(T('owner.key_respon_kosong', { p }));
        return true;
      }

      try {
        await db.autoRespon.tambah(botId, triggerKey, response);
        await reply(T('owner.addrespon_berhasil', { key: triggerKey, respon: response }));
      } catch (e) {
        if (e.code === 'ER_DUP_ENTRY') {
          await reply(T('owner.key_sudah_ada', { key: triggerKey, p }));
        } else {
          await reply(T('owner.gagal_umum', { err: rapikanError(e) }));
        }
      }
      return true;
    }

    // ── uprespon ──────────────────────────────────────────────────────────────
    case 'uprespon': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }

      const rawText = ctx.args.join(' ').trim();
      const sepIdx  = rawText.indexOf('|');
      if (sepIdx === -1) {
        await reply(T('owner.pakai_uprespon', { p }));
        return true;
      }
      const triggerKey = rawText.slice(0, sepIdx).trim().toLowerCase();
      const response   = rawText.slice(sepIdx + 1).trim();
      if (!triggerKey || !response) {
        await reply(T('owner.key_respon_kosong_2'));
        return true;
      }

      try {
        const res = await db.autoRespon.ubah(botId, triggerKey, response);
        if (res.affectedRows === 0) {
          await reply(T('owner.key_tidak_ada', { key: triggerKey, p }));
        } else {
          await reply(T('owner.uprespon_berhasil', { key: triggerKey, respon: response }));
        }
      } catch (e) { await reply(T('owner.gagal_umum', { err: rapikanError(e) })); }
      return true;
    }

    // ── delrespon ─────────────────────────────────────────────────────────────
    case 'delrespon': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }

      const triggerKey = ctx.args[0]?.toLowerCase();
      if (!triggerKey) {
        await reply(T('owner.pakai_delrespon', { p }));
        return true;
      }

      try {
        const res = await db.autoRespon.hapus(botId, triggerKey);
        if (res.affectedRows === 0) {
          await reply(T('owner.key_tidak_ada_singkat', { key: triggerKey }));
        } else {
          await reply(T('owner.delrespon_berhasil', { key: triggerKey }));
        }
      } catch (e) { await reply(T('owner.gagal_umum', { err: rapikanError(e) })); }
      return true;
    }

    // ── listrespon ────────────────────────────────────────────────────────────
    case 'listrespon': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }

      try {
        const rows = await db.autoRespon.daftar(botId);
        if (!rows.length) { await reply(T('owner.listrespon_kosong')); return true; }

        const CHUNK = 20;
        const lines = rows.map((r, i) => `${i + 1}. *${r.trigger_key}* → ${r.response.slice(0, 50)}${r.response.length > 50 ? '...' : ''}`);
        for (let i = 0; i < lines.length; i += CHUNK) {
          const header = i === 0
            ? T('owner.listrespon_header', { total: rows.length })
            : T('owner.lanjutan');
          await reply(header + lines.slice(i, i + CHUNK).join('\n'));
        }
      } catch (e) { await reply(T('owner.gagal_umum', { err: rapikanError(e) })); }
      return true;
    }

    // ── addlist ───────────────────────────────────────────────────────────────
    // Format: .addlist key|deskripsi (bisa juga reply pesan)
    case 'addlist': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }

      const rawText = ctx.args.join(' ').trim();
      const sepIdx  = rawText.indexOf('|');
      if (sepIdx === -1) {
        await reply(T('owner.pakai_addlist', { p }));
        return true;
      }
      const listKey   = rawText.slice(0, sepIdx).trim().toLowerCase();
      const listDesc  = rawText.slice(sepIdx + 1).trim();
      if (!listKey || !listDesc) {
        await reply(T('owner.key_deskripsi_kosong'));
        return true;
      }

      try {
        await db.gudang.tambah(botId, listKey, listDesc);
        await reply(T('owner.addlist_berhasil', { key: listKey, deskripsi: listDesc }));
      } catch (e) {
        if (e.code === 'ER_DUP_ENTRY') {
          await reply(T('owner.key_sudah_ada_list', { key: listKey, p }));
        } else {
          await reply(T('owner.gagal_umum', { err: rapikanError(e) }));
        }
      }
      return true;
    }

    // ── updatelist ────────────────────────────────────────────────────────────
    case 'updatelist': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }

      const rawText = ctx.args.join(' ').trim();
      const sepIdx  = rawText.indexOf('|');
      if (sepIdx === -1) {
        await reply(T('owner.pakai_updatelist', { p }));
        return true;
      }
      const listKey  = rawText.slice(0, sepIdx).trim().toLowerCase();
      const listDesc = rawText.slice(sepIdx + 1).trim();
      if (!listKey || !listDesc) {
        await reply(T('owner.key_deskripsi_kosong'));
        return true;
      }

      try {
        const res = await db.gudang.ubah(botId, listKey, listDesc);
        if (res.affectedRows === 0) {
          await reply(T('owner.key_tidak_ada_list', { key: listKey, p }));
        } else {
          await reply(T('owner.updatelist_berhasil', { key: listKey, deskripsi: listDesc }));
        }
      } catch (e) { await reply(T('owner.gagal_umum', { err: rapikanError(e) })); }
      return true;
    }

    // ── reset ─────────────────────────────────────────────────────────────────
    // Reset data RPG semua user di bot ini
    case 'reset': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }

      const target = args[0]?.toLowerCase();
      if (!target) {
        await reply(T('owner.pakai_reset', { p }));
        return true;
      }

      try {
        const defLim = parseInt(process.env.DEFAULT_LIMIT || '20', 10);
        let msg = '';
        if (target === 'all') {
          await db.rpg.ubahSemua(botId, {
            level: 1, xp: 0, money: 0, bank_money: 0, healt: 100, energi: 100,
            last_energi: null, job: null, jobexp: 0, lim: defLim, hewan_json: null,
          }, { terdaftarSaja: true });
          msg = T('owner.reset_all');
        } else if (target === 'limit') {
          await db.rpg.ubahSemua(botId, { lim: defLim }, { terdaftarSaja: true });
          msg = T('owner.reset_limit_ok', { limit: defLim });
        } else if (target === 'xp') {
          await db.rpg.ubahSemua(botId, { xp: 0 }, { terdaftarSaja: true });
          msg = T('owner.reset_xp_ok');
        } else if (target === 'money') {
          await db.rpg.ubahSemua(botId, { money: 0, bank_money: 0 }, { terdaftarSaja: true });
          msg = T('owner.reset_money_ok');
        } else {
          await reply(T('owner.target_tidak_dikenal', { target })); return true;
        }
        await reply(msg);
      } catch (e) { await reply(T('owner.gagal_reset', { err: rapikanError(e) })); }
      return true;
    }

    // ── setbio ────────────────────────────────────────────────────────────────
    // Ubah bio/about bot
    case 'setbio': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }
      const bio = ctx.args.join(' ').trim();
      if (!bio) {
        await reply(T('owner.pakai_setbio', { p }));
        return true;
      }
      try {
        await ctx.client.profile.setStatus(bio);
        await reply(T('owner.setbio_berhasil', { bio }));
      } catch (e) { await reply(T('owner.gagal_ubah_bio', { err: rapikanError(e) })); }
      return true;
    }

    // ── setpp ─────────────────────────────────────────────────────────────────
    // Ubah foto profil bot (reply gambar)
    case 'setpp': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }

      // Ambil gambar dari quoted/replied message atau pesan saat ini
      const quotedMsg = ctx.msg?.message?.extendedTextMessage?.contextInfo?.quotedMessage;
      const imgMsg    = quotedMsg?.imageMessage || ctx.msg?.message?.imageMessage;

      if (!imgMsg) {
        await reply(T('owner.setpp_cara', { p }));
        return true;
      }

      try {
        const buffer = await ctx.client.message.downloadBytes(
          quotedMsg ? { imageMessage: imgMsg } : ctx.msg.message
        );
        await ctx.client.profile.setProfilePicture(buffer);
        await reply(T('owner.setpp_berhasil'));
      } catch (e) { await reply(T('owner.gagal_ubah_pp', { err: rapikanError(e) })); }
      return true;
    }

    // ─── RESTART BOT INI SENDIRI (owner + dev) ──────────────────────────
    case 'restart': {
      if (!ctx.isOwner && !ctx.isDev) {
        await reply(mess.ownerOnly);
        return true;
      }

      // Balas DULU: proses restart ngebunuh koneksi WA bot ini, kalau balasan
      // dikirim setelahnya nggak akan pernah nyampe.
      await reply(T('owner.restart_mulai', { bot: botData.bot_name || botId }));
      await react('🔁').catch(() => {});

      // Jalan di background — handler pesan jangan ditahan nunggu handshake WA.
      const { restartWhatsAppBotInBackground } = require('../../engine/whatsappEngine');
      restartWhatsAppBotInBackground(botId).catch(async (e) => {
        console.error(`[Bot ${botId}] restart dari command gagal:`, e.message);
        try {
          const { logBot } = require('../../engine/whatsappEngine');
          await logBot?.(botId, 'error', `Restart gagal: ${e.message}`);
        } catch { /* log doang, jangan ikut meledak */ }
        // Kalau gagal, hidupin balik botnya biar user nggak ditinggal mati.
        try {
          const rows = [await db.bot.get(botId)];
          const { startWhatsAppBot } = require('../../engine/whatsappEngine');
          if (rows[0]) await startWhatsAppBot(rows[0], false);
        } catch { /* udah mentok, cukup di log */ }
      });
      return true;
    }

    // ─── Debug: varian node pesan ber-label AI ──────────────────────────
    // Hasil tes di grup nyata: DI GRUP LABEL AI NGGAK MUNCUL apa pun node-nya
    // (1 bot+biz / 2 biz aja / 3 tanpa node = ketiganya polos). Di chat
    // pribadi cuma varian 1 (bot+biz) yang nongol. Jadi label AI = fitur
    // chat pribadi; di grup nggak ada yang perlu dikejar. Command ini
    // ditinggal biar gampang ngecek ulang kalau WA berubah.
    case 'testai': {
      if (!await isOwner(ctx)) { await reply(mess.ownerOnly); return true; }
      const cl = require('../../engine/zapo/client');
      const variants = [
        ['1) bot+biz', cl.AI_NODES],
        ['2) biz aja', cl.BIZ_NODE ?? [{ attrs: {}, tag: 'biz' }]],
        ['3) tanpa node', []],
      ];
      for (const [label, nodes] of variants) {
        await sock.message.sendAi(jid, T('owner.testai_tanya', { label }), { nodes });
        await new Promise((r) => setTimeout(r, 800));
      }
      await reply(T('owner.testai_selesai'));
      return true;
    }

    default:
      return false;
  }
};

// Owner command — tidak ada yang kena limit (owner skip sepenuhnya di engine)
module.exports.limitedCmds = new Set([]);
