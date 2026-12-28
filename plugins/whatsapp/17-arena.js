'use strict';

/**
 * plugins/whatsapp/17-arena.js
 * Tiga permainan ringan buat rame-rame di grup.
 *
 *   .sambung [.sk]           — sambung kata, min 2 orang, tanpa batas atas
 *   .kuis @lawan             — kuis 1v1, 5 soal
 *   .suit [taruhan] @lawan   — suit; pilih diam-diam di DM
 *   .ttt                     — tic tac toe, .ttt buka lobi, .ttt lagi masuk lawan (3 menit)
 *   .ttt ai [easy|medium|hard] — tic tac toe lawan bot, tanpa pemain kedua
 *   .antonim                 — tebak lawan kata, siapa cepat dia dapat (5 soal)
 *
 * Aturan rumah: satu grup cuma boleh punya satu sesi dari file ini.
 * Sesi hidup di RAM (hilang saat restart) — sama seperti game lain di repo ini.
 */

const { db } = require('../../engine/store');
const { applyXpGain } = require('./03-fun-rpg');

const SESI = global.__arenaSESI || (global.__arenaSESI = new Map()); // jid -> sesi grup (sambung/kuis/suit/ttt)
const SUIT_TUNGGU = new Map(); // `${botId}:${jidPemain}` -> { sesi, giliran }

const WAKTU = {
  LOBI: 30_000,
  GILIRAN: 25_000,
  SOAL: 20_000,
  SUIT: 45_000,
  TTT: 120_000, // giliran 2 menit: grup ramai sering kesela chat lain
  ANTONIM: 20_000,
  UNDANGAN_KUIS: 60_000, // lawan punya 1 menit untuk menerima/menolak
};

const TARUHAN_DEFAULT = 50;
const HADIAH_SAMBUNG = 300;
const HADIAH_TTT_MENANG = { money: 250, xp: 30 };
const HADIAH_TTT_SERI = { money: 100 };
const HADIAH_KUIS = 250;
const HADIAH_KUIS_SERI = 100;
const HADIAH_ANTONIM = { poin: 40, juara: 200, xp: 25 };
const HADIAH_SUIT_XP = 25;

const CMD_SAMBUNG = new Set(['sambung', 'sk', 'sambungkata']);
const CMD_KUIS = new Set(['kuis', 'kuis1v1']);
const CMD_SUIT = new Set(['suit', 'suten', 'sut']);
const CMD_PILIH = new Set(['pilih', 'suitpilih']);
const CMD_TTT = new Set(['ttt', 'tictactoe', 'tictactoc', 'tik-tak-tuk']);
const CMD_ANTONIM = new Set(['antonim', 'antonym', 'lawankata']);

// ─── Helper umum ──────────────────────────────────────────────────────────────
const kunciGrup = (ctx) => ctx.jid;  // satu sesi per grup, lintas bot
const nomor = (jid) => String(jid || '').split('@')[0];
const rupiah = (n) => Number(n || 0).toLocaleString('id-ID');

/** Balas di chat asal; kalau ada `mentions`, pakai jalur yang bisa nge-tag. */
function Tdari(ctx) {
  return typeof (ctx && ctx.t) === 'function' ? ctx.t : (k, v) => k;
}

async function kirim(ctx, teks, mentions = []) {
  const footer = ctx.botData?.footer_text || '';
  const isi = footer ? `${teks}\n\n${footer}` : teks;
  try {
    if (mentions.length) {
      return await ctx.client.message.send(ctx.jid, {
        text: isi,
        contextInfo: { mentionedJids: [...new Set(mentions.map(String))] },
      });
    }
    return await ctx.client.message.send(ctx.jid, isi);
  } catch {
    try { return await ctx.reply(teks); } catch { return null; }
  }
}

/** Kirim ke jid tertentu. Dipakai hasil suit: pemicunya DM, tujuannya grup. */
async function kirimJid(ctx, jid, teks, mentions = []) {
  const footer = ctx.botData?.footer_text || '';
  const isi = footer ? `${teks}\n\n${footer}` : teks;
  try {
    if (mentions.length) {
      return await ctx.client.message.send(jid, {
        text: isi,
        contextInfo: { mentionedJids: [...new Set(mentions.map(String))] },
      });
    }
    return await ctx.client.message.send(jid, isi);
  } catch { return null; }
}

/** Kirim DM (dipakai suit — pilihan harus rahasia). */
async function dm(ctx, jid, teks) {
  try { return await ctx.client.message.send(jid, { text: teks }); } catch { return null; }
}

async function saldo(botId, jid) {
  try {
    const r = await db.rpg.find(botId, jid);
    return Number(r?.money || 0);
  } catch { return 0; }
}

async function ubahSaldo(botId, jid, delta) {
  if (!delta) return { ok: true };
  try { return await db.rpg.ubahMoney(botId, jid, delta); } catch { return { ok: false }; }
}

/** Hentikan satu sesi dengan rapi (timer + peta tunggu ikut dibersihkan). */
function bubar(kunci, sesi) {
  if (sesi?.timer) { clearTimeout(sesi.timer); sesi.timer = null; }
  if (sesi?.game === 'suit') {
    for (const p of sesi.pemain || []) SUIT_TUNGGU.delete(`${sesi.botId}:${p}`);
  }
  SESI.delete(kunci);
}

// ─── 1. SAMBUNG KATA ─────────────────────────────────────────────────────────
// Aturan: sambung per SUKU KATA (2 huruf terakhir), bukan per huruf, dan kata
// harus ada di kamus KBBI. Tanpa kamus, orang bebas nyambung pakai kata asal.
const KATA_AWAL = [
  'bunga', 'cinta', 'dunia', 'fajar', 'gajah', 'hujan', 'ilmu', 'jalan', 'kapal',
  'lampu', 'malam', 'nasi', 'obat', 'padi', 'rumah', 'sepatu', 'tangan', 'udang',
  'waktu', 'yakin', 'bulan', 'harimau', 'sekolah', 'kucing',
];

const fs = require('fs');
const path = require('path');
let KAMUS = null;

/** Kamus kata baku (assets/kata-id.txt). Dimuat sekali, lalu dipakai terus. */
function kamus() {
  if (KAMUS) return KAMUS;
  KAMUS = new Set();
  try {
    const berkas = path.join(__dirname, '../../assets/kata-id.txt');
    for (const baris of fs.readFileSync(berkas, 'utf8').split('\n')) {
      const k = baris.trim();
      if (k) KAMUS.add(k);
    }
  } catch (e) {
    console.log('[arena] kamus tidak terbaca:', e.message);
  }
  return KAMUS;
}

/** Ekor kata 2 huruf — inilah awalan yang wajib dipakai kata berikutnya. */
const sambunganKata = (kata) => String(kata || '').slice(-2).toLowerCase();

let GAUL = null;

/** Kamus bahasa sehari-hari (assets/kata-gaul.txt): ngakak, nggak, mager, dll. */
function kamusGaul() {
  if (GAUL) return GAUL;
  GAUL = new Set();
  try {
    const berkas = path.join(__dirname, '../../assets/kata-gaul.txt');
    for (const baris of fs.readFileSync(berkas, 'utf8').split('\n')) {
      const k = baris.trim();
      if (k) GAUL.add(k);
    }
  } catch (e) {
    console.log('[arena] kamus gaul tidak terbaca:', e.message);
  }
  return GAUL;
}

/**
 * Bentuk yang wajar walau nggak ada di kamus mana pun.
 * Dasarnya cuma pola: ada vokal, nggak ada 3 huruf sama berturut, nggak ada
 * 4 konsonan beruntun (penanda kata asal seperti "sdfgh"), tanpa x/q/z.
 */
function bentukWajar(kata) {
  if (kata.length < 4 || kata.length > 20) return false;
  if (!/[aiueo]/.test(kata)) return false;
  if (/(.)\1\1/.test(kata)) return false;
  if (/[bcdfghjklmnpqrstvwxyz]{4}/.test(kata)) return false;
  if (/[xqz]/.test(kata)) return false;
  return true;
}

/**
 * Kenapa aturannya begini: sambung per huruf terlalu gampang (asalkan diawali
 * huruf yang sama), jadi orang bisa ngarang. Sekarang sambungannya 2 huruf dan
 * katanya harus ada di kamus.
 * @returns {string|null} null kalau sah, atau alasan penolakan.
 */
function kataSah(kata, sambung, T) {
  if (!/^[a-z]{4,}$/.test(kata)) return T('arena.min_4_letters_no_spaces');
  if (!kata.startsWith(sambung)) return T('arena.must_start_with_x', { awalan: sambung.toUpperCase() });
  if (kamus().has(kata) || kamusGaul().has(kata)) return null;
  if (bentukWajar(kata)) return null;
  return T('arena.not_recognized_word_check');
}

function daftarPemainSambung(sesi) {
  return sesi.pemain.map((p, i) => `${i + 1}. @${nomor(p)}`).join('\n');
}

function mulaiSambung(ctx, kunci, sesi) {
  const T = Tdari(ctx);
  if (sesi.timer) { clearTimeout(sesi.timer); sesi.timer = null; }
  if (sesi.pemain.length < 2) {
    bubar(kunci, sesi);
    kirim(ctx, T('arena.word_chain_cancelled_needs'));
    return;
  }

  sesi.mulai = true;
  sesi.kata = KATA_AWAL[Math.floor(Math.random() * KATA_AWAL.length)];
  sesi.dipakai = new Set([sesi.kata]);
  sesi.giliran = 0;

  const sekarang = sesi.pemain[sesi.giliran];
  const sambung = sambunganKata(sesi.kata);
  kirim(
    ctx,
    T('arena.word_chain_go_n', { kata: sesi.kata, }) +
    T('arena.turn_mention_send_word', { mention: nomor(sekarang), awalan: sambung.toUpperCase(), }) +
    T('arena.min_4_letters_standard') +
    T('arena.detik_seconds', { detik: WAKTU.GILIRAN / 1000, }),
    [sekarang],
  );
  pasangTimerSambung(ctx, kunci, sesi);
}

