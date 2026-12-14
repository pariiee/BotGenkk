'use strict';

/**
 * plugins/whatsapp/18-supersus.js — SuperSus + toko karakter.
 *
 * Command grup : .sus buka | join | keluar | mulai | status | batal | stop
 *                .sus vote <no> | .sus skip
 * Command DM   : .sus bunuh <no> | tembak <no> | lindungi <no> | cek <no> | kartu
 *                .sus tugas [no]  — daftar & kerjakan tugas misi
 * Toko karakter: .karakter | .karakter beli <id> | .karakter pakai <id>
 *
 * Catatan: `.ss` sudah dipakai fitur screenshot, jadi game ini pakai `.sus`.
 */

const { db } = require('../../engine/store');
const { SuperSus, setBahasa } = require('../../engine/supersus');
const {
  KARAKTER, cariKarakter, bacaKarakter, tulisKarakter,
} = require('../../engine/karakter');
const { getClient } = require('../../engine/runtime');

const PENGAWAS_MS = 10000;
const log = (...a) => console.log('[supersus]', ...a);

const mesinPerBot = new Map();
function mesin(botId) {
  const id = Number(botId);
  let m = mesinPerBot.get(id);
  if (!m) {
    m = new SuperSus({ db, botId: id, log });
    mesinPerBot.set(id, m);
  }
  return m;
}

const sudahPasang = new Set();
function pasangPengawas(botId) {
  const id = Number(botId);
  if (sudahPasang.has(id)) return;
  sudahPasang.add(id);
  const t = setInterval(() => {
    mesin(id).prosesTempo().catch((e) => log('pengawas', e?.message || e));
  }, PENGAWAS_MS);
  if (typeof t.unref === 'function') t.unref();
}

const bare = (j) => String(j || '').split('@')[0].split(':')[0];
const digit = (j) => bare(j).replace(/\D/g, '');
const { daftarOwner } = require('../../engine/owner');
const rupiah = (n) => Number(n || 0).toLocaleString('id-ID');
const angka = (x) => {
  const n = parseInt(String(x || '').replace(/[^\d]/g, ''), 10);
  return Number.isNaN(n) ? 0 : n;
};

async function balas(ctx, hasil) {
  if (!hasil) return true;
  if (hasil.pesan) await ctx.reply(hasil.pesan);
  return true;
}

async function adminGrup(client, groupJid, sender) {
  try {
    const meta = await client.group.queryGroupMetadata(groupJid);
    const nomor = digit(sender);
    return (meta?.participants || []).some((p) => {
      if (!p.isAdmin) return false;
      if (p.jid === sender) return true;
      if (p.lid && p.lid === sender) return true;
      const pn = digit(p.phoneNumber || p.jid);
      return !!pn && pn === nomor;
    });
  } catch {
    return false;
  }
}

async function bolehAdmin(ctx, sender) {
  if (digit(sender) && daftarOwner(ctx.botData).includes(digit(sender))) return true;
  return adminGrup(ctx.client, ctx.jid, sender);
}

/* ── toko karakter ───────────────────────────────────────────────────────── */
async function ambilMember(botId, jid) {
  try {
    const { lidToPn } = require('../../engine/jid');
    const row = (await db.rpg.find(botId, jid))
      || (await db.rpg.find(botId, lidToPn(jid) || jid));
    return row || null;
  } catch { return null; }
}

function daftarToko(member, T) {
  const { beli, aktif } = bacaKarakter(member);
  const punya = new Set(beli);
  const baris = KARAKTER.map((k) => {
    const tanda = aktif === k.id ? T('sus.tanda_dipakai') : (punya.has(k.id) ? T('sus.tanda_punya') : '');
    return T('sus.toko_item', {
      id: k.id, emoji: k.emoji, nama: k.nama, harga: rupiah(k.harga),
      rarity: k.rarity, desc: k.desc, tanda: tanda ? ' · ' + tanda : '',
    });
  }).join('\n');

  return T('sus.toko', { baris });
}

