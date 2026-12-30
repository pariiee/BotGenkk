'use strict';

/**
 * plugins/03-fun-rpg.js
 * Commands: profil, jodoh, suitpvp,
 *           mulaigiveaway, ikut, rollgiveaway, cekgiveaway, cekmenang, hapusgiveaway,
 *           rpg, daily, store, beli, inventory, pakai, topkoin
 */

const { rapikanError } = require('../../engine/pesanError');
const crypto = require('crypto');
const { db }   = require('../../engine/store');
const mess = require('../../config/mess');
const { isJlidUser, isUserJid, isLid, toPn, lidToPn, lidToPnAsync, participantJids } = require('../../engine/jid');
const { identitas, identitasDb, catatIdentitas, nomorAsli, usernameServer } = require('../../engine/identitas');
const { genThumbnail } = require('../../engine/thumbnail');

// ─── In-memory stores ────────────────────────────────────────────────────────
const tembakStore    = new Map(); // sender -> target jid
const giveawayStore  = new Map(); // groupJid -> { title, prize, host, participants: Set }
const suitGames      = new Map(); // roomId -> room object
const tictactoeGames = new Map(); // roomId -> game object
const dungeonRooms   = new Map(); // roomId -> dungeon room object
const koboyStore     = new Map(); // sender -> { penjahat, botId, expires }
const airdropStore   = new Map(); // sender -> { angka, botId, expires }
const hadiahStore    = new Map(); // `${botId}:${sender}` -> sesi 3 kotak

const DAILY_COOLDOWN  = 86400 * 1000;
const DAILY_REWARD    = 500;
const HEALTH_MAKS     = 100;
const KERJA_COOLDOWN  = 3600 * 1000;       // 1 jam
const MANCING_COOLDOWN = 30 * 60 * 1000;  // 30 menit
const HADIAH_COOLDOWN = 60 * 60 * 1000;   // 1 jam
const HADIAH_SELESAI  = 2 * 60 * 1000;    // sesi pilihan kedaluwarsa

const IKAN_TABLE = [
  { nama: 'Ikan Mas',       tier: 'Kecil',  min: 30,   max: 80,   emoji: '🐟', xp: 3  },
  { nama: 'Ikan Lele',      tier: 'Kecil',  min: 40,   max: 100,  emoji: '🐟', xp: 3  },
  { nama: 'Ikan Nila',      tier: 'Sedang', min: 100,  max: 200,  emoji: '🐠', xp: 6  },
  { nama: 'Ikan Gurame',    tier: 'Sedang', min: 150,  max: 280,  emoji: '🐠', xp: 7  },
  { nama: 'Ikan Tuna',      tier: 'Besar',  min: 300,  max: 500,  emoji: '🐡', xp: 12 },
  { nama: 'Ikan Salmon',    tier: 'Besar',  min: 350,  max: 600,  emoji: '🐡', xp: 13 },
  { nama: 'Ikan Arwana',    tier: 'Langka', min: 800,  max: 1500, emoji: '🦈', xp: 25 },
  { nama: 'Ikan Duyung',    tier: 'Langka', min: 1000, max: 2000, emoji: '🧜', xp: 30 },
  { nama: 'Sampah Plastik', tier: 'Sampah', min: 0,    max: 5,    emoji: '🗑️', xp: 0  },
];

// Bobot kemunculan berdasarkan tier
const IKAN_WEIGHTS = { Kecil: 40, Sedang: 30, Besar: 15, Langka: 5, Sampah: 10 };

const SUIT_WIN_MAP  = { batu: 'gunting', gunting: 'kertas', kertas: 'batu' };

const STORE_ITEMS = [
  { id: 1,  name: 'Pedang Kayu',   price: 200,   type: 'weapon', lv: 1, effect: '+5 ATK' },
  { id: 2,  name: 'Tameng Besi',   price: 350,   type: 'armor',  lv: 1, effect: '+4 DEF' },
  { id: 3,  name: 'Ramuan Health', price: 150,   type: 'potion', effect: '+50 Health' },
  { id: 4,  name: 'Buku Sihir',    price: 500,   type: 'magic',  effect: '+20 MP' },
  { id: 5,  name: 'Kunci Emas',    price: 1000,  type: 'special',effect: 'Buka kotak misteri' },
  { id: 6,  name: 'Pedang Besi',   price: 2500,  type: 'weapon', lv: 2, effect: '+10 ATK' },
  { id: 7,  name: 'Tameng Baja',   price: 3000,  type: 'armor',  lv: 2, effect: '+8 DEF' },
  { id: 8,  name: 'Pedang Baja',   price: 12000, type: 'weapon', lv: 3, effect: '+15 ATK' },
  { id: 9,  name: 'Tameng Titan',  price: 15000, type: 'armor',  lv: 3, effect: '+12 DEF' },
  { id: 10, name: 'Pedang Naga',   price: 60000, type: 'weapon', lv: 4, effect: '+20 ATK' },
  { id: 11, name: 'Tameng Naga',   price: 75000, type: 'armor',  lv: 4, effect: '+16 DEF' },
  // Minuman: satu-satunya cara beli energi pakai Money (regen tetap 1 poin / 2 menit).
  { id: 12, name: 'Kopi',           price: 250,   type: 'drink',  energi: 10, effect: '+10 Energi' },
  { id: 13, name: 'Susu Segar',     price: 600,   type: 'drink',  energi: 25, effect: '+25 Energi' },
  { id: 14, name: 'Minuman Energi', price: 1200,  type: 'drink',  energi: 50, effect: '+50 Energi' },
  // ── Senjata per kelas ─────────────────────────────────────────────────────
  // Level boleh sama antar kelas: gear yang kepasang nyimpen id itemnya,
  // jadi bisa ganti gaya bertarung tanpa turun level.
  { id: 15, name: 'Pedang Excalibur',    price: 180000,  type: 'weapon', lv: 5, kelas: 'fighter', effect: '+25 ATK' },
  { id: 16, name: 'Tongkat Merlin',      price: 180000,  type: 'weapon', lv: 5, kelas: 'sihir',   effect: '+25 ATK' },
  { id: 17, name: 'Buku Doa Suci',       price: 180000,  type: 'weapon', lv: 5, kelas: 'support', effect: '+25 ATK' },
  { id: 18, name: 'Pedang Titan',        price: 500000,  type: 'weapon', lv: 6, kelas: 'fighter', effect: '+32 ATK' },
  { id: 19, name: 'Tongkat Naga Api',    price: 500000,  type: 'weapon', lv: 6, kelas: 'sihir',   effect: '+32 ATK' },
  { id: 20, name: 'Buku Heal Agung',     price: 500000,  type: 'weapon', lv: 6, kelas: 'support', effect: '+32 ATK' },
  { id: 21, name: 'Pedang Dewa',         price: 1500000, type: 'weapon', lv: 7, kelas: 'fighter', effect: '+42 ATK' },
  { id: 22, name: 'Tongkat Zeus',        price: 1500000, type: 'weapon', lv: 7, kelas: 'sihir',   effect: '+42 ATK' },
  { id: 23, name: 'Buku Dewa Penyembuh', price: 1500000, type: 'weapon', lv: 7, kelas: 'support', effect: '+42 ATK' },
  // ── Jubah (slot armor) ────────────────────────────────────────────────────
  { id: 24, name: 'Jubah Pengelana',     price: 180000,  type: 'armor',  lv: 5, effect: '+20 DEF' },
  { id: 25, name: 'Jubah Sihir',         price: 500000,  type: 'armor',  lv: 6, effect: '+26 DEF' },
  { id: 26, name: 'Jubah Naga Suci',     price: 1500000, type: 'armor',  lv: 7, effect: '+34 DEF' },
];

// Harga jual balik ke toko: 60% harga beli, jadi selalu lebih rendah.
// Item boleh punya field `jual` sendiri kalau nanti butuh harga khusus.
const PERSEN_JUAL = 0.6;
const hargaJual = (item) => {
  const jual = Number(item.jual);
  if (jual > 0) return Math.round(jual);
  return Math.max(1, Math.round((Number(item.price) || 0) * PERSEN_JUAL));
};

// ─── Bahan mentah, craft, skill, penjara ─────────────────────────────────────
// Semua state baru (bahan, cooldown, skill, penjara) nempel di hewan_json yang
// UDAH ADA — jadi nol kolom DB baru. Kuncinya di bawah ini.
const KEY_BAHAN = 'bahan';   // { Batu: 3, Besi: 1, ... }
const KEY_CD    = 'cd';      // { tambang: <epoch ms boleh lagi>, copet: ..., ... }
const KEY_SKILL = 'skill';   // { atk, def, spd, hp }
const KEY_JAIL  = 'jail';    // <epoch ms bebas>, 0/kosong = bebas

/** Pilih acak berbobot dari list item yang punya `.w`. */
function pilihBobot(list) {
  const total = list.reduce((a, b) => a + (Number(b.w) || 0), 0);
  let r = Math.random() * total;
  for (const it of list) { r -= Number(it.w) || 0; if (r <= 0) return it; }
  return list[0];
}

// 3 spot grind bahan. Bedanya cuma tabelnya.
const SPOT_BAHAN = {
  tambang: { nama: '⛏️ Tambang', biaya: 20, xp: 8,
    isi: [ { n: 'Batu',    w: 45, min: 1, max: 5 },
           { n: 'Besi',    w: 30, min: 1, max: 3 },
           { n: 'Emas',    w: 18, min: 1, max: 2 },
           { n: 'Berlian', w: 7,  min: 1, max: 1 } ] },
  kebon:   { nama: (T) => T('rpg.kebon'),   biaya: 15, xp: 6,
    isi: [ { n: 'Padi',   w: 40, min: 2, max: 6 },
           { n: 'Jagung', w: 35, min: 1, max: 5 },
           { n: 'Cabai',  w: 20, min: 1, max: 3 },
           { n: 'Tebu',   w: 5,  min: 1, max: 2 } ] },
  tebang:  { nama: (T) => T('rpg.tebang'),  biaya: 15, xp: 6,
    isi: [ { n: 'Kayu',   w: 50, min: 2, max: 7 },
           { n: 'Bambu',  w: 35, min: 1, max: 5 },
           { n: 'Rotan',  w: 15, min: 1, max: 3 } ] },
};
const SPOT_COOLDOWN = 15 * 60 * 1000;

// Kejahatan: hadiah gede, tapi ada peluang gagal → hukuman (menit) di penjara.
const KEJAHATAN = {
  copet:  { nama: (T) => T('rpg.teks'),  biaya: 10, min: 50,   max: 400,  gagal: 0.45, hukuman: 5,  cooldown: 20 * 60 * 1000 },
  maling: { nama: (T) => T('rpg.teks_2'), biaya: 20, min: 200,  max: 1500, gagal: 0.50, hukuman: 10, cooldown: 45 * 60 * 1000 },
  rampok: { nama: '🔫 *R A M P O K*', biaya: 35, min: 800,  max: 5000, gagal: 0.55, hukuman: 20, cooldown: 2 * 60 * 60 * 1000 },
};

// Command yang diblokir waktu lagi di penjara (yang ngasih duit/bahan).
// Sisanya (profil, inventory, money, beli, repair, bebaskan) tetap jalan.
const CMD_RISIKO = new Set([
  'kerja', 'gajian', 'mancing', 'berburu', 'dungeon', 'adventure',
  'tambang', 'kebon', 'tebang', 'copet', 'maling', 'rampok',
  'bertarung', 'transfer', 'gacha', 'slot', 'coinflip', 'taruhan',
]);

// Resep craft: id = nomor item di STORE_ITEMS, bahan = { nama: jumlah }.
// Urut dari murah ke mahal biar `.craft` enak dibaca.
const RESEP = [
  { id: 1,  bahan: { Kayu: 3 } },
  { id: 3,  bahan: { Cabai: 2, Padi: 1 } },
  { id: 2,  bahan: { Besi: 2, Kayu: 2 } },
  { id: 6,  bahan: { Besi: 4, Batu: 3, Kayu: 2 } },
  { id: 7,  bahan: { Besi: 5, Batu: 4 } },
  { id: 4,  bahan: { Tebu: 3, Padi: 2 } },
  { id: 8,  bahan: { Besi: 8, Emas: 3, Rotan: 2 } },
  { id: 9,  bahan: { Besi: 10, Batu: 8, Bambu: 3 } },
  { id: 5,  bahan: { Emas: 5, Berlian: 1 } },
  { id: 10, bahan: { Berlian: 3, Emas: 10, Rotan: 5 } },
  { id: 11, bahan: { Berlian: 4, Emas: 12, Bambu: 5 } },
];

// Skill: 4 stat, beli pakai Money. Harga naik tiap level.
const SKILL_NAMA = { atk: (T) => T('rpg.attack'), def: (T) => T('rpg.defense'), spd: () => '💨 Speed', hp: (T) => T('rpg.health') };
const SKILL_MAKS = 100;
const biayaSkill = (lv) => 200 * (Number(lv) + 1);

/**
 * Hitung berapa level skill yang kebeli sekaligus.
 * Biaya naik tiap level, jadi dihitung satu-satu sampai uang habis / mentok maks.
 *   hitungBeliSkill(0, 10, 4400) → { target: 10, dapat: 4, biaya: 4400 }
 */
function hitungBeliSkill(lvAwal, jumlahMinta, uang) {
  const lv     = Math.max(0, Number(lvAwal) || 0);
  const target = Math.min(Math.max(1, Number(jumlahMinta) || 1), Math.max(0, SKILL_MAKS - lv));
  let biaya = 0, dapat = 0;
  for (let i = 0; i < target; i++) {
    const h = biayaSkill(lv + i);
    if (biaya + h > (Number(uang) || 0)) break;
    biaya += h; dapat++;
  }
  return { target, dapat, biaya };
}

// STORE_ITEMS nggak punya field emoji — ambil dari tipe-nya.
const EMOJI_ITEM = { weapon: '🗡️', armor: '🛡️', potion: '🧪', magic: '📕', special: '🔑', drink: '🥤' };
const emojiItem  = (it) => EMOJI_ITEM[(it || {}).type] || '📦';

// ─── Energi ──────────────────────────────────────────────────────────────────
// Energi = ongkos aktivitas grind. Regen otomatis, jadi nggak butuh `.tidur`.
const ENERGI_MAKS       = 100;
const ENERGI_REGEN_MENIT = 2;   // 1 poin / 2 menit

// regen cuma jalan saat ada command. Kalau nanti butuh energi "live",
// panggil energiSekarang() juga di `.profil`/`.rpg` (udah aman, cuma baca).
/** Nilai energi terkini (udah dihitung regen-nya) — TANPA nulis DB. */
function energiSekarang(member) {
  const menit = Math.max(0, (Date.now() - toEpochMs(member.last_energi)) / 60000);
  const naik  = Math.floor(menit / ENERGI_REGEN_MENIT);
  // Belum pernah ada jam regen (user lama) → anggap full, jangan hukum user lama.
  if (!member.last_energi) return ENERGI_MAKS;
  return Math.min(ENERGI_MAKS, (Number(member.energi) || 0) + naik);
}

/**
 * Gerbang energi: regen dulu, cek cukup, baru tulis DB sekali.
 * Return { ok, energi } — kalau ok:false, DB nggak disentuh.
 */
async function pakaiEnergi(botId, jid, member, biaya) {
  const energi = energiSekarang(member);
  if (energi < biaya) return { ok: false, energi, biaya };
  await updateMember(botId, jid, {
    energi: energi - biaya,
    last_energi: new Date().toISOString().slice(0, 19).replace('T', ' '),
    // read-modify-write, bukan `energi = energi - ?`. Dua command
    // barengan bisa bikin 1 poin hilang — nggak masalah buat RPG chat.
  });
  return { ok: true, energi: energi - biaya, biaya };
}

/** Pesan seragam kalau energi kurang. */
function pesanEnergiKurang(energi, biaya, T) {
  const kurang = biaya - energi;
  const menit  = Math.ceil(kurang * ENERGI_REGEN_MENIT);
  return (
    T('rpg.energi_kamu_cuma_butuh', { v1: (energi), v2: (ENERGI_MAKS), v3: (biaya) }) +
    T('rpg.istirahat_menit_biar_pulih', { v1: (menit), v2: (kurang) })
  );
}

/** Bar energi buat profil. */
function barEnergi(energi) {
  const isi = Math.round((energi / ENERGI_MAKS) * 10);
  return `${'█'.repeat(isi)}${'░'.repeat(10 - isi)} ${energi}/${ENERGI_MAKS}`;
}

// ─── Gear ────────────────────────────────────────────────────────────────────
const DUR_MAKS   = 100;
const BIAYA_REPAIR = 0.10;   // 10% harga item

/** Harga item store dengan type & lv tertentu — buat hitung biaya repair. */
function hargaGear(type, lv, itemId) {
  const id = Number(itemId) || 0;
  const item = (id > 0 ? STORE_ITEMS.find(i => i.id === id) : null)
    || STORE_ITEMS.find(i => i.type === type && i.lv === Number(lv));
  return item ? item.price : 0;
}

/** Biaya repair gear di level tertentu. 0 = nggak ada gear / level nggak dikenal. */
function biayaRepair(type, lv, itemId) {
  return Math.ceil(hargaGear(type, lv, itemId) * BIAYA_REPAIR);
}

/**
 * Baca argumen `.atm` / `.bank` jadi satu aksi. Pure — nggak nyentuh DB.
 *   []                    → { aksi: 'info' }
 *   ['100']               → { aksi: 'setor', jumlah: 100 }      (angka polos)
 *   ['all'] / ['semua']   → { aksi: 'setor', semua: true }
 *   ['simpan','100']      → { aksi: 'setor', jumlah: 100 }
 *   ['pull','100']        → { aksi: 'tarik', jumlah: 100 }
 *   ['pull','all']        → { aksi: 'tarik', semua: true }
 *   ngawur                → { aksi: 'bantuan' }
 */
function bacaAtm(args) {
  const a = (args[0] || '').toLowerCase();
  const b = (args[1] || '').toLowerCase();
  const semuaKata = w => w === 'all' || w === 'semua';

  if (!a || a === 'info' || a === 'saldo') return { aksi: 'info' };
  if (a === 'pull' || a === 'tarik' || a === 'ambil') {
    return semuaKata(b) ? { aksi: 'tarik', semua: true }
                        : { aksi: 'tarik', jumlah: parseInt(b, 10) };
  }
  // angka polos = setor. `.atm 100`
  if (/^\d+$/.test(a)) return { aksi: 'setor', jumlah: parseInt(a, 10) };
  if (semuaKata(a)) return { aksi: 'setor', semua: true };
  if (a === 'simpan' || a === 'setor' || a === 'taro') {
    return semuaKata(b) ? { aksi: 'setor', semua: true }
                        : { aksi: 'setor', jumlah: parseInt(b, 10) };
  }
  return { aksi: 'bantuan' };
}

// ─── Gear terpasang ──────────────────────────────────────────────────────────
// Level + durability disimpan di hewan_json.gear, bukan kolom baru.
// kalau nanti gear perlu query lintas-user (mis. "siapa paling banyak
// pedang naga"), pindah ke tabel `rpg_gear` (bot_id, jid, slot, lv, dur).

/** Level gear terpasang. 0 = belum punya. */
function gearLevel(member, slot) {
  const g = bacaGear(member)[slot];
  return g ? (Number(g.lv) || 0) : 0;
}

/** Durability gear terpasang. */
function gearDur(member, slot) {
  const g = bacaGear(member)[slot];
  return g ? (Number(g.dur) || 0) : 0;
}

/** Gear cuma nambah ATK/DEF kalau ada level DAN durability-nya belum habis. */
function gearAktif(member, slot) {
  return gearLevel(member, slot) > 0 && gearDur(member, slot) > 0;
}

/** Pasang/naikkan gear — mutasi objek `data` (hasil bacaJson). */
function pasangGear(data, slot, lv, dur, itemId) {
  const d    = Math.min(DUR_MAKS, Math.max(0, Number(dur) || 0));
  const lama = (data[KEY_GEAR] || {})[slot] || {};
  const id   = itemId != null ? (Number(itemId) || 0) : (Number(lama.it) || 0);
  const isi  = { lv: Number(lv) || 0, dur: d };
  if (id > 0) isi.it = id;
  data[KEY_GEAR] = { ...(data[KEY_GEAR] || {}), [slot]: isi };
}

/** Item gear yang sedang kepasang (null kalau belum punya / item lama tanpa id). */
function gearItem(member, slot) {
  const g = bacaGear(member)[slot];
  if (!g) return null;
  const id = Number(g.it) || 0;
  if (id > 0) return STORE_ITEMS.find(i => i.id === id) || null;
  return STORE_ITEMS.find(i => i.type === slot && i.lv === Number(g.lv)) || null;
}

/** Kurangi durability gear. Return dur baru (0 kalau udah habis/nggak ada gear). */
function kurangiDur(data, slot, kurang) {
  const g = (data[KEY_GEAR] || {})[slot];
  if (!g) return 0;
  const dur = Math.max(0, (Number(g.dur) || 0) - kurang);
  pasangGear(data, slot, g.lv, dur);
  return dur;
}

/** Teks gear buat profil/inventory. */
function statGear(member, slot, T) {
  const lv = gearLevel(member, slot);
  if (lv < 1) return T('rpg.belum_punya');
  const dur  = gearDur(member, slot);
  const it   = gearItem(member, slot);
  const nama = it ? it.name : (slot === 'weapon' ? T('rpg.senjata') : 'Armor');
  return dur > 0 ? `${nama} Lv.${lv} (dur ${dur}%)` : T('rpg.lv_rusak', { v1: (nama), v2: (lv) });
}

/** Baris gear yang baru berubah, buat ditempel ke pesan hasil pertarungan. */
function barisDur(data, slot, ikon, label, T) {
  const g = (data[KEY_GEAR] || {})[slot];
  if (!g) return '';
  return (Number(g.dur) || 0) > 0
    ? `\n${ikon} ${label} Lv.${g.lv} — dur *${g.dur}%*`
    : T('rpg.lv_rusak_perbaiki_repair', { v1: (label), v2: (g.lv) });
}

// ─── Inventory item (disimpan di hewan_json, schema sengaja ga diubah) ───────
// 1 kolom JSON, bukan tabel `inventory` baru. Pisah ke tabel kalau
// item udah perlu query lintas-user (mis. leaderboard pemilik item).
const KEY_ITEM = 'item';
const KEY_GEAR = 'gear';

/** Parse hewan_json → objek. Rusak/kosong → {}. */
function bacaJson(member) {
  try {
    const raw = member.hewan_json;
    if (!raw) return {};
    const obj = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return (obj && typeof obj === 'object' && !Array.isArray(obj))
      ? JSON.parse(JSON.stringify(obj))
      : {};
  } catch { return {}; }
}

/** Map item (id → jumlah) dari hewan_json. */
function bacaItem(member) {
  const inv = bacaJson(member)[KEY_ITEM];
  return (inv && typeof inv === 'object' && !Array.isArray(inv)) ? inv : {};
}

/** Map gear terpasang (weapon/armor → {lv, dur}) dari hewan_json. */
function bacaGear(member) {
  const g = bacaJson(member)[KEY_GEAR];
  return (g && typeof g === 'object' && !Array.isArray(g)) ? g : {};
}

/** Map bahan mentah (nama → jumlah) dari hewan_json. */
function bacaBahan(member) {
  const b = bacaJson(member)[KEY_BAHAN];
  return (b && typeof b === 'object' && !Array.isArray(b)) ? b : {};
}

/** Skill (atk/def/spd/hp) dari hewan_json — selalu 4 kunci, default 0. */
function bacaSkill(member) {
  const s = bacaJson(member)[KEY_SKILL];
  const out = { atk: 0, def: 0, spd: 0, hp: 0 };
  if (s && typeof s === 'object') {
    for (const k of Object.keys(out)) out[k] = Math.max(0, Math.min(SKILL_MAKS, Number(s[k]) || 0));
  }
  return out;
}

// ─── Penjara & cooldown (dua-duanya di hewan_json, nol kolom DB baru) ────────

/** Sisa waktu di penjara dalam ms. 0 = bebas. */
function sisaPenjara(member) {
  const bebas = Number(bacaJson(member)[KEY_JAIL]) || 0;
  return Math.max(0, bebas - Date.now());
}

function pesanPenjara(ms, p, T) {
  const m = Math.floor(ms / 60000);
  const d = Math.floor((ms % 60000) / 1000);
  return T('rpg.kamu_sedang_di_penjara', { v1: (m), v2: (d) }) +
    T('rpg.mau_keluar_sekarang_bayar', { v1: (p) });
}

/** Sisa cooldown command baru (disimpan di hewan_json.cd). */
function sisaCdJson(member, nama) {
  const cd = bacaJson(member)[KEY_CD] || {};
  return Math.max(0, (Number(cd[nama]) || 0) - Date.now());
}

/** Set cooldown command di objek `data` (hasil bacaJson) — mutasi. */
function setCdJson(data, nama, ms) {
  data[KEY_CD] = { ...(data[KEY_CD] || {}), [nama]: Date.now() + ms };
}

/** Level gear yang beneran dipakai di pertarungan: ada lv DAN durability > 0. */
function gearDipakai(member, slot) {
  return gearAktif(member, slot) ? gearLevel(member, slot) : 0;
}

// ─── XP threshold per level ───────────────────────────────────────────────────
function xpForLevel(level) {
  return level <= 0 ? 1 : level * 100;
}

// ─── Role berdasarkan level ───────────────────────────────────────────────────
function getRankByLevel(level) {
  if (level >= 50) return 'Legenda';
  if (level >= 40) return 'Master';
  if (level >= 30) return 'Expert';
  if (level >= 20) return 'Veteran';
  if (level >= 10) return 'Warrior';
  if (level >= 5)  return 'Fighter';
  if (level >= 1)  return 'Adventurer';
  return 'Newbie';
}

// ─── DB helpers ──────────────────────────────────────────────────────────────

/**
 * Konversi timestamp (ms) ke string DATETIME MySQL yang valid.
 * Kolom last_* di DB bertipe DATETIME — mysql2 akan nolak/rusak angka ms mentah.
 */
function toDbTime(ms) {
  if (ms === undefined || ms === null || ms === 0) return null;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return null;
  const p = (n) => String(n).padStart(2, '0');
  // UTC, bukan waktu lokal: pool MySQL memakai timezone +00:00, jadi local
  // WIB akan terbaca 7 jam di masa depan dan cooldown macet (koboy dkk).
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}

/**
 * Baca nilai last_* dari MySQL (bisa string DATETIME, Date, atau ms number legacy)
 * → return epoch ms. Kalau nggak bisa di-parse → 0.
 */