function pasangTimerSambung(ctx, kunci, sesi) {
  const T = Tdari(ctx);
  if (sesi.timer) clearTimeout(sesi.timer);
  sesi.deadline = Date.now() + WAKTU.GILIRAN;
  sesi.timer = setTimeout(() => {
    sesi.timer = null;
    if (!SESI.has(kunci) || !sesi.mulai) return;
    const gugur = sesi.pemain[sesi.giliran];
    sesi.pemain = sesi.pemain.filter((p) => p !== gugur);
    if (sesi.giliran >= sesi.pemain.length) sesi.giliran = 0;

    if (sesi.pemain.length <= 1) {
      const juara = sesi.pemain[0];
      bubar(kunci, sesi);
      if (juara) {
        ubahSaldo(ctx.botData.id, juara, HADIAH_SAMBUNG).catch(() => {});
        kirim(
          ctx,
          T('arena.word_chain_finished_n', { mention: nomor(gugur), }) +
          T('arena.winner_mention_prize_n', { mention: nomor(juara), n: rupiah(HADIAH_SAMBUNG), }),
          [gugur, juara],
        );
      } else {
        kirim(ctx, T('arena.word_chain_ended_with'));
      }
      return;
    }

    const berikut = sesi.pemain[sesi.giliran];
    const sambung = sambunganKata(sesi.kata);
    kirim(
      ctx,
      T('arena.mention_ran_out_time', { mention: nomor(gugur), }) +
      T('arena.turn_mention_word_starting', { mention: nomor(berikut), awalan: sambung.toUpperCase(), }) +
      T('arena.players_left_pemain', { pemain: sesi.pemain.length, }),
      [gugur, berikut],
    );
    pasangTimerSambung(ctx, kunci, sesi);
  }, WAKTU.GILIRAN);
}

async function jawabSambung(ctx, kunci, sesi) {
  const T = Tdari(ctx);
  const teks = String(ctx.body || '').trim().toLowerCase();
  const sambung = sambunganKata(sesi.kata);
  const siapa = sesi.pemain[sesi.giliran];

  // Obrolan yang jelas bukan kata ("wkwk", angka, emoji) diabaikan: giliran
  // tetap jalan, timer tetap menghitung.
  if (!/^[a-z]+$/.test(teks)) return false;

  if (sesi.dipakai.has(teks)) {
    await ctx.react('❌');
    await ctx.reply(T('arena.teks_was_already_used', { teks: teks, awalan: sambung.toUpperCase(), }));
    return true;
  }

  const salah = kataSah(teks, sambung, T);
  if (salah) {
    await ctx.react('❌');
    await ctx.reply(T('arena.teks_rejected_salah_nmust', { teks: teks, salah: salah, awalan: sambung.toUpperCase(), }));
    return true;
  }

  sesi.dipakai.add(teks);
  sesi.kata = teks;
  sesi.giliran = (sesi.giliran + 1) % sesi.pemain.length;
  await ctx.react('✅');

  const berikut = sesi.pemain[sesi.giliran];
  const sambungBaru = sambunganKata(teks);
  if (berikut === siapa) {
    kirim(
      ctx,
      T('arena.teks_accepted_jumlah_words', { teks: teks, jumlah: sesi.dipakai.size, awalan: sambungBaru.toUpperCase(), }),
      [siapa],
    );
  } else {
    kirim(
      ctx,
      T('arena.teks_accepted_jumlah_words2', { teks: teks, jumlah: sesi.dipakai.size, }) +
      T('arena.turn_mention_start_with', { mention: nomor(berikut), awalan: sambungBaru.toUpperCase(), detik: WAKTU.GILIRAN / 1000, }),
      [berikut],
    );
  }
  pasangTimerSambung(ctx, kunci, sesi);
  return true;
}

// ─── 2. KUIS 1v1 ─────────────────────────────────────────────────────────────
const BANK_KUIS = [
  { q: 'Ibu kota Australia?', o: ['Sydney', 'Canberra', 'Melbourne', 'Perth'], a: 1 },
  { q: 'Planet terdekat dari Matahari?', o: ['Venus', 'Bumi', 'Merkurius', 'Mars'], a: 2 },
  { q: 'Lambang kimia emas?', o: ['Ag', 'Au', 'Fe', 'Cu'], a: 1 },
  { q: 'Berapa jumlah pemain inti sepak bola satu tim?', o: ['9', '10', '11', '12'], a: 2 },
  { q: 'Danau terluas di dunia?', o: ['Danau Victoria', 'Laut Kaspia', 'Danau Superior', 'Danau Baikal'], a: 1 },
  { q: 'Siapa penemu lampu pijar komersial?', o: ['Nikola Tesla', 'Thomas Edison', 'Alexander Bell', 'James Watt'], a: 1 },
  { q: 'Hasil 12 x 12?', o: ['124', '132', '144', '154'], a: 2 },
  { q: 'Hewan tercepat di darat?', o: ['Cheetah', 'Kuda', 'Antelop', 'Kanguru'], a: 0 },
  { q: 'Bahasa pemrograman buatan Guido van Rossum?', o: ['Ruby', 'Python', 'Perl', 'PHP'], a: 1 },
  { q: 'Ibu kota Jepang?', o: ['Osaka', 'Kyoto', 'Tokyo', 'Nagoya'], a: 2 },
  { q: 'Gunung tertinggi di dunia?', o: ['K2', 'Everest', 'Kilimanjaro', 'Mont Blanc'], a: 1 },
  { q: 'Satuan arus listrik?', o: ['Volt', 'Watt', 'Ampere', 'Ohm'], a: 2 },
  { q: 'Berapa jumlah sisi segi enam?', o: ['5', '6', '7', '8'], a: 1 },
  { q: 'Negara dengan penduduk terbanyak?', o: ['India', 'Cina', 'Amerika Serikat', 'Indonesia'], a: 0 },
  { q: 'Alat musik dengan 88 tuts?', o: ['Organ', 'Piano', 'Akordeon', 'Harpa'], a: 1 },
  { q: 'Laut terluas di dunia?', o: ['Laut Hindia', 'Laut Pasifik', 'Laut Atlantik', 'Laut Arktik'], a: 1 },
  { q: 'Siapa presiden pertama Indonesia?', o: ['Mohammad Hatta', 'Soekarno', 'Soeharto', 'B.J. Habibie'], a: 1 },
  { q: 'Bahan utama kertas?', o: ['Kapas', 'Kayu', 'Bambu', 'Jerami'], a: 1 },
  { q: 'Berapa hasil 7 x 8?', o: ['54', '56', '58', '64'], a: 1 },
  { q: 'Hewan yang bisa hidup tanpa kepala berhari-hari?', o: ['Ular', 'Kecoa', 'Cicak', 'Katak'], a: 1 },
  { q: 'Benua terkecil?', o: ['Eropa', 'Australia', 'Antartika', 'Afrika'], a: 1 },
  { q: 'Nama proses tumbuhan memasak makanan?', o: ['Respirasi', 'Fotosintesis', 'Transpirasi', 'Fermentasi'], a: 1 },
  { q: 'Berapa lama bumi berputar sekali pada porosnya?', o: ['12 jam', '24 jam', '36 jam', '48 jam'], a: 1 },
  { q: 'Ibu kota Prancis?', o: ['Lyon', 'Paris', 'Marseille', 'Nice'], a: 1 },
  { q: 'Organ tubuh pemompa darah?', o: ['Paru-paru', 'Hati', 'Jantung', 'Ginjal'], a: 2 },
  { q: 'Mata uang Jepang?', o: ['Won', 'Yuan', 'Yen', 'Baht'], a: 2 },
  { q: 'Bintang terdekat dari Bumi?', o: ['Sirius', 'Matahari', 'Alpha Centauri', 'Polaris'], a: 1 },
  { q: 'Berapa jumlah warna pelangi?', o: ['5', '6', '7', '8'], a: 2 },
  { q: 'Siapa penulis "Laskar Pelangi"?', o: ['Andrea Hirata', 'Tere Liye', 'Habiburrahman', 'Dee Lestari'], a: 0 },
  { q: 'Zat yang membuat daun hijau?', o: ['Karoten', 'Klorofil', 'Xantofil', 'Antosianin'], a: 1 },
  { q: 'Antonim dari kata "abadi"?', o: ['Kekal', 'Sementara', 'Langgeng', 'Awet'], a: 1 },
  { q: 'Ibu kota Provinsi Jawa Barat?', o: ['Bandung', 'Semarang', 'Surabaya', 'Bogor'], a: 0 },
  { q: 'Siapa penemu teori relativitas?', o: ['Isaac Newton', 'Albert Einstein', 'Galileo Galilei', 'Stephen Hawking'], a: 1 },
  { q: 'Planet terbesar di Tata Surya?', o: ['Saturnus', 'Neptunus', 'Jupiter', 'Uranus'], a: 2 },
  { q: 'Alat untuk mengukur suhu?', o: ['Barometer', 'Termometer', 'Higrometer', 'Anemometer'], a: 1 },
  { q: 'Rumus kimia air?', o: ['H2O', 'CO2', 'O2', 'NaCl'], a: 0 },
  { q: 'Jumlah pemain bola basket satu tim di lapangan?', o: ['4', '5', '6', '7'], a: 1 },
  { q: 'Mata uang Korea Selatan?', o: ['Yen', 'Won', 'Yuan', 'Ringgit'], a: 1 },
  { q: 'Gunung tertinggi di Pulau Jawa?', o: ['Semeru', 'Bromo', 'Merapi', 'Slamet'], a: 0 },
  { q: 'Siapa penulis novel "Bumi Manusia"?', o: ['Pramoedya Ananta Toer', 'Chairil Anwar', 'WS Rendra', 'Buya Hamka'], a: 0 },
  { q: 'Organ tubuh terbesar pada manusia?', o: ['Hati', 'Kulit', 'Otak', 'Paru-paru'], a: 1 },
  { q: 'Hasil 15 x 4?', o: ['55', '60', '65', '70'], a: 1 },
  { q: 'Negara asal sushi?', o: ['Korea', 'Jepang', 'Cina', 'Thailand'], a: 1 },
  { q: 'Presiden pertama Amerika Serikat?', o: ['Abraham Lincoln', 'George Washington', 'Thomas Jefferson', 'John Adams'], a: 1 },
  { q: 'Satu tahun kabisat ada berapa hari?', o: ['364 hari', '365 hari', '366 hari', '367 hari'], a: 2 },
  { q: 'Gas paling banyak di atmosfer bumi?', o: ['Oksigen', 'Nitrogen', 'Karbon dioksida', 'Argon'], a: 1 },
  { q: 'Alat musik bambu khas Jawa Barat?', o: ['Angklung', 'Gamelan', 'Sasando', 'Kolintang'], a: 0 },
  { q: 'Ibu kota Turki?', o: ['Istanbul', 'Ankara', 'Izmir', 'Bursa'], a: 1 },
  { q: 'Jumlah sisi pada kubus?', o: ['4', '5', '6', '8'], a: 2 },
  { q: 'Hewan mamalia terbesar di dunia?', o: ['Gajah Afrika', 'Paus biru', 'Jerapah', 'Badak'], a: 1 },
  { q: 'Siapa penemu telepon?', o: ['Thomas Edison', 'Alexander Graham Bell', 'Nikola Tesla', 'Guglielmo Marconi'], a: 1 },
  { q: 'Bulan kemerdekaan Indonesia?', o: ['Juni', 'Juli', 'Agustus', 'September'], a: 2 },
  { q: 'Danau terbesar di Indonesia?', o: ['Danau Toba', 'Danau Sentani', 'Danau Singkarak', 'Danau Batur'], a: 0 },
  { q: 'Antonim dari kata "boros"?', o: ['Kikir', 'Hemat', 'Kaya', 'Miskin'], a: 1 },
];