async function handlerKarakter(ctx, p) {
  const T = typeof ctx.t === 'function' ? ctx.t : (k, v) => k;
  const botId = Number(ctx.botData?.id || 0);
  const sub = String(ctx.args?.[0] || '').toLowerCase();
  const member = await ambilMember(botId, ctx.sender);

  if (!member) {
    return balas(ctx, { pesan: T('sus.belum_daftar', { p }) });
  }

  if (!sub || sub === 'toko' || sub === 'list' || sub === 'store') {
    return balas(ctx, { pesan: daftarToko(member, T) });
  }

  if (sub === 'beli' || sub === 'buy') {
    const k = cariKarakter(ctx.args.slice(1).join(' '));
    if (!k) return balas(ctx, { pesan: T('sus.karakter_tidak_ada') });

    const { beli } = bacaKarakter(member);
    if (beli.includes(k.id)) return balas(ctx, { pesan: T('sus.sudah_punya', { nama: k.nama }) });

    const ok = await db.rpg.beliPaket(botId, member.jid || ctx.sender, { harga: k.harga });
    if (!ok) {
      const m2 = await ambilMember(botId, ctx.sender);
      return balas(ctx, {
        pesan: T('sus.money_kurang', {
          nama: k.nama,
          harga: rupiah(k.harga),
          money: rupiah(m2?.money ?? member.money),
        }),
      });
    }

    const baru = beli.concat(k.id);
    const json = tulisKarakter(member, { beli: baru });
    try {
      await db.rpg.ubah(botId, member.jid || ctx.sender, { hewan_json: json });
    } catch (e) {
      await db.rpg.tambah(botId, member.jid || ctx.sender, { money: k.harga }).catch(() => {});
      return balas(ctx, { pesan: T('sus.gagal_simpan', { err: e?.message || e }) });
    }

    const sesudah = await ambilMember(botId, ctx.sender);
    return balas(ctx, {
      pesan: T('sus.beli_sukses', {
        emoji: k.emoji, nama: k.nama, rarity: k.rarity, desc: k.desc,
        money: rupiah(sesudah?.money ?? 0), id: k.id,
      }),
    });
  }

  if (sub === 'pakai' || sub === 'equip' || sub === 'use') {
    const k = cariKarakter(ctx.args.slice(1).join(' '));
    if (!k) return balas(ctx, { pesan: T('sus.karakter_tidak_ada') });
    const { beli } = bacaKarakter(member);
    if (!beli.includes(k.id)) {
      return balas(ctx, { pesan: T('sus.belum_punya', { nama: k.nama, id: k.id, harga: rupiah(k.harga) }) });
    }
    const json = tulisKarakter(member, { beli, aktif: k.id });
    await db.rpg.ubah(botId, member.jid || ctx.sender, { hewan_json: json });
    return balas(ctx, { pesan: T('sus.aktif', { emoji: k.emoji, nama: k.nama, desc: k.desc }) });
  }

  if (sub === 'lepas' || sub === 'off' || sub === 'unequip') {
    const { beli } = bacaKarakter(member);
    const json = tulisKarakter(member, { beli, aktif: null });
    await db.rpg.ubah(botId, member.jid || ctx.sender, { hewan_json: json });
    return balas(ctx, { pesan: T('sus.lepas') });
  }

  return balas(ctx, { pesan: T('sus.format') });
}