function toEpochMs(raw) {
  if (!raw) return 0;
  if (typeof raw === 'number') return raw > 1e12 ? raw : raw * 1000; // ms atau detik
  if (raw instanceof Date) return raw.getTime();
  const str = String(raw).replace(' ', 'T');
  const t = Date.parse(/Z|[+-]\d\d:?\d\d$/.test(str) ? str : str + 'Z');
  return Number.isNaN(t) ? 0 : t;
}

/**
 * Sisa cooldown dalam ms. lastRaw bisa string DATETIME / Date / ms.
 * Return <= 0 kalau udah boleh claim.
 */
function cdRemain(lastRaw, cooldownMs) {
  const last = toEpochMs(lastRaw);
  if (!last) return 0;
  return cooldownMs - (Date.now() - last);
}

/**
 * klaimBerkala(botId, jid, kolomWaktu, ambangMs, tambah, absolut) — klaim
 * ber-cooldown yang TIDAK bisa dobel saat dispam.
 *
 * Masalah pola lama: `cek last_x` di JS → hitung reward → `UPDATE`. Dua
 * request bersamaan dua-duanya lolos cek (last_x masih lama), dua-duanya
 * dapat reward. Cooldown 24 jam pun tidak menolong karena ceknya di memori.
 *
 * Solusinya satu UPDATE bersyarat: syarat cooldown jadi bagian WHERE, jadi
 * MySQL sendiri yang memutuskan pemenangnya. `affectedRows === 1` berarti
 * KITA yang menang; `0` berarti sudah ada yang klaim / belum lewat.
 *
 * `tambah`   = kolom yang NILAINYA DITAMBAH ke nilai sekarang (`money = money + ?`).
 *              Dipakai untuk reward. Aman dari lost-update.
 * `absolut`  = kolom yang NILAINYA DITIMPA (`xp = ?`, `level = ?`).
 *              Dipakai untuk hasil hitungan JS (calcXpLevel). Hanya boleh
 *              diisi kalau request ini yang menang — kalau tidak, nilai
 *              hitungan JS bisa menimpa perubahan request lain.
 *
 * PENTING: `xp` & `level` JANGAN masuk `tambah`. Mereka hasil `calcXpLevel`
 * (nilai absolut), bukan penambahan — dulu sempat saya masukkan ke `tambah`
 * dan `xp = xp + newXp` bikin XP dua kali lipat.
 *
 * # ponytail: satu query, tanpa transaksi terpisah. Cukup karena semua yang
 * perlu atomik sudah di dalam WHERE.
 */
const KOLOM_ANGKA = new Set(['money', 'lim', 'bank_money', 'healt', 'energi']);

async function klaimBerkala(botId, jid, kolomWaktu, ambangMs, tambah = {}, absolut = {}) {
  return db.rpg.klaimBerkala(botId, jid, { kolomWaktu, ambangMs, tambah, absolut });
}

/**
 * klaimBerEnergi(botId, jid, { kolomWaktu, ambangMs, biayaEnergi, energiMaks, energiBaru, tambah, absolut })
 * — klaim ber-cooldown YANG SEKALIGUS memotong energi, dalam SATU query.
 *
 * Kenapa terpisah dari klaimBerkala: handler ber-energi (mancing/berburu/kerja)
 * dulu memotong energi DULUAN (`pakaiEnergi`), baru update reward. Kalau reward
 * gagal (cooldown sudah lewat di request paralel), energi sudah terlanjur
 * terpotong tanpa imbalan. Menggabungkan semuanya jadi satu UPDATE menutup itu.
 *
 * Syarat energi & cooldown jadi bagian WHERE — MySQL yang memutuskan menang,
 * bukan JS. `affectedRows === 1` = kita dapat reward + energi terpotong
 * sekaligus; `0` = tidak ada yang berubah (energi kurang ATAU masih cooldown).
 *
 * Energi dihitung dengan regen seperti `energiSekarang()`, tapi nilai regen
 * dikirim pemanggil lewat `energiBaru` supaya rumus regen tetap satu tempat.
 *
 * # ponytail: dua query (hitung energi → UPDATE). Energi regen berbasis waktu,
 * jadi tidak ada lost-update nyata; yang penting cooldown tidak dobel.
 */
async function klaimBerEnergi(botId, jid, opsi) {
  return db.rpg.klaimBerEnergi(botId, jid, opsi);
}

/** Ambil atau buat row RPG member di DB */
async function getOrCreateMember(botId, jid, name) {
  if (!isUserJid(jid)) return undefined;    // grup/newsletter: nggak punya baris RPG (LID tetap boleh)
  await db.rpg.pastikan(botId, jid, name);
  return db.rpg.find(botId, jid);
}

/**
 * updateMoneyDelta(botId, jid, delta) — ganti money atomik di dalam SATU row.
 *
 * Dipakai oleh command yang hanya menyentuh satu akun (coinflip, slot, claim,
 * daily, dll). return { ok, money } — `ok:false` artinya saldo tidak cukup.
 *
 * KUNCI `money` dengan SELECT ... FOR UPDATE di transaksi supaya dua request
 * bersamaan tidak baca saldo yang sama dan dua-duanya lolos cek. Tanpa ini,
 * flood command yang baca-lalu-tulis duplikasi uang.
 *
 * # ponytail: getConnection() + BEGIN/COMMIT = 2 round-trip. Akali dengan
 * `UPDATE ... WHERE money + ? >= 0` kalau throughput penting.
 */
async function updateMoneyDelta(botId, jid, delta) {
  return db.rpg.ubahMoney(botId, jid, delta);
}

/**
 * transferMoney(botId, pengirim, penerima, nominal, potong = nominal) — pindah
 * uang antara dua akun dalam SATU transaksi dengan mengunci kedua baris.
 *
 * `potong` = nominal yang didebit dari pengirim (default sama dengan `nominal`).
 * Dipakai `.transfer` supaya pajak benar-benar dipotong: pengirim bayar
 * `potong`, penerima dapat `nominal`, selisihnya hangus sebagai pajak.
 *
 * Urutan kunci: JID pengirim DAN penerima diurutkan leksikografis supaya
 * dua transfer berlawanan (A→B dan B→A) tidak deadlock — InnoDB lock selalu
 * dalam urutan yang sama.
 */
async function transferMoney(botId, pengirim, penerima, nominal, potong = nominal) {
  return db.rpg.transferMoney(botId, pengirim, penerima, nominal, potong);
}

/**
 * transferLimit(botId, pengirim, penerima, nominal) — pindah kuota `lim` dari
 * satu member ke member lain dalam SATU transaksi, tanpa pajak.
 *
 * Sama seperti transferMoney: kedua baris dikunci dalam urutan JID terurut
 * supaya transfer berlawanan (A->B dan B->A) tidak deadlock.
 */
async function transferLimit(botId, pengirim, penerima, nominal) {
  return db.rpg.transferLimit(botId, pengirim, penerima, nominal);
}


// ── limit transfer harian ───────────────────────────────────────────────────
const TRANSFER_LIMIT_HARIAN = 15; // maksimal transfer per pengirim per hari (WIB)

/** Tanggal WIB hari ini (YYYY-MM-DD). DB server jalan di UTC, jadi digeser +7 jam. */
function hariWIB() {
  return new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
}

/** Jumlah transfer yang sudah dilakukan pengirim hari ini. */
async function hitungTransferHari(botId, jid) {
  return db.rpg.hitungTransferHari(botId, jid, hariWIB());
}

/** Catat transfer sukses: audit trail + dasar hitung limit harian. */
async function catatTransfer(botId, dari, ke, nominal, diterima, pajak) {
  return db.rpg.catatTransfer(botId, dari, ke, nominal, diterima, pajak, hariWIB());
}

/** Ambil row RPG member — TANPA auto-create. Return undefined kalau belum ada. */
async function findMember(botId, jid) {
  return db.rpg.find(botId, jid);
}

/** Update field RPG member. Value number utk kolom last_* otomatis dikonversi ke DATETIME string. */
async function updateMember(botId, jid, fields) {
  const isi = { ...fields };
  for (const k of Object.keys(isi)) {
    if (k.startsWith('last_') && typeof isi[k] === 'number') isi[k] = toDbTime(isi[k]);
  }
  return db.rpg.ubah(botId, jid, isi);
}

function formatNum(n) {
  return Number(n).toLocaleString('id-ID');
}

/**
 * Tambah XP + hitung level-up berantai (satu-satunya jalur nambah XP biar
 * konsisten). Balikin { member, newLevel, leveledUp, levelsGained }.
 */
// Satu-satunya rumus XP→level. Semua command yang nambah XP WAJIB lewat sini,
// supaya level-up berantai konsisten dan tidak ada user stranded (XP > threshold
// tapi level rendah) — bug yang pernah terjadi saat gacha nambah XP mentah.
function calcXpLevel(xp, level, gain) {
  xp    = (Number(xp) || 0) + gain;
  level = Number(level) || 1;
  while (xp >= xpForLevel(level)) {
    xp -= xpForLevel(level);
    level++;
  }
  return { xp, level };
}

async function applyXpGain(botId, jid, amount, extraFields = {}) {
  const m = await getOrCreateMember(botId, jid, null);
  const startLevel = Number(m.level) || 1;
  const { xp, level } = calcXpLevel(m.xp, startLevel, amount);
  await updateMember(botId, jid, { xp, level, ...extraFields });
  return { member: { ...m, xp, level }, newLevel: level, leveledUp: level > startLevel, levelsGained: level - startLevel };
}

// Nama entri bisa berupa string atau fungsi (T) => string. Jangan panggil buta.
function namaEntri(x, T) { return typeof x.nama === 'function' ? x.nama(T) : String(x.nama); }

// ─── Helper: satu handler buat 3 spot bahan (tambang/kebon/tebang) ───────────
// Bedanya cuma tabel SPOT_BAHAN — jadi nggak perlu 3 case yang isinya kembar.
async function galiBahan(ctx, kunci) {
  const T = typeof ctx.t === 'function' ? ctx.t : (k, v) => k;
  const { reply, botData, sender, pushName } = ctx;
  const p      = botData.prefix;
  const spot   = SPOT_BAHAN[kunci];
  const botId  = botData.id;
  const member = await getOrCreateMember(botId, sender, pushName);

  const sisaCd = sisaCdJson(member, kunci);
  if (sisaCd > 0) {
    const m = Math.floor(sisaCd / 60000);
    const d = Math.floor((sisaCd % 60000) / 1000);
    await reply(T('rpg.masih_sepi_balik_lagi', { v1: (namaEntri(spot, T)), v2: (m), v3: (d) }));
    return true;
  }

  const cukup = await pakaiEnergi(botId, sender, member, spot.biaya);
  if (!cukup.ok) { await reply(pesanEnergiKurang(cukup.energi, spot.biaya, T)); return true; }

  // 1–3 kali roll dari tabel berbobot
  const dapat = {};
  const roll  = Math.floor(Math.random() * 3) + 1;
  for (let i = 0; i < roll; i++) {
    const b = pilihBobot(spot.isi);
    const n = Math.floor(Math.random() * (b.max - b.min + 1)) + b.min;
    dapat[b.n] = (dapat[b.n] || 0) + n;
  }

  const data  = bacaJson(member);
  const bahan = bacaBahan(member);
  for (const [n, j] of Object.entries(dapat)) bahan[n] = (bahan[n] || 0) + j;
  data[KEY_BAHAN] = bahan;
  setCdJson(data, kunci, SPOT_COOLDOWN);

  const xpGet = spot.xp + (member.premium ? 2 : 0);
  const { xp, level } = calcXpLevel(member.xp, member.level || 1, xpGet);
  await updateMember(botId, sender, { xp, level, hewan_json: JSON.stringify(data) });

  let txt = T('rpg.hasil', { v1: (namaEntri(spot, T)) }) +
    Object.entries(dapat).map(([n, j]) => `• ${n} ×${j}`).join('\n') +
    `\n\n✨ XP: *+${xpGet}*`;
  if (level > (member.level || 1)) txt += T('rpg.level_up_level', { v1: (level), v2: (getRankByLevel(level)) });
  txt += T('rpg.energi_sisa', { v1: (cukup.energi) });
  await reply(txt);
  return true;
}

// ─── Helper: weighted random ikan ────────────────────────────────────────────
function pickIkan() {
  const tier = pilihBobot(Object.entries(IKAN_WEIGHTS).map(([t, w]) => ({ t, w }))).t;
  const pool = IKAN_TABLE.filter(i => i.tier === tier);
  return pool[Math.floor(Math.random() * pool.length)];
}
function renderTTTBoard(board) {
  const nums = ['1️⃣','2️⃣','3️⃣','4️⃣','5️⃣','6️⃣','7️⃣','8️⃣','9️⃣'];
  const cells = board.map((c, i) => c === '⬜' ? nums[i] : c);
  return `${cells[0]}${cells[1]}${cells[2]}\n${cells[3]}${cells[4]}${cells[5]}\n${cells[6]}${cells[7]}${cells[8]}`;
}

function checkTTTWinner(board) {
  const wins = [
    [0,1,2],[3,4,5],[6,7,8], // baris
    [0,3,6],[1,4,7],[2,5,8], // kolom
    [0,4,8],[2,4,6],         // diagonal
  ];
  for (const [a,b,c] of wins) {
    if (board[a] !== '⬜' && board[a] === board[b] && board[b] === board[c]) return board[a];
  }
  return board.includes('⬜') ? null : 'draw';
}

function getMentioned(ctx) {
  return ctx.msg.message?.extendedTextMessage?.contextInfo?.mentionedJid || [];
}

/**
 * Siapa yang dituju `.tf`/command sejenis.
 *
 * Urutan: mention asli (tag) -> nomor yang ditulis tangan (`@62812...` di teks,
 * di WhatsApp itu cuma teks biasa, bukan mention) -> orang yang pesannya dikutip.
 * Tanpa ini, `.tf @62812... 1000` selalu dianggap "tanpa target" walau orangnya
 * jelas ada di grup — keluhan "user tidak ditemukan padahal .me-nya level 1".
 * LID (`...@lid`) dipetakan ke nomor lewat engine/jid; kalau belum ketemu,
 * biarkan LID-nya (pemanggil yang memutuskan).
 */
async function lengkapiLid(client, jidGrup, lid) {
  try {
    const meta = await client.group.queryGroupMetadata(jidGrup);
    // participantJids() sekalian mengisi peta LID->nomor (lihat engine/jid).
    participantJids(meta?.participants || []);
  } catch { /* metadata tak tersedia — tetap coba cache yang ada */ }
  return lidToPn(lid);
}

function jidTarget(ctx, sisaArgs = []) {
  const info = ctx.msg?.message?.extendedTextMessage?.contextInfo
            || ctx.msg?.message?.imageMessage?.contextInfo || {};
  const tag = (info.mentionedJid || [])[0];
  if (tag) return lidToPn(tag);

  // WAJIB pakai '@' — angka polos di argumen adalah nominal, bukan nomor.
  const tok = sisaArgs.find((a) => /^@\d{7,15}$/.test(String(a)));
  if (tok) return toPn(tok.slice(1));

  const kutip = info.participant;
  if (kutip && kutip !== ctx.sender) return lidToPn(kutip);
  return null;
}

// ─── Helper: resolve mention jid (support LID) ───────────────────────────────
function resolveMentionNum(jid) {
  return jid.split('@')[0];
}

/**
 * formatNomor('60123456789') -> '+60 12-345-6789'
 * Nomor yang bentuknya nggak dikenal dibiarkan apa adanya (+angka), bukan
 * dipotong-potong jadi nomor palsu.
 */
function formatNomor(digits) {
  const n = String(digits || '').replace(/\D/g, '');
  if (/^62\d{9,12}$/.test(n)) return n.replace(/^62/, '+62 ').replace(/(\d{3})(\d{4})(\d{4})$/, '$1-$2-$3');
  if (/^60\d{8,10}$/.test(n)) return n.replace(/^60/, '+60 ').replace(/(\d{2})(\d{3})(\d{4})$/, '$1-$2-$3');
  if (/^65\d{8}$/.test(n))    return n.replace(/^65/, '+65 ').replace(/(\d{4})(\d{4})$/, '$1-$2');
  return n ? `+${n}` : '-';
}