function ambilSoal(jumlah) {
  const bank = [...BANK_KUIS];
  const hasil = [];
  while (hasil.length < jumlah && bank.length) {
    hasil.push(bank.splice(Math.floor(Math.random() * bank.length), 1)[0]);
  }
  return hasil;
}

function teksSoal(sesi, T) {
  const s = sesi.soal[sesi.nomor];
  const opsi = s.o.map((t, i) => `${'ABCD'[i]}. ${t}`).join('\n');
  return (
    T('arena.quiz_1v1_question_x', { x: sesi.nomor + 1, x2: sesi.soal.length, }) +
    T('arena.x_score_x2_x3', { x: nomor(sesi.pemain[0]), x2: sesi.skor[0], x3: nomor(sesi.pemain[1]), x4: sesi.skor[1], }) +
    `*${s.q}*\n\n${opsi}\n\n` +
    T('arena.answer_b_c_d', { detik: WAKTU.SOAL / 1000, })
  );
}

function kirimSoal(ctx, kunci, sesi) {
  const T = Tdari(ctx);
  if (sesi.timer) clearTimeout(sesi.timer);
  sesi.jawabSalah = new Set();
  sesi.timer = setTimeout(() => {
    sesi.timer = null;
    if (!SESI.has(kunci)) return;
    const benar = sesi.soal[sesi.nomor].o[sesi.soal[sesi.nomor].a];
    kirim(ctx, T('arena.time_s_up_answer', { benar: benar, }));
    lanjutSoal(ctx, kunci, sesi);
  }, WAKTU.SOAL);

  kirim(ctx, teksSoal(sesi, T), [...sesi.pemain]);
}

function lanjutSoal(ctx, kunci, sesi) {
  sesi.nomor += 1;
  if (sesi.nomor >= sesi.soal.length) {
    selesaiKuis(ctx, kunci, sesi);
    return;
  }
  setTimeout(() => {
    if (SESI.has(kunci)) kirimSoal(ctx, kunci, sesi);
  }, 1200);
}

async function selesaiKuis(ctx, kunci, sesi) {
  const T = Tdari(ctx);
  if (sesi.timer) { clearTimeout(sesi.timer); sesi.timer = null; }
  const [a, b] = sesi.pemain;
  const [sa, sb] = sesi.skor;
  bubar(kunci, sesi);

  if (sa === sb) {
    await ubahSaldo(ctx.botData.id, a, HADIAH_KUIS_SERI);
    await ubahSaldo(ctx.botData.id, b, HADIAH_KUIS_SERI);
    kirim(
      ctx,
      T('arena.quiz_finished_draw_sa', { sa: sa, sb: sb, }) +
      T('arena.you_both_get_n', { n: rupiah(HADIAH_KUIS_SERI), }),
      [a, b],
    );
    return;
  }

  const juara = sa > sb ? a : b;
  const kalah = sa > sb ? b : a;
  await ubahSaldo(ctx.botData.id, juara, HADIAH_KUIS);
  kirim(
    ctx,
    T('arena.quiz_finished_sa_sb', { sa: sa, sb: sb, }) +
    T('arena.winner_mention_n_money', { mention: nomor(juara), n: rupiah(HADIAH_KUIS), }) +
    T('arena.x_play_again_anytime', { x: nomor(kalah), }),
    [juara, kalah],
  );
}

async function jawabKuis(ctx, kunci, sesi) {
  const T = Tdari(ctx);
  const teks = String(ctx.body || '').trim().toUpperCase();
  const pilih = 'ABCD'.indexOf(teks[0]);
  if (pilih < 0) return false;

  const idx = sesi.pemain.indexOf(ctx.sender);
  if (idx < 0) return false;
  if (sesi.jawabSalah.has(idx)) return true; // sudah salah di soal ini

  const s = sesi.soal[sesi.nomor];
  if (pilih !== s.a) {
    sesi.jawabSalah.add(idx);
    await ctx.react('❌');
    await kirim(ctx, T('arena.mention_got_this_one', { mention: nomor(ctx.sender), }), [ctx.sender]);
    if (sesi.jawabSalah.size >= sesi.pemain.length) {
      if (sesi.timer) clearTimeout(sesi.timer);
      sesi.timer = null;
      kirim(ctx, T('arena.you_both_got_wrong', { x: s.o[s.a], }));
      lanjutSoal(ctx, kunci, sesi);
    }
    return true;
  }

  if (sesi.timer) { clearTimeout(sesi.timer); sesi.timer = null; }
  sesi.skor[idx] += 1;
  await ctx.react('🎯');
  kirim(
    ctx,
    T('arena.mention_correct_x_n', { mention: nomor(ctx.sender), x: s.o[s.a], }) +
    T('arena.score_x_y', { x: sesi.skor[0], y: sesi.skor[1] }),
    [sesi.pemain[idx]],
  );
  lanjutSoal(ctx, kunci, sesi);
  return true;
}