/* ── handler utama ───────────────────────────────────────────────────────── */
module.exports = async function supersusHandler(ctx) {
  const T = typeof ctx.t === 'function' ? ctx.t : (k, v) => k;
  if (!ctx.isCmd) return false;

  const botId = Number(ctx.botData?.id || 0);
  if (!botId) return false;

  const cmd = String(ctx.command || '').toLowerCase();
  const p = ctx.botData?.prefix || '.';

  if (cmd === 'karakter') {
    pasangPengawas(botId);
    return handlerKarakter(ctx, p);
  }
  if (cmd !== 'sus' && cmd !== 'supersus') return false;

  pasangPengawas(botId);
  try { getClient(botId); } catch { /* klien mungkin belum siap */ }

  const ss = mesin(botId);
  if (typeof setBahasa === 'function') setBahasa(ctx.lang);
  const sub = String(ctx.args?.[0] || '').toLowerCase();
  const sender = ctx.sender;
  const jid = ctx.jid;
  const nama = String(ctx.pushName || digit(sender) || 'Pemain').slice(0, 24);

  switch (sub) {
    case '':
    case 'info':
    case 'help':
    case 'cara':
      return balas(ctx, { pesan: ss.info() });

    case 'buka':
    case 'open':
      if (!ctx.isGroup) return balas(ctx, { pesan: T('sus.lobi_grup') });
      return balas(ctx, await ss.bukaLobi(jid, sender, nama));

    case 'join':
    case 'gabung':
      if (!ctx.isGroup) return balas(ctx, { pesan: T('sus.join_grup') });
      return balas(ctx, await ss.gabung(jid, sender, nama));

    case 'keluar':
    case 'out':
      if (!ctx.isGroup) return balas(ctx, { pesan: T('sus.keluar_grup') });
      return balas(ctx, await ss.keluar(jid, sender));

    case 'mulai':
    case 'start':
      if (!ctx.isGroup) return balas(ctx, { pesan: T('sus.mulai_grup') });
      return balas(ctx, await ss.mulai(jid, sender, await bolehAdmin(ctx, sender)));

    case 'bunuh':
    case 'kill':
    case 'tembak':
    case 'shoot':
    case 'lindungi':
    case 'protect':
    case 'cek':
    case 'check': {
      if (ctx.isGroup) {
        return balas(ctx, { pesan: T('sus.aksi_malam_grup') });
      }
      const jenis = (sub === 'kill') ? 'bunuh'
        : (sub === 'shoot') ? 'tembak'
        : (sub === 'protect') ? 'lindungi'
        : (sub === 'check') ? 'cek'
        : sub;
      const nomor = angka(ctx.args?.[1]);
      if (!nomor) return balas(ctx, { pesan: T('sus.format_aksi', { p, sub }) });
      return balas(ctx, await ss.aksiMalam(jid, sender, jenis, nomor));
    }

    case 'vote': {
      if (!ctx.isGroup) return balas(ctx, { pesan: T('sus.vote_grup') });
      const nomor = angka(ctx.args?.[1]);
      if (!nomor) return balas(ctx, { pesan: T('sus.format_vote', { p }) });
      return balas(ctx, await ss.vote(jid, sender, nomor));
    }

    case 'skip':
      if (!ctx.isGroup) return balas(ctx, { pesan: T('sus.skip_grup') });
      return balas(ctx, await ss.skip(jid, sender));

    case 'status': {
      if (!ctx.isGroup) {
        const g = ss.gameDariPemain(sender);
        if (!g) return balas(ctx, { pesan: T('sus.bukan_pemain') });
        return balas(ctx, await ss.status(g.group));
      }
      return balas(ctx, await ss.status(jid));
    }

    case 'kartu':
      if (ctx.isGroup) return balas(ctx, { pesan: T('sus.kartu_grup') });
      return balas(ctx, { pesan: T('sus.kartu_otomatis') });

    case 'rusak':
    case 'sabotase': {
      if (ctx.isGroup) return balas(ctx, { pesan: T('sus.sabotase_grup') });
      return balas(ctx, await ss.rusak(sender));
    }

    case 'perbaiki':
    case 'fix': {
      if (ctx.isGroup) return balas(ctx, { pesan: T('sus.perbaikan_grup') });
      return balas(ctx, await ss.perbaiki(sender));
    }

    case 'tugas':
    case 'task': {
      if (ctx.isGroup) return balas(ctx, { pesan: T('sus.tugas_grup') });
      const no = ctx.args?.[1] ? angka(ctx.args[1]) : null;
      return balas(ctx, await ss.tugas(jid, sender, no));
    }

    case 'batal':
      if (!ctx.isGroup) return balas(ctx, { pesan: T('sus.batal_grup') });
      return balas(ctx, await ss.batal(jid, sender, await bolehAdmin(ctx, sender)));

    case 'stop': {
      if (!ctx.isGroup) return balas(ctx, { pesan: T('sus.stop_grup') });
      if (!(await bolehAdmin(ctx, sender))) {
        return balas(ctx, { pesan: T('sus.stop_forbidden', { p }) });
      }
      return balas(ctx, await ss.batal(jid, sender, true, T('sus.alasan_paksa'), true));
    }

    default:
      return balas(ctx, { pesan: T('sus.sub_unknown', { info: ss.info() }) });
  }
};