module.exports = async function funRpgHandler(ctx) {
  const { command, args, reply, client, jid, sender, pushName, botData, isGroup, isCmd, body, msg, mentioned } = ctx;
  const T = typeof ctx.t === 'function' ? ctx.t : (k, v) => k;
  const p = botData.prefix;

  // ── Dungeon gass listener (non-command) ──────────────────────────────────
  if (!isCmd && isGroup) {
    const bodyLower = (body || '').toLowerCase().trim();
    if (bodyLower === 'gass') {
      const room = [...dungeonRooms.values()].find(r =>
        r.jid === jid && r.p1 === sender && r.state === 'WAITING'
      );
      if (room) {
        const botId  = botData.id;
        const players = [room.p1, room.p2, room.p3, room.p4].filter(Boolean);
        room.state = 'PLAYING';

        // Kirim pesan mulai
        const playerMentions = players.map(p => `@${resolveMentionNum(p)}`).join(', ');
        await client.message.send(jid,
          T('rpg.dungeon_dimulai_room_nplayer', { v1: (room.name), v2: (playerMentions) }),
          { mentions: players }
        );

        // Hitung battle setelah 5 detik
        setTimeout(async () => {
          try {
            const MONSTER_LIST = [
              { nama: 'Goblin',    hp: 50,  reward: { min: 200,  max: 500  }, xp: 10 },
              { nama: 'Orc',      hp: 80,  reward: { min: 400,  max: 800  }, xp: 18 },
              { nama: 'Troll',    hp: 120, reward: { min: 600,  max: 1200 }, xp: 28 },
              { nama: 'Dragon',   hp: 200, reward: { min: 1000, max: 2500 }, xp: 50 },
              { nama: 'Demon',    hp: 150, reward: { min: 800,  max: 2000 }, xp: 40 },
              { nama: 'Skeleton', hp: 60,  reward: { min: 250,  max: 600  }, xp: 12 },
            ];
            const monster  = MONSTER_LIST[Math.floor(Math.random() * MONSTER_LIST.length)];
            // Skill atk tim nambah peluang menang — biar `.skill` kerasa di dungeon.
            // monster nyerang 1×, jadi buff-nya ⅓ pasukan (def diabaikan,
            // dungeon lama juga nggak pakai def). Naikin kalau sekalian rombak dungeon.
            let skTim = 0;
            for (const pJid of [...new Set(players)]) {
              try { skTim += bacaSkill(await getOrCreateMember(botId, pJid, resolveMentionNum(pJid))).atk; } catch {}
            }
            const menang   = Math.random() < Math.min(0.9, 0.5 + (skTim / 3) / 500);
            const rewardKoin = menang
              ? Math.floor(Math.random() * (monster.reward.max - monster.reward.min + 1)) + monster.reward.min
              : 0;
            const rewardXp = menang ? monster.xp : Math.floor(monster.xp * 0.3);

            // Update semua player
            for (const pJid of players) {
              try {
                const pm = await getOrCreateMember(botId, pJid, resolveMentionNum(pJid));
                const { xp: newXp, level: newLevel } = calcXpLevel(pm.xp, pm.level || 1, rewardXp);
                await updateMember(botId, pJid, {
                  money:        (Number(pm.money) || 0) + rewardKoin,
                  xp:           newXp,
                  level:        newLevel,
                  last_dungeon: new Date().toISOString().slice(0, 19).replace('T', ' '),
                });
              } catch {}
            }

            dungeonRooms.delete(room.id);

            const resultTxt = menang
              ? T('rpg.menang_berhasil_mengalahkan_reward', { v1: (monster.nama), v2: (formatNum(rewardKoin)), v3: (rewardXp) })
              : T('rpg.kalah_terlalu_kuat_xp', { v1: (monster.nama), v2: (rewardXp) });

            await client.message.send(jid,
              T('rpg.hasil_dungeon_monster_hp', { v1: (room.name), v2: (monster.nama), v3: (monster.hp), v4: (resultTxt), v5: (playerMentions) }),
              { mentions: players }
            );
          } catch {}
        }, 5000);
        return true;
      }
    }
  }

  // ── Tictactoe move listener (non-command) ────────────────────────────────
  if (!isCmd && isGroup) {
    const moveNum = parseInt((body || '').trim(), 10);
    if (moveNum >= 1 && moveNum <= 9) {
      const room = [...tictactoeGames.values()].find(r =>
        r.jid === jid && (r.p1 === sender || r.p2 === sender) && r.status === 'playing'
      );
      if (room) {
        if (room.turn !== sender) {
          // Bukan gilirannya — abaikan diam-diam
        } else {
          const idx = moveNum - 1;
          if (room.board[idx] !== '⬜') {
            await reply(T('rpg.kotak_itu_sudah_diisi'));
          } else {
            const symbol = room.p1 === sender ? '❌' : '⭕';
            room.board[idx] = symbol;

            const winner = checkTTTWinner(room.board);
            if (winner) {
              tictactoeGames.delete(room.roomId);
              const m1 = resolveMentionNum(room.p1);
              const m2 = resolveMentionNum(room.p2);
              if (winner === 'draw') {
                await client.message.send(jid,
                  T('rpg.tictactoe_hasil_seri_permainan', { v1: (renderTTTBoard(room.board)) }),
                  { mentions: [room.p1, room.p2] }
                );
              } else {
                const winnerJid  = winner === '❌' ? room.p1 : room.p2;
                const winnerMention = resolveMentionNum(winnerJid);
                await client.message.send(jid,
                  T('rpg.tictactoe_hasil_menang_selamat', { v1: (renderTTTBoard(room.board)), v2: (winnerMention) }),
                  { mentions: [room.p1, room.p2] }
                );
              }
            } else {
              const nextTurn   = room.turn === room.p1 ? room.p2 : room.p1;
              room.turn        = nextTurn;
              const nextSymbol = room.p1 === nextTurn ? '❌' : '⭕';
              const nextMention = resolveMentionNum(nextTurn);
              await client.message.send(jid,
                T('rpg.tictactoe_ngiliran', { v1: (renderTTTBoard(room.board)), v2: (nextMention), v3: (nextSymbol) }),
                { mentions: [nextTurn] }
              );
            }
          }
        }
        return true;
      }
    }
  }

  // ── Suit jawaban listener (non-command) ──────────────────────────────────
  if (!isCmd && isGroup) {
    const bodyLower = (body || '').toLowerCase().trim();
    if (['batu', 'gunting', 'kertas'].includes(bodyLower)) {
      const EMOJI_MAP = { batu: '✊', gunting: '✌️', kertas: '✋' };
      const SUIT_WIN_MAP2 = { batu: 'gunting', gunting: 'kertas', kertas: 'batu' };

      // Cari room yang relevan di grup ini
      const room = [...suitGames.values()].find(r =>
        r.jid === jid && (r.p === sender || r.p2 === sender) && r.status === 'waiting'
      );
      if (room) {
        const isP1 = room.p === sender;
        if (isP1 && !room.pilih) {
          room.pilih = bodyLower;
          await reply(T('rpg.pilihanmu_sudah_dicatat_menunggu', { v1: (bodyLower), v2: (EMOJI_MAP[bodyLower]) }));
        } else if (!isP1 && !room.pilih2) {
          room.pilih2 = bodyLower;
          await reply(T('rpg.pilihanmu_sudah_dicatat_menunggu', { v1: (bodyLower), v2: (EMOJI_MAP[bodyLower]) }));
        }

        // Kalau keduanya sudah pilih, tentukan pemenang
        if (room.pilih && room.pilih2) {
          clearTimeout(room.timeoutId);
          suitGames.delete(room.roomId);

          const m1 = resolveMentionNum(room.p);
          const m2 = resolveMentionNum(room.p2);
          let resultTxt = T('rpg.hasil_suit');
          resultTxt += `@${m1} ${EMOJI_MAP[room.pilih]} ${room.pilih}\n`;
          resultTxt += `@${m2} ${EMOJI_MAP[room.pilih2]} ${room.pilih2}\n\n`;

          let pemenangSuit = null;
          if (room.pilih === room.pilih2) {
            resultTxt += T('rpg.seri_tidak_ada_yang');
          } else if (SUIT_WIN_MAP2[room.pilih] === room.pilih2) {
            pemenangSuit = room.p;
            resultTxt += T('rpg.menang', { v1: (m1) });
          } else {
            pemenangSuit = room.p2;
            resultTxt += T('rpg.menang', { v1: (m2) });
          }

          if (pemenangSuit) {
            try {
              const hadiahSuit = await applyXpGain(botData.id, pemenangSuit, 25);
              if (hadiahSuit) {
                resultTxt += `\n✨ Pemenang mendapat *+25 XP*`;
                if (hadiahSuit.leveledUp) resultTxt += ` dan naik ke level *${hadiahSuit.newLevel}*!`;
              }
            } catch (e) { console.warn('[suitpvp] XP gagal:', e.message); }
          }

          await client.message.send(jid, resultTxt,
            { mentions: [room.p, room.p2] }
          );
        }
        return true;
      }
    }
  }

  // ── Koboy jawaban listener (non-command) ────────────────────────────────
  if (!isCmd) {
    const bodyLower = (body || '').toLowerCase().trim();
    if (['kiri', 'kanan'].includes(bodyLower)) {
      const session = koboyStore.get(sender);
      if (session && Date.now() < session.expires) {
        koboyStore.delete(sender);
        const { penjahat, botId } = session;
        const now = Date.now();

        if (bodyLower === penjahat.sisi) {
          // Tembakan tepat sasaran — menang
          const member   = await getOrCreateMember(botId, sender, pushName);
          const newMoney = (Number(member.money) || 0) + penjahat.reward;
          await updateMember(botId, sender, { money: newMoney, last_koboy: now });
          await reply(
            T('rpg.koboy_tembakan_tepat') +
            T('rpg.kamu_menembak_ke_benar', { v1: (bodyLower) }) +
            T('rpg.berhasil_ditangkap', { v1: (penjahat.emoji), v2: (penjahat.nama) }) +
            `💰 Reward: *+${formatNum(penjahat.reward)}*\n` +
            `Total: *${formatNum(newMoney)}*\n\n` +
            T('rpg.koboy_kembali_patroli_dalam')
          );
        } else {
          // Tembakan meleset — tidak dapat reward, cooldown tetap jalan
          const member = await getOrCreateMember(botId, sender, pushName);
          await updateMember(botId, sender, { last_koboy: now });
          await reply(
            T('rpg.koboy_meleset') +
            T('rpg.kamu_menembak_ke_salah', { v1: (bodyLower) }) +
            T('rpg.berhasil_kabur', { v1: (penjahat.emoji), v2: (penjahat.nama) }) +
            T('rpg.tidak_ada_reward_koboy')
          );
        }
        return true;
      }
    }

    // ── Airdrop jawaban listener ─────────────────────────────────────────
    const angkaInput = parseInt((body || '').trim(), 10);
    if (!isNaN(angkaInput) && angkaInput >= 1 && angkaInput <= 10) {
      const session = airdropStore.get(sender);
      if (session && Date.now() < session.expires) {
        airdropStore.delete(sender);
        const { angka, botId } = session;
        const now    = Date.now();
        const member = await getOrCreateMember(botId, sender, pushName);

        if (angkaInput === angka) {
          // Tepat — reward besar
          const koinGet  = Math.floor(Math.random() * 1001) + 500; // 500–1500
          const newMoney = (Number(member.money) || 0) + koinGet;
          await updateMember(botId, sender, { money: newMoney, last_airdrop: now });
          await reply(
            T('rpg.airdrop_tepat') +
            T('rpg.angka_rahasia_kamu_benar', { v1: (angka) }) +
            `💰 Reward: *+${formatNum(koinGet)}*\n` +
            `Total: *${formatNum(newMoney)}*\n\n` +
            T('rpg.airdrop_berikutnya_dalam_jam')
          );
        } else {
          // Salah — reward kecil hiburan
          const koinGet  = Math.floor(Math.random() * 51) + 10; // 10–60
          const newMoney = (Number(member.money) || 0) + koinGet;
          const selisih  = Math.abs(angkaInput - angka);
          const hint     = selisih <= 2 ? T('rpg.hampir') : selisih <= 4 ? T('rpg.lumayan_dekat') : T('rpg.jauh_sekali');
          await updateMember(botId, sender, { money: newMoney, last_airdrop: now });
          await reply(
            T('rpg.airdrop_salah') +
            T('rpg.kamu_tebak_angka_rahasia', { v1: (angkaInput), v2: (angka) }) +
            `${hint}\n\n` +
            `💰 Hiburan: *+${formatNum(koinGet)}*\n` +
            `Total: *${formatNum(newMoney)}*\n\n` +
            T('rpg.airdrop_berikutnya_dalam_jam')
          );
        }
        return true;
      }
    }
  }

  // Pilihan hadiah bisa berupa angka polos: setelah .hadiah, user cukup ketik
  // 1 / 2 / 3. Hanya pemilik sesi aktif yang pesannya dialihkan ke case hadiah;
  // angka dari user lain atau di luar sesi tetap diproses plugin/game lain.
  if (!isCmd && isGroup && /^[123]$/.test(String(body || '').trim())) {
    const kunciAngkaHadiah = `${botData.id}:${sender}`;
    const sesiAngka = hadiahStore.get(kunciAngkaHadiah);
    if (sesiAngka?.expires > Date.now() && sesiAngka.jid === jid) {
      ctx = { ...ctx, isCmd: true, command: 'hadiah', args: [String(body).trim()] };
      return funRpgHandler(ctx);
    }
    if (sesiAngka) hadiahStore.delete(kunciAngkaHadiah);
  }

  if (!isCmd) return false;

  // Satu gerbang penjara: cuma command yang ngasih duit/bahan yang diblokir.
  // Lihat saldo, tas, toko, dan `.bebaskan` tetap jalan — biar bisa nebus diri.
  if (CMD_RISIKO.has(command)) {
    try {
      const mJail = await getOrCreateMember(botData.id, sender, pushName);
      const sisa  = sisaPenjara(mJail);
      if (sisa > 0) { await reply(pesanPenjara(sisa, p, T)); return true; }
    } catch { /* DB lagi rewel → biarin handler-nya yang ngeluh */ }
  }

  switch (command) {

    // ── jodoh ──────────────────────────────────────────────────────────────
    case 'hadiah': {
      const kunciHadiah = `${botData.id}:${sender}`;
      const subHadiah = String(args[0] || '').trim().toLowerCase();
      const sesiLama = hadiahStore.get(kunciHadiah);
      if (sesiLama && sesiLama.expires < Date.now()) hadiahStore.delete(kunciHadiah);
      const sesi = hadiahStore.get(kunciHadiah);

      try {
        // Memilih kotak hanya untuk pemilik sesi yang masih aktif.
        if (/^[123]$/.test(subHadiah)) {
          if (!sesi) {
            await reply(`❌ Tidak ada kotak hadiah aktif. Ketik *${p}hadiah* untuk mulai.`);
            return true;
          }
          hadiahStore.delete(kunciHadiah);
          const m = await getOrCreateMember(botData.id, sender, pushName);
          if (!m || Number(m.registered) !== 1) {
            await reply(`❌ Daftar RPG dulu dengan *${p}daftar* sebelum membuka hadiah.`);
            return true;
          }

          const pilihan = Number(subHadiah) - 1;
          const jackpot = sesi.pilihan[pilihan].jackpot;

          // Klaim cooldown SEBELUM menghitung/memberi hadiah. Hanya satu request
          // yang menang bila user mengklik beberapa kotak secara bersamaan.
          const klaimHadiah = await klaimBerkala(botData.id, sender, 'last_hadiah', HADIAH_COOLDOWN);
          if (!klaimHadiah) {
            await reply('⏳ Hadiah ini sudah diklaim atau cooldown 1 jam masih berjalan.');
            return true;
          }

          const dataHadiah = bacaJson(m);
          const fieldsHadiah = {};
          let teksHadiah;

          if (jackpot) {
            // Jackpot selalu gabungan money + XP besar.
            const money = 10000 + Math.floor(Math.random() * 10001); // 10.000–20.000
            const xp = 500 + Math.floor(Math.random() * 501);        // 500–1.000
            const xpBaru = calcXpLevel(m.xp, m.level || 1, xp);
            fieldsHadiah.money = (Number(m.money) || 0) + money;
            fieldsHadiah.xp = xpBaru.xp;
            fieldsHadiah.level = xpBaru.level;
            teksHadiah = `🎉 *JACKPOT!*\n🪙 +${formatNum(money)} money\n✨ +${formatNum(xp)} XP`;
            if (xpBaru.level > (Number(m.level) || 1)) teksHadiah += `\n🆙 Naik ke level *${xpBaru.level}*!`;
          } else {
            // Dua kotak lain: money/XP kecil atau item toko harga terjangkau.
            const roll = Math.random();
            if (roll < 0.45) {
              const money = 250 + Math.floor(Math.random() * 751); // 250–1.000
              fieldsHadiah.money = (Number(m.money) || 0) + money;
              teksHadiah = `🎁 Hadiah biasa: 🪙 +${formatNum(money)} money`;
            } else if (roll < 0.8) {
              const xp = 25 + Math.floor(Math.random() * 76);      // 25–100
              const xpBaru = calcXpLevel(m.xp, m.level || 1, xp);
              fieldsHadiah.xp = xpBaru.xp;
              fieldsHadiah.level = xpBaru.level;
              teksHadiah = `🎁 Hadiah biasa: ✨ +${formatNum(xp)} XP`;
              if (xpBaru.level > (Number(m.level) || 1)) teksHadiah += `\n🆙 Naik ke level *${xpBaru.level}*!`;
            } else {
              const kandidat = STORE_ITEMS.filter(i => i.type !== 'special' && i.type !== 'magic' && Number(i.price) <= 1000);
              const item = kandidat[Math.floor(Math.random() * kandidat.length)];
              const inv = bacaItem(m);
              inv[String(item.id)] = (Number(inv[String(item.id)]) || 0) + 1;
              dataHadiah[KEY_ITEM] = inv;
              teksHadiah = `🎁 Hadiah biasa: ${emojiItem(item)} *${item.name}* ×1`;
            }
          }

          // Cooldown sudah diklaim atomik di last_hadiah sebelum hadiah dihitung.
          fieldsHadiah.hewan_json = JSON.stringify(dataHadiah);
          await updateMember(botData.id, sender, fieldsHadiah);

          await client.message.send(jid,
            `📦 *Kotak ${pilihan + 1} dibuka!*\n\n${teksHadiah}\n\n⏳ Bisa main lagi 1 jam lagi.`,
            { mentions: [sender] }
          );
          return true;
        }

        if (subHadiah && subHadiah !== 'main' && subHadiah !== 'buka') {
          await reply(`Gunakan *${p}hadiah* untuk mulai, lalu ketik *1*, *2*, atau *3*.`);
          return true;
        }

        if (sesi) {
          await reply(`📦 Kotakmu masih aktif. Ketik *1*, *2*, atau *3* untuk memilih.`);
          return true;
        }

        const m = await getOrCreateMember(botData.id, sender, pushName);
        if (!m || Number(m.registered) !== 1) {
          await reply(`❌ Daftar RPG dulu dengan *${p}daftar* sebelum main hadiah.`);
          return true;
        }
        const sisaHadiah = Math.max(0, cdRemain(m.last_hadiah, HADIAH_COOLDOWN));
        if (sisaHadiah > 0) {
          const menit = Math.floor(sisaHadiah / 60000);
          const detik = Math.floor((sisaHadiah % 60000) / 1000);
          await reply(`⏳ Cooldown *.hadiah* masih *${menit} menit ${detik} detik*. Coba lagi nanti.`);
          return true;
        }

        // Satu dari tiga kotak adalah jackpot; posisinya diacak per sesi.
        const posisiJackpot = Math.floor(Math.random() * 3);
        hadiahStore.set(kunciHadiah, {
          botId: botData.id,
          jid,
          sender,
          pilihan: [0, 1, 2].map(i => ({ jackpot: i === posisiJackpot })),
          expires: Date.now() + HADIAH_SELESAI,
        });
        await client.message.send(jid,
          `🎁 *PILIH HADIAHmu!*\n\n` +
          `1️⃣ 📦\n2️⃣ 📦\n3️⃣ 📦\n\n` +
          `Ada *2 hadiah random* dan *1 JACKPOT* money + XP besar!\n` +
          `Ketik *1*, *2*, atau *3* untuk memilih.\n` +
          `_Sesi berakhir dalam 2 menit. Cooldown 1 jam setelah dibuka._`,
          { mentions: [sender] }
        );
        return true;
      } catch (e) {
        hadiahStore.delete(kunciHadiah);
        await reply(T('rpg.gagal', { v1: rapikanError(e) }));
        return true;
      }
    }

    case 'jodoh': {
      if (!isGroup) { await reply(mess.OnlyGroup); return true; }
      try {
        // Batas harian per user: owner/dev bebas, premium 5x, user biasa 3x.
        // Pencatatan disimpan di DB sehingga restart tidak memberi kuota gratis.
        // Klaim dilakukan SEBELUM memilih pasangan agar percobaan yang melewati
        // batas tidak menghabiskan kuota maupun mengirim mention.
        if (!ctx.isOwner && !ctx.isDev) {
          const batasJodoh = ctx.isPremium ? 5 : 3;
          const pemakaianJodoh = await db.usage.klaim(botData.id, sender, 'jodoh', batasJodoh);
          if (!pemakaianJodoh.ok) {
            await reply(
              `⏳ Batas *.jodoh* harian habis.\n` +
              `Pemakaian: *${pemakaianJodoh.jumlah}/${batasJodoh}x* · sisa *${pemakaianJodoh.sisa}x*.\n` +
              `Kuota direset pukul 00.00 WIB.${ctx.isPremium ? '' : '\nPremium mendapat 5x sehari.'}`
            );
            return true;
          }
        }

        const meta    = await client.group.queryGroupMetadata(jid);
        const others  = meta.participants.filter(m => {
          const num = m.phoneNumber || m.jid || '';
          return !num.includes(sender.split('@')[0]);
        });
        if (others.length === 0) { await reply(T('rpg.tidak_ada_member_lain')); return true; }
        const partnerP  = others[Math.floor(Math.random() * others.length)];
        const partnerJid = partnerP.phoneNumber || partnerP.jid;
        const compat    = Math.floor(Math.random() * 51) + 50;
        const emoji     = compat >= 90 ? T('rpg.pasangan_sempurna') : compat >= 70 ? T('rpg.cocok_banget') : T('rpg.lumayan_cocok');
        await client.message.send(jid,
          T('rpg.jodoh_hari_ini_nkompatibilitas', { v1: (resolveMentionNum(sender)), v2: (resolveMentionNum(partnerJid)), v3: (compat), v4: (emoji) }),
          { mentions: [sender, partnerJid] }
        );
      } catch (e) { await reply(T('rpg.gagal_mencari_jodoh', { v1: (rapikanError(e)) })); }
      return true;
    }

    // ── tembak ────────────────────────────────────────────────────────────
    case 'tembak': {
      const mentioned = getMentioned(ctx);
      if (!mentioned[0]) { await reply(T('rpg.penggunaan_tembak_target', { v1: (p) })); return true; }
      const target = mentioned[0];
      tembakStore.set(sender, target);
      await client.message.send(jid,
        T('rpg.menembak_hati_napa_kamu', { v1: (pushName), v2: (resolveMentionNum(target)), v3: (p), v4: (p) }),
        { mentions: [target] }
      );
      return true;
    }

    // ── terima ────────────────────────────────────────────────────────────
    case 'terima': {
      const shooter = [...tembakStore.entries()].find(([, t]) => t === sender)?.[0];
      if (!shooter) { await reply(T('rpg.tidak_ada_yang_menembak')); return true; }
      tembakStore.delete(shooter);
      await client.message.send(jid,
        T('rpg.menerima_tembakan_dari_nselamat', { v1: (pushName), v2: (resolveMentionNum(shooter)) }),
        { mentions: [shooter, sender] }
      );
      return true;
    }

    // ── tolak ─────────────────────────────────────────────────────────────
    case 'tolak': {
      const shooter = [...tembakStore.entries()].find(([, t]) => t === sender)?.[0];
      if (!shooter) { await reply(T('rpg.tidak_ada_yang_menembak')); return true; }
      tembakStore.delete(shooter);
      await client.message.send(jid,
        T('rpg.menolak_tembakan_dari_nmaaf', { v1: (pushName), v2: (resolveMentionNum(shooter)) }),
        { mentions: [shooter, sender] }
      );
      return true;
    }

    // ── confess ───────────────────────────────────────────────────────────
    case 'confess': {
      const mentioned = getMentioned(ctx);
      const msg       = args.filter(a => !a.startsWith('@')).join(' ');
      if (!mentioned[0] || !msg) { await reply(T('rpg.penggunaan_confess_target_pesan', { v1: (p) })); return true; }
      const target = mentioned[0];
      await client.message.send(jid,
        T('rpg.confess_anonim_nuntuk', { v1: (resolveMentionNum(target)), v2: (msg) }),
        { mentions: [target] }
      );
      return true;
    }

    // ── kapan ─────────────────────────────────────────────────────────────
    case 'kapan': {
      const things  = ['nikah', 'wisuda', T('rpg.dapat_kerja'), T('rpg.beli_rumah'), T('rpg.dapat_jodoh'), 'sukses'];
      const answers = ['Minggu depan InsyaAllah', 'Bulan depan', T('rpg.tahun_ini'), T('rpg.tahun_lagi'), 'Segera', T('rpg.rahasia_allah')];
      const thing   = args.join(' ') || things[Math.floor(Math.random() * things.length)];
      const ans     = answers[Math.floor(Math.random() * answers.length)];
      await reply(T('rpg.kapan_njawaban', { v1: (thing), v2: (ans) }));
      return true;
    }

    // ─────────────────────────────────────────────────────────────────────
    // GIVEAWAY
    // ─────────────────────────────────────────────────────────────────────

    case 'mulaigiveaway': {
      if (!isGroup) { await reply(mess.OnlyGroup); return true; }
      if (giveawayStore.has(jid)) { await reply(T('rpg.sudah_ada_giveaway_aktif')); return true; }
      const [prize, ...titleParts] = args;
      const title = titleParts.join(' ') || T('rpg.hadiah_spesial');
      if (!prize) { await reply(T('rpg.penggunaan_mulaigiveaway_hadiah_judul', { v1: (p) })); return true; }
      giveawayStore.set(jid, { title, prize, host: sender, participants: new Set() });
      await client.message.send(jid,
        T('rpg.giveaway_dimulai_njudul_nhadiah', { v1: (title), v2: (prize), v3: (resolveMentionNum(sender)), v4: (p) }),
        { mentions: [sender] }
      );
      return true;
    }

    case 'ikut': {
      if (!giveawayStore.has(jid)) { await reply(T('rpg.belum_ada_giveaway_aktif', { v1: (p) })); return true; }
      const gw = giveawayStore.get(jid);
      if (gw.participants.has(sender)) { await reply(T('rpg.kamu_sudah_terdaftar')); return true; }
      gw.participants.add(sender);
      await reply(T('rpg.berhasil_ikut_giveaway_ntotal', { v1: (pushName), v2: (gw.participants.size) }));
      return true;
    }

    case 'rollgiveaway': {
      const gw = giveawayStore.get(jid);
      if (!gw) { await reply(T('rpg.tidak_ada_giveaway_aktif')); return true; }
      const participants = [...gw.participants];
      if (participants.length === 0) { await reply(T('rpg.tidak_ada_peserta_giveaway')); return true; }
      const winner = participants[Math.floor(Math.random() * participants.length)];
      gw.winner = winner;
      await client.message.send(jid,
        T('rpg.pemenang_giveaway_njudul_nhadiah', { v1: (gw.title), v2: (gw.prize), v3: (resolveMentionNum(winner)) }),
        { mentions: [winner, gw.host] }
      );
      return true;
    }

    case 'cekgiveaway': {
      const gw = giveawayStore.get(jid);
      if (!gw) { await reply(T('rpg.tidak_ada_giveaway_aktif')); return true; }
      await reply(
        T('rpg.info_giveaway_njudul_nhadiah', { v1: (gw.title), v2: (gw.prize), v3: (gw.participants.size), v4: (gw.winner ? `@${resolveMentionNum(gw.winner)}` : 'Belum diroll') })
      );
      return true;
    }

    case 'cekmenang': {
      const gw = giveawayStore.get(jid);
      if (!gw || !gw.winner) { await reply(T('rpg.belum_ada_pemenang')); return true; }
      await client.message.send(jid,
        T('rpg.pemenang_giveaway_adalah', { v1: (gw.title), v2: (resolveMentionNum(gw.winner)) }),
        { mentions: [gw.winner] }
      );
      return true;
    }

    case 'hapusgiveaway': {
      if (!giveawayStore.has(jid)) { await reply(T('rpg.tidak_ada_giveaway_aktif')); return true; }
      giveawayStore.delete(jid);
      await reply(T('rpg.giveaway_dihapus'));
      return true;
    }

    // ─────────────────────────────────────────────────────────────────────
    // PROFIL
    // ─────────────────────────────────────────────────────────────────────

    case 'profil':
    case 'profile':
    case 'me': {
      try {
        // Target: reply pesan → sender pesan itu; mention → yang di-tag; default → diri sendiri
        let target = sender;
        let mentionJid = target;   // bentuk asli (LID/nomor) buat mention di grup
        const quotedP = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
        const quotedSenderP = msg.message?.extendedTextMessage?.contextInfo?.participant;
        if (quotedSenderP) { target = quotedSenderP; mentionJid = quotedSenderP; }
        else if (mentioned?.[0]) { target = mentioned[0]; mentionJid = mentioned[0]; }

        const isSelf = target === sender;

        // LID itu bukan nomor telepon (14 digit acak). Kalau dipaksa tampil,
        // nomornya jadi palsu (mis. 659668-8927-9735). Peta dulu ke nomor asli;
        // kalau WhatsApp belum kasih pasangannya, LID tetap dipakai sebagai
        // identitas (data member kebaca), tapi nomornya disembunyikan.
        const lidAsli = isLid(target) ? target : null;
        let targetPn = target;
        if (isLid(targetPn)) targetPn = lidToPn(targetPn);
        if (isLid(targetPn)) targetPn = await lidToPnAsync(client, targetPn);
        // Masih LID? Cek store kontak zapo — nomor asli hasil sinkron kontak.
        if (isLid(targetPn)) {
          const pnKontak = nomorAsli(botData.id, targetPn);
          if (pnKontak) targetPn = pnKontak;
        }
        if (!isUserJid(targetPn)) {
          await reply(T('rpg.user_tidak_valid'));
          return true;
        }
        target = targetPn;
        const adaNomor = !isLid(target);
        // Nomor baru ketahuan? Rapikan baris member LID lama.
        if (lidAsli && adaNomor) {
          try { await db.rpg.gabungLid(botData.id, lidAsli, target); } catch { /* bukan fatal */ }
        }

        // Kalau yang di-reply/di-tag adalah bot-nya sendiri → bukan member
        const botPhone = (botData.bot_number || '').replace(/\D/g, '');
        if (!isSelf && target.split('@')[0].split(':')[0] === botPhone) {
          await reply(T('rpg.itu_akun_bot_nya'));
          return true;
        }
        let m;
        if (isSelf) {
          m = await getOrCreateMember(botData.id, target, pushName);
        } else {
          m = await findMember(botData.id, target);
        }
        // Satu guard buat dua jalur: LID yang belum ke-petakan ke nomor juga
        // balik `undefined` dari getOrCreateMember.
        if (!m) {
          await reply(isSelf
            ? T('rpg.profil_lu_belum_kebaca')
            : T('rpg.user_belum_terdaftar_orangnya', { v1: (adaNomor ? '@' + resolveMentionNum(target) : 'itu') }));
          return true;
        }
        // Auto-repair: kalau XP numpuk > threshold (bug lama gacha), langsung
        // level-up & sisakan XP yang bener
        let xp    = Number(m.xp) || 0;
        let level = Number(m.level) || 1;
        let leveledUp = false;
        while (xp >= xpForLevel(level)) {
          xp -= xpForLevel(level);
          level++;
          leveledUp = true;
        }
        if (leveledUp) {
          await updateMember(botData.id, target, { xp, level });
          m.xp = xp; m.level = level;
        }
        const phone   = target.split('@')[0].split(':')[0];
        const numFmt  = adaNomor ? formatNomor(phone) : T('rpg.tersembunyi_whatsapp');
        // Username resmi: pakai yang dikirim WhatsApp di pesan ini, lalu tabel
        // identitas, lalu store kontak, terakhir tanya server (maks 3 detik).
        const jidCari  = adaNomor ? target : (lidAsli || target);
        const infoId   = identitas(botData.id, jidCari);
        const tersimpan = await identitasDb(botData.id, jidCari);
        const username = (target === sender ? ctx.senderUsername : null)
          || tersimpan?.username
          || infoId?.username
          || (target === sender ? await usernameServer(client, target) : null);
        if (username || infoId?.nama) {
          catatIdentitas(botData.id, { jid: target, lid: lidAsli, username, nama: infoId?.nama });
        }
        const xpNeeded = xpForLevel(Number(m.level));
        const rank    = getRankByLevel(Number(m.level));

        // Format tanggal
        const fmtDate = (d) => {
          if (!d) return '-';
          const dt = new Date(d);
          return `${dt.getDate().toString().padStart(2,'0')}/${(dt.getMonth()+1).toString().padStart(2,'0')}/${dt.getFullYear()}`;
        };

        // Label role diambil dari SATU sumber yang sama dengan `.limit` dan
        // `.menu` (config/mess.js roleLabel: Developer/Owner/Unreal/Basic).
        // Dulu `.me` punya peta sendiri (Premium/Free) sehingga tampil beda
        // dengan `.limit` untuk user yang sama.
        const labelRole = mess.roleLabel[ctx.role] || mess.roleLabel.user;
        // Sama seperti `.limit`: role selain user tidak dipotong limit, jadi
        // tampilkan tak terbatas. Tanpa ini `.me` menunjukkan angka mentah
        // dari DB (mis. 20) padahal `.limit` bilang tak terbatas.
        const skipLim = ctx.role !== 'user';
        const labelLimit = skipLim ? '∞' : String(m.lim ?? 0);

        const txt =
          `┌─⊷ PROFILE${isSelf ? '' : ` — @${resolveMentionNum(mentionJid)}`}\n` +
          `┃👤 • Name: ${m.name || (isSelf ? pushName : 'member')}\n` +
          (isSelf ? `┃🎖️ • Role: ${labelRole}\n` : '') +
          `┃📞 • Number: ${numFmt}\n` +
          (username ? T('rpg.username', { v1: (username) }) : '') +
          (adaNomor ? `┃🔗 • Link: https://wa.me/${phone}\n` : `┃🆔 • ID WA: ${phone}\n`) +
          `└──────────────\n\n` +
          `┌─⊷ RPG INFO\n` +
          T('rpg.level', { v1: (m.level) }) +
          `┃🔰 • Rank: ${rank}\n` +
          `┃✨ • XP: ${formatNum(m.xp)} / ${formatNum(xpNeeded)}\n` +
          `┃💰 • Money: ${formatNum(m.money)}\n` +
          `┃💎 • Limit: ${labelLimit}\n` +
          `└──────────────\n\n` +
          `┌─⊷ STAT & GEAR\n` +
          T('rpg.health_100', { v1: (Number(m.healt) || 0) }) +
          `┃⚡ • Energi: ${barEnergi(energiSekarang(m))}\n` +
          T('rpg.senjata_2', { v1: (statGear(m, 'weapon', T)) }) +
          T('rpg.armor', { v1: (statGear(m, 'armor', T)) }) +
          `┃🏦 • Bank: ${formatNum(m.bank_money || 0)}\n` +
          T('rpg.kerja', { v1: (m.job ? `${m.job} (${Number(m.jobexp) || 0}%)` : 'Belum melamar') }) +
          (() => { const s = bacaSkill(m); return (s.atk + s.def + s.hp) > 0
            ? T('rpg.skill_atk_def_hp', { v1: (s.atk), v2: (s.def), v3: (s.hp) }) : ''; })() +
          (sisaPenjara(m) > 0
            ? T('rpg.penjara_menit_lagi', { v1: (Math.ceil(sisaPenjara(m) / 60000)) }) : '') +
          `└──────────────\n\n` +
          `┌─⊷ STATUS\n` +
          `┃📌 • Registered: ${m.registered ? 'Yes' : 'No'}\n` +
          `┃⭐ • Premium: ${m.premium ? 'Yes' : 'No'}\n` +
          `┃⏳ • Premium Expired: ${fmtDate(m.premium_expired)}\n` +
          `┃🕐 • Last Claim: ${fmtDate(m.last_claim)}\n` +
          `└──────────────`;

        // Kirim sebagai GAMBAR kartu profil; caption tetap teks profil yang
        // sama seperti sebelumnya. Kalau render gagal, jatuh kembali ke teks.
        //
        // Mention: zapo membaca `contextInfo.mentionedJids` (bukan `mentions`),
        // dan teks harus memuat "@<nomor>" supaya tag biru tampil.
        const contextInfo = isSelf ? undefined : { mentionedJids: [mentionJid] };
        let terkirim = false;
        try {
          const { renderProfile } = await import('../../profileCard.mjs');

          // Foto profil WA. Kualitas "image" dulu; kalau ditolak privasi,
          // coba "preview" (lebih kecil) dan bentuk jid asli (LID).
          // Adapter engine menormalkan hasil jadi STRING url (atau null),
          // bukan objek `{ url }`. Keduanya diterima di sini supaya tidak
          // rusak kalau bentuknya berubah lagi.
          let avatar;
          for (const [id, tipe] of [[target, 'image'], [mentionJid, 'image'], [target, 'preview']]) {
            try {
              const pp = await client.profile.getProfilePicture(id, tipe);
              const url = typeof pp === 'string' ? pp : pp?.url;
              if (!url) continue;
              const r = await fetch(url, { signal: AbortSignal.timeout(4000) });
              if (r.ok) { avatar = Buffer.from(await r.arrayBuffer()); break; }
            } catch { /* foto disembunyikan atau tidak ada */ }
          }
          if (!avatar) console.log('[me] foto profil tidak tersedia, pakai inisial');

          const png = await renderProfile({
            avatar,
            name: String(m.name || (isSelf ? pushName : 'member') || 'member'),
            number: numFmt,
            username,
            role: isSelf ? labelRole : undefined,   // role cuma untuk profil sendiri
            level: m.level,
            rank,
            xp: Number(m.xp) || 0,
            xpNeeded,
            money: m.money,
            bank: m.bank_money,
            limit: labelLimit,
            health: Math.min(HEALTH_MAKS, Math.max(0, Number(m.healt) || 0)),
            energy: Number(energiSekarang(m)) || 0,
            weapon: statGear(m, 'weapon', T),
            armor: statGear(m, 'armor', T),
            job: m.job ? `${m.job} (${Number(m.jobexp) || 0}%)` : 'Pengangguran',
            registered: !!m.registered,
            premium: !!m.premium,
            premiumExpired: fmtDate(m.premium_expired),
            lastClaim: fmtDate(m.last_claim),
          });

          // Thumbnail kecil: dipakai WhatsApp sebagai pratinjau sebelum
          // gambar penuh selesai diunduh. Tanpa ini bubble-nya kosong abu-abu
          // di beberapa klien. Sama seperti plugin media lain di proyek ini.
          let thumb = null;
          try { thumb = await genThumbnail(png, 'image/png', 72); } catch { /* opsional */ }

          await client.message.send(jid, {
            type: 'image',
            media: png,
            mimetype: 'image/png',
            caption: txt,          // caption tetap teks profil lama
            ...(thumb ? { jpegThumbnail: thumb } : {}),
            ...(contextInfo ? { contextInfo } : {}),
          });
          terkirim = true;
        } catch (e) {
          console.warn('[me] render kartu gagal, kirim teks:', e.message);
        }

        if (!terkirim) {
          if (isSelf) await reply(txt);
          else await client.message.send(jid, { text: txt, contextInfo });
        }
      } catch (e) {
        await reply(T('rpg.gagal_load_profil', { v1: (rapikanError(e)) }));
      }
      return true;
    }

    // ─────────────────────────────────────────────────────────────────────
    // RPG
    // ─────────────────────────────────────────────────────────────────────

    case 'rpg': {
      try {
        const m    = await getOrCreateMember(botData.id, sender, pushName);
        const rank = getRankByLevel(Number(m.level));
        await reply(
          T('rpg.profil_rpg') +
          T('rpg.nama', { v1: (pushName) }) +
          T('rpg.level_2', { v1: (m.level), v2: (rank) }) +
          `XP     : ${formatNum(m.xp)}/${formatNum(xpForLevel(Number(m.level)))}\n` +
          `Money  : ${formatNum(m.money)} 🪙\n` +
          `Limit  : ${m.lim}\n` +
          `─── STAT ───\n` +
          T('rpg.health_100_2', { v1: (Number(m.healt) || 0) }) +
          `⚡ Energi : ${barEnergi(energiSekarang(m))}\n` +
          T('rpg.senjata_3', { v1: (statGear(m, 'weapon', T)) }) +
          T('rpg.armor_2', { v1: (statGear(m, 'armor', T)) }) +
          `🏦 Bank   : ${formatNum(m.bank_money || 0)}\n` +
          T('rpg.kerja_2', { v1: (m.job ? `${m.job} (${Number(m.jobexp) || 0}%)` : 'Belum melamar') })
        );
      } catch (e) { await reply(T('rpg.gagal', { v1: (rapikanError(e)) })); }
      return true;
    }

    case 'claim':
    case 'daily': {
      try {
        const botId = botData.id;
        const m = await getOrCreateMember(botId, sender, pushName);
        if (!m) { await reply(T('rpg.user_tidak_valid')); return true; }

        // Cek ramah di JS dulu: kalau masih cooldown, tidak perlu hit DB lagi.
        const sisaCd = cdRemain(m.last_claim, DAILY_COOLDOWN);
        if (sisaCd > 0) {
          const remaining = Math.ceil(sisaCd / 3600000);
          await reply(T('rpg.kamu_sudah_klaim_hari', { v1: (remaining) }));
          return true;
        }

        // Premium tier: reward 2x + bonus lebih besar + limit +50
        const isPrem = ctx.isPremium || false;
        const base   = isPrem ? DAILY_REWARD * 2 : DAILY_REWARD;
        const bonus  = isPrem
          ? Math.floor(Math.random() * 500) + 200
          : Math.floor(Math.random() * 200);
        const total  = base + bonus;

        // UPDATE bersyarat: syarat cooldown jadi bagian WHERE. Kalau dua
        // request datang bersamaan, hanya SATU yang affectedRows=1 — yang
        // lain tidak dapat reward. Ini pengganti cek-di-JS yang bisa dobel.
        const dapat = await klaimBerkala(botId, sender, 'last_claim', DAILY_COOLDOWN,
          { money: total, ...(isPrem ? { lim: 50 } : {}) });
        if (!dapat) {
          await reply(T('rpg.kamu_sudah_klaim_hari_2'));
          return true;
        }

        const sesudah = await findMember(botId, sender);
        const premTag = isPrem ? '\n⭐ *Bonus Premium aktif!*' : '';
        await reply(
          T('rpg.daily_claim', { v1: (premTag) }) +
          `+${base} base\n` +
          `+${bonus} bonus\n` +
          (isPrem ? `+50 limit\n` : '') +
          `\nTotal: ${formatNum(sesudah?.money ?? total)} 🪙\nLimit: ${sesudah?.lim ?? '-'}`
        );
      } catch (e) { await reply(T('rpg.gagal', { v1: (rapikanError(e)) })); }
      return true;
    }

    case 'store': {
      const barisItem = item =>
        `${item.id}. *${item.name}* 🛒 ${formatNum(item.price)} 🪙 · 💵 ${formatNum(hargaJual(item))} 🪙\n   ${item.effect}` +
        `${item.lv ? ` _(gear Lv.${item.lv})_` : ''}` +
        `${item.kelas ? ` _(kelas: ${item.kelas})_` : ''}`;
      const grup = [
        [T('rpg.senjata_fighter_pedang_sihir'), i => i.type === 'weapon'],
        [T('rpg.armor_jubah'), i => i.type === 'armor'],
        [T('rpg.ramuan_sihir'), i => i.type === 'potion' || i.type === 'magic'],
        ['🥤 MINUMAN ENERGI', i => i.type === 'drink'],
        ['🔑 LAINNYA', i => i.type === 'special'],
      ];
      const list = grup
        .map(([judul, filter]) => {
          const isi = STORE_ITEMS.filter(filter).map(barisItem).join('\n');
          return isi ? `*${judul}*\n${isi}` : '';
        })
        .filter(Boolean)
        .join('\n\n');
      await reply(
        `🏪 *Toko RPG*\n\n${list}\n\n` +
        T('rpg.beli_buy_nomor_harga', { v1: (p) }) +
        T('rpg.jual_sell_nomor_harga', { v1: (p) }) +
        T('rpg.pakai_pakai_nomor_potion', { v1: (p) }) +
        T('rpg.gear_rusak_diperbaiki_dengan', { v1: (p) })
      );
      return true;
    }

    case 'beli':
    case 'buy': {
      try {
        const id = parseInt((args[0] || '').trim(), 10);
        const item = STORE_ITEMS.find(i => i.id === id);
        if (!item) { await reply(T('rpg.item_nomor_tidak_ada', { v1: (args[0] || '-'), v2: (p) })); return true; }

        // Format baru: .beli <id> [jumlah]. Tanpa jumlah tetap beli 1.
        // Batas 99 supaya salah ketik tidak menghabiskan seluruh saldo.
        const jumlah = args[1] === undefined ? 1 : Number(args[1]);
        if (!Number.isInteger(jumlah) || jumlah < 1 || jumlah > 99) {
          await reply(`Jumlah harus angka bulat 1–99. Contoh: *${p}beli ${item.id} 10*`);
          return true;
        }

        const totalHarga = item.price * jumlah;
        const botId = Number(botData.id);

        // Cek saldo + potong uang + tulis inventory dalam SATU transaksi.
        // Kalau dua pesan .beli datang bersamaan, kunci member mencegah
        // pembelian dobel melebihi saldo.
        const hasil = await db.rpg.transaksi(botId, sender, 'money, hewan_json', async (kini, tx) => {
          if (!kini) return { gagal: 'member' };
          const moneyAwal = Number(kini.money) || 0;
          if (moneyAwal < totalHarga) return { gagal: 'saldo', moneyAwal };

          const data = bacaJson(kini);
          const inv  = bacaItem(kini);
          const kunci = String(item.id);
          inv[kunci] = (Number(inv[kunci]) || 0) + jumlah;

          let info = '';
          // Gear: satu pasang dipakai; sisanya tetap masuk inventory.
          // Aturan lama dipertahankan: pasang kalau lebih bagus/rusak/sama lv beda id.
          if (item.type === 'weapon' || item.type === 'armor') {
            const slot   = item.type;
            const lvLama = gearLevel(kini, slot);
            const rusak  = lvLama >= 1 && !gearAktif(kini, slot);
            const sama   = item.lv === lvLama && (gearItem(kini, slot) || {}).id !== item.id;
            if (item.lv > lvLama || rusak || sama) {
              pasangGear(data, slot, item.lv, DUR_MAKS, item.id);
              info = `\n\n${emojiItem(item)} *${item.name} langsung dipakai* (Lv.${item.lv}, dur ${DUR_MAKS}%). Sisa ${jumlah - 1} di inventory.`;
            } else {
              info = T('rpg.disimpan_di_inventory_gear', { v1: item.lv, v2: lvLama });
            }
          } else if (item.type === 'potion') {
            info = T('rpg.pakai_dengan_pakai', { v1: p, v2: item.id });
          } else if (item.type === 'drink') {
            info = T('rpg.minum_dengan_pakai', { v1: p, v2: item.id });
          }

          data[KEY_ITEM] = inv;
          const moneyAkhir = moneyAwal - totalHarga;
          await tx.set({ money: moneyAkhir, hewan_json: JSON.stringify(data) });
          return { moneyAwal, moneyAkhir, jumlahItem: Number(inv[kunci]) || 0, info };
        });

        const info = hasil?.ok ? hasil.hasil : null;
        if (!info || info.gagal) {
          if (info?.gagal === 'saldo') {
            await reply(T('rpg.money_tidak_cukup_nharga', {
              v1: formatNum(totalHarga), v2: formatNum(info.moneyAwal || 0),
            }));
          } else {
            await reply(T('rpg.gagal_beli', { v1: 'member tidak ditemukan' }));
          }
          return true;
        }

        await reply(
          `${T('rpg.dibeli', { v1: item.name })}${jumlah > 1 ? ` *x${jumlah}*` : ''}\n` +
          `💸 Bayar : *${formatNum(totalHarga)}* 🪙` +
          `${jumlah > 1 ? ` _(${formatNum(item.price)} × ${jumlah})_` : ''}\n` +
          `💰 Money : *${formatNum(info.moneyAkhir)}*` +
          `${jumlah > 1 ? `\n🎒 Total item: *${info.jumlahItem}*` : ''}` + info.info
        );
      } catch (e) { await reply(T('rpg.gagal_beli', { v1: rapikanError(e) })); }
      return true;
    }

    // ── sell — jual item balik ke toko (harga jual < harga beli) ───────────
    case 'sell': {
      try {
        const botId = Number(botData.id);
        const id = parseInt((args[0] || '').trim(), 10);
        const item = STORE_ITEMS.find(i => i.id === id);
        if (!item) { await reply(T('rpg.item_nomor_tidak_ada', { v1: (args[0] || '-'), v2: (p) })); return true; }

        // Satu transaksi: cek inventory + tambah money + tulis ulang JSON.
        // Cek di dalam transaksi biar dua `.sell` barengan nggak dobel jual.
        const hasil = await db.rpg.transaksi(botId, sender, 'money, hewan_json', async (kini, tx) => {
          if (!kini) return { gagal: 'member' };
          const data  = bacaJson(kini);
          const inv   = bacaItem(kini);
          const kunci = String(item.id);
          const punya = Number(inv[kunci]) || 0;
          if (punya < 1) return { gagal: 'kosong' };

          // Gear yang lagi kepasang nggak boleh dijual kalau cuma sisa satu.
          const gearNow = (item.type === 'weapon' || item.type === 'armor') ? gearItem(kini, item.type) : null;
          if (gearNow && gearNow.id === item.id && punya <= 1) return { gagal: 'dipakai' };

          const dapat = hargaJual(item);
          if (punya <= 1) delete inv[kunci]; else inv[kunci] = punya - 1;
          data[KEY_ITEM] = inv;

          await tx.tambah({ money: dapat });
          await tx.set({ hewan_json: JSON.stringify(data) });
          return { dapat, sisa: Number(inv[kunci]) || 0, moneyAwal: Number(kini.money) || 0 };
        });

        const info = (hasil && hasil.ok) ? hasil.hasil : null;
        if (!info || info.gagal) {
          if (info && info.gagal === 'kosong') {
            await reply(T('rpg.kamu_nggak_punya_ncek', { v1: (item.name), v2: (p) }));
            return true;
          }
          if (info && info.gagal === 'dipakai') {
            await reply(T('rpg.itu_gear_yang_lagi', { v1: (item.name) }));
            return true;
          }
          await reply(T('rpg.gagal_jual_data_rpg', { v1: (p) }));
          return true;
        }

        await reply(
          T('rpg.terjual', { v1: (item.name) }) +
          T('rpg.dapat', { v1: (formatNum(info.dapat)) }) +
          `💰 Money : *${formatNum(info.moneyAwal + info.dapat)}* 🪙\n` +
          T('rpg.sisa_di_inventory', { v1: (info.sisa) }) +
          T('rpg.harga_jual_lebih_rendah', { v1: (p) })
        );
      } catch (e) { await reply(T('rpg.gagal_jual', { v1: (rapikanError(e)) })); }
      return true;
    }

    // ── buyprem — beli premium pakai Money ────────────────────────────────
    case 'buyprem': {
      try {
        const botId = botData.id;
        const hariArg = parseInt((args[0] || '').trim(), 10);
        const hari = (!isNaN(hariArg) && hariArg > 0) ? hariArg : 1;
        if (hari > 365) { await reply(T('rpg.maksimal_365_hari_sekali')); return true; }

        const HARGA_PREM = 500000; // Money per hari premium
        const harga = HARGA_PREM * hari;

        const member = await getOrCreateMember(botId, sender, pushName);
        if (!member) { await reply(T('rpg.user_tidak_valid')); return true; }

        // Perpanjang dari expired lama kalau premium masih aktif, bukan dari
        // sekarang — biar hari yang dibayar nggak kebuang.
        const expLama = member.premium_expired ? new Date(member.premium_expired) : null;
        const masihPrem = member.premium === 1 && expLama && expLama > new Date();
        const base = masihPrem ? expLama.getTime() : Date.now();
        const baru = new Date(base + hari * 86400000);

        const ok = await db.rpg.beliPaket(botId, sender, { harga, absolut: { premium: 1, premium_expired: baru } });
        if (!ok) {
          const m2 = await findMember(botId, sender);
          await reply(
            T('rpg.money_tidak_cukup') +
            T('rpg.harga_hari', { v1: (formatNum(harga)), v2: (hari) }) +
            T('rpg.money_kamu', { v1: (formatNum(m2?.money || 0)) }) +
            T('rpg.cari_money_pakai_kerja', { v1: (p), v2: (p), v3: (p) })
          );
          return true;
        }
        const sesudah = await findMember(botId, sender);
        await reply(
          T('rpg.premium_aktif_dibayar_pakai') +
          T('rpg.hari_premium_nexpired', { v1: (hari), v2: (baru.toLocaleDateString('id-ID')) }) +
          `💰 Money: *${formatNum(sesudah?.money ?? 0)}* 🪙`
        );
      } catch (e) { await reply(T('rpg.gagal', { v1: (rapikanError(e)) })); }
      return true;
    }

    // ── buylimit — beli limit pakai Money ─────────────────────────────────
    case 'buylimit': {
      try {
        const botId = botData.id;
        const jumlahArg = parseInt((args[0] || '').trim(), 10);
        const jumlah = (!isNaN(jumlahArg) && jumlahArg > 0) ? jumlahArg : 10;
        if (jumlah > 200) { await reply(T('rpg.maksimal_200_limit_sekali')); return true; }

        const HARGA_LIM = 200; // Money per 1 limit
        const harga = HARGA_LIM * jumlah;

        const member = await getOrCreateMember(botId, sender, pushName);
        if (!member) { await reply(T('rpg.user_tidak_valid')); return true; }

        const ok = await db.rpg.beliPaket(botId, sender, { harga, tambah: { lim: jumlah } });
        if (!ok) {
          const m2 = await findMember(botId, sender);
          await reply(
            T('rpg.money_tidak_cukup') +
            `Harga: *${formatNum(harga)}* 🪙 (${jumlah} limit)\n` +
            T('rpg.money_kamu', { v1: (formatNum(m2?.money || 0)) }) +
            T('rpg.cari_money_pakai_kerja', { v1: (p), v2: (p), v3: (p) })
          );
          return true;
        }
        const sesudah = await findMember(botId, sender);
        await reply(
          `🔋 *Limit ditambahkan!*\n\n` +
          T('rpg.limit_nlimit_sekarang', { v1: (jumlah), v2: (sesudah?.lim ?? jumlah) }) +
          `💰 Money: *${formatNum(sesudah?.money ?? 0)}* 🪙`
        );
      } catch (e) { await reply(T('rpg.gagal', { v1: (rapikanError(e)) })); }
      return true;
    }

    case 'inventory': {
      try {
        const m    = await getOrCreateMember(botData.id, sender, pushName);
        if (!m) { await reply(T('rpg.tas_lu_belum_kebaca')); return true; }
        const inv  = bacaItem(m);
        const rows = Object.entries(inv)
          .map(([id, n]) => {
            const item = STORE_ITEMS.find(i => String(i.id) === String(id));
            return { nama: item ? item.name : `Item #${id}`, n: Number(n) || 0, id };
          })
          .filter(r => r.n > 0)
          .sort((a, b) => a.nama.localeCompare(b.nama));

        const daftar = rows.length
          ? rows.map(r => `• *${r.nama}* ×${r.n}`).join('\n')
          : T('rpg.kosong_belanja_dulu_di') + p + 'store_';

        await reply(
          T('rpg.inventory', { v1: (daftar) }) +
          T('rpg.senjata_3', { v1: (statGear(m, 'weapon', T)) }) +
          T('rpg.armor_3', { v1: (statGear(m, 'armor', T)) }) +
          `⚡ Energi : ${barEnergi(energiSekarang(m))}`
        );
      } catch (e) { await reply(T('rpg.gagal', { v1: (rapikanError(e)) })); }
      return true;
    }

    case 'pakai': {
      try {
        const id = parseInt((args[0] || '').trim(), 10);
        const item = STORE_ITEMS.find(i => i.id === id);
        if (!item || item.type === 'magic') {
          await reply(`❓ ${item ? `*${item.name}* belum bisa dipakai` : `Item nomor *${args[0] || '-'}* nggak ada`}.\n\nLiat daftar: ${p}store`);
          return true;
        }

        const m   = await getOrCreateMember(botData.id, sender, pushName);
        const inv = bacaItem(m);
        const punya = Number(inv[String(item.id)]) || 0;
        if (punya < 1) { await reply(T('rpg.kamu_nggak_punya_nbeli', { v1: (item.name), v2: (p), v3: (item.id) })); return true; }

        // Item `special` = Kunci Emas: dipakai untuk buka kotak misteri.
        // Hadiah acak: money / XP (bisa naik level) / item dari toko.
        if (item.type === 'special') {
          const kunciSisa = punya - 1;
          const fieldsBox = {};
          const hadiah = [];
          const roll = Math.random();

          if (roll < 0.55) {
            const koin = 500 + Math.floor(Math.random() * 3501);
            fieldsBox.money = (Number(m.money) || 0) + koin;
            hadiah.push(`🪙 *${formatNum(koin)}* money`);
          } else if (roll < 0.8) {
            const tambahXp = 15 + Math.floor(Math.random() * 46);
            const { xp: xpBaru, level: lvBaru } = calcXpLevel(m.xp, m.level || 1, tambahXp);
            fieldsBox.xp = xpBaru;
            fieldsBox.level = lvBaru;
            hadiah.push(`✨ *${tambahXp} XP*` + (lvBaru > (Number(m.level) || 1) ? ` — naik ke level *${lvBaru}*!` : ''));
          } else {
            const kandidat = STORE_ITEMS.filter(i => i.type !== 'special' && i.type !== 'magic' && Number(i.price) <= 3000);
            const dapat = kandidat[Math.floor(Math.random() * kandidat.length)];
            inv[String(dapat.id)] = (Number(inv[String(dapat.id)]) || 0) + 1;
            hadiah.push(`${emojiItem(dapat)} *${dapat.name}*`);
          }

          inv[String(item.id)] = kunciSisa;
          if (kunciSisa < 1) delete inv[String(item.id)];
          const dataBox = bacaJson(m);
          dataBox[KEY_ITEM] = inv;
          fieldsBox.hewan_json = JSON.stringify(dataBox);
          await updateMember(botData.id, sender, fieldsBox);

          await reply(`🔑 *${item.name}* dipakai — kotak misteri kebuka!\n\n🎁 Kamu dapat: ${hadiah.join(', ')}\n\nSisa kunci: *${kunciSisa}*`);
          return true;
        }

        const data = bacaJson(m);
        const fields = {};
        let txt;

        if (item.type === 'weapon' || item.type === 'armor') {
          const slot   = item.type;
          const lvLama = gearLevel(m, slot);
          const sama   = item.lv === lvLama && (gearItem(m, slot) || {}).id !== item.id;
          if (item.lv < lvLama || (item.lv === lvLama && !sama)) {
            await reply(T('rpg.kamu_udah_lv_lebih', { v1: (slot === 'weapon' ? 'Senjata' : 'Armor'), v2: (lvLama), v3: (item.name), v4: (item.lv) }));
            return true;
          }
          pasangGear(data, slot, item.lv, DUR_MAKS, item.id);
          txt = T('rpg.dipasang_lv_dur', { v1: (emojiItem(item)), v2: (item.name), v3: (item.lv), v4: (DUR_MAKS) });
        } else if (item.type === 'drink') {
          const energi = energiSekarang(m);            // sudah termasuk regen
          if (energi >= ENERGI_MAKS) {
            await reply(T('rpg.energi_kamu_masih_penuh', { v1: (ENERGI_MAKS), v2: (ENERGI_MAKS), v3: (item.name) }));
            return true;                                // item tidak dikonsumsi
          }
          const energiBaru = Math.min(ENERGI_MAKS, energi + (Number(item.energi) || 0));
          fields.energi = energiBaru;
          fields.last_energi = new Date().toISOString().slice(0, 19).replace('T', ' ');
          txt = T('rpg.diminum_energi', { v1: (item.name), v2: (barEnergi(energiBaru)), v3: (energiBaru - energi) });
        } else {
          // Pengaman sama seperti minuman energi: jangan bakar potion saat
          // health sudah penuh. Dulu potion tetap dikonsumsi dan nilainya
          // terpotong ke 100, jadi user merasa itemnya hilang percuma.
          const hpSekarang = Math.min(HEALTH_MAKS, Math.max(0, Number(m.healt) || 0));
          if (hpSekarang >= HEALTH_MAKS) {
            await reply(T('rpg.health_kamu_masih_penuh', { v1: (hpSekarang), v2: (HEALTH_MAKS), v3: (item.name) }));
            return true;                                // item tidak dikonsumsi
          }
          const hpBaru = Math.min(HEALTH_MAKS, hpSekarang + 50);
          fields.healt = hpBaru;
          txt = T('rpg.diminum_health_100', { v1: (item.name), v2: (hpBaru) });
        }

        inv[String(item.id)] = punya - 1;
        if (inv[String(item.id)] < 1) delete inv[String(item.id)];
        data[KEY_ITEM] = inv;
        fields.hewan_json = JSON.stringify(data);
        await updateMember(botData.id, sender, fields);

        await reply(T('rpg.sisa', { v1: (txt), v2: (punya - 1) }));
      } catch (e) { await reply(T('rpg.gagal', { v1: (rapikanError(e)) })); }
      return true;
    }

    case 'repair': {
      try {
        const m = await getOrCreateMember(botData.id, sender, pushName);
        const data = bacaJson(m);

        const perlu = ['weapon', 'armor'].filter(slot => {
          const lv = gearLevel(m, slot);
          return lv > 0 && gearDur(m, slot) < DUR_MAKS;
        });

        if (!perlu.length) {
          const punya = ['weapon', 'armor'].filter(slot => gearLevel(m, slot) > 0);
          await reply(punya.length
            ? T('rpg.gear_kamu_masih_utuh')
            : T('rpg.kamu_belum_punya_gear', { v1: (p) }));
          return true;
        }

        const rincian = perlu.map(slot => {
          const lv  = gearLevel(m, slot);
          const dur = gearDur(m, slot);
          const it  = gearItem(m, slot);
          return { slot, lv, dur, it, nama: it ? it.name : (slot === 'weapon' ? T('rpg.senjata') : 'Armor'),
                   biaya: biayaRepair(slot, lv, it ? it.id : 0) };
        });
        const total = rincian.reduce((s, r) => s + r.biaya, 0);

        if ((Number(m.money) || 0) < total) {
          const list = rincian.map(r => `• ${r.slot === 'weapon' ? '🗡️' : '🛡️'} ${r.nama} Lv.${r.lv} (dur ${r.dur}%) — *${formatNum(r.biaya)}* 🪙`).join('\n');
          await reply(
            T('rpg.money_kamu_nggak_cukup', { v1: (list) }) +
            T('rpg.total_butuh_nmoney_kamu', { v1: (formatNum(total)), v2: (formatNum(m.money || 0)) })
          );
          return true;
        }

        const list = rincian.map(r => {
          const nama = `${r.slot === 'weapon' ? '🗡️' : '🛡️'} ${r.nama}`;
          pasangGear(data, r.slot, r.lv, DUR_MAKS, r.it ? r.it.id : 0);
          return `• ${nama} Lv.${r.lv} → dur *${DUR_MAKS}%* (_-${formatNum(r.biaya)}_ 🪙)`;
        }).join('\n');

        data[KEY_ITEM] = bacaItem(m);
        await updateMember(botData.id, sender, {
          money: (Number(m.money) || 0) - total,
          hewan_json: JSON.stringify(data),
        });

        await reply(
          T('rpg.gear_diperbaiki', { v1: (list) }) +
          `💸 Total : *${formatNum(total)}* 🪙\n` +
          `💰 Money : *${formatNum((Number(m.money) || 0) - total)}*`
        );
      } catch (e) { await reply(T('rpg.gagal_repair', { v1: (rapikanError(e)) })); }
      return true;
    }

    case 'topkoin': {
      // Khusus premium
      if (!ctx.isPremium) {
        await reply(mess.onlyPremium);
        return true;
      }
      try {
        const rows = await db.rpg.topKaya(botData.id);
        if (rows.length === 0) { await reply(T('rpg.belum_ada_data_rpg')); return true; }
        const list     = rows.map((r, i) => `${i + 1}. @${resolveMentionNum(r.jid)} — ${formatNum(r.money)} 🪙`).join('\n');
        const mentions = rows.map(r => r.jid);
        await client.message.send(jid, T('rpg.top_money', { v1: (list) }), { mentions: mentions });
      } catch (e) { await reply(T('rpg.gagal', { v1: (rapikanError(e)) })); }
      return true;
    }

    // ── suitpvp ───────────────────────────────────────────────────────────────
    // `.suit` sekarang milik plugins/17-arena.js (pilih lewat DM).
    case 'suitpvp': {
      if (!isGroup) { await reply(mess.OnlyGroup); return true; }

      const SUIT_TIMEOUT = 90000;
      const SUIT_WIN_REWARD = 500;
      const EMOJI_MAP = { batu: '✊', gunting: '✌️', kertas: '✋' };

      const mentioned = getMentioned(ctx);
      const target = mentioned[0];

      if (!target) {
        await reply(T('rpg.suit_pvp_tag_orang', { v1: (p) }));
        return true;
      }
      if (target === sender) {
        await reply(T('rpg.tidak_bisa_menantang_diri'));
        return true;
      }

      // Cek apakah sender sudah dalam game
      const senderInGame = [...suitGames.values()].find(r => r.jid === jid && [r.p, r.p2].includes(sender));
      if (senderInGame) {
        await reply(T('rpg.kamu_masih_dalam_game'));
        return true;
      }

      // Cek apakah target sudah dalam game
      const targetInGame = [...suitGames.values()].find(r => r.jid === jid && [r.p, r.p2].includes(target));
      if (targetInGame) {
        await reply(T('rpg.orang_itu_sedang_bermain'));
        return true;
      }

      const roomId = `suit_${jid}_${Date.now()}`;
      const mentionP  = resolveMentionNum(sender);
      const mentionP2 = resolveMentionNum(target);

      const timeoutId = setTimeout(async () => {
        if (suitGames.has(roomId)) {
          suitGames.delete(roomId);
          await client.message.send(jid,
            T('rpg.timeout_tidak_merespon_dalam', { v1: (mentionP2) }),
            { mentions: [target] }
          );
        }
      }, SUIT_TIMEOUT);

      suitGames.set(roomId, {
        roomId, jid,
        p: sender, p2: target,
        pilih: null, pilih2: null,
        status: 'waiting',
        timeoutId,
      });

      await client.message.send(jid,
        T('rpg.suit_pvp_menantang_untuk', { v1: (mentionP), v2: (mentionP2) }),
        { mentions: [sender, target] }
      );
      return true;
    }

    // ── berburu / hunt ────────────────────────────────────────────────────────
    case 'berburu':
    case 'hunt': {
      const botId  = botData.id;
      const member = await getOrCreateMember(botId, sender, pushName);
      if (!member) { await reply(T('rpg.user_tidak_valid')); return true; }

      // Cek cooldown 1 jam
      const sisaCd = cdRemain(member.last_berburu, 3600000);
      if (sisaCd > 0) {
        const h = Math.floor(sisaCd / 3600000);
        const m = Math.floor((sisaCd % 3600000) / 60000);
        const s = Math.floor((sisaCd % 60000) / 1000);
        await reply(T('rpg.sepertinya_kamu_sudah_kecapean', { v1: (String(h).padStart(2,'0')), v2: (String(m).padStart(2,'0')), v3: (String(s).padStart(2,'0')) }));
        return true;
      }

      const energiAwal = energiSekarang(member);
      if (energiAwal < 20) { await reply(pesanEnergiKurang(energiAwal, 20, T)); return true; }

      // 12 hewan, random 0-9 masing-masing
      const HEWAN = ['🐂','🐅','🐘','🐐','🐼','🐊','🐃','🐮','🐒','🐗','🐖','🐓'];
      const NAMA  = ['banteng','harimau','gajah','kambing','panda','buaya','kerbau','sapi','monyet','babi_hutan','babi','ayam'];
      const hasil = HEWAN.map(() => Math.floor(Math.random() * 10));

      // Hitung nilai koin: tiap hewan punya harga berbeda
      const HARGA = [500,800,700,300,600,900,400,350,250,450,200,150];
      const totalKoin = hasil.reduce((acc, jml, i) => acc + jml * HARGA[i], 0);

      // TRANSAKSI: kunci baris, cek ulang cooldown, merge hewan_json, tulis
      // semuanya. `hewan_json` itu read-modify-write JSON — tidak bisa
      // diekspresikan `col = col + ?`, jadi butuh kunci baris supaya dua
      // berburu paralel tidak saling menimpa hasil hewan.
      const txHasil = await db.rpg.transaksi(botId, sender, 'money, hewan_json, last_berburu', async (kini, tx) => {
        if (kini && cdRemain(kini.last_berburu, 3600000) <= 0) {
          // ditulis sebagai kolom terpisah, JANGAN JSON.stringify(map
          // hasil `member.hewan_json` — nilainya bisa string kalau driver balikin
          // JSON mentah, dan JSON.stringify(string) = string ber-quote dobel.
          const hewanData = bacaJson(kini);
          NAMA.forEach((n, i) => { hewanData[n] = (Number(hewanData[n]) || 0) + hasil[i]; });
          await tx.tambah({ money: totalKoin });
          await tx.set({ hewan_json: JSON.stringify(hewanData), energi: energiAwal - 20 });
          await tx.sekarang('last_berburu', 'last_energi');
          return true;
        }
        return false;
      });
      const dapat = txHasil.ok && txHasil.hasil === true;
      if (!dapat) {
        await reply(T('rpg.sepertinya_kamu_sudah_kecapean_2'));
        return true;
      }

      const sesudah = await findMember(botId, sender);

      // Kirim animasi 3 pesan dengan setTimeout
      await reply(T('rpg.sedang_mencari_mangsa'));
      setTimeout(async () => {
        try { await client.message.send(jid, T('rpg.mendapatkan_sasaran')); } catch {}
      }, 3000);
      setTimeout(async () => {
        try {
          const baris1 = `${HEWAN[0]} = [ ${hasil[0]} ]         ${HEWAN[6]} = [ ${hasil[6]} ]`;
          const baris2 = `${HEWAN[1]} = [ ${hasil[1]} ]         ${HEWAN[7]} = [ ${hasil[7]} ]`;
          const baris3 = `${HEWAN[2]} = [ ${hasil[2]} ]         ${HEWAN[8]} = [ ${hasil[8]} ]`;
          const baris4 = `${HEWAN[3]} = [ ${hasil[3]} ]         ${HEWAN[9]} = [ ${hasil[9]} ]`;
          const baris5 = `${HEWAN[4]} = [ ${hasil[4]} ]         ${HEWAN[10]} = [ ${hasil[10]} ]`;
          const baris6 = `${HEWAN[5]} = [ ${hasil[5]} ]         ${HEWAN[11]} = [ ${hasil[11]} ]`;
          await client.message.send(jid,
            T('rpg.hasil_berburu_nilai_ntotal', { v1: (baris1), v2: (baris2), v3: (baris3), v4: (baris4), v5: (baris5), v6: (baris6), v7: (formatNum(totalKoin)), v8: (formatNum(sesudah?.money ?? '-')), v9: (energiAwal - 20) })
          );
        } catch {}
      }, 6000);
      return true;
    }

    // ── bertarung / fight ─────────────────────────────────────────────────────
    case 'bertarung':
    case 'fight': {
      if (!isGroup) { await reply(T('rpg.bertarung_hanya_bisa_dilakukan')); return true; }
      const botId    = botData.id;
      const mentioned = getMentioned(ctx);
      const opponent = mentioned[0];
      if (!opponent) { await reply(T('rpg.penggunaan_bertarung_user', { v1: (p) })); return true; }
      if (opponent === sender) { await reply(T('rpg.tidak_bisa_bertarung_dengan')); return true; }

      const member = await getOrCreateMember(botId, sender, pushName);
      const oppRow = await getOrCreateMember(botId, opponent, resolveMentionNum(opponent));

      // Cooldown 10 detik
      const cdSisa = cdRemain(member.last_bertarung, 10000);
      if (cdSisa > 0) {
        await reply(T('rpg.tunggu_detik_sebelum_bertarung', { v1: (Math.ceil(cdSisa / 1000)) }));
        return true;
      }

      // Bet random 10.000 – 500.000 koin
      const bet = Math.floor(Math.random() * 490001) + 10000;
      if ((Number(member.money) || 0) < bet) {
        await reply(T('rpg.money_tidak_cukup_untuk', { v1: (formatNum(bet)), v2: (formatNum(member.money || 0)) }));
        return true;
      }

      const ALASAN_MENANG = [
        T('rpg.berhasil_menggunakan_kekuatan_elemental'),
        T('rpg.melancarkan_serangan_mematikan_dengan'),
        T('rpg.bermain_cerdas_dan_memanfaatkan'),
        T('rpg.bot_merasa_kasihan_dan_memberikan_kemenangan'),
        T('rpg.melawan_orang_yang_kurang'),
      ];
      const ALASAN_KALAH = [
        T('rpg.lengah_di_saat_kritis_dan_terkena_serangan_telak'),
        T('rpg.kurang_latihan_sehingga_kewalahan'),
        T('rpg.terlalu_percaya_diri_dan_akhirnya_keok'),
        T('rpg.kesialan_menghampiri_di_momen_genting'),
        T('rpg.kalah_strategi_dari_lawan'),
      ];

      const senderMention  = resolveMentionNum(sender);
      const opponentMention = resolveMentionNum(opponent);

      await react('⚔️');
      await reply(T('rpg.mempersiapkan_arena'));

      setTimeout(async () => {
        try { await client.message.send(jid, T('rpg.bertarung')); } catch {}
      }, 2000);

      setTimeout(async () => {
        try {
          // Skill atk nambah peluang menang — biar naikin skill kerasa.
          const skA = bacaSkill(member).atk, skB = bacaSkill(oppRow).atk;
          const menang  = Math.random() < (skA + 10) / (skA + skB + 20);
          const alasan  = menang
            ? ALASAN_MENANG[Math.floor(Math.random() * ALASAN_MENANG.length)]
            : ALASAN_KALAH[Math.floor(Math.random() * ALASAN_KALAH.length)];

          const winnerMoney = (Number(menang ? member.money : oppRow.money) || 0) + bet;
          const loserMoney  = Math.max(0, (Number(menang ? oppRow.money : member.money) || 0) - bet);

          if (menang) {
            await updateMember(botId, sender,   { money: winnerMoney, last_bertarung: new Date().toISOString().slice(0,19).replace('T',' ') });
            await updateMember(botId, opponent, { money: loserMoney });
          } else {
            await updateMember(botId, opponent, { money: winnerMoney });
            await updateMember(botId, sender,   { money: loserMoney, last_bertarung: new Date().toISOString().slice(0,19).replace('T',' ') });
          }

          const winnerJid  = menang ? sender : opponent;
          const winnerName = menang ? pushName : resolveMentionNum(opponent);

          let txt = T('rpg.hasil_bertarung');
          txt += `@${senderMention} vs @${opponentMention}\n\n`;
          txt += menang
            ? T('rpg.menang_nkoin_kamu', { v1: (senderMention), v2: (alasan), v3: (formatNum(bet)), v4: (formatNum(winnerMoney)) })
            : T('rpg.kalah_nkoin_kamu', { v1: (senderMention), v2: (alasan), v3: (formatNum(bet)), v4: (formatNum(loserMoney)) });

          await client.message.send(jid, txt, { mentions: [sender, opponent] });
        } catch {}
      }, 4000);
      return true;
    }

    // ── lamarkerja ────────────────────────────────────────────────────────────
    case 'lamarkerja': {
      const botId = botData.id;
      const member = await getOrCreateMember(botId, sender, pushName);

      const JOB_LIST = {
        'gojek':               { minLevel: 1,  gaji: { min: 50000,  max: 100000  } },
        'kurir':               { minLevel: 1,  gaji: { min: 60000,  max: 200000  } },
        'sopir':               { minLevel: 1,  gaji: { min: 60000,  max: 200000  } },
        'karyawan indomaret':  { minLevel: 5,  gaji: { min: 100000, max: 300000  } },
        'kantoran':            { minLevel: 10, gaji: { min: 150000, max: 400000  } },
        'dokter':              { minLevel: 20, gaji: { min: 200000, max: 600000  } },
        'frontend developer':  { minLevel: 15, gaji: { min: 180000, max: 600000  } },
        'web developer':       { minLevel: 15, gaji: { min: 180000, max: 600000  } },
        'backend developer':   { minLevel: 15, gaji: { min: 180000, max: 600000  } },
        'fullstack developer': { minLevel: 20, gaji: { min: 250000, max: 700000  } },
        'game developer':      { minLevel: 15, gaji: { min: 180000, max: 600000  } },
        'pemain sepak bola':   { minLevel: 10, gaji: { min: 150000, max: 500000  } },
        'trader':              { minLevel: 10, gaji: { min: 100000, max: 800000  } },
        'hunter':              { minLevel: 5,  gaji: { min: 80000,  max: 300000  } },
        'polisi':              { minLevel: 30, gaji: { min: 300000, max: 500000  } },
        // Job premium: pasukan patroli, syarat level tinggi.
        'koboy':               { minLevel: 50, gaji: { min: 800000, max: 1000000 } },
        'salon':               { minLevel: 3,  gaji: { min: 90000,  max: 250000  } },
        'karyawan salon':      { minLevel: 5,  gaji: { min: 110000, max: 300000  } },
        'hair stylist':        { minLevel: 8,  gaji: { min: 130000, max: 350000  } },
      };

      const jobInput = args.join(' ').toLowerCase().trim();
      if (!jobInput || !JOB_LIST[jobInput]) {
        const list = Object.keys(JOB_LIST).map((j, i) =>
          T('rpg.min_level', { v1: (i+1), v2: (j.split(' ').map(w => w[0].toUpperCase() + w.slice(1)).join(' ')), v3: (JOB_LIST[j].minLevel) })
        ).join('\n');
        await reply(`乂 *LIST JOB*\n\n${list}\n\nContoh: ${p}lamarkerja gojek`);
        return true;
      }

      const jobData = JOB_LIST[jobInput];
      if ((member.level || 1) < jobData.minLevel) {
        await reply(T('rpg.level_kamu_belum_cukup', { v1: (jobData.minLevel), v2: (member.level || 1) }));
        return true;
      }

      const kapital = jobInput.split(' ').map(w => w[0].toUpperCase() + w.slice(1)).join(' ');
      await updateMember(botId, sender, { job: jobInput, jobexp: 0 });
      await reply(T('rpg.sedang_memproses_lamaran'));
      setTimeout(async () => {
        try {
          await client.message.send(jid,
            T('rpg.selamat_lamaran_kerja_kamu') +
            T('rpg.pekerjaan', { v1: (kapital) }) +
            T('rpg.level_min', { v1: (jobData.minLevel) }) +
            T('rpg.gaji_hari', { v1: (formatNum(jobData.gaji.min)), v2: (formatNum(jobData.gaji.max)) }) +
            T('rpg.ketik_job_untuk_melihat', { v1: (p), v2: (p) })
          );
        } catch {}
      }, 3000);
      return true;
    }

    // ── job ───────────────────────────────────────────────────────────────────
    case 'job': {
      const botId  = botData.id;
      const member = await getOrCreateMember(botId, sender, pushName);

      if (!member.job || member.job === 'Pengangguran') {
        await reply(T('rpg.kamu_belum_punya_pekerjaan', { v1: (p) }));
        return true;
      }

      const kapital = member.job.split(' ').map(w => w[0].toUpperCase() + w.slice(1)).join(' ');
      await reply(
        T('rpg.job_info') +
        T('rpg.nama_2', { v1: (member.name || pushName) }) +
        T('rpg.pekerjaan_2', { v1: (kapital) }) +
        `📊 Job EXP    : *${member.jobexp || 0}%* / 500%\n\n` +
        T('rpg.job_exp_meningkat_setiap', { v1: (p) })
      );
      return true;
    }

    // ── gajian ────────────────────────────────────────────────────────────────
    case 'gajian': {
      const botId  = botData.id;
      const member = await getOrCreateMember(botId, sender, pushName);

      if (!member.job || member.job === 'Pengangguran') {
        await reply(T('rpg.kamu_belum_punya_pekerjaan', { v1: (p) }));
        return true;
      }

      // Cooldown 24 jam
      const sisaCd = cdRemain(member.last_gajian, 86400000);
      const now    = Date.now();

      if (sisaCd > 0) {
        const h = Math.floor(sisaCd / 3600000);
        const m = Math.floor((sisaCd % 3600000) / 60000);
        const s = Math.floor((sisaCd % 60000) / 1000);
        await reply(T('rpg.kamu_sudah_ambil_gaji', { v1: (String(h).padStart(2,'0')), v2: (String(m).padStart(2,'0')), v3: (String(s).padStart(2,'0')) }));
        return true;
      }

      const JOB_GAJI = {
        'gojek': {min:50000,max:100000}, 'kurir': {min:60000,max:200000},
        'sopir': {min:60000,max:200000}, 'karyawan indomaret': {min:100000,max:300000},
        'kantoran': {min:150000,max:400000}, 'dokter': {min:200000,max:600000},
        'frontend developer': {min:180000,max:600000}, 'web developer': {min:180000,max:600000},
        'backend developer': {min:180000,max:600000}, 'fullstack developer': {min:250000,max:700000},
        'game developer': {min:180000,max:600000}, 'pemain sepak bola': {min:150000,max:500000},
        'trader': {min:100000,max:800000}, 'hunter': {min:80000,max:300000},
        'polisi': {min:300000,max:500000},
        'koboy': {min:800000,max:1000000},
      };

      const gData   = JOB_GAJI[member.job] || { min: 50000, max: 100000 };
      const gaji    = Math.floor(Math.random() * (gData.max - gData.min + 1)) + gData.min;
      const kapital = member.job.split(' ').map(w => w[0].toUpperCase() + w.slice(1)).join(' ');

      // UPDATE bersyarat: cooldown di WHERE. `jobexp` dibatasi 500 di SQL
      // (LEAST) supaya tidak perlu baca-ubah-tulis di JS.
      const batas = new Date(Date.now() - 86400000);
      const res = await db.rpg.gajian(botId, sender, gaji, batas);
      if (res.affectedRows !== 1) {
        await reply(T('rpg.kamu_sudah_ambil_gaji_2'));
        return true;
      }

      const sesudah = await findMember(botId, sender);
      const jobexp = Number(sesudah?.jobexp) || 0;

      await reply(
        T('rpg.gajian') +
        `👤 ${member.name || pushName}\n` +
        T('rpg.pekerjaan_3', { v1: (kapital) }) +
        T('rpg.gaji', { v1: (formatNum(gaji)) }) +
        `📊 Job EXP   : *${jobexp}%* / 500%\n\n` +
        `Total: *${formatNum(sesudah?.money ?? '-')}*\n` +
        T('rpg.energi_sisa_2', { v1: (energiSekarang(sesudah || member)) })
      );
      return true;
    }

    // ── dungeon ───────────────────────────────────────────────────────────────
    case 'dungeon': {
      if (!isGroup) { await reply(T('rpg.dungeon_hanya_bisa_dimainkan')); return true; }
      const botId  = botData.id;
      const member = await getOrCreateMember(botId, sender, pushName);
      const roomName = args.join(' ').trim() || null;

      // Cek syarat: gear Lv >= 1 & durability masih ada, healt >= 90
      // pakai gearDipakai(), BUKAN gearLevel() — gear rusak (dur 0)
      // levelnya masih > 0, jadi gate-nya bocor kalau pakai level doang.
      const sword = gearDipakai(member, 'weapon');
      const armor = gearDipakai(member, 'armor');
      const healt = Number(member.healt) || 100;

      if (sword < 1) {
        await reply(
          gearLevel(member, 'weapon') >= 1
            ? T('rpg.senjatamu_rusak_perbaiki_dulu', { v1: (p) })
            : T('rpg.kamu_butuh_senjata_untuk', { v1: (p) })
        );
        return true;
      }
      if (armor < 1) {
        await reply(
          gearLevel(member, 'armor') >= 1
            ? T('rpg.armormu_rusak_perbaiki_dulu', { v1: (p) })
            : T('rpg.kamu_butuh_armor_untuk', { v1: (p) })
        );
        return true;
      }
      if (healt < 90) {
        await reply(T('rpg.health_kamu_terlalu_rendah', { v1: (healt), v2: (p), v3: (p) }));
        return true;
      }

      // Cek cooldown
      const cdSisa = cdRemain(member.last_dungeon, 300000); // 5 menit cooldown
      if (cdSisa > 0) {
        const m = Math.floor(cdSisa / 60000);
        const s = Math.floor((cdSisa % 60000) / 1000);
        await reply(T('rpg.tunggu_sebelum_masuk_dungeon', { v1: (m), v2: (s) }));
        return true;
      }

      // Cek apakah sender sudah di dungeon
      const alreadyIn = [...dungeonRooms.values()].find(r =>
        [r.p1, r.p2, r.p3, r.p4].includes(sender)
      );
      if (alreadyIn) { await reply(T('rpg.kamu_masih_di_dalam')); return true; }

      // Energi dipotong TERAKHIR, setelah semua syarat lolos
      const cukupEnergi = await pakaiEnergi(botId, sender, member, 30);
      if (!cukupEnergi.ok) { await reply(pesanEnergiKurang(cukupEnergi.energi, 30, T)); return true; }

      // Cari room WAITING yang cocok
      const existingRoom = [...dungeonRooms.values()].find(r =>
        r.state === 'WAITING' && r.jid === jid && (roomName ? r.name === roomName : true)
      );

      if (existingRoom) {
        // Join room existing
        if (!existingRoom.p2) {
          existingRoom.p2 = sender;
        } else if (!existingRoom.p3) {
          existingRoom.p3 = sender;
        } else if (!existingRoom.p4) {
          existingRoom.p4 = sender;
        } else {
          await reply(T('rpg.room_dungeon_sudah_penuh'));
          return true;
        }

        const players = [existingRoom.p1, existingRoom.p2, existingRoom.p3, existingRoom.p4].filter(Boolean);
        const playerMentions = players.map(p => `@${resolveMentionNum(p)}`).join(', ');
        await client.message.send(jid,
          T('rpg.dungeon_bergabung_nplayer_nketik', { v1: (existingRoom.name), v2: (resolveMentionNum(sender)), v3: (players.length), v4: (playerMentions) }),
          { mentions: players }
        );
      } else {
        // Buat room baru
        const rName  = roomName || `Dungeon-${Date.now()}`;
        const roomId = `dungeon-${Date.now()}`;
        dungeonRooms.set(roomId, {
          id: roomId, jid, name: rName,
          p1: sender, p2: null, p3: null, p4: null,
          state: 'WAITING',
        });

        await client.message.send(jid,
          T('rpg.dungeon_dibuka') +
          `🏰 Room  : *${rName}*\n` +
          T('rpg.host', { v1: (resolveMentionNum(sender)) }) +
          T('rpg.ketik_dungeon_untuk_bergabung', { v1: (p), v2: (rName) }) +
          T('rpg.ketik_gass_untuk_mulai'),
          { mentions: [sender] }
        );
      }
      return true;
    }

    // ── leaderboard / lb ─────────────────────────────────────────────────────
    case 'leaderboard':
    case 'lb': {
      const botId = botData.id;
      const mode  = (args[0] || '').toLowerCase();
      const isLevel = mode === 'level' || mode === 'lvl';

      if (isLevel) {
        const rows = await db.rpg.topLevel(botId);
        if (!rows.length) { await reply(T('rpg.belum_ada_data_rpg_2')); return true; }
        let txt = T('rpg.top_level');
        rows.forEach((r, i) => {
          const medal = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `${i + 1}.`;
          txt += T('rpg.level_xp', { v1: (medal), v2: (r.name || 'Unknown'), v3: (r.level), v4: (formatNum(r.xp)) });
        });
        txt += T('rpg.nketik_lb_untuk_top', { v1: (p) });
        await reply(txt);
      } else {
        const rows = await db.rpg.topSaldo(botId);
        if (!rows.length) { await reply(T('rpg.belum_ada_data_rpg_2')); return true; }
        let txt = `💰 *TOP MONEY*\n\n`;
        rows.forEach((r, i) => {
          const medal = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `${i + 1}.`;
          const total = (Number(r.money) || 0) + (Number(r.bank_money) || 0);
          txt += `${medal} *${r.name || 'Unknown'}*\n   ${formatNum(total)}\n`;
        });
        txt += T('rpg.nketik_lb_level_untuk', { v1: (p) });
        await reply(txt);
      }
      return true;
    }

    // ── tambang / kebon / tebang — cari bahan mentah ──────────────────────────
    case 'tambang': case 'kebon': case 'tebang': {
      return galiBahan({ reply, botData, sender, pushName, t: T }, command);
    }

    // ── bahan — lihat kantong bahan ───────────────────────────────────────────
    case 'bahan': {
      const member = await getOrCreateMember(botData.id, sender, pushName);
      const bahan  = bacaBahan(member);
      const pakai  = [];
      for (const r of RESEP) {
        const it = STORE_ITEMS.find(i => i.id === r.id);
        if (it) pakai.push(`> ${emojiItem(it)} *${it.name}* ← ${Object.entries(r.bahan).map(([n, j]) => `${n} ${bahan[n] || 0}/${j}`).join(', ')}`);
      }
      const isi = Object.entries(bahan).filter(([, j]) => j > 0);
      await reply(
        T('rpg.teks_3') +
        (isi.length ? isi.map(([n, j]) => `  ◦ *${n}* : ${formatNum(j)}`).join('\n')
                    : T('rpg.kosong_coba_tambang_kebon')) +
        T('rpg.teks_4') + pakai.join('\n') +
        T('rpg.craft_nama_untuk_bikin', { v1: (p) })
      );
      return true;
    }

    // ── craft — ubah bahan jadi item ──────────────────────────────────────────
    case 'craft': {
      const nama = args.join(' ').trim().toLowerCase();
      const member = await getOrCreateMember(botData.id, sender, pushName);

      if (!nama) {
        await reply(
          T('rpg.teks_5') +
          RESEP.map(r => {
            const it = STORE_ITEMS.find(i => i.id === r.id);
            return it ? `> ${emojiItem(it)} *${it.name}* ← ${Object.entries(r.bahan).map(([n, j]) => `${n} ${j}`).join(', ')}` : null;
          }).filter(Boolean).join('\n') +
          T('rpg.ncontoh_craft_pedang_kayu', { v1: (p) })
        );
        return true;
      }

      const resep = RESEP.find(r => {
        const it = STORE_ITEMS.find(i => i.id === r.id);
        return it && it.name.toLowerCase() === nama;
      });
      if (!resep) {
        await reply(T('rpg.resep_nggak_ada_lihat', { v1: (args.join(' ')), v2: (p) }));
        return true;
      }

      const item  = STORE_ITEMS.find(i => i.id === resep.id);
      const bahan = bacaBahan(member);
      const kurang = Object.entries(resep.bahan).filter(([n, j]) => (bahan[n] || 0) < j);
      if (kurang.length) {
        await reply(
          T('rpg.bahan_buat_masih_kurang', { v1: (item.name) }) +
          kurang.map(([n, j]) => `• *${n}* : ${bahan[n] || 0}/${j}`).join('\n') +
          T('rpg.nlihat_bahanmu_bahan', { v1: (p) })
        );
        return true;
      }

      for (const [n, j] of Object.entries(resep.bahan)) bahan[n] -= j;
      const data = bacaJson(member);
      const inv  = bacaItem(member);
      data[KEY_BAHAN] = bahan;
      inv[String(item.id)] = (Number(inv[String(item.id)]) || 0) + 1;
      data[KEY_ITEM] = inv;

      // Gear bikinan sendiri cuma kepasang kalau lebih bagus / yang lama rusak —
      // sama aturannya kayak `.beli`, biar nggak "turun pangkat".
      let info;
      if (item.type === 'weapon' || item.type === 'armor') {
        const lvLama = gearLevel(member, item.type);
        if (item.lv > lvLama || (lvLama >= 1 && !gearAktif(member, item.type))) {
          pasangGear(data, item.type, item.lv, DUR_MAKS, item.id);
          info = `\n\n${emojiItem(item)} *${item.name}* otomatis kepasang — Lv.${item.lv}, dur *${DUR_MAKS}%*.`;
        } else {
          info = T('rpg.masuk_tas_gear_lv', { v1: (item.lv), v2: (lvLama) });
        }
      } else {
        info = item.type === 'potion' ? T('rpg.pakai_dengan_pakai_2', { v1: (p), v2: (item.id) }) : T('rpg.ncek_tas_inventory', { v1: (p) });
      }
      await updateMember(botData.id, sender, { hewan_json: JSON.stringify(data) });

      await reply(
        T('rpg.teks_6') +
        `${emojiItem(item)} *${item.name}* ×1\n\n` +
        T('rpg.bahan_terpakai') + Object.entries(resep.bahan).map(([n, j]) => T('rpg.sisa_2', { v1: (n), v2: (j), v3: (bahan[n]) })).join('\n') +
        info
      );
      return true;
    }

    // ── skill — stat yang dibeli pakai Money ─────────────────────────────────
    case 'skill': {
      const botId  = botData.id;
      const member = await getOrCreateMember(botId, sender, pushName);
      const skill  = bacaSkill(member);
      const sub    = (args[0] || '').toLowerCase();
      const map    = { atk: 'atk', attack: 'atk', serang: 'atk',
                       def: 'def', defense: 'def', pertahanan: 'def',
                       spd: 'spd', speed: 'spd', kecepatan: 'spd',
                       hp: 'hp', health: 'hp', darah: 'hp' };
      const kunci  = map[sub];

      const daftar = () => Object.entries(SKILL_NAMA).map(([k, lbl]) =>
        T('rpg.naik', { v1: (lbl(T)), v2: (skill[k]), v3: (formatNum(biayaSkill(skill[k]))) })
      ).join('\n');

      if (!kunci) {
        await reply(
          T('rpg.teks_7', { v1: (daftar()) }) +
          T('rpg.kantong', { v1: (formatNum(Number(member.money) || 0)) }) +
          `  ◦ 📊 Total   : *${formatNum((Number(member.money) || 0) + (Number(member.bank_money) || 0))}*\n\n` +
          T('rpg.skill_atk_def_spd', { v1: (p) }) +
          T('rpg.contoh_skill_atk_10', { v1: (p) }) +
          T('rpg.maks_level', { v1: (SKILL_MAKS) })
        );
        return true;
      }

      if (skill[kunci] >= SKILL_MAKS) { await reply(T('rpg.sudah_mentok', { v1: (SKILL_NAMA[kunci](T)), v2: (SKILL_MAKS) })); return true; }

      const minta = parseInt(args[1], 10) || 1;
      const uang  = Number(member.money) || 0;
      const rencana = hitungBeliSkill(skill[kunci], minta, uang);

      if (rencana.dapat < 1) {
        const harga1 = biayaSkill(skill[kunci]);
        await reply(
          T('rpg.money_tidak_cukup') +
          T('rpg.naik_level_butuh_kamu', { v1: (formatNum(harga1)), v2: (formatNum(uang)) })
        );
        return true;
      }

      const lvAwal = skill[kunci];
      skill[kunci] += rencana.dapat;
      const data = bacaJson(member);
      data[KEY_SKILL] = skill;
      await updateMember(botId, sender, { money: uang - rencana.biaya, hewan_json: JSON.stringify(data) });

      await reply(
        T('rpg.teks_8') +
        T('rpg.dari_level', { v1: (SKILL_NAMA[kunci](T)), v2: (skill[kunci]), v3: (lvAwal), v4: (rencana.dapat) }) +
        T('rpg.biaya', { v1: (formatNum(rencana.biaya)) }) +
        T('rpg.kantong_2', { v1: (formatNum(uang - rencana.biaya)) }) +
        (rencana.dapat < rencana.target
          ? T('rpg.cuma_kebeli_dari_level', { v1: (rencana.dapat), v2: (rencana.target) })
          : '') +
        (skill[kunci] >= SKILL_MAKS ? T('rpg.mentok_di_maks', { v1: (SKILL_MAKS) }) : '')
      );
      return true;
    }

    // ── penjara — status sel, atau (khusus Polisi) kurung orang ──────────────
    case 'penjara': {
      const botId  = botData.id;
      const member = await getOrCreateMember(botId, sender, pushName);
      const target = getMentioned(ctx)[0];

      if (!target) {
        const sisa = sisaPenjara(member);
        if (!sisa) { await reply(T('rpg.sel_kosong_kamu_warga')); return true; }
        await reply(pesanPenjara(sisa, p, T));
        return true;
      }

      if (member.job !== 'polisi') {
        await reply(T('rpg.cuma_polisi_yang_boleh', { v1: (p) }));
        return true;
      }
      if (target === sender) { await reply(T('rpg.nggak_bisa_nangkep_diri')); return true; }

      const korban = await getOrCreateMember(botId, target, resolveMentionNum(target));
      const kd     = bacaJson(korban);
      kd[KEY_JAIL] = Date.now() + 10 * 60000;
      await updateMember(botId, target, { hewan_json: JSON.stringify(kd) });
      await reply(
        T('rpg.teks_9') +
        T('rpg.dikurung_10_menit_oleh', { v1: (resolveMentionNum(target)), v2: (pushName) }) +
        T('rpg.tebus_bebaskan', { v1: (p) })
      );
      return true;
    }

    // ── bebaskan — bayar tebusan biar keluar sel ─────────────────────────────
    case 'bebaskan': {
      const botId  = botData.id;
      const member = await getOrCreateMember(botId, sender, pushName);
      const sisa   = sisaPenjara(member);
      if (!sisa) { await reply(T('rpg.kamu_nggak_sedang_di')); return true; }

      const biaya = 200 * Math.max(1, Math.ceil(sisa / 60000));
      if ((Number(member.money) || 0) < biaya) {
        await reply(T('rpg.tebusan_money_kamu_cuma', { v1: (formatNum(biaya)), v2: (formatNum(Number(member.money) || 0)), v3: (Math.ceil(sisa / 60000)) }));
        return true;
      }
      const data = bacaJson(member);
      delete data[KEY_JAIL];
      await updateMember(botId, sender, { money: (Number(member.money) || 0) - biaya, hewan_json: JSON.stringify(data) });
      await reply(T('rpg.nkamu_bayar_tebusan_dan', { v1: (formatNum(biaya)) }));
      return true;
    }

    // ── copet / maling / rampok — kejahatan + risiko masuk penjara ───────────
    case 'copet': case 'maling': case 'rampok': {
      const botId   = botData.id;
      const member  = await getOrCreateMember(botId, sender, pushName);
      const co      = KEJAHATAN[command];

      const sisaJail = sisaPenjara(member);
      if (sisaJail) { await reply(pesanPenjara(sisaJail, p, T)); return true; }

      const sisaCd = sisaCdJson(member, command);
      if (sisaCd > 0) {
        const m = Math.floor(sisaCd / 60000), d = Math.floor((sisaCd % 60000) / 1000);
        await reply(T('rpg.masih_panas_sembunyi_dulu', { v1: (namaEntri(co, T)), v2: (m), v3: (d) }));
        return true;
      }

      const cukup = await pakaiEnergi(botId, sender, member, co.biaya);
      if (!cukup.ok) { await reply(pesanEnergiKurang(cukup.energi, co.biaya, T)); return true; }

      const data  = bacaJson(member);
      const skill = bacaSkill(member);
      setCdJson(data, command, co.cooldown);

      if (Math.random() < co.gagal) {
        // Gagal — hadiahnya masuk sel. Gerbang `CMD_RISIKO` yang nahan sisanya.
        data[KEY_JAIL] = Date.now() + co.hukuman * 60000;
        await updateMember(botId, sender, { hewan_json: JSON.stringify(data) });
        await reply(
          T('rpg.teks_10') +
          T('rpg.aksimu_kepergok_polisi_kamu', { v1: (co.hukuman) }) +
          T('rpg.tebus_bebaskan', { v1: (p) })
        );
        return true;
      }

      const hasil = Math.floor(co.min + Math.random() * (co.max - co.min));
      const bonus = 1 + Math.floor(skill.atk / 20);
      const uang  = hasil * bonus;
      await updateMember(botId, sender, { money: (Number(member.money) || 0) + uang, hewan_json: JSON.stringify(data) });

      await reply(
        T('rpg.berhasil', { v1: (namaEntri(co, T)) }) +
        T('rpg.dapat_2', { v1: (formatNum(uang)) }) +
        T('rpg.kantong_2', { v1: (formatNum((Number(member.money) || 0) + uang)) }) +
        (bonus > 1 ? T('rpg.attack_bonus', { v1: (skill.atk), v2: (bonus) }) : '') +
        T('rpg.gagal_masuk_penjara')
      );
      return true;
    }

    // ── money / dompet / saldo ────────────────────────────────────────────────
    case 'money': {
      // Nampilin duit: di kantong + di bank. Transaksinya di `.atm`.
      const member = await getOrCreateMember(botData.id, sender, pushName);
      const dompet = Number(member.money) || 0;
      const bank   = Number(member.bank_money) || 0;
      await reply(
        `乂 *💰 M O N E Y* 乂\n\n` +
        T('rpg.kantong_3', { v1: (formatNum(dompet)) }) +
        `  ◦ *🏦 Bank*    : ${formatNum(bank)}\n` +
        `  ◦ *📊 Total*   : ${formatNum(dompet + bank)}\n\n` +
        T('rpg.atm_jumlah_untuk_nabung', { v1: (p) }) +
        T('rpg.atm_pull_jumlah_untuk', { v1: (p) }) +
        T('rpg.atm_all_atm_pull', { v1: (p), v2: (p) })
      );
      return true;
    }

    // ── bank / atm ────────────────────────────────────────────────────────────
    case 'bank':
    case 'atm': {
      const botId  = botData.id;
      const { aksi, jumlah: minta, semua } = bacaAtm(args);
      const member = await getOrCreateMember(botId, sender, pushName);
      const dompet = Number(member.money) || 0;
      const bank   = Number(member.bank_money) || 0;

      // `.atm` polos = nanya, bukan nampilin saldo (lihat saldo: `.money`)
      if (aksi === 'info') {
        await reply(
          T('rpg.atm_mau_ngapain') +
          T('rpg.setor_taruh_money_kantong') +
          T('rpg.atm_100_setor_100', { v1: (p) }) +
          T('rpg.atm_all_setor_semua', { v1: (p) }) +
          T('rpg.tarik_ambil_money_dari') +
          T('rpg.atm_pull_100_tarik', { v1: (p) }) +
          T('rpg.atm_pull_all_tarik', { v1: (p) }) +
          T('rpg.lihat_saldo_money', { v1: (p) }) +
          `_Kantong: *${formatNum(dompet)}* | Bank: *${formatNum(bank)}*_`
        );
        return true;
      }

      if (aksi === 'setor') {
        const n = semua ? dompet : minta;
        if (!n || isNaN(n) || n <= 0) {
          await reply(semua
            ? T('rpg.kantong_kamu_kosong_nggak')
            : T('rpg.penggunaan_atm_jumlah_natau', { v1: (p), v2: (p) }));
          return true;
        }
        if (!semua && n < 10) { await reply(T('rpg.minimal_simpan_10_money')); return true; }
        if (dompet < n) {
          await reply(T('rpg.money_di_kantong_nggak', { v1: (formatNum(dompet)) }));
          return true;
        }
        await updateMember(botId, sender, { money: dompet - n, bank_money: bank + n });
        await reply(
          T('rpg.setor_bank', { v1: (semua ? ' (SEMUA)' : '') }) +
          T('rpg.money_masuk_bank', { v1: (formatNum(n)) }) +
          T('rpg.kantong_4', { v1: (formatNum(dompet - n)) }) +
          `🏦 Bank    : *${formatNum(bank + n)}*`
        );
        return true;
      }

      if (aksi === 'tarik') {
        const n = semua ? bank : minta;
        if (!n || isNaN(n) || n <= 0) {
          await reply(semua
            ? T('rpg.bank_kamu_kosong_nggak')
            : T('rpg.penggunaan_atm_pull_jumlah', { v1: (p), v2: (p) }));
          return true;
        }
        if (!semua && n < 10) { await reply(T('rpg.minimal_tarik_10_money')); return true; }
        if (bank < n) {
          await reply(T('rpg.saldo_bank_nggak_cukup', { v1: (formatNum(bank)) }));
          return true;
        }
        await updateMember(botId, sender, { money: dompet + n, bank_money: bank - n });
        await reply(
          T('rpg.tarik_bank', { v1: (semua ? ' (SEMUA)' : '') }) +
          T('rpg.money_ditarik_ke_kantong', { v1: (formatNum(n)) }) +
          T('rpg.kantong_4', { v1: (formatNum(dompet + n)) }) +
          `🏦 Bank    : *${formatNum(bank - n)}*`
        );
        return true;
      }

      await reply(
        `🏦 *ATM — Perintah*\n\n` +
        T('rpg.atm_jumlah_setor_ke', { v1: (p), v2: (p) }) +
        T('rpg.atm_all_setor_semua_2', { v1: (p) }) +
        T('rpg.atm_pull_jumlah_tarik', { v1: (p), v2: (p) }) +
        T('rpg.atm_pull_all_tarik_2', { v1: (p) }) +
        T('rpg.bank_simpan_tarik_jumlah', { v1: (p) }) +
        T('rpg.lihat_saldo_money_2', { v1: (p) })
      );
      return true;
    }

    // ── mancing ───────────────────────────────────────────────────────────────
    case 'mancing': {
      const botId  = botData.id;
      const member = await getOrCreateMember(botId, sender, pushName);
      if (!member) { await reply(T('rpg.user_tidak_valid')); return true; }

      // Cek ramah di JS (biar pesannya spesifik), penjaga sebenarnya di DB.
      const sisaCd = cdRemain(member.last_mancing, MANCING_COOLDOWN);
      if (sisaCd > 0) {
        const mnt = Math.floor(sisaCd / 60000);
        const dtk = Math.floor((sisaCd % 60000) / 1000);
        await reply(T('rpg.joran_masih_basah_ncoba', { v1: (mnt), v2: (dtk) }));
        return true;
      }
      const energiAwal = energiSekarang(member);
      if (energiAwal < 15) { await reply(pesanEnergiKurang(energiAwal, 15, T)); return true; }

      // Animasi mancing (single message langsung)
      const ikan   = pickIkan();
      const reward = ikan.tier === 'Sampah' ? 0
        : Math.floor(Math.random() * (ikan.max - ikan.min + 1)) + ikan.min;
      const xpGet  = ikan.xp + (ctx.isPremium ? 2 : 0);

      // Hitung level up
      const { xp: newXp, level: newLevel } = calcXpLevel(member.xp, member.level || 1, xpGet);

      // Satu query: cooldown + potong energi + reward. Tidak ada energi
      // terpotong tanpa imbalan kalau request paralel menang duluan.
      const dapat = await klaimBerEnergi(botId, sender, {
        kolomWaktu:  'last_mancing',
        ambangMs:    MANCING_COOLDOWN,
        biayaEnergi: 15,
        energiMaks:  ENERGI_MAKS,
        energiBaru:  energiAwal - 15,
        tambah:      { money: reward },
        absolut:     { xp: newXp, level: newLevel },
      });
      if (!dapat) {
        await reply(T('rpg.joran_masih_basah_ncoba_2'));
        return true;
      }

      const sesudah = await findMember(botId, sender);
      const TIER_LABELS = { Kecil: T('rpg.kecil'), Sedang: T('rpg.sedang'), Besar: T('rpg.besar'), Langka: T('rpg.langka'), Sampah: T('rpg.sampah') };

      let txt =
        T('rpg.mancing') +
        T('rpg.dapat_3', { v1: (ikan.emoji), v2: (ikan.nama) }) +
        T('rpg.tier', { v1: (TIER_LABELS[ikan.tier]) });

      if (ikan.tier === 'Sampah') {
        txt += T('rpg.wah_dapat_sampah_lebih');
      } else {
        txt +=
          `💰 Nilai: *+${formatNum(reward)}*\n` +
          `✨ XP   : *+${xpGet} XP*`;
        if (newLevel > (member.level || 1)) {
          txt += T('rpg.level_up_naik_ke', { v1: (newLevel), v2: (getRankByLevel(newLevel)) });
        }
        if (ctx.isPremium) txt += `\n⭐ Bonus XP premium diterapkan!`;
        txt += T('rpg.ntotal_energi_sisa', { v1: (formatNum(sesudah?.money ?? '-')), v2: (energiAwal - 15) });
      }

      await reply(txt);
      return true;
    }

    // ── uptname — ganti nama user (auto-register friendly) ──────────────────
    case 'uptname': {
      const botId = botData.id;

      // Owner bisa ganti nama orang lain via mention/reply
      let targetJid  = sender;
      let targetLabel = 'dirimu';
      if (ctx.isOwner) {
        const mentioned = ctx.mentions?.[0];
        const quotedJid = ctx.quoted?.sender;
        if (mentioned) {
          targetJid    = mentioned;
          targetLabel  = `@${mentioned.split('@')[0]}`;
        } else if (quotedJid) {
          targetJid    = quotedJid;
          targetLabel  = `@${quotedJid.split('@')[0]}`;
        }
      }

      let nama = args.join(' ').trim();
      // Tanpa argumen → pakai pushName si target (sinkron sama nama WA sekarang)
      if (!nama) {
        const isSelf = targetJid === sender;
        const srcName = isSelf ? (pushName || 'User') : (ctx.pushName || 'User');
        const baseName = srcName.replace(/[^a-zA-Z0-9 ]/g, '').trim().slice(0, 20);
        nama = baseName || 'User';
      }

      if (nama.length < 3 || nama.length > 30) { await reply(T('rpg.nama_harus_30_karakter')); return true; }

      // Auto-buat row kalau belum ada, lalu set nama
      await getOrCreateMember(botId, targetJid, nama);
      await db.rpg.setName(botId, targetJid, nama);

      await reply(
        T('rpg.nama_berhasil_diubah') +
        `👤 ${targetLabel === 'dirimu' ? 'Namamu sekarang' : `Nama ${targetLabel} sekarang`}: *${nama}*`
      );
      return true;
    }

    // ── unreg ─────────────────────────────────────────────────────────────────
    case 'unreg': {
      const botId = botData.id;

      // Owner bisa unreg target via mention/reply, user biasa unreg diri sendiri
      let targetJid  = sender;
      let targetLabel = 'dirimu sendiri';

      if (ctx.isOwner) {
        const mentioned = ctx.mentions?.[0];
        const quotedJid = ctx.quoted?.sender;
        if (mentioned) {
          targetJid   = mentioned;
          targetLabel = `@${mentioned.split('@')[0]}`;
        } else if (quotedJid) {
          targetJid   = quotedJid;
          targetLabel = `@${quotedJid.split('@')[0]}`;
        }
      }

      const checkRows = [await db.rpg.find(botId, targetJid)];

      if (!checkRows[0] || !checkRows[0].registered) {
        await reply(T('rpg.belum_terdaftar', { v1: (targetJid === sender ? 'Kamu' : targetLabel) }));
        return true;
      }

      const namaTarget = checkRows[0].name || targetLabel;

      // Reset data — hapus registered dan nama, reset semua stat
      await db.rpg.unreg(botId, targetJid);

      if (targetJid === sender) {
        await reply(T('rpg.akunmu_telah_dihapus_dari', { v1: (namaTarget) }));
      } else {
        await reply(T('rpg.akun_berhasil_di_unreg', { v1: (namaTarget) }));
      }
      return true;
    }

    // ── kerja ─────────────────────────────────────────────────────────────────
    case 'kerja': {
      const botId = botData.id;
      const member = await getOrCreateMember(botId, sender, pushName);
      if (!member) { await reply(T('rpg.user_tidak_valid')); return true; }

      // Cek cooldown
      const sisaCd = cdRemain(member.last_kerja, KERJA_COOLDOWN);
      if (sisaCd > 0) {
        const jam = Math.floor(sisaCd / 3600000);
        const mnt = Math.floor((sisaCd % 3600000) / 60000);
        const dtk = Math.floor((sisaCd % 60000) / 1000);
        await reply(T('rpg.kamu_masih_lelah_nistirahat', { v1: (jam), v2: (mnt), v3: (dtk) }));
        return true;
      }
      const energiAwal = energiSekarang(member);
      if (energiAwal < 25) { await reply(pesanEnergiKurang(energiAwal, 25, T)); return true; }

      const JOBS = [
        { nama: 'Petani',    min: 80,  max: 200, xp: 5  },
        { nama: 'Nelayan',   min: 100, max: 250, xp: 7  },
        { nama: 'Pedagang',  min: 150, max: 350, xp: 10 },
        { nama: 'Penjaga',   min: 120, max: 280, xp: 8  },
        { nama: 'Pengrajin', min: 130, max: 300, xp: 9  },
        { nama: 'Pemburu',   min: 200, max: 450, xp: 12 },
        { nama: 'Karyawan Salon', min: 140, max: 320, xp: 9 },
        { nama: 'Hair Stylist',   min: 200, max: 420, xp: 11 },
      ];
      const job    = JOBS[Math.floor(Math.random() * JOBS.length)];
      const reward = Math.floor(Math.random() * (job.max - job.min + 1)) + job.min;
      const xpGet  = job.xp + (ctx.isPremium ? 3 : 0);

      // Hitung level up
      const { xp: newXp, level: newLevel } = calcXpLevel(member.xp, member.level || 1, xpGet);

      // Satu query: cooldown + energi + reward.
      const dapat = await klaimBerEnergi(botId, sender, {
        kolomWaktu:  'last_kerja',
        ambangMs:    KERJA_COOLDOWN,
        biayaEnergi: 25,
        energiMaks:  ENERGI_MAKS,
        energiBaru:  energiAwal - 25,
        tambah:      { money: reward },
        absolut:     { xp: newXp, level: newLevel },
      });
      if (!dapat) {
        await reply(T('rpg.kamu_masih_lelah_ncoba'));
        return true;
      }

      const sesudah = await findMember(botId, sender);
      let txt =
        T('rpg.kerja_3', { v1: (job.nama) }) +
        T('rpg.dapat_4', { v1: (formatNum(reward)) }) +
        `✨ XP   : *+${xpGet} XP*`;
      if (newLevel > (member.level || 1)) {
        txt += T('rpg.level_up_kamu_naik', { v1: (newLevel), v2: (getRankByLevel(newLevel)) });
      }
      if (ctx.isPremium) txt += T('rpg.bonus_xp_premium_sudah');
      txt += T('rpg.ntotal_energi_sisa', { v1: (formatNum(sesudah?.money ?? '-')), v2: (energiAwal - 25) });
      await reply(txt);
      return true;
    }

    // ── transfer / tf ─────────────────────────────────────────────────────────
    // .tf money @user 1000  → pindah Money (pajak 2%)
    // .tf limit @user 20    → pindah kuota limit (tanpa pajak)
    // .tf @user 1000        → tanpa opsi = money, command lama tetap jalan
    case 'tflimit':
    case 'tfl':
    case 'bagilimit':
    case 'transfer':
    case 'tf': {
      if (!isGroup) { await reply(T('rpg.transfer_hanya_bisa_dilakukan')); return true; }
      const botId     = botData.id;
      const dariAlias = ['tflimit', 'tfl', 'bagilimit'].includes(command);

      // Opsi jenis transfer di kata pertama; tanpa opsi = money.
      const JENIS_TF = { money: 'money', uang: 'money', koin: 'money', limit: 'limit', lim: 'limit' };
      const kata0    = (args[0] || '').toLowerCase();
      let jenis      = dariAlias ? 'limit' : 'money';
      let sisaArgs   = args;
      if (!dariAlias && JENIS_TF[kata0]) { jenis = JENIS_TF[kata0]; sisaArgs = args.slice(1); }

      let target    = jidTarget(ctx, sisaArgs);
      const nominal = parseInt(sisaArgs.filter(a => !a.startsWith('@')).join(''), 10);

      // Grup mode LID: tag datang sebagai `...@lid`. Pilih kunci yang barisnya
      // sudah ada (nomor kalau member itu tercatat sebagai nomor, LID kalau
      // grupnya memang pakai LID) — supaya transfer masuk ke akun yang sama
      // dengan yang dilihat `.me`, bukan bikin baris bayangan.
      if (target && isLid(target)) {
        const pn = await lengkapiLid(client, jid, target);
        if (pn !== target) {
          const barisPn  = await findMember(botId, pn);
          const barisLid = barisPn ? null : await findMember(botId, target);
          target = barisLid ? target : pn;
        }
      }

      if (!target || !nominal || isNaN(nominal)) {
        if (jenis === 'limit') {
          const sudah = await hitungTransferHari(botId, sender);
          const saya  = await findMember(botId, sender);
          await reply(
            T('rpg.transfer_limit') +
            T('rpg.limit_kamu') + (Number(saya && saya.lim) || 0) + '*\n' +
            T('rpg.kuota_transfer_hari_ini') + sudah + '/' + TRANSFER_LIMIT_HARIAN + '*\n\n' +
            T('rpg.penggunaan') + p + T('rpg.tf_limit_user_jumlah') +
            T('rpg.contoh') + p + 'tf limit @John 20'
          );
          return true;
        }
        await reply(
          'Penggunaan:\n' +
          p + T('rpg.tf_money_user_jumlah') +
          p + T('rpg.tf_limit_user_jumlah_2') +
          T('rpg.contoh') + p + 'tf money @John 1000\n' +
          '_Tanpa opsi = money._'
        );
        return true;
      }
      if (target === sender) { await reply(T('rpg.tidak_bisa_transfer_ke')); return true; }
      if (nominal <= 0) { await reply(T('rpg.jumlah_tidak_valid')); return true; }
      if (jenis === 'money' && nominal < 10) { await reply(T('rpg.minimal_transfer_10_money')); return true; }

      // Pastikan kedua row ada — di luar transaksi; idempotent.
      const pengirim = await getOrCreateMember(botId, sender, pushName);
      if (!pengirim) { await reply(T('rpg.user_tidak_valid')); return true; }
      let targetRow = await findMember(botId, target);
      if (!targetRow) targetRow = await getOrCreateMember(botId, target, resolveMentionNum(target));
      if (!targetRow) {
        await reply(
          T('rpg.user_tidak_ditemukan') +
          T('rpg.tag_kutip_pesannya_atau') + p + 'tf 62812xxxx 1000'
        );
        return true;
      }

      const sudah = await hitungTransferHari(botId, sender);
      if (sudah >= TRANSFER_LIMIT_HARIAN) {
        await reply(
          T('rpg.limit_transfer_harian_habis') +
          T('rpg.maksimal') + TRANSFER_LIMIT_HARIAN + T('rpg.transfer_per_hari_money') +
          T('rpg.sudah_dipakai') + sudah + '/' + TRANSFER_LIMIT_HARIAN + '*\n\n' +
          T('rpg.coba_lagi_besok_ya')
        );
        return true;
      }

      // ── jenis limit: potong kuota limit, tanpa pajak ──
      if (jenis === 'limit') {
        let resLim;
        try {
          resLim = await transferLimit(botId, sender, target, nominal);
        } catch (e) {
          await reply(T('rpg.gagal_transfer_limit') + rapikanError(e));
          return true;
        }
        if (!resLim.ok) {
          if (resLim.reason === 'insufficient') {
            await reply(
              T('rpg.limit_tidak_cukup') +
              T('rpg.limit_kamu') + (Number(pengirim.lim) || 0) + '*\n' +
              T('rpg.dibutuhkan') + nominal + '*'
            );
          } else {
            await reply(T('rpg.transfer_limit_gagal_coba'));
          }
          return true;
        }

        try {
          await catatTransfer(botId, sender, target, nominal, nominal, 0);
        } catch (e) {
          console.error(T('rpg.transfer_gagal_catat_riwayat'), e.message);
        }

        await client.message.send(jid,
          T('rpg.transfer_limit_berhasil') +
          T('rpg.dari') + resolveMentionNum(sender) + '\n' +
          'Ke    : @' + resolveMentionNum(target) + '\n' +
          T('rpg.jumlah') + nominal + ' limit*\n\n' +
          T('rpg.sisa_limit_kamu') + resLim.dariBaru + '*\n' +
          'Limit @' + resolveMentionNum(target) + ': *' + resLim.keBaru + '*\n' +
          T('rpg.kuota_transfer_hari_ini') + (sudah + 1) + '/' + TRANSFER_LIMIT_HARIAN + '*',
          { mentions: [sender, target] }
        );
        return true;
      }

      // ── jenis money: potong tax 2% ──
      const tax      = Math.floor(nominal * 0.02);
      const diterima = nominal - tax;

      // transferMoney mengunci kedua row dalam satu transaksi — anti double-spend.
      let res;
      try {
        res = await transferMoney(botId, sender, target, diterima, nominal);
      } catch (e) {
        await reply(T('rpg.gagal_transfer', { v1: (rapikanError(e)) }));
        return true;
      }
      if (!res.ok) {
        if (res.reason === 'insufficient') {
          await reply(T('rpg.money_tidak_cukup_nmoney', { v1: (formatNum(pengirim.money || 0)), v2: (formatNum(nominal)) }));
        } else {
          await reply(T('rpg.transfer_gagal_coba_lagi'));
        }
        return true;
      }

      try {
        await catatTransfer(botId, sender, target, nominal, diterima, tax);
      } catch (e) {
        console.error(T('rpg.transfer_gagal_catat_riwayat_2'), e.message);
      }

      await client.message.send(jid,
        T('rpg.transfer_berhasil') +
        T('rpg.dari_2', { v1: (resolveMentionNum(sender)) }) +
        `Ke    : @${resolveMentionNum(target)}\n` +
        T('rpg.jumlah_2', { v1: (formatNum(nominal)) }) +
        T('rpg.pajak', { v1: (formatNum(tax)) }) +
        T('rpg.diterima', { v1: (formatNum(diterima)) }) +
        T('rpg.sisa_money_kamu', { v1: (formatNum(res.dariBaru)) }) +
        T('rpg.kuota_transfer_hari_ini_2', { v1: (sudah + 1), v2: (TRANSFER_LIMIT_HARIAN) }),
        { mentions: [sender, target] }
      );
      return true;
    }

    // ── coinflip ──────────────────────────────────────────────────────────────
    case 'coinflip':
    case 'cf': {
      const botId  = botData.id;
      const pilihan = (args[0] || '').toLowerCase();
      const nominal = parseInt(args[1] || args[0], 10);

      if (!['heads', 'tails', 'h', 't', 'angka', 'gambar'].includes(pilihan) || !nominal || isNaN(nominal)) {
        await reply(
          `🪙 *COIN FLIP*\n\n` +
          T('rpg.penggunaan_coinflip_heads_tails', { v1: (p) }) +
          T('rpg.contoh_coinflip_heads_200', { v1: (p) }) +
          `Alias: h = heads, t = tails, angka = heads, gambar = tails`
        );
        return true;
      }
      if (nominal < 10) { await reply(T('rpg.minimal_taruhan_10_money')); return true; }
      if (nominal > 50000) { await reply(T('rpg.maksimal_taruhan_50_000')); return true; }

      // Pastikan row ada. Cek saldo di sini untuk pesan yang manusiawi;
      // updateMoneyDelta mengunci baris yang sama dan revalidasi atomik.
      const member = await getOrCreateMember(botId, sender, pushName);
      if (!member || (Number(member.money) || 0) < nominal) {
        await reply(T('rpg.money_tidak_cukup_nmoney_2', { v1: (formatNum(member?.money || 0)) }));
        return true;
      }

      const isHeads = ['heads', 'h', 'angka'].includes(pilihan);
      const result  = Math.random() < 0.5 ? 'heads' : 'tails';
      const menang  = isHeads === (result === 'heads');
      const delta   = menang ? nominal : -nominal;

      // updateMoneyDelta mengunci row + validasi saldo atomik — flood coinflip
      // tidak bisa bikin saldo jadi negatif atau duplikasi kemenangan.
      const r = await updateMoneyDelta(botId, sender, delta);
      if (!r.ok) {
        if (r.reason === 'insufficient') {
          await reply(T('rpg.money_tidak_cukup_saldo'));
        } else {
          await reply(T('rpg.gagal_2', { v1: (rapikanError(new Error(r.reason))) }));
        }
        return true;
      }

      await reply(
        `🪙 *COIN FLIP*\n\n` +
        `Pilihanmu : *${isHeads ? 'Heads (Angka)' : 'Tails (Gambar)'}*\n` +
        T('rpg.hasil_2', { v1: (result === 'heads' ? '🔵 Heads (Angka)' : '🟡 Tails (Gambar)') }) +
        (menang
          ? T('rpg.menang_2', { v1: (formatNum(nominal)) })
          : T('rpg.kalah', { v1: (formatNum(nominal)) })) +
        `\n\nSisa Money: *${formatNum(r.money)}*`
      );
      return true;
    }

    // ── tictactoe ─────────────────────────────────────────────────────────────
    case 'tictactoe_old':
    case 'ttt_old': {
      if (!isGroup) { await reply(T('rpg.tictactoe_hanya_bisa_dimainkan')); return true; }
      const mentioned = getMentioned(ctx);
      const target    = mentioned[0];
      if (!target) { await reply(T('rpg.penggunaan_tictactoe_lawan_ncontoh', { v1: (p), v2: (p) })); return true; }
      if (target === sender) { await reply(T('rpg.tidak_bisa_main_melawan')); return true; }

      const roomId = `ttt:${jid}:${sender}:${target}`;
      // Cek apakah sudah ada game aktif di grup ini
      const activeRoom = [...tictactoeGames.values()].find(r => r.jid === jid);
      if (activeRoom) { await reply(T('rpg.masih_ada_game_tictactoe')); return true; }

      const board = Array(9).fill('⬜');
      tictactoeGames.set(roomId, {
        roomId, jid,
        p1: sender, p2: target,
        board,
        turn: sender, // p1 mulai
        status: 'playing',
      });

      const mentionP1 = resolveMentionNum(sender);
      const mentionP2 = resolveMentionNum(target);

      await client.message.send(jid,
        T('rpg.tictactoe') +
        T('rpg.vs', { v1: (mentionP1), v2: (mentionP2) }) +
        `${renderTTTBoard(board)}\n\n` +
        T('rpg.giliran', { v1: (mentionP1) }) +
        T('rpg.cara_main_ketik_angka') +
        `1️⃣2️⃣3️⃣\n4️⃣5️⃣6️⃣\n7️⃣8️⃣9️⃣`,
        { mentions: [sender, target] }
      );
      return true;
    }

    // ── .gacha ────────────────────────────────────────────────────────────────
    case 'gacha': {
      const botId = botData.id;
      const member = await getOrCreateMember(botId, sender, pushName);

      const GACHA_COST = 300;
      const GACHA_TABLE = [
        // [ nama, rarity, koin_min, koin_max, xp, emoji, weight ]
        { nama: 'Batu Biasa',      rarity: 'Common',    koin: [0,   0],    xp: 0,  emoji: '🪨', weight: 35 },
        { nama: 'Koin Receh',      rarity: 'Common',    koin: [50,  150],  xp: 2,  emoji: '🪙', weight: 30 },
        { nama: 'Ramuan Kecil',    rarity: 'Common',    koin: [100, 200],  xp: 5,  emoji: '🧪', weight: 15 },
        { nama: 'Pedang Rusak',    rarity: 'Uncommon',  koin: [200, 400],  xp: 10, emoji: '⚔️', weight: 10 },
        { nama: 'Tameng Retak',    rarity: 'Uncommon',  koin: [200, 400],  xp: 10, emoji: '🛡️', weight: 7  },
        { nama: 'Jimat Keberuntungan', rarity: 'Rare',  koin: [500, 900],  xp: 25, emoji: '🍀', weight: 2  },
        { nama: 'Kristal Langka',  rarity: 'Rare',      koin: [800, 1500], xp: 40, emoji: '💎', weight: 1  },
      ];

      if ((member.money || 0) < GACHA_COST) {
        await reply(T('rpg.money_tidak_cukup_nbiaya', { v1: (formatNum(GACHA_COST)), v2: (formatNum(member.money || 0)) }));
        return true;
      }

      // Weighted random pick
      const totalW = GACHA_TABLE.reduce((a, b) => a + b.weight, 0);
      let rand = Math.random() * totalW;
      let hasil = GACHA_TABLE[0];
      for (const item of GACHA_TABLE) {
        rand -= item.weight;
        if (rand <= 0) { hasil = item; break; }
      }

      const koinDapat = hasil.koin[0] === 0 ? 0 : Math.floor(Math.random() * (hasil.koin[1] - hasil.koin[0] + 1)) + hasil.koin[0];

      // Uang & XP dipisah: uang lewat updateMoneyDelta (kunci baris + cek saldo
      // atomik), XP lewat applyXpGain (satu-satunya jalur XP, hitung level).
      // Dulu keduanya satu updateMember({money}) — baca-lalu-tulis `member.money`
      // yang bisa dua kali lolos cek saldo saat gacha dispam.
      const rMoney = await updateMoneyDelta(botId, sender, -GACHA_COST + koinDapat);
      if (!rMoney.ok) {
        await reply(rMoney.reason === 'insufficient'
          ? T('rpg.money_tidak_cukup_nbiaya_2', { v1: (formatNum(GACHA_COST)) })
          : T('rpg.gagal_memproses_gacha_coba'));
        return true;
      }
      const newMoney = rMoney.money;
      const res      = await applyXpGain(botId, sender, hasil.xp);

      const rarityEmoji = { Common: '⚪', Uncommon: '🟢', Rare: '🔵', Epic: '🟣', Legendary: '🟡' };
      await reply(
        `🎰 *GACHA*\n\n` +
        T('rpg.biaya_2', { v1: (formatNum(GACHA_COST)) }) +
        `╔══════════════╗\n` +
        `║  ${hasil.emoji} ${hasil.nama.padEnd(12)}\n` +
        `║  ${rarityEmoji[hasil.rarity] || '⚪'} ${hasil.rarity}\n` +
        `╚══════════════╝\n\n` +
        T('rpg.dapat_5', { v1: (formatNum(koinDapat)) }) +
        `⭐ XP: +${hasil.xp}\n` +
        (res.leveledUp ? T('rpg.level_up_naik_ke_2', { v1: (res.newLevel), v2: (getRankByLevel(res.newLevel)) }) : '') +
        `\n\nSisa Money: *${formatNum(newMoney)}*`
      );
      return true;
    }

    // ── .slot ─────────────────────────────────────────────────────────────────
    case 'slot': {
      const botId = botData.id;
      const member = await getOrCreateMember(botId, sender, pushName);

      const SLOT_COST = 100;
      const SLOT_SYMBOLS = ['🍒', '🍋', '🍇', '⭐', '💎', '🔔', '🍀'];
      // Bobot: simbol mahal lebih jarang
      const SLOT_WEIGHTS = [30, 25, 20, 12, 5, 5, 3];

      if ((member.money || 0) < SLOT_COST) {
        await reply(T('rpg.money_tidak_cukup_nbiaya_3', { v1: (formatNum(SLOT_COST)), v2: (formatNum(member.money || 0)) }));
        return true;
      }

      function pickSlotSymbol() {
        const total = SLOT_WEIGHTS.reduce((a, b) => a + b, 0);
        let r = Math.random() * total;
        for (let i = 0; i < SLOT_SYMBOLS.length; i++) {
          r -= SLOT_WEIGHTS[i];
          if (r <= 0) return SLOT_SYMBOLS[i];
        }
        return SLOT_SYMBOLS[0];
      }

      const reels = [pickSlotSymbol(), pickSlotSymbol(), pickSlotSymbol()];
      const [a, b, c] = reels;

      // Hitung kemenangan
      let multiplier = 0;
      let resultText = T('rpg.tidak_menang');
      if (a === b && b === c) {
        // Jackpot — tiga sama
        const jackpots = { '💎': 50, '🍀': 30, '⭐': 20, '🔔': 15, '🍇': 10, '🍒': 8, '🍋': 6 };
        multiplier = jackpots[a] || 5;
        resultText = `🎉 *JACKPOT! ${a}${b}${c}*`;
      } else if (a === b || b === c || a === c) {
        // Dua sama
        multiplier = 2;
        resultText = '✨ Dua sama! x2';
      } else if (reels.includes('💎')) {
        // Ada diamond = kembali modal
        multiplier = 1;
        resultText = T('rpg.ada_diamond_balik_modal');
      }

      const menang   = Math.floor(SLOT_COST * multiplier);
      // updateMoneyDelta: kunci baris + cek saldo atomik. Cek `member.money`
      // di atas cuma untuk pesan yang ramah; ini yang benar-benar menjaga.
      const delta    = -SLOT_COST + menang;
      const r        = await updateMoneyDelta(botId, sender, delta);
      if (!r.ok) {
        await reply(r.reason === 'insufficient'
          ? T('rpg.money_tidak_cukup_nbiaya_4', { v1: (formatNum(SLOT_COST)) })
          : T('rpg.gagal_memproses_slot_coba'));
        return true;
      }
      const newMoney = r.money;

      await reply(
        `🎰 *SLOT MACHINE*\n\n` +
        `╔═══════════╗\n` +
        `║ ${a}  ${b}  ${c} ║\n` +
        `╚═══════════╝\n\n` +
        `${resultText}\n` +
        `Bayar: -${formatNum(SLOT_COST)}\n` +
        T('rpg.dapat_6', { v1: (formatNum(menang)) }) +
        T('rpg.sisa_money', { v1: (formatNum(newMoney)) }) +
        `_══ Jackpot ══_\n` +
        `_💎 x50  🍀 x30  ⭐ x20  🔔 x15_\n` +
        `_🍇 x10  🍒 x8   🍋 x6_`
      );
      return true;
    }

    // ── hourly ────────────────────────────────────────────────────────────────
    case 'hourly': {
      const botId  = botData.id;
      const member = await getOrCreateMember(botId, sender, pushName);
      if (!member) { await reply(T('rpg.user_tidak_valid')); return true; }

      const HOURLY_COOLDOWN = 3600 * 1000; // 1 jam
      const sisaCd = cdRemain(member.last_hourly, HOURLY_COOLDOWN);

      if (sisaCd > 0) {
        const mnt = Math.floor(sisaCd / 60000);
        const dtk = Math.floor((sisaCd % 60000) / 1000);
        await reply(T('rpg.hourly_masih_cooldown_ncoba', { v1: (mnt), v2: (dtk) }));
        return true;
      }

      const koinGet = Math.floor(Math.random() * 151) + 100; // 100–250
      const xpGet   = Math.floor(Math.random() * 6) + 5 + (ctx.isPremium ? 3 : 0); // 5–10 (+3 premium)

      const { xp: newXp, level: newLevel } = calcXpLevel(member.xp, member.level || 1, xpGet);

      // UPDATE bersyarat: cooldown di WHERE, jadi spam tidak bisa dobel klaim.
      // money = reward (delta), xp/level = hasil hitungan JS (absolut).
      const dapat = await klaimBerkala(botId, sender, 'last_hourly', HOURLY_COOLDOWN,
        { money: koinGet },
        { xp: newXp, level: newLevel });
      if (!dapat) {
        await reply(T('rpg.hourly_masih_cooldown_ncoba_2'));
        return true;
      }

      const sesudah = await findMember(botId, sender);
      let txt =
        `⏰ *HOURLY CLAIM*\n\n` +
        `💰 Money : *+${formatNum(koinGet)}*\n` +
        `✨ XP   : *+${xpGet}*`;
      if (newLevel > (member.level || 1)) txt += T('rpg.level_up_level_2', { v1: (newLevel), v2: (getRankByLevel(newLevel)) });
      if (ctx.isPremium) txt += `\n⭐ Bonus XP premium!`;
      txt += T('rpg.ntotal_nklaim_lagi_dalam', { v1: (formatNum(sesudah?.money ?? '-')) });
      await reply(txt);
      return true;
    }

    // ── weekly ────────────────────────────────────────────────────────────────
    case 'weekly': {
      const botId  = botData.id;
      const member = await getOrCreateMember(botId, sender, pushName);

      const WEEKLY_COOLDOWN = 7 * 86400 * 1000; // 7 hari
      const sisaCd = cdRemain(member.last_weekly, WEEKLY_COOLDOWN);
      const now    = Date.now();

      if (sisaCd > 0) {
        const hari = Math.floor(sisaCd / 86400000);
        const jam  = Math.floor((sisaCd % 86400000) / 3600000);
        const mnt  = Math.floor((sisaCd % 3600000) / 60000);
        await reply(T('rpg.weekly_masih_cooldown_ncoba', { v1: (hari), v2: (jam), v3: (mnt) }));
        return true;
      }

      const koinGet  = Math.floor(Math.random() * 1001) + 2000; // 2000–3000
      const xpGet    = Math.floor(Math.random() * 51) + 50 + (ctx.isPremium ? 20 : 0); // 50–100 (+20 premium)
      const limGet   = 10; // +10 limit

      const { xp: newXp, level: newLevel } = calcXpLevel(member.xp, member.level || 1, xpGet);

      // money & lim = delta (money = money + ?), xp/level = absolut.
      const dapat = await klaimBerkala(botId, sender, 'last_weekly', WEEKLY_COOLDOWN,
        { money: koinGet, lim: limGet },
        { xp: newXp, level: newLevel });
      if (!dapat) {
        await reply(T('rpg.weekly_masih_cooldown_ncoba_2'));
        return true;
      }

      const sesudah = await findMember(botId, sender);

      let txt =
        `📅 *WEEKLY CLAIM*\n\n` +
        `💰 Money : *+${formatNum(koinGet)}*\n` +
        `✨ XP    : *+${xpGet}*\n` +
        `🔋 Limit : *+${limGet}*`;
      if (newLevel > (member.level || 1)) txt += T('rpg.level_up_level_2', { v1: (newLevel), v2: (getRankByLevel(newLevel)) });
      if (ctx.isPremium) txt += `\n⭐ Bonus XP premium!`;
      txt += T('rpg.ntotal_nklaim_lagi_dalam_2', { v1: (formatNum(sesudah?.money ?? '-')) });
      await reply(txt);
      return true;
    }

    // ── dailymisi ─────────────────────────────────────────────────────────────
    case 'dailymisi': {
      const botId  = botData.id;
      const member = await getOrCreateMember(botId, sender, pushName);

      const MISI_COOLDOWN = 86400 * 1000; // 24 jam
      const sisaCd = cdRemain(member.last_dailymisi, 86400000);
      const now    = Date.now();

      if (sisaCd > 0) {
        const jam = Math.floor(sisaCd / 3600000);
        const mnt = Math.floor((sisaCd % 3600000) / 60000);
        await reply(T('rpg.misi_harian_sudah_selesai', { v1: (jam), v2: (mnt) }));
        return true;
      }

      // Random misi dari pool
      const MISI_POOL = [
        { nama: T('rpg.kalahkan_monster_hutan'),     koin: [800,  1200], xp: 30, emoji: '🌲' },
        { nama: T('rpg.kumpulkan_10_material_langka'),  koin: [1000, 1500], xp: 40, emoji: '💎' },
        { nama: T('rpg.jelajahi_gua_misterius'),        koin: [900,  1300], xp: 35, emoji: '🕳️' },
        { nama: T('rpg.antar_pesan_ke_desa'), koin: [700,  1100], xp: 25, emoji: '📜' },
        { nama: T('rpg.selamatkan_penduduk_desa'),      koin: [1200, 2000], xp: 50, emoji: '🏘️' },
        { nama: T('rpg.bunuh_bos_dungeon_mini'),        koin: [1500, 2500], xp: 60, emoji: '👹' },
        { nama: T('rpg.cari_harta_karun_terpendam'),    koin: [1100, 1800], xp: 45, emoji: '🗺️' },
      ];
      const misi     = MISI_POOL[Math.floor(Math.random() * MISI_POOL.length)];
      const koinGet  = Math.floor(Math.random() * (misi.koin[1] - misi.koin[0] + 1)) + misi.koin[0];
      const xpGet    = misi.xp + (ctx.isPremium ? 15 : 0);

      // Bonus random
      const bonusRoll = Math.random();
      let bonusTxt = '';
      let bonusKoin = 0;
      if (bonusRoll < 0.15) {
        bonusKoin = Math.floor(koinGet * 0.5);
        bonusTxt  = `\n🍀 *BONUS LUCKY!* +${formatNum(bonusKoin)} ekstra!`;
      }

      const { xp: newXp, level: newLevel } = calcXpLevel(member.xp, member.level || 1, xpGet);

      // money = delta, xp/level = absolut (hasil calcXpLevel).
      const dapat = await klaimBerkala(botId, sender, 'last_dailymisi', MISI_COOLDOWN,
        { money: koinGet + bonusKoin },
        { xp: newXp, level: newLevel });
      if (!dapat) {
        await reply(T('rpg.misi_harian_sudah_selesai_2'));
        return true;
      }

      const sesudah = await findMember(botId, sender);

      let txt =
        T('rpg.misi_harian') +
        T('rpg.misi', { v1: (misi.emoji), v2: (misi.nama) }) +
        `💰 Reward : *+${formatNum(koinGet)}*\n` +
        `✨ XP     : *+${xpGet}*` +
        bonusTxt;
      if (newLevel > (member.level || 1)) txt += T('rpg.level_up_level_2', { v1: (newLevel), v2: (getRankByLevel(newLevel)) });
      if (ctx.isPremium) txt += `\n⭐ Bonus XP premium!`;
      txt += T('rpg.ntotal_nmisi_baru_tersedia', { v1: (formatNum(sesudah?.money ?? '-')) });
      await reply(txt);
      return true;
    }

    // ── adventure ─────────────────────────────────────────────────────────────
    case 'adventure': {
      const botId  = botData.id;
      const member = await getOrCreateMember(botId, sender, pushName);

      const ADV_COOLDOWN = 2 * 3600 * 1000; // 2 jam
      const sisaCd = cdRemain(member.last_adventure, ADV_COOLDOWN);
      const now    = Date.now();

      if (sisaCd > 0) {
        const jam = Math.floor(sisaCd / 3600000);
        const mnt = Math.floor((sisaCd % 3600000) / 60000);
        await reply(T('rpg.kamu_masih_lelah_setelah', { v1: (jam), v2: (mnt) }));
        return true;
      }

      // Cek equipment — level gear ada di hewan_json.gear, durability menentukan
      // apakah bonusnya masih berlaku
      const sword = gearDipakai(member, 'weapon');
      const armor = gearDipakai(member, 'armor');
      const level = member.level || 1;
      const data  = bacaJson(member);

      if (sword < 1 || armor < 1) {
        await reply(
          T('rpg.kamu_belum_siap_bertualang') +
          T('rpg.butuh_senjata_dan_armor') +
          T('rpg.senjata_4', { v1: (statGear(member, 'weapon', T)) }) +
          T('rpg.armor_4', { v1: (statGear(member, 'armor', T)) }) +
          T('rpg.beli_di_store_benerin', { v1: (p), v2: (p) })
        );
        return true;
      }

      // Energi dipotong TERAKHIR, setelah semua syarat lolos — biar pemain
      // nggak kehilangan energi buat aktivitas yang tetep ditolak.
      const cukupEnergi = await pakaiEnergi(botId, sender, member, 40);
      if (!cukupEnergi.ok) { await reply(pesanEnergiKurang(cukupEnergi.energi, 40, T)); return true; }

      // Monster berdasarkan level
      const MONSTERS = [
        { nama: 'Tikus Hutan',    hp: 30,  atk: 5,  reward: [100, 200],   xp: 10, emoji: '🐀', minLv: 1  },
        { nama: 'Goblin Kecil',   hp: 50,  atk: 10, reward: [200, 400],   xp: 18, emoji: '👺', minLv: 2  },
        { nama: 'Serigala Lapar', hp: 80,  atk: 15, reward: [350, 600],   xp: 28, emoji: '🐺', minLv: 3  },
        { nama: 'Ork Berzirah',   hp: 120, atk: 22, reward: [600, 1000],  xp: 40, emoji: '🧌', minLv: 5  },
        { nama: 'Naga Muda',      hp: 200, atk: 35, reward: [1200, 2000], xp: 70, emoji: '🐉', minLv: 8  },
        { nama: 'Iblis Hutan',    hp: 300, atk: 50, reward: [2500, 4000], xp: 110, emoji: '😈', minLv: 12 },
      ];

      // Filter monster yang sesuai level, ambil yang terberat bisa dilawan
      const eligible = MONSTERS.filter(m => m.minLv <= level);
      const monster  = eligible[Math.floor(Math.random() * eligible.length)];

      // Hitung ATK & DEF player
      const sk = bacaSkill(member);
      const playerAtk = 10 + (level * 3) + (sword * 5) + sk.atk;
      const playerDef = 5  + (level * 2) + (armor * 4) + sk.def;
      // HP dasar WAJIB dibatasi 100. Dulu nilai healt dipakai apa adanya lalu
      // hasil sisa pertarungan ditulis kembali ke kolom yang sama, sehingga
      // HP menumpuk tiap ronde dan membengkak sampai ratusan ribu.
      const hpDasar   = Math.min(HEALTH_MAKS, Math.max(1, Number(member.healt) || HEALTH_MAKS));
      const playerHp  = hpDasar + (sk.hp * 5);

      // Simulasi pertarungan (max 10 ronde)
      let pHp = playerHp;
      let mHp = monster.hp;
      let ronde = 0;
      let log = [];

      while (pHp > 0 && mHp > 0 && ronde < 10) {
        ronde++;
        // Player serang monster
        const dmgToM = Math.max(1, playerAtk - Math.floor(Math.random() * 5));
        mHp -= dmgToM;
        // Monster serang player
        const dmgToP = Math.max(1, monster.atk - playerDef + Math.floor(Math.random() * 5));
        pHp -= dmgToP;
        if (ronde <= 3) log.push(T('rpg.ronde_kamu_health_monster', { v1: (ronde), v2: (dmgToM), v3: (dmgToP) }));
      }

      const menang = mHp <= 0;
      const now2   = Date.now();

      if (menang) {
        const koinGet = Math.floor(Math.random() * (monster.reward[1] - monster.reward[0] + 1)) + monster.reward[0];
        const xpGet   = monster.xp + (ctx.isPremium ? 10 : 0);
        const { xp: newXp, level: newLevel } = calcXpLevel(member.xp, level, xpGet);
        const newMoney = (Number(member.money) || 0) + koinGet;
        const newHp    = Math.min(HEALTH_MAKS, Math.max(10, Math.floor(pHp))); // HP sisa, maks 100

        // Gear aus dipakai: -3 durability (menang), -5 kalau kalah
        kurangiDur(data, 'weapon', 3);
        kurangiDur(data, 'armor',  3);

        await updateMember(botId, sender, {
          money:         newMoney,
          xp:            newXp,
          level:         newLevel,
          healt:         newHp,
          hewan_json:    JSON.stringify(data),
          last_adventure: now2,
        });

        let txt =
          T('rpg.adventure_menang') +
          T('rpg.musuh', { v1: (monster.emoji), v2: (monster.nama) }) +
          T('rpg.sword_lv_armor_lv', { v1: (sword), v2: (armor) }) +
          log.join('\n') + (log.length ? '\n...\n' : '') +
          T('rpg.dikalahkan_dalam_ronde', { v1: (monster.nama), v2: (ronde) }) +
          `💰 Reward : *+${formatNum(koinGet)}*\n` +
          `✨ XP     : *+${xpGet}*\n` +
          T('rpg.health_sisa', { v1: (newHp) }) +
          barisDur(data, 'weapon', '🗡️', 'Sword', T) +
          barisDur(data, 'armor',  '🛡️', 'Armor', T);
        if (newLevel > level) txt += T('rpg.level_up_level_2', { v1: (newLevel), v2: (getRankByLevel(newLevel)) });
        if (ctx.isPremium) txt += `\n⭐ Bonus XP premium!`;
        txt += T('rpg.ntotal_energi_sisa_nadventure', { v1: (formatNum(newMoney)), v2: (cukupEnergi.energi) });
        await reply(txt);
      } else {
        // Kalah — HP turun drastis, tidak dapat reward, gear lebih aus
        const newHp = Math.min(HEALTH_MAKS, Math.max(5, Math.floor(hpDasar * 0.2)));
        kurangiDur(data, 'weapon', 5);
        kurangiDur(data, 'armor',  5);
        await updateMember(botId, sender, {
          healt:          newHp,
          hewan_json:     JSON.stringify(data),
          last_adventure: now2,
        });
        await reply(
          T('rpg.adventure_kalah') +
          T('rpg.musuh', { v1: (monster.emoji), v2: (monster.nama) }) +
          T('rpg.sword_lv_armor_lv', { v1: (sword), v2: (armor) }) +
          log.join('\n') + (log.length ? '\n...\n' : '') +
          T('rpg.kamu_tidak_mampu_mengalahkan', { v1: (monster.nama) }) +
          T('rpg.health_tersisa_kamu_melarikan', { v1: (newHp) }) +
          barisDur(data, 'weapon', '🗡️', 'Sword', T) +
          barisDur(data, 'armor',  '🛡️', 'Armor', T) +
          T('rpg.upgrade_sword_armor_di', { v1: (p) }) +
          T('rpg.adventure_lagi_dalam_jam')
        );
      }
      return true;
    }

    // ── koboy ─────────────────────────────────────────────────────────────────
    case 'koboy': {
      const botId  = botData.id;
      const member = await getOrCreateMember(botId, sender, pushName);

      const KOBOY_COOLDOWN = 5 * 60 * 60 * 1000; // 5 jam
      const now    = Date.now();
      // Jaga-jaga kalau stempel last_koboy tersimpan di masa depan (jam server
      // pernah meleset): betulkan dulu, jangan biarkan cooldown jadi berlipat.
      if (toEpochMs(member.last_koboy) > now + 60000) {
        await updateMember(botId, sender, { last_koboy: now });
        member.last_koboy = toDbTime(now);
      }
      const sisaCd = cdRemain(member.last_koboy, KOBOY_COOLDOWN);

      if (sisaCd > 0) {
        const jam = Math.floor(sisaCd / 3600000);
        const mnt = Math.floor((sisaCd % 3600000) / 60000);
        if (jam < 1) {
          await reply(`🤠 Kamu masih dalam perjalanan!\n\nKoboy kembali dalam *${mnt} menit*`);
        } else {
          await reply(T('rpg.kamu_masih_dalam_perjalanan', { v1: (jam), v2: (mnt) }));
        }
        return true;
      }

      // Cek apakah sudah ada game koboy aktif dari sender ini
      const PENJAHAT = [
        { nama: 'Billy the Bandit',   sisi: null, reward: 800000,  emoji: '🔫' },
        { nama: 'El Diablo',          sisi: null, reward: 1000000, emoji: '😈' },
        { nama: 'Black Jake',         sisi: null, reward: 1200000, emoji: '🖤' },
        { nama: 'The Outlaw',         sisi: null, reward: 950000,  emoji: '🤠' },
        { nama: 'Rattlesnake Rex',    sisi: null, reward: 1100000, emoji: '🐍' },
      ];
      const penjahat = PENJAHAT[Math.floor(Math.random() * PENJAHAT.length)];
      // Penjahat sembunyi di kiri atau kanan (acak)
      penjahat.sisi = Math.random() < 0.5 ? 'kiri' : 'kanan';

      // Simpan ke store sementara
      koboyStore.set(sender, {
        penjahat,
        botId,
        expires: Date.now() + 60000, // 60 detik untuk jawab
      });

      await reply(
        T('rpg.koboy_tangkap_penjahat') +
        T('rpg.terlihat_bersembunyi', { v1: (penjahat.emoji), v2: (penjahat.nama) }) +
        T('rpg.dia_ada_di_mana') +
        T('rpg.ketik_kiri_atau_kanan') +
        T('rpg.kamu_punya_waktu_60') +
        T('rpg.reward', { v1: (formatNum(penjahat.reward)) })
      );
      return true;
    }

    // ── airdrop ───────────────────────────────────────────────────────────────
    case 'airdrop': {
      const botId  = botData.id;
      const member = await getOrCreateMember(botId, sender, pushName);

      const AIRDROP_COOLDOWN = 2 * 3600 * 1000; // 2 jam
      const sisaCd = cdRemain(member.last_airdrop, AIRDROP_COOLDOWN);
      const now    = Date.now();

      if (sisaCd > 0) {
        const jam = Math.floor(sisaCd / 3600000);
        const mnt = Math.floor((sisaCd % 3600000) / 60000);
        await reply(T('rpg.airdrop_belum_tersedia_ncoba', { v1: (jam), v2: (mnt) }));
        return true;
      }

      // Simpan angka rahasia ke store
      const angkaRahasia = Math.floor(Math.random() * 10) + 1; // 1–10
      airdropStore.set(sender, {
        angka:   angkaRahasia,
        botId,
        expires: Date.now() + 60000, // 60 detik
      });

      await reply(
        T('rpg.airdrop_turun') +
        T('rpg.sebuah_kargo_misterius_jatuh') +
        T('rpg.tebak_angka_10_untuk') +
        T('rpg.waktumu_60_detik') +
        T('rpg.ketik_saja_angkanya_langsung')
      );
      return true;
    }

    // ── maling ────────────────────────────────────────────────────────────────
    case 'maling': {
      const botId  = botData.id;
      const member = await getOrCreateMember(botId, sender, pushName);

      const MALING_COOLDOWN = 7 * 86400 * 1000; // 7 hari
      const sisaCd = cdRemain(member.last_maling, MALING_COOLDOWN);
      const now    = Date.now();

      if (sisaCd > 0) {
        const hari = Math.floor(sisaCd / 86400000);
        const jam  = Math.floor((sisaCd % 86400000) / 3600000);
        await reply(T('rpg.kamu_masih_dalam_daftar', { v1: (hari), v2: (jam) }));
        return true;
      }

      // 60% berhasil, 40% ketangkep
      const berhasil  = Math.random() < 0.60;
      const now2      = Date.now();

      if (berhasil) {
        const LOKASI = [
          { nama: 'Toko Kelontong',  min: 50,  max: 200  },
          { nama: 'Pasar Malam',     min: 80,  max: 300  },
          { nama: T('rpg.rumah_kosong'),    min: 100, max: 400  },
          { nama: 'Gudang Tua',      min: 150, max: 500  },
          { nama: 'Brankas Karatan', min: 200, max: 600  },
        ];
        const lokasi   = LOKASI[Math.floor(Math.random() * LOKASI.length)];
        const koinGet  = Math.floor(Math.random() * (lokasi.max - lokasi.min + 1)) + lokasi.min;
        const newMoney = (Number(member.money) || 0) + koinGet;

        await updateMember(botId, sender, {
          money:       newMoney,
          last_maling: now2,
        });

        await reply(
          T('rpg.maling_berhasil') +
          T('rpg.lokasi', { v1: (lokasi.nama) }) +
          T('rpg.curi', { v1: (formatNum(koinGet)) }) +
          T('rpg.selamat_tapi_hati_hati') +
          `Total: *${formatNum(newMoney)}*\n\n` +
          T('rpg.cooldown_hari_biarkan_suasana')
        );
      } else {
        // Ketangkep — denda 10% koin
        const denda    = Math.floor((Number(member.money) || 0) * 0.10);
        const newMoney = Math.max(0, (Number(member.money) || 0) - denda);

        await updateMember(botId, sender, {
          money:       newMoney,
          last_maling: now2,
        });

        await reply(
          T('rpg.maling_ketangkep') +
          T('rpg.polisi_berhasil_menangkapmu') +
          T('rpg.denda_10', { v1: (formatNum(denda)) }) +
          T('rpg.kamu_dibebaskan_setelah_bayar') +
          `Total: *${formatNum(newMoney)}*\n\n` +
          T('rpg.cooldown_hari_jangan_coba')
        );
      }
      return true;
    }


    // ── klan (menu RPG baru) ──────────────────────────────────────────────────
    case 'klan': {
      const botId  = botData.id;
      const prefix = botData.prefix || '.';
      const member = await getOrCreateMember(botId, sender, pushName);
      if (!member) { await reply(T('rpg.user_tidak_valid')); return true; }

      const fs   = require('fs');
      const jalur = require('path').join(__dirname, '..', 'data', 'klan.json');
      const bacaSemua = () => { try { return JSON.parse(fs.readFileSync(jalur, 'utf8')) || {}; } catch { return {}; } };
      const tulisSemua = (data) => {
        try {
          fs.mkdirSync(require('path').dirname(jalur), { recursive: true });
          fs.writeFileSync(jalur, JSON.stringify(data, null, 2));
        } catch (e) { console.error('[KLAN] gagal simpan:', e.message); }
      };

      const semua    = bacaSemua();
      const daftar   = semua[botId] || {};
      const klanSaya = Object.values(daftar).find(k => (k.members || []).includes(sender));
      const aksi     = (args[0] || '').toLowerCase();
      const namaInput= args.slice(1).join(' ').trim();
      const rupiah   = (n) => Number(n || 0).toLocaleString('id-ID');
      const BIAYA_BUAT   = 25000;
      const KAS_MIN      = 1000;
      const MAKS_ANGGOTA = 30;

      if (['buat', 'bikin', 'create'].includes(aksi)) {
        if (klanSaya) { await reply(`Kamu sudah di klan *${klanSaya.nama}*. Keluar dulu: ${prefix}klan keluar`); return true; }
        if (!namaInput) { await reply(`Format: ${prefix}klan buat <nama klan>`); return true; }
        if (namaInput.length < 3 || namaInput.length > 20) { await reply('Nama klan harus 3–20 karakter.'); return true; }
        if (!/^[a-zA-Z0-9 _.-]+$/.test(namaInput)) { await reply('Nama klan hanya boleh huruf, angka, spasi, titik, garis bawah, strip.'); return true; }
        const key = namaInput.toLowerCase();
        if (daftar[key]) { await reply(`Nama klan *${namaInput}* sudah dipakai.`); return true; }
        const money = Number(member.money) || 0;
        if (money < BIAYA_BUAT) { await reply(`Buat klan butuh *${rupiah(BIAYA_BUAT)}* koin. Koinmu: *${rupiah(money)}*.`); return true; }
        daftar[key] = { nama: namaInput, owner: sender, ownerName: pushName || '-', members: [sender], kas: 0, setoran: { [sender]: 0 }, dibuat: Date.now() };
        semua[botId] = daftar; tulisSemua(semua);
        await updateMember(botId, sender, { money: money - BIAYA_BUAT });
        await reply(`🏰 Klan *${namaInput}* berdiri!\nBiaya: *-${rupiah(BIAYA_BUAT)}* koin\nAnggota: 1/${MAKS_ANGGOTA}\n\nAjak teman: ${prefix}klan gabung ${namaInput}`);
        return true;
      }

      if (['gabung', 'join', 'masuk'].includes(aksi)) {
        if (!namaInput) { await reply(`Format: ${prefix}klan gabung <nama klan>`); return true; }
        const key = namaInput.toLowerCase();
        const k = daftar[key];
        if (!k) { await reply(`Klan *${namaInput}* tidak ada. Cek: ${prefix}klan daftar`); return true; }
        if (klanSaya) { await reply(`Kamu sudah di klan *${klanSaya.nama}*. Keluar dulu: ${prefix}klan keluar`); return true; }
        if ((k.members || []).length >= MAKS_ANGGOTA) { await reply(`Klan *${k.nama}* penuh (${MAKS_ANGGOTA} anggota).`); return true; }
        k.members.push(sender);
        k.setoran = k.setoran || {}; k.setoran[sender] = 0;
        semua[botId] = daftar; tulisSemua(semua);
        await reply(`✅ Kamu bergabung dengan klan *${k.nama}*.\nAnggota: ${k.members.length}/${MAKS_ANGGOTA}\nKas klan: *${rupiah(k.kas)}*`);
        return true;
      }

      if (['keluar', 'leave'].includes(aksi)) {
        if (!klanSaya) { await reply(`Kamu belum ikut klan. Buat: ${prefix}klan buat <nama>`); return true; }
        if (klanSaya.owner === sender) { await reply(`Kamu pemilik klan *${klanSaya.nama}*. Bubarkan dulu: ${prefix}klan bubar`); return true; }
        const key = klanSaya.nama.toLowerCase();
        daftar[key].members = (daftar[key].members || []).filter(m => m !== sender);
        semua[botId] = daftar; tulisSemua(semua);
        await reply(`Kamu keluar dari klan *${daftar[key].nama}*.`);
        return true;
      }

      if (['bubar', 'hapus', 'delete'].includes(aksi)) {
        if (!klanSaya) { await reply('Kamu belum ikut klan.'); return true; }
        if (klanSaya.owner !== sender) { await reply('Hanya pemilik klan yang bisa membubarkan.'); return true; }
        delete daftar[klanSaya.nama.toLowerCase()];
        semua[botId] = daftar; tulisSemua(semua);
        await reply(`💥 Klan *${klanSaya.nama}* dibubarkan.`);
        return true;
      }

      if (['setor', 'deposit'].includes(aksi)) {
        if (!klanSaya) { await reply(`Kamu belum ikut klan. Buat: ${prefix}klan buat <nama>`); return true; }
        const jumlah = parseInt(String(args[1] || '').replace(/[^0-9]/g, ''), 10);
        if (!jumlah || jumlah < KAS_MIN) { await reply(`Minimal setor *${rupiah(KAS_MIN)}* koin. Format: ${prefix}klan setor 5000`); return true; }
        const money = Number(member.money) || 0;
        if (money < jumlah) { await reply(`Koinmu tidak cukup. Saldo: *${rupiah(money)}*`); return true; }
        const key = klanSaya.nama.toLowerCase();
        daftar[key].kas = (Number(daftar[key].kas) || 0) + jumlah;
        daftar[key].setoran = daftar[key].setoran || {};
        daftar[key].setoran[sender] = (Number(daftar[key].setoran[sender]) || 0) + jumlah;
        semua[botId] = daftar; tulisSemua(semua);
        await updateMember(botId, sender, { money: money - jumlah });
        await reply(`🏦 Setor *${rupiah(jumlah)}* ke kas klan *${daftar[key].nama}*.\nTotal kas: *${rupiah(daftar[key].kas)}*\nSaldo koinmu: *${rupiah(money - jumlah)}*`);
        return true;
      }

      if (['status', 'anggota', 'member', 'members'].includes(aksi)) {
        if (!klanSaya) { await reply(`Kamu belum ikut klan. Buat: ${prefix}klan buat <nama>`); return true; }
        const key   = klanSaya.nama.toLowerCase();
        const k     = daftar[key] || klanSaya;
        const setor = k.setoran || {};
        const nomor = (j) => String(j || '').split('@')[0];
        const anggota = (k.members || []).map((jidAnggota, i) => {
          const jml = Number(setor[jidAnggota]) || 0;
          const tag = jidAnggota === k.owner ? ' 👑' : '';
          const kas = jml > 0 ? `setor ${rupiah(jml)}` : '❌ belum setor';
          return `${i + 1}. ${nomor(jidAnggota)}${tag} — ${kas}`;
        });
        const belum = (k.members || []).filter(j => !(Number(setor[j]) > 0)).length;
        await reply(
          `🏰 *${k.nama}* — STATUS\n` +
          `Pemilik: ${nomor(k.owner)}${k.ownerName ? ' (' + k.ownerName + ')' : ''}\n` +
          `Anggota: ${(k.members || []).length}/${MAKS_ANGGOTA}\n` +
          `Kas klan: *${rupiah(k.kas)}*\n` +
          (belum ? `Belum setor: *${belum}* orang\n` : `Semua anggota sudah setor ✅\n`) +
          `\n👥 *DAFTAR ANGGOTA*\n${anggota.join('\n')}\n\n` +
          `Setor: ${prefix}klan setor 5000`
        );
        return true;
      }

      if (['top', 'ranking', 'rank'].includes(aksi)) {
        const urut = Object.values(daftar).sort((a, b) => (Number(b.kas) || 0) - (Number(a.kas) || 0)).slice(0, 10);
        if (!urut.length) { await reply(`Belum ada klan. Jadilah yang pertama: ${prefix}klan buat <nama>`); return true; }
        const baris = urut.map((k, i) => `${i + 1}. *${k.nama}* — kas ${rupiah(k.kas)} • ${(k.members || []).length} anggota`).join('\n');
        await reply(`🏆 *TOP KLAN*\n\n${baris}`);
        return true;
      }

      if (['daftar', 'list'].includes(aksi)) {
        const urut = Object.values(daftar).sort((a, b) => (b.members || []).length - (a.members || []).length);
        if (!urut.length) { await reply(`Belum ada klan. Jadilah yang pertama: ${prefix}klan buat <nama>`); return true; }
        const baris = urut.slice(0, 15).map((k, i) => `${i + 1}. *${k.nama}* — ${(k.members || []).length}/${MAKS_ANGGOTA} anggota • kas ${rupiah(k.kas)}`).join('\n');
        await reply(`📜 *DAFTAR KLAN*\n\n${baris}\n\nGabung: ${prefix}klan gabung <nama>`);
        return true;
      }

      if (!klanSaya) {
        await reply(
          `🏰 *KLAN* — kumpulkan anggota, isi kas, naik peringkat.\n\n` +
          `${prefix}klan buat <nama> — buat klan (${rupiah(BIAYA_BUAT)} koin)\n` +
          `${prefix}klan gabung <nama>\n` +
          `${prefix}klan setor <jumlah>\n` +
          `${prefix}klan status — lihat anggota & siapa yang belum setor\n` +
          `${prefix}klan daftar\n` +
          `${prefix}klan top\n` +
          `${prefix}klan keluar`
        );
        return true;
      }
      const urutKas = Object.values(daftar).sort((a, b) => (Number(b.kas) || 0) - (Number(a.kas) || 0));
      const posisi  = urutKas.findIndex(k => k.nama === klanSaya.nama) + 1;
      await reply(
        `🏰 *${klanSaya.nama}*\n` +
        `Pemilik: ${klanSaya.ownerName || '-'}\n` +
        `Anggota: ${(klanSaya.members || []).length}/${MAKS_ANGGOTA}\n` +
        `Kas klan: *${rupiah(klanSaya.kas)}*\n` +
        `Peringkat kas: #${posisi} dari ${urutKas.length}\n\n` +
        `Setor: ${prefix}klan setor 5000`
      );
      return true;
    }

    default:
      return false;
  }
};