// ─── 5. TEBAK ANTONIM ───────────────────────────────────────────────────────
// Semua soal lokal (nggak ambil dari API) biar tetap jalan walau internet/API
// lagi bermasalah. `j` boleh array: semua bentuk itu diterima.
const BANK_ANTONIM = [
  { t: 'tinggi', j: 'rendah' },
  { t: 'besar', j: 'kecil' },
  { t: 'panjang', j: 'pendek' },
  { t: 'lebar', j: 'sempit' },
  { t: 'berat', j: 'ringan' },
  { t: 'cepat', j: 'lambat' },
  { t: 'panas', j: 'dingin' },
  { t: 'terang', j: ['gelap', 'redup'] },
  { t: 'ramai', j: 'sepi' },
  { t: 'kuat', j: 'lemah' },
  { t: 'kaya', j: 'miskin' },
  { t: 'muda', j: 'tua' },
  { t: 'baru', j: 'lama' },
  { t: 'mahal', j: 'murah' },
  { t: 'jauh', j: 'dekat' },
  { t: 'dalam', j: 'dangkal' },
  { t: 'tebal', j: 'tipis' },
  { t: 'keras', j: 'lunak' },
  { t: 'penuh', j: 'kosong' },
  { t: 'rajin', j: 'malas' },
  { t: 'berani', j: 'takut' },
  { t: 'senang', j: 'sedih' },
  { t: 'cinta', j: 'benci' },
  { t: 'teman', j: 'musuh' },
  { t: 'menang', j: 'kalah' },
  { t: 'untung', j: 'rugi' },
  { t: 'naik', j: 'turun' },
  { t: 'masuk', j: 'keluar' },
  { t: 'datang', j: 'pergi' },
  { t: 'tidur', j: 'bangun' },
  { t: 'buka', j: 'tutup' },
  { t: 'mulai', j: 'selesai' },
  { t: 'tanya', j: 'jawab' },
  { t: 'jual', j: 'beli' },
  { t: 'memberi', j: 'menerima' },
  { t: 'tarik', j: 'dorong' },
  { t: 'ingat', j: 'lupa' },
  { t: 'benar', j: 'salah' },
  { t: 'sulit', j: 'mudah' },
  { t: 'bersih', j: 'kotor' },
  { t: 'wangi', j: ['busuk', 'bau'] },
  { t: 'basah', j: 'kering' },
  { t: 'awal', j: 'akhir' },
  { t: 'atas', j: 'bawah' },
  { t: 'depan', j: 'belakang' },
  { t: 'kiri', j: 'kanan' },
  { t: 'sebelum', j: 'sesudah' },
  { t: 'siang', j: 'malam' },
  { t: 'terbit', j: 'tenggelam' },
  { t: 'hidup', j: 'mati' },
  { t: 'sakit', j: 'sehat' },
  { t: 'gemuk', j: 'kurus' },
  { t: 'cantik', j: ['jelek', 'buruk'] },
  { t: 'pintar', j: ['bodoh', 'dungu'] },
  { t: 'jujur', j: 'bohong' },
  { t: 'hemat', j: 'boros' },
  { t: 'halus', j: 'kasar' },
  { t: 'sunyi', j: 'bising' },
  { t: 'sibuk', j: 'santai' },
  { t: 'asli', j: ['palsu', 'tiruan'] },
  { t: 'tajam', j: 'tumpul' },
  { t: 'pahit', j: 'manis' },
  { t: 'asin', j: 'tawar' },
  { t: 'cerah', j: 'mendung' },
  { t: 'maju', j: 'mundur' },
  { t: 'tambah', j: 'kurang' },
  { t: 'lapar', j: 'kenyang' },
  { t: 'rapat', j: 'renggang' },
  { t: 'longgar', j: 'ketat' },
  { t: 'gagal', j: 'berhasil' },
  { t: 'damai', j: 'perang' },
  { t: 'aman', j: 'bahaya' },
  { t: 'murung', j: 'ceria' },
  { t: 'akrab', j: 'asing' },
  { t: 'pelit', j: 'dermawan' },
  { t: 'lurus', j: 'bengkok' },
  { t: 'kental', j: 'encer' },
  { t: 'banyak', j: 'sedikit' },
  { t: 'sering', j: 'jarang' },
  { t: 'curam', j: 'landai' },
  { t: 'kaku', j: 'lentur' },
  { t: 'rapi', j: 'berantakan' },
  { t: 'tersenyum', j: 'cemberut' },
  { t: 'subur', j: 'gersang' },
  { t: 'segar', j: 'layu' },
  { t: 'utara', j: 'selatan' },
  { t: 'timur', j: 'barat' },
  { t: 'hulu', j: 'hilir' },
  { t: 'bulat', j: 'lonjong' },
  { t: 'kokoh', j: 'rapuh' },
  { t: 'berdiri', j: 'duduk' },
  { t: 'lanjut', j: 'berhenti' },
];

const bersihKata = (s) => String(s || '').toLowerCase().replace(/[^a-z]/g, '');
const jawabanAntonim = (s) => (Array.isArray(s.j) ? s.j : [s.j]);

function ambilAntonim(n) {
  const bank = [...BANK_ANTONIM];
  const hasil = [];
  while (hasil.length < n && bank.length) {
    hasil.push(bank.splice(Math.floor(Math.random() * bank.length), 1)[0]);
  }
  return hasil;
}

function teksSoalAntonim(sesi, T) {
  const s = sesi.soal[sesi.nomor];
  return (
    T('arena.antonym_challenge_question_x', { x: sesi.nomor + 1, x2: sesi.soal.length, }) +
    T('arena.what_s_opposite_antonym', { awalan: s.t.toUpperCase(), }) +
    T('arena.answer_right_here_group', { x: HADIAH_ANTONIM.poin, }) +
    T('arena.detik_simple', { detik: WAKTU.ANTONIM / 1000 })
  );
}

function kirimSoalAntonim(ctx, kunci, sesi) {
  const T = Tdari(ctx);
  if (sesi.timer) clearTimeout(sesi.timer);
  sesi.timer = setTimeout(() => {
    sesi.timer = null;
    if (!SESI.has(kunci)) return;
    const s = sesi.soal[sesi.nomor];
    kirim(ctx, T('arena.time_s_up_answer2', { x: jawabanAntonim(s)[0], }));
    lanjutAntonim(ctx, kunci, sesi);
  }, WAKTU.ANTONIM);
  kirim(ctx, teksSoalAntonim(sesi, T));
}

function lanjutAntonim(ctx, kunci, sesi) {
  sesi.nomor += 1;
  if (sesi.nomor >= sesi.soal.length) { selesaiAntonim(ctx, kunci, sesi); return; }
  setTimeout(() => {
    if (SESI.get(kunci) === sesi) kirimSoalAntonim(ctx, kunci, sesi);
  }, 1500);
}

async function selesaiAntonim(ctx, kunci, sesi) {
  const T = Tdari(ctx);
  if (sesi.timer) { clearTimeout(sesi.timer); sesi.timer = null; }
  const urut = [...sesi.skor.entries()].sort((a, b) => b[1] - a[1]);
  bubar(kunci, sesi);

  if (!urut.length) {
    kirim(ctx, T('arena.antonym_challenge_finished_nobody'));
    return;
  }

  const poin = urut[0][1];
  const juara = urut.filter(([, n]) => n === poin).map(([jid]) => jid);
  for (const jid of juara) {
    await ubahSaldo(ctx.botData.id, jid, HADIAH_ANTONIM.juara);
    try { await applyXpGain(ctx.botData.id, jid, HADIAH_ANTONIM.xp); } catch { /* non-critical */ }
  }

  const daftar = juara.map((jid) => `@${nomor(jid)}`).join(', ');
  kirim(
    ctx,
    T('arena.antonym_challenge_finished_n') +
    T('arena.winners_daftar_poin_correct', { daftar: daftar, poin: poin, }) +
    T('arena.prize_n_money_x', { n: rupiah(HADIAH_ANTONIM.juara), x: HADIAH_ANTONIM.xp, }),
    juara,
  );
}

async function jawabAntonim(ctx, kunci, sesi) {
  const T = Tdari(ctx);
  const teks = bersihKata(ctx.body);
  if (!teks) return false;
  const s = sesi.soal[sesi.nomor];
  if (!jawabanAntonim(s).some((j) => bersihKata(j) === teks)) return false;

  if (sesi.timer) { clearTimeout(sesi.timer); sesi.timer = null; }
  sesi.skor.set(ctx.sender, (sesi.skor.get(ctx.sender) || 0) + 1);
  await ubahSaldo(ctx.botData.id, ctx.sender, HADIAH_ANTONIM.poin);
  try { await ctx.react('✅'); } catch { /* non-critical */ }
  kirim(
    ctx,
    T('arena.mention_correct_x_n2', { mention: nomor(ctx.sender), x: jawabanAntonim(s)[0], n: rupiah(HADIAH_ANTONIM.poin), }),
    [ctx.sender],
  );
  lanjutAntonim(ctx, kunci, sesi);
  return true;
}

// ─── 3. SUIT TARUHAN ─────────────────────────────────────────────────────────
const PILIHAN = { batu: '🪨', gunting: '✂️', kertas: '📄' };

function bacaPilihan(teks) {
  const t = String(teks || '').toLowerCase().trim();
  if (t === 'batu' || t === 'b' || t === 'rock' || t === 'r') return 'batu';
  if (t === 'gunting' || t === 'g' || t === 'scissors' || t === 's') return 'gunting';
  if (t === 'kertas' || t === 'k' || t === 'paper' || t === 'p') return 'kertas';
  return null;
}

/** Menang (1) / kalah (-1) / seri (0) untuk pilihan pertama. */
function hasilSuit(a, b) {
  if (a === b) return 0;
  if ((a === 'batu' && b === 'gunting') || (a === 'gunting' && b === 'kertas') || (a === 'kertas' && b === 'batu')) return 1;
  return -1;
}

async function selesaikanSuit(ctx, kunci, sesi, alasan) {
  const T = Tdari(ctx);
  if (sesi.timer) { clearTimeout(sesi.timer); sesi.timer = null; }
  const tujuan = sesi.jid || ctx.jid;   // hasil selalu di grup asal tantangan
  const [a, b] = sesi.pemain;
  const pa = sesi.pilih[a] || null;
  const pb = sesi.pilih[b] || null;
  const tutup = () => bubar(kunci, sesi);

  if (!pa && !pb) {
    tutup();
    kirimJid(ctx, tujuan, T('arena.alasan_nsuit_cancelled_nobody', { alasan: alasan, }));
    return;
  }

  let juara = null;
  let kalah = null;
  if ((pa && !pb) || (pb && !pa)) {
    const yangPilih = pa ? a : b;
    const yangDiem = pa ? b : a;
    tutup();
    kirimJid(
      ctx,
      tujuan,
      `⚔️ *SUIT* — ${alasan || 'batas waktu'}\n\n` +
      T('arena.mention_already_picked_but', { mention: nomor(yangPilih), mention2: nomor(yangDiem), }) +
      T('arena.cancelled_both_balances_are'),
      [yangPilih, yangDiem],
    );
    return;
  }
  if (pa && pb) {
    const hasil = hasilSuit(pa, pb);
    if (hasil === 0) {
      tutup();
      kirimJid(
        ctx,
        tujuan,
        T('arena.suit_pa_x_pa2', { pa: nomor(a), x: PILIHAN[pa], pa2: pa, x2: PILIHAN[pb], pb: pb, pb2: nomor(b), }) +
        T('arena.draw_bet_refunded_nobody'),
        [a, b],
      );
      return;
    }
    juara = hasil > 0 ? a : b;
    kalah = hasil > 0 ? b : a;
  }

  let catatan = '';
  if (sesi.taruhan > 0) {
    const potong = await ubahSaldo(ctx.botData.id, kalah, -sesi.taruhan);
    if (potong?.ok) {
      await ubahSaldo(ctx.botData.id, juara, sesi.taruhan);
      catatan = T('arena.n_mention_n_x', { mention: nomor(juara), n: rupiah(sesi.taruhan), x: nomor(kalah), n2: rupiah(sesi.taruhan), });
    } else {
      catatan = T('arena.n_x_doesn_t', { x: nomor(kalah), });
    }
  }

  let catatanXp = '';
  if (juara) {
    try {
      const hadiahXp = await applyXpGain(ctx.botData.id, juara, HADIAH_SUIT_XP);
      if (hadiahXp) {
        catatanXp = `\n✨ +${HADIAH_SUIT_XP} XP`;
        if (hadiahXp.leveledUp) catatanXp += ` — naik ke level *${hadiahXp.newLevel}*!`;
      }
    } catch (e) {
      console.warn('[suit] XP gagal diberikan:', e.message);
    }
  }

  const barisPilihan =
    `@${nomor(a)}: ${pa ? `${PILIHAN[pa]} ${pa}` : T('arena.no_pick')}\n` +
    `@${nomor(b)}: ${pb ? `${PILIHAN[pb]} ${pb}` : T('arena.no_pick')}`;

  tutup();
  kirimJid(
    ctx,
    tujuan,
    `⚔️ *SUIT*${alasan ? ` (${alasan})` : ''}\n\n${barisPilihan}\n\n` +
    T('arena.winner_mention_catatan', { mention: nomor(juara), catatan: catatan + catatanXp, }),
    [a, b, juara],
  );
}

// ─── 4. TIC TAC TOE ─────────────────────────────────────────────────────────
// Papan 3x3, langkah pakai nomor 1-9. Nggak ada taruhan uang, jadi yang
// ditantang cukup setuju lewat grup; kalau nggak jawab, tantangan batal sendiri.
const GARIS_MENANG = [
  [0, 1, 2], [3, 4, 5], [6, 7, 8],
  [0, 3, 6], [1, 4, 7], [2, 5, 8],
  [0, 4, 8], [2, 4, 6],
];

const TAMPIL = { X: '❌', O: '⭕' };
async function kasihHadiah(ctx, jid, hadiah) {
  let okMoney = false;
  let okXp = false;
  if (hadiah.money) {
    try { await db.rpg.tambah(ctx.botData.id, jid, { money: hadiah.money }); okMoney = true; }
    catch (e) { console.log('[ttt] money gagal', e.message); }
  }
  if (hadiah.xp) {
    try { const r = await applyXpGain(ctx.botData.id, jid, hadiah.xp); okXp = !!r; }
    catch (e) { console.log('[ttt] xp gagal', e.message); }
  }
  return { okMoney, okXp };
}

function teksHadiah(h, hadiah, T) {
  const bagian = [];
  if (h.okMoney) bagian.push(T('arena.x_money', { x: hadiah.money, }));
  if (h.okXp) bagian.push(T('arena.x_xp', { x: hadiah.xp, }));
  if (!bagian.length) return T('arena.prize_not_delivered_account');
  return bagian.join(' • ');
}

function papanTtt(papan) {
  const isi = (i) => (papan[i] ? TAMPIL[papan[i]] : String(i + 1));
  return (
    `\n ${isi(0)} │ ${isi(1)} │ ${isi(2)} \n` +
    '───┼───┼───\n' +
    ` ${isi(3)} │ ${isi(4)} │ ${isi(5)} \n` +
    '───┼───┼───\n' +
    ` ${isi(6)} │ ${isi(7)} │ ${isi(8)} `
  );
}

/** @returns {'X'|'O'|null} pemenangnya, atau null kalau belum ada. */
function juaraTtt(papan) {
  for (const [a, b, c] of GARIS_MENANG) {
    if (papan[a] && papan[a] === papan[b] && papan[a] === papan[c]) return papan[a];
  }
  return null;
}

const penuhTtt = (papan) => papan.every((v) => v);

function teksTtt(sesi, catatan, T) {
  const [a, b] = sesi.pemain;
  const simbol = ['X', 'O'];
  const giliran = sesi.giliran;
  return (
    `🎮 *TIC TAC TOE*\n` +
    T('arena.x_x2_n', { x: sesi.nama?.[nomor(a)] || nomor(a), x2: sesi.nama?.[nomor(b)] || nomor(b), }) +
    papanTtt(sesi.papan) + '\n\n' +
    (catatan ? `${catatan}\n` : '') +
    T('arena.turn_x_mention_type', { x: TAMPIL[simbol[giliran]], mention: nomor(sesi.pemain[giliran]), })
  );
}

function pasangTimerTtt(ctx, kunci, sesi) {
  const T = Tdari(ctx);
  if (sesi.timer) clearTimeout(sesi.timer);
  sesi.timer = setTimeout(async () => {
    sesi.timer = null;
    if (SESI.get(kunci) !== sesi) return;
    const siapa = sesi.pemain[sesi.giliran];
    sesi.lewat = sesi.lewat || {};
    sesi.lewat[siapa] = (sesi.lewat[siapa] || 0) + 1;

    if (sesi.lewat[siapa] >= 2) {
      if (sesi.ai) { // lawan bot: pemain telat 2x = bot menang
        const level = sesi.ai.level;
        bubar(kunci, sesi);
        return kirimJid(ctx, sesi.jid, T('arena.ttt_ai_timeout', { mention: nomor(siapa), level }), [siapa]);
      }
      const lawan = sesi.pemain[1 - sesi.giliran];
      bubar(kunci, sesi);
      const dapat = await kasihHadiah(ctx, lawan, HADIAH_TTT_MENANG);
      kirimJid(
        ctx,
        sesi.jid,
        T('arena.mention_timed_out_twice', { mention: nomor(siapa), }) +
        T('arena.winner_mention_n_n', { mention: nomor(lawan), }) +
        teksHadiah(dapat, HADIAH_TTT_MENANG, T),
        [lawan],
      );
      return;
    }

    if (sesi.ai) { // bot nggak mungkin telat, giliran tetap di pemain
      kirimJid(ctx, sesi.jid, teksTttAi(sesi, [T('arena.mention_timed_out_turn', { mention: nomor(siapa) })], T), [siapa]);
      pasangTimerTtt(ctx, kunci, sesi);
      return;
    }
    sesi.giliran = 1 - sesi.giliran;
    kirimJid(
      ctx,
      sesi.jid,
      teksTtt(sesi, T('arena.mention_timed_out_turn', { mention: nomor(siapa), })),
      [...sesi.pemain],
    );
    pasangTimerTtt(ctx, kunci, sesi);
  }, WAKTU.TTT);
}

async function langkahTtt(ctx, kunci, sesi, nomorSel) {
  const T = Tdari(ctx);
  const siapa = sesi.pemain[sesi.giliran];
  const simbol = sesi.giliran === 0 ? 'X' : 'O';
  const idx = Number(nomorSel) - 1;

  if (!Number.isInteger(idx) || idx < 0 || idx > 8) {
    await ctx.reply(T('arena.pick_number_from_1'));
    return true;
  }
  if (sesi.papan[idx]) {
    await ctx.react('❌');
    await ctx.reply(T('arena.cell_x_taken_pick', { x: idx + 1, }));
    return true;
  }

  sesi.papan[idx] = simbol;
  const juara = juaraTtt(sesi.papan);
  const seri = !juara && penuhTtt(sesi.papan);

  if (juara) {
    if (sesi.timer) { clearTimeout(sesi.timer); sesi.timer = null; }
    const menang = siapa;
    const kalah = sesi.pemain[1 - sesi.giliran];
    const papanAkhir = papanTtt(sesi.papan);
    bubar(kunci, sesi);
    const dapat = await kasihHadiah(ctx, menang, HADIAH_TTT_MENANG);
    kirimJid(
      ctx,
      sesi.jid,
      T('arena.tic_tac_toe_n', { papanakhir: papanAkhir, }) +
      T('arena.x_mention_wins_n', { x: TAMPIL[simbol], mention: nomor(menang), }) +
      teksHadiah(dapat, HADIAH_TTT_MENANG, T),
      [menang],
    );
    return true;
  }

  if (seri) {
    if (sesi.timer) { clearTimeout(sesi.timer); sesi.timer = null; }
    const papanAkhir = papanTtt(sesi.papan);
    bubar(kunci, sesi);
    const [pa, pb] = sesi.pemain;
    await Promise.all([kasihHadiah(ctx, pa, HADIAH_TTT_SERI), kasihHadiah(ctx, pb, HADIAH_TTT_SERI)]);
    kirimJid(
      ctx,
      sesi.jid,
      T('arena.tic_tac_toe_n2', { papanakhir: papanAkhir, }) +
      T('arena.you_each_get_x', { x: HADIAH_TTT_SERI.money, }),
      [],
    );
    return true;
  }

  sesi.giliran = 1 - sesi.giliran;
  await ctx.react('✅');
  kirimJid(ctx, sesi.jid, teksTtt(sesi, null, T), [sesi.pemain[sesi.giliran]]);
  pasangTimerTtt(ctx, kunci, sesi);
  return true;
}