// Rank dari level — satu sumber kebenaran (dipakai juga 05-owner .cekprofil)
module.exports.getRankByLevel = getRankByLevel;

// Helper murni buat unit test (test/rpg-energi.js). Jangan dipakai dari plugin lain.
module.exports._uji = {
  energiSekarang, pesanEnergiKurang, barEnergi, biayaRepair, statGear, barisDur,
  gearDipakai, gearLevel, gearDur, gearAktif, pasangGear, kurangiDur, bacaAtm, formatNum,
  bacaJson, bacaItem, KEY_ITEM, KEY_GEAR,
  bacaBahan, bacaSkill, sisaPenjara, sisaCdJson, pilihBobot, biayaSkill, emojiItem,
  hitungTransferHari, catatTransfer, TRANSFER_LIMIT_HARIAN,
  KEY_BAHAN, KEY_SKILL, KEY_JAIL, KEY_CD, RESEP, KEJAHATAN, SPOT_BAHAN,
  SKILL_MAKS, SKILL_NAMA, CMD_RISIKO, hitungBeliSkill, gearItem, hargaGear,
  ENERGI_MAKS, ENERGI_REGEN_MENIT, DUR_MAKS, STORE_ITEMS,
};

// Helper atomic — di-export agar tes konkurensi (test/konkurensi-*.js)
// bisa memanggilnya langsung. Tidak dipanggil dari plugin lain; tinggal
// satu pintu dari handler di file ini.
module.exports.updateMoneyDelta = updateMoneyDelta;
module.exports.applyXpGain     = applyXpGain;
module.exports.transferMoney    = transferMoney;
module.exports.transferLimit    = transferLimit;
module.exports.klaimBerkala     = klaimBerkala;
module.exports.klaimBerEnergi   = klaimBerEnergi;

// Command yang kena limit untuk user biasa
module.exports.limitedCmds = new Set([
  'jodoh','tembak','terima','tolak','confess','kapan',
  'mulaigiveaway','ikut','rollgiveaway','cekgiveaway','cekmenang','hapusgiveaway',
  'profil','rpg','daily','claim','store','beli','inventory','pakai','topkoin',
  'suitpvp','suit','berburu','hunt','bertarung','fight',
  'lamarkerja','job','gajian','dungeon',
  'leaderboard','lb','bank','atm','money','mancing',
  'kerja','transfer','tf','coinflip','cf','tictactoe','ttt',
  'gacha','slot','hourly','weekly','dailymisi',
  'adventure','koboy','airdrop','maling','repair',
  'tambang','kebon','tebang','bahan','craft','skill',
  'penjara','bebaskan','copet','rampok',
]);