// ─── TTT lawan bot (main solo, tanpa pemain kedua) ───────────────────────────
// Pemain selalu X dan jalan duluan, bot selalu O. Tanpa taruhan/hadiah: kalau
// pakai hadiah, bot bisa di-farming sendirian. Yang dicari di sini lawan main.
const AI_LAWAN = { X: 'O', O: 'X' };
const LEVEL_AI = new Set(['easy', 'medium', 'hard']);

function kosongTtt(papan) {
  const hasil = [];
  for (let i = 0; i < 9; i += 1) if (!papan[i]) hasil.push(i);
  return hasil;
}

/** Negamax: nilai papan dari sudut pandang `pemain` (1 menang, -1 kalah). */
function nilaiTtt(papan, pemain) {
  const juara = juaraTtt(papan);
  if (juara) return juara === pemain ? 1 : -1;
  if (papan.every((v) => v)) return 0;
  let terbaik = -2;
  for (let i = 0; i < 9; i += 1) {
    if (papan[i]) continue;
    papan[i] = pemain;
    const nilai = -nilaiTtt(papan, AI_LAWAN[pemain]);
    papan[i] = null;
    if (nilai > terbaik) terbaik = nilai;
  }
  return terbaik;
}

function pilihHardTtt(papan, kosong) {
  let terbaik = -2;
  let kandidat = [];
  for (const i of kosong) {
    papan[i] = 'O';
    const nilai = -nilaiTtt(papan, 'X');
    papan[i] = null;
    if (nilai > terbaik) { terbaik = nilai; kandidat = [i]; }
    else if (nilai === terbaik) kandidat.push(i);
  }
  return kandidat[Math.floor(Math.random() * kandidat.length)];
}

function pilihMediumTtt(papan, kosong) {
  for (const i of kosong) { // menang kalau bisa
    papan[i] = 'O';
    const juara = juaraTtt(papan);
    papan[i] = null;
    if (juara === 'O') return i;
  }
  for (const i of kosong) { // tutup langkah menang pemain
    papan[i] = 'X';
    const juara = juaraTtt(papan);
    papan[i] = null;
    if (juara === 'X') return i;
  }
  const prioritas = [4, 0, 2, 6, 8, 1, 3, 5, 7].filter((i) => kosong.includes(i));
  const ambil = prioritas.slice(0, Math.min(3, prioritas.length));
  return ambil[Math.floor(Math.random() * ambil.length)];
}

function pilihLangkahAi(papan, level) {
  const kosong = kosongTtt(papan);
  if (!kosong.length) return null;
  if (level === 'easy') return kosong[Math.floor(Math.random() * kosong.length)];
  if (level === 'medium') return pilihMediumTtt(papan, kosong);
  return pilihHardTtt(papan, kosong);
}

function teksTttAi(sesi, catatan, T) {
  return (
    '🎮 *TIC TAC TOE* — ' + T('arena.ttt_ai_name', { level: sesi.ai.level }) + '\n' +
    papanTtt(sesi.papan) + '\n\n' +
    (catatan && catatan.length ? catatan.join('\n') + '\n' : '') +
    T('arena.ttt_ai_turn_you')
  );
}

async function akhiriTttAi(ctx, kunci, sesi, jenis) {
  const T = Tdari(ctx);
  const papanAkhir = papanTtt(sesi.papan);
  const level = sesi.ai.level;
  bubar(kunci, sesi);
  const badan =
    (jenis === 'seri'
      ? T('arena.tic_tac_toe_n2', { papanakhir: papanAkhir })
      : T('arena.tic_tac_toe_n', { papanakhir: papanAkhir })) +
    (jenis === 'menang'
      ? T('arena.ttt_ai_win', { level })
      : jenis === 'kalah'
        ? T('arena.ttt_ai_lose', { level })
        : T('arena.ttt_ai_draw', { level }));
  return kirimJid(ctx, sesi.jid, badan, jenis === 'menang' ? [sesi.pemain[0]] : []);
}

async function langkahTttAi(ctx, kunci, sesi, nomorSel) {
  const T = Tdari(ctx);
  const idx = Number(nomorSel) - 1;
  if (!Number.isInteger(idx) || idx < 0 || idx > 8) {
    await ctx.reply(T('arena.pick_number_from_1'));
    return true;
  }
  if (sesi.papan[idx]) {
    await ctx.react('❌');
    await ctx.reply(T('arena.cell_x_taken_pick', { x: idx + 1 }));
    return true;
  }

  sesi.papan[idx] = 'X';
  if (juaraTtt(sesi.papan) === 'X') { await akhiriTttAi(ctx, kunci, sesi, 'menang'); return true; }
  if (penuhTtt(sesi.papan)) { await akhiriTttAi(ctx, kunci, sesi, 'seri'); return true; }

  const pilihan = pilihLangkahAi(sesi.papan, sesi.ai.level);
  if (pilihan === null) { await akhiriTttAi(ctx, kunci, sesi, 'seri'); return true; }
  sesi.papan[pilihan] = 'O';

  if (juaraTtt(sesi.papan) === 'O') { await akhiriTttAi(ctx, kunci, sesi, 'kalah'); return true; }
  if (penuhTtt(sesi.papan)) { await akhiriTttAi(ctx, kunci, sesi, 'seri'); return true; }

  sesi.giliran = 0;
  await ctx.react('✅');
  kirimJid(ctx, sesi.jid, teksTttAi(sesi, [T('arena.ttt_ai_move', { x: pilihan + 1 })], T), [sesi.pemain[0]]);
  pasangTimerTtt(ctx, kunci, sesi);
  return true;
}

async function mulaiTttAi(ctx, kunci, level) {
  const T = Tdari(ctx);
  const sender = ctx.sender;
  const baru = {
    game: 'ttt',
    botId: ctx.botData.id,
    jid: ctx.jid,
    host: sender,
    pemain: [sender, 'ai:' + level],
    nama: { [nomor(sender)]: ctx.pushName || nomor(sender) },
    fase: 'main',
    papan: Array(9).fill(null),
    giliran: 0,
    lewat: {},
    ai: { level },
    timer: null,
  };
  SESI.set(kunci, baru);
  await kirim(ctx, teksTttAi(baru, null, T), [sender]);
  pasangTimerTtt(ctx, kunci, baru);
  return true;
}

async function mulaiTtt(ctx, kunci, sesi) {
  const T = Tdari(ctx);
  sesi.fase = 'main';
  sesi.papan = Array(9).fill(null);
  sesi.giliran = 0;
  sesi.lewat = {};
  if (sesi.timer) clearTimeout(sesi.timer);
  await kirimJid(
    ctx,
    sesi.jid,
    teksTtt(sesi, null, T),
    [sesi.pemain[sesi.giliran]],
  );
  pasangTimerTtt(ctx, kunci, sesi);
}

// ─── Handler utama ───────────────────────────────────────────────────────────
module.exports = async function arenaHandler(ctx) {
  const { isGroup, isCmd, command, sender } = ctx;
  const T = Tdari(ctx);
  const kunci = kunciGrup(ctx);
  const sesi = SESI.get(kunci);
  // Satu grup bisa dilayani beberapa bot. Yang menjalankan sesi cuma bot
  // pemiliknya; bot lain diam supaya nggak ada dua game/dua balasan.
  if (sesi && sesi.botId !== ctx.botData.id) {
    // Lobi ttt boleh diambil alih bot lain di grup yang sama; game lain tetap milik bot pembuat.
    const bolehAdopsi = isCmd && CMD_TTT.has(command) && sesi.game === 'ttt';
    if (!bolehAdopsi) return false;
    console.log('[ttt] adopsi lobi dari bot', sesi.botId, '->', ctx.botData.id);
  }

  // ── Balasan suit di DM (pilihan harus rahasia) ─────────────────────────────
  // Dua bentuk: teks polos ("batu") atau perintah ".pilih batu" — yang kedua
  // dipakai kalau teks polos kebetulan ditelan plugin lain.
  if (!isGroup) {
    const tunggu = SUIT_TUNGGU.get(`${ctx.botData.id}:${sender}`);
    if (!tunggu) return false;
    if (isCmd && !CMD_PILIH.has(command)) return false;
    const pilihan = bacaPilihan(isCmd ? ctx.args[0] : ctx.body);
    if (!pilihan) {
      await dm(ctx, sender, T('arena.pick_one_rock_scissors'));
      return true;
    }
    const { sesi: sesiSuit } = tunggu;
    sesiSuit.pilih[sender] = pilihan;
    SUIT_TUNGGU.delete(`${ctx.botData.id}:${sender}`);
    await dm(ctx, sender, T('arena.your_pick_saved_x', { x: PILIHAN[pilihan], pilihan: pilihan, }));

    if (sesiSuit.pemain.every((p) => sesiSuit.pilih[p])) {
      await selesaikanSuit(ctx, sesiSuit.jid, sesiSuit, null);
    }
    return true;
  }

  // ── Jawaban sambung kata / kuis (teks polos, bukan perintah) ───────────────
  if (isGroup && !isCmd && sesi) {
    if (sesi.game === 'ttt' && sesi.fase === 'main' && sesi.pemain[sesi.giliran] === sender) {
      const isi = String(ctx.body || '').trim();
      if (/^[1-9]$/.test(isi)) {
        return sesi.ai ? langkahTttAi(ctx, kunci, sesi, isi) : langkahTtt(ctx, kunci, sesi, isi);
      }
    }
    if (sesi.game === 'sambung' && sesi.mulai && sesi.pemain[sesi.giliran] === sender) {
      return jawabSambung(ctx, kunci, sesi);
    }
    if (sesi.game === 'kuis' && sesi.fase === 'main' && sesi.pemain.includes(sender)) {
      return jawabKuis(ctx, kunci, sesi);
    }
    if (sesi.game === 'antonim') {
      return jawabAntonim(ctx, kunci, sesi);
    }
  }

  if (!isCmd) return false;

  // ── .sambung — buka lobi, gabung, mulai, stop (semua lewat satu perintah) ──
  if (CMD_SAMBUNG.has(command)) {
    if (!isGroup) { await ctx.reply(T('arena.word_chain_played_group')); return true; }

    const sub = String(ctx.args[0] || '').toLowerCase();

    if (sesi) {
      if (sesi.game !== 'sambung') { await ctx.reply(T('arena.game_x_still_running', { x: sesi.game, })); return true; }

      if (sub === 'stop') {
        if (sesi.host !== sender) { await ctx.reply(T('arena.only_host_can_stop')); return true; }
        bubar(kunci, sesi);
        await ctx.reply(T('arena.word_chain_stopped'));
        return true;
      }

      if (sub === 'mulai' || sub === 'start') {
        if (sesi.host !== sender) { await ctx.reply(T('arena.only_host_can_start')); return true; }
        if (sesi.mulai) { await ctx.reply(T('arena.game_already_running')); return true; }
        mulaiSambung(ctx, kunci, sesi);
        return true;
      }

      if (sesi.mulai) { await ctx.reply(T('arena.game_already_running_wait')); return true; }
      if (sesi.pemain.includes(sender)) { await ctx.reply(T('arena.you_re_already_registered')); return true; }

      sesi.pemain.push(sender);
      await kirim(
        ctx,
        T('arena.mention_joined_pemain_players', { mention: nomor(sender), pemain: sesi.pemain.length, x: daftarPemainSambung(sesi), }) +
        T('arena.host_type_p_sambung', { p: ctx.prefix, }),
        [...sesi.pemain],
      );
      return true;
    }

    const baru = {
      game: 'sambung',
      botId: ctx.botData.id,
      jid: ctx.jid,
      host: sender,
      pemain: [sender],
      mulai: false,
      kata: null,
      dipakai: new Set(),
      giliran: 0,
      timer: null,
    };
    SESI.set(kunci, baru);
    baru.timer = setTimeout(() => {
      baru.timer = null;
      if (SESI.get(kunci) === baru && !baru.mulai) mulaiSambung(ctx, kunci, baru);
    }, WAKTU.LOBI);

    await kirim(
      ctx,
      T('arena.word_chain_lobby_open') +
      T('arena.host_mention_n', { mention: nomor(sender), }) +
      T('arena.others_type_p_sambung', { p: ctx.prefix, }) +
      T('arena.host_p_sambung_mulai', { p: ctx.prefix, p2: ctx.prefix, }) +
      T('arena.rules_chain_last_2') +
      T('arena.starts_automatically_detik_seconds', { detik: WAKTU.LOBI / 1000, }),
      [sender],
    );
    return true;
  }

  // ── .kuis @lawan ──────────────────────────────────────────────────────────
  // Tantangan tidak langsung mulai: lawan harus menerima dulu.
  if (CMD_KUIS.has(command)) {
    if (!isGroup) { await ctx.reply(T('arena.quiz_1v1_played_group')); return true; }
    const sub = String(ctx.args[0] || '').toLowerCase();

    // Menerima/menolak undangan hanya bisa dilakukan oleh lawan yang ditag.
    if (sub === 'terima' || sub === 'accept' || sub === 'tolak' || sub === 'decline') {
      if (!sesi || sesi.game !== 'kuis' || sesi.fase !== 'undangan') {
        await ctx.reply(T('arena.quiz_no_pending_invitation'));
        return true;
      }
      const lawan = sesi.pemain[1];
      if (sender !== lawan) {
        await kirim(ctx, T('arena.quiz_only_invited_can_respond'), [lawan]);
        return true;
      }
      if (sesi.timer) { clearTimeout(sesi.timer); sesi.timer = null; }

      if (sub === 'tolak' || sub === 'decline') {
        bubar(kunci, sesi);
        await kirim(ctx, T('arena.quiz_invitation_declined', { mention: nomor(sender), }), [sesi.host, lawan]);
        return true;
      }

      sesi.fase = 'main';
      await kirim(
        ctx,
        T('arena.quiz_invitation_accepted', { mention: nomor(sender), }) +
        T('arena.quiz_1v1_n_mention', { mention: nomor(sesi.host), mention2: nomor(lawan), }) +
        T('arena.5_questions_fastest_answer', { n: rupiah(HADIAH_KUIS), }) +
        T('arena.answer_with_b_c'),
        [sesi.host, lawan],
      );
      setTimeout(() => {
        if (SESI.get(kunci) === sesi && sesi.fase === 'main') kirimSoal(ctx, kunci, sesi);
      }, 1500);
      return true;
    }

    if (sesi && sub === 'stop') {
      if (sesi.host !== sender && sesi.pemain?.[1] !== sender) {
        await ctx.reply(T('arena.only_host_can_stop2'));
        return true;
      }
      bubar(kunci, sesi);
      await ctx.reply(T('arena.game_x_stopped', { x: sesi.game }));
      return true;
    }
    if (sesi) { await ctx.reply(T('arena.game_x_still_running2', { x: sesi.game, })); return true; }

    const lawan = ctx.mentioned[0];
    if (!lawan) {
      await ctx.reply(T('arena.usage_p_kuis_opponent', { p: ctx.prefix, p2: ctx.prefix, }));
      return true;
    }
    if (lawan === sender) { await ctx.reply(T('arena.you_can_t_challenge')); return true; }

    const baru = {
      game: 'kuis',
      fase: 'undangan',
      botId: ctx.botData.id,
      jid: ctx.jid,
      host: sender,
      pemain: [sender, lawan],
      skor: [0, 0],
      soal: ambilSoal(5),
      nomor: 0,
      jawabSalah: new Set(),
      timer: null,
    };
    SESI.set(kunci, baru);
    await kirim(
      ctx,
        T('arena.quiz_invitation_sent', { mention: nomor(sender), mention2: nomor(lawan), }) +
        T('arena.quiz_invitation_how_to_respond', { p: ctx.prefix, mention2: nomor(lawan), detik: WAKTU.UNDANGAN_KUIS / 1000, }),
      [sender, lawan],
    );
    baru.timer = setTimeout(() => {
      baru.timer = null;
      if (SESI.get(kunci) !== baru || baru.fase !== 'undangan') return;
      bubar(kunci, baru);
      kirim(ctx, T('arena.quiz_invitation_expired', { mention: nomor(lawan), }), [sender, lawan]);
    }, WAKTU.UNDANGAN_KUIS);
    return true;
  }

  // ── .antonim — tebak lawan kata, siapa pun di grup boleh jawab ───────────
  if (CMD_ANTONIM.has(command)) {
    if (!isGroup) { await ctx.reply(T('arena.antonym_challenge_played_group')); return true; }
    const sub = String(ctx.args[0] || '').toLowerCase();

    if (sesi) {
      if (sesi.game === 'antonim' && sub === 'stop') {
        if (sesi.host !== sender) { await ctx.reply(T('arena.only_host_can_stop3')); return true; }
        bubar(kunci, sesi);
        await ctx.reply(T('arena.antonym_stopped'));
        return true;
      }
      if (sesi.game === 'antonim') {
        await ctx.reply(T('arena.antonym_running_answer_in_group', { p: ctx.prefix }));
        return true;
      }
      await ctx.reply(T('arena.game_x_still_running3', { x: sesi.game, }));
      return true;
    }

    const baru = {
      game: 'antonim',
      botId: ctx.botData.id,
      jid: ctx.jid,
      host: sender,
      soal: ambilAntonim(5),
      nomor: 0,
      skor: new Map(),
      timer: null,
    };
    SESI.set(kunci, baru);
    await kirim(
      ctx,
      T('arena.antonym_challenge_5_opposite') +
      T('arena.anyone_can_answer_fastest') +
      T('arena.host_can_stop_with', { p: ctx.prefix, }),
    );
    setTimeout(() => {
      if (SESI.get(kunci) === baru) kirimSoalAntonim(ctx, kunci, baru);
    }, 1500);
    return true;
  }

  // ── .suit [taruhan] @lawan ────────────────────────────────────────────────
  if (CMD_SUIT.has(command)) {
    if (!isGroup) { await ctx.reply(T('arena.suit_played_group_picks')); return true; }
    if (sesi && String(ctx.args[0] || '').toLowerCase() === 'stop') {
      if (sesi.host !== sender) { await ctx.reply(T('arena.only_host_can_stop4')); return true; }
      bubar(kunci, sesi);
      await ctx.reply(T('arena.game_x_stopped', { x: sesi.game }));
      return true;
    }
    if (sesi) { await ctx.reply(T('arena.game_x_still_running4', { x: sesi.game, })); return true; }

    // .suit bot — lawan komputer, pilihan bot acak, hasil langsung di grup.
    if (String(ctx.args[0] || '').toLowerCase() === 'bot') {
      const pilihanUser = bacaPilihan(ctx.args[1]);
      if (!pilihanUser) {
        await ctx.reply(`Gunakan *${ctx.botData.prefix}suit bot batu|gunting|kertas*.\nContoh: *${ctx.botData.prefix}suit bot batu*`);
        return true;
      }
      const opsi = ['batu', 'gunting', 'kertas'];
      const pilihanBot = opsi[Math.floor(Math.random() * opsi.length)];
      const hasil = hasilSuit(pilihanUser, pilihanBot);
      const baruBot = { game: 'suit', botId: ctx.botData.id, jid: ctx.jid, host: sender, pemain: [sender], pilih: {}, taruhan: 0, timer: null };
      SESI.set(kunci, baruBot);

      let hasilTeks;
      let juaraBot = null;
      if (hasil === 0) {
        hasilTeks = `🤝 *SERI!* Sama-sama memilih *${pilihanBot}*. Tidak ada XP.`;
      } else if (hasil > 0) {
        juaraBot = sender;
        hasilTeks = `🏆 *KAMU MENANG!* ${PILIHAN[pilihanUser]} mengalahkan ${PILIHAN[pilihanBot]}.`;
      } else {
        hasilTeks = `🤖 *BOT MENANG!* ${PILIHAN[pilihanBot]} mengalahkan ${PILIHAN[pilihanUser]}. Tidak ada XP.`;
      }

      let xpTeks = '';
      if (juaraBot) {
        try {
          const hadiah = await applyXpGain(ctx.botData.id, sender, HADIAH_SUIT_XP);
          if (hadiah) {
            xpTeks = `\n✨ +${HADIAH_SUIT_XP} XP`;
            if (hadiah.leveledUp) xpTeks += ` — naik ke level *${hadiah.newLevel}*!`;
          }
        } catch (e) { console.warn('[suit bot] XP gagal:', e.message); }
      }
      bubar(kunci, baruBot);
      await kirim(ctx,
        `⚔️ *SUIT vs BOT*\n\n` +
        `Kamu: ${PILIHAN[pilihanUser]} *${pilihanUser}*\n` +
        `Bot: ${PILIHAN[pilihanBot]} *${pilihanBot}*\n\n` +
        `${hasilTeks}${xpTeks}`,
        [sender]
      );
      return true;
    }

    const lawan = ctx.mentioned[0];
    if (!lawan) {
      await ctx.reply(
        T('arena.usage_p_suit_opponent', { p: ctx.prefix, p2: ctx.prefix, }) + `\nMain lawan bot: *${ctx.botData.prefix}suit bot batu|gunting|kertas*\n` +
        T('arena.default_bet_taruhan_de', { taruhan_de: TARUHAN_DEFAULT, }),
      );
      return true;
    }
    if (lawan === sender) { await ctx.reply(T('arena.you_can_t_challenge2')); return true; }

    const angka = ctx.args.map((a) => Number(String(a).replace(/[^\d]/g, ''))).find((n) => Number.isFinite(n) && n > 0);
    const taruhan = angka !== undefined ? angka : TARUHAN_DEFAULT;

    if (taruhan > 0) {
      const [sa, sb] = await Promise.all([saldo(ctx.botData.id, sender), saldo(ctx.botData.id, lawan)]);
      if (sa < taruhan || sb < taruhan) {
        await kirim(
          ctx,
          T('arena.bet_n_money_not', { n: rupiah(taruhan), }) +
          T('arena.mention_n_mention2_n2', { mention: nomor(sender), n: rupiah(sa), mention2: nomor(lawan), n2: rupiah(sb), }) +
          T('arena.lower_bet_or_play', { p: ctx.prefix, }),
          [sender, lawan],
        );
        return true;
      }
    }

    const baru = {
      game: 'suit',
      botId: ctx.botData.id,
      jid: ctx.jid,
      host: sender,
      pemain: [sender, lawan],
      pilih: {},
      taruhan,
      timer: null,
    };
    SESI.set(kunci, baru);
    SUIT_TUNGGU.set(`${ctx.botData.id}:${sender}`, { sesi: baru });
    SUIT_TUNGGU.set(`${ctx.botData.id}:${lawan}`, { sesi: baru });

    const instruksi =
      T('arena.suit_pick_secret_n') +
      T('arena.pick_one_reply_this') +
      `• batu 🪨\n• gunting ✂️\n• kertas 📄\n\n` +
      T('arena.detik_seconds_your_pick', { detik: WAKTU.SUIT / 1000, });

    await dm(ctx, sender, instruksi);
    await dm(ctx, lawan, T('arena.you_were_challenged_suit', { mention: nomor(sender), instruksi: instruksi, }));

    baru.timer = setTimeout(() => {
      baru.timer = null;
      if (SESI.get(kunci) === baru) selesaikanSuit(ctx, kunci, baru, T('arena.time_up'));
    }, WAKTU.SUIT);

    await kirim(
      ctx,
      T('arena.suit_mention_challenges_mention2', { mention: nomor(sender), mention2: nomor(lawan), }) +
      T('arena.bet_label', { x: taruhan > 0 ? `${rupiah(taruhan)} money` : T('arena.no_bet') }) + '\n\n' +
      T('arena.check_bot_dm_pick') +
      T('arena.detik_simple', { detik: WAKTU.SUIT / 1000 }),
      [sender, lawan],
    );
    return true;
  }


  // ── .ttt — lobi terbuka, yang mau ikut ketik .ttt lagi ────────────────────
  if (CMD_TTT.has(command)) {
    if (!isGroup) { await ctx.reply(T('arena.tic_tac_toe_played')); return true; }
    const sub = String(ctx.args[0] || '').toLowerCase();

    // .ttt ai [easy|medium|hard] — main lawan bot, nggak perlu nunggu pemain kedua
    if (sub === 'ai') {
      const minta = String(ctx.args[1] || '').toLowerCase();
      const level = LEVEL_AI.has(minta) ? minta : 'medium';
      if (sesi && sesi.game === 'ttt' && sesi.fase === 'lobi' && nomor(sesi.host) === nomor(sender)) {
        return mulaiTttAi(ctx, kunci, level);
      }
      if (sesi) {
        if (sesi.game === 'ttt' && sesi.ai) {
          await ctx.reply(T('arena.ttt_ai_already'));
          return true;
        }
        await ctx.reply(T('arena.game_x_still_running5', { x: sesi.game, p: ctx.prefix, perintah: sesi.game }));
        return true;
      }
      return mulaiTttAi(ctx, kunci, level);
    }

    if (sesi && sesi.game === 'ttt') {
      if (sub === 'stop' || sub === 'batal' || sub === 'end') {
        if (sesi.host !== sender) { await ctx.reply(T('arena.only_host_can_cancel')); return true; }
        if (sesi.timer) clearTimeout(sesi.timer);
        bubar(kunci, sesi);
        await ctx.reply(T('arena.tic_tac_toe_cancelled'));
        return true;
      }
      if (sesi.fase === 'lobi') {
        if (sesi.pemain.some(x=> nomor(x)===nomor(sender))) { await ctx.reply(T('arena.you_re_already_lobby')); return true; }
        // pemain kedua masuk -> langsung mulai
        if (sesi.timer) clearTimeout(sesi.timer);
        sesi.pemain.push(sender);
        sesi.nama = sesi.nama || {};
        sesi.nama[nomor(sender)] = ctx.pushName || nomor(sender);
        sesi.botId = ctx.botData.id;
        sesi.fase = 'main';
        sesi.papan = Array(9).fill(null);
        sesi.giliran = 0;
        sesi.lewat = {};
        await kirim(ctx, teksTtt(sesi, null, T), [sesi.pemain[sesi.giliran]]);
        pasangTimerTtt(ctx, kunci, sesi);
        return true;
      }
      // fase main: langkah pakai nomor
      if (/^[1-9]$/.test(sub)) {
        if (nomor(sesi.pemain[sesi.giliran]) !== nomor(sender)) {
          await ctx.reply(T('arena.s_not_your_turn'));
          return true;
        }
        return sesi.ai ? langkahTttAi(ctx, kunci, sesi, sub) : langkahTtt(ctx, kunci, sesi, sub);
      }
      await ctx.reply(T('arena.game_progress_type_number', { p: ctx.prefix, }));
      return true;
    }

    if (sesi) {
      // game lain masih jalan -> TOLAK, jangan ditimpa (game aktif = terkunci)
      const perintah = sesi.game === 'ttt' ? 'ttt' : sesi.game;
      await ctx.reply(T('arena.game_x_still_running5', { x: sesi.game, p: ctx.prefix, perintah: perintah, }));
      return true;
    }

    // belum ada sesi -> buka lobi 3 menit
    const baru = {
      game: 'ttt',
      botId: ctx.botData.id,
      jid: ctx.jid,
      host: sender,
      pemain: [sender],
      nama: { [nomor(sender)]: ctx.pushName || nomor(sender) },
      fase: 'lobi',
      papan: Array(9).fill(null),
      giliran: 0,
      lewat: {},
      timer: null,
    };
    SESI.set(kunci, baru);

    await kirim(
      ctx,
      T('arena.tic_tac_toe_lobby', { x: ctx.pushName || nomor(sender), }) +
      T('arena.anyone_who_wants_types', { p: ctx.prefix, }) +
      T('arena.ttt_lobi_60'),
    );
    baru.timer = setTimeout(() => {
      baru.timer = null;
      if (SESI.get(kunci) !== baru) return;
      bubar(kunci, baru);
      kirimJid(ctx, baru.jid, T('arena.tic_tac_toe_lobby2'), [sender]);
    }, 180_000);
    return true;
  }

  return false;
};
