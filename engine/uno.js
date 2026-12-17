'use strict';

/**
 * engine/uno.js — game kartu UNO untuk grup WhatsApp.
 *
 * Kode kartu yang diketik pemain (huruf warna + nilai):
 *   m = merah, k = kuning, h = hijau, b = biru
 *   angka    : m0 .. m9   (contoh: m5 = merah 5)
 *   putar    : mr / kr / hr / br      (reverse)
 *   block    : ms / ks / hs / bs      (lewati pemain berikutnya)
 *   tarik    : m+ / k+ / h+ / b+      (pemain berikutnya ambil 2 kartu)
 *
 * Alur: `.uno buka` → `.uno join` → `.uno mulai`. Bot kirim daftar kartu tiap
 * pemain lewat DM (chat pribadi). Kalau DM gagal, pemain buka chat bot lalu
 * ketik `.uno kartu`.
 *
 * State disimpan di memori per bot (Map per grup) — satu sesi main, tidak perlu
 * tabel DB baru. Satu grup hanya boleh punya satu game aktif (gameStore).
 */

const kunci = require('./gameStore');
const { bagiHadiah, teksHadiah } = require('./hadiah');
const { tr } = require('./i18n');

/** Bahasa instance; plugin memanggil setBahasa(ctx.lang) tiap kali dipakai. */
let bahasa = 'id';
function setBahasa(k) { bahasa = String(k || 'id'); }
const T = (k, v) => tr(bahasa)(k, v);

const WARNA = { m: 'MERAH', k: 'KUNING', h: 'HIJAU', b: 'BIRU' };
const EMOJI = { m: '🟥', k: '🟨', h: '🟩', b: '🟦' };
const AWALAN = ['m', 'k', 'h', 'b'];
const ANGKA = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];
const KHUSUS = ['rev', 'stop', 'draw2'];

const MIN_PEMAIN = 2;
const MAX_PEMAIN = 6;
const KARTU_AWAL = 7;
const DURASI_LOBI = 5 * 60 * 1000;
const DURASI_GILIRAN = 120 * 1000;

const bare = (j) => String(j || '').split('@')[0].split(':')[0];
const digit = (j) => bare(j).replace(/\D/g, '');

function acak(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const AKHIR = { rev: 'r', stop: 's', draw2: '+' };

function kode(warna, nilai) {
  if (AKHIR[nilai]) return warna + AKHIR[nilai];
  return warna + nilai;
}

/** 'm5' -> { warna:'m', nilai:'5' } ; null kalau bukan kode sah. */
function urai(kodeMentah) {
  const s = String(kodeMentah || '').trim().toLowerCase();
  if (s.length < 2) return null;
  const warna = s[0];
  if (!AWALAN.includes(warna)) return null;
  const sisa = s.slice(1);
  if (ANGKA.includes(sisa)) return { warna, nilai: sisa };
  if (sisa === 'r') return { warna, nilai: 'rev' };
  if (sisa === 's') return { warna, nilai: 'stop' };
  if (sisa === '+' || sisa === 'd') return { warna, nilai: 'draw2' };
  return null;
}

/** Teks enak dibaca untuk satu kartu. */
function label(k) {
  const u = urai(k);
  if (!u) return k;
  const e = EMOJI[u.warna];
  if (u.nilai === 'rev') return `${e} putar balik (${k})`;
  if (u.nilai === 'stop') return `${e} block (${k})`;
  if (u.nilai === 'draw2') return `${e} tarik 2 (${k})`;
  return `${e} ${u.nilai} (${k})`;
}

class Uno {
  constructor({ db, botId, log, client } = {}) {
    this.db = db;
    this.botId = Number(botId) || 0;
    this.log = log || (() => {});
    this._klien = client || null;
    this.games = new Map(); // groupJid -> game
    this._pengawas = null;
    this._pasangPengawas();
  }

  /* ── util kirim ─────────────────────────────────────────────────────── */
  klien() {
    if (this._klien) return this._klien;
    const { getClient } = require('./runtime');
    return getClient(this.botId) || getClient(String(this.botId)) || null;
  }

  async kirim(jid, isi, opsi) {
    const c = this.klien();
    if (!c) { this.log('klien belum siap', jid); return false; }
    try {
      const hasil = opsi ? await c.message.send(jid, isi, opsi) : await c.message.send(jid, isi);
      return hasil === undefined || hasil === null ? true : hasil;
    } catch (e) {
      this.log('kirim gagal', jid, e?.message || e);
      return false;
    }
  }

  async kandidatDm(p) {
    const out = [];
    const tambah = (x) => {
      const s = x ? String(x) : '';
      if (s && !out.includes(s)) out.push(s);
    };
    tambah(p.pn);
    tambah(p.jid);
    try {
      const toko = this.klien()?.stores?.contacts;
      for (const nomor of [p.pn, p.jid]) {
        if (!nomor) continue;
        const rec = await toko?.getByPhoneNumber?.(String(nomor));
        tambah(rec?.jid || rec?.lid);
      }
    } catch { /* tanpa padanan -> pakai kandidat yang ada */ }
    return out;
  }

  async kirimDm(p, teks) {
    const kandidat = await this.kandidatDm(p);
    for (const k of kandidat) if (await this.kirim(k, teks)) return true;
    this.log('dm gagal', kandidat.join(', '));
    return false;
  }

  tag(p) { return '@' + digit(p.pn || p.jid); }

  /* ── state ───────────────────────────────────────────────────────────── */
  game(jid) {
    const g = this.games.get(String(jid));
    return g && g.fase !== 'selesai' ? g : null;
  }

  gameDariPemain(jidMentah) {
    const d = digit(jidMentah);
    if (!d) return null;
    for (const g of this.games.values()) {
      if (g.fase === 'selesai') continue;
      if (g.pemain.some((p) => digit(p.pn) === d || digit(p.jid) === d)) return g;
    }
    return null;
  }

  pemainDari(g, jidMentah) {
    const d = digit(jidMentah);
    return g.pemain.find((p) => digit(p.pn) === d || digit(p.jid) === d) || null;
  }

  /* ── kartu ───────────────────────────────────────────────────────────── */
  buatDeck() {
    const deck = [];
    // 2 salinan tiap kartu: stok 104 kartu. Deck 52 kartu bikin kartu yang
    // sama cepat berputar lagi setelah tumpukan dibuang diacak ulang.
    for (const w of AWALAN) {
      for (const n of ANGKA) { deck.push(kode(w, n)); deck.push(kode(w, n)); }
      for (const k of KHUSUS) { deck.push(kode(w, k)); deck.push(kode(w, k)); }
    }
    return acak(deck); // 4 warna x (10 angka + 3 khusus) x 2 = 104 kartu
  }

  ambilDariTumpukan(g) {
    if (!g.tumpukan.length) {
      const atas = g.buang;
      g.tumpukan = acak(g.sisaBuang.slice());
      g.sisaBuang = [];
      g.buang = atas;
    }
    return g.tumpukan.pop() || null;
  }

  cocok(kartu, buang) {
    const a = urai(kartu);
    const b = urai(buang);
    if (!a || !b) return false;
    return a.warna === b.warna || a.nilai === b.nilai;
  }

  daftarKartuTangan(kartu) {
    return kartu.map((k, i) => `${i + 1}. ${label(k)}`).join('\n');
  }

  teksKartu(g, p, judul = T('uno.g4')) {
    return `🎴 *${judul}*\n` +
      T('uno.g5', { v: g.namaGrup || 'grup', v2: EMOJI[urai(g.buang).warna], v3: WARNA[urai(g.buang).warna] }) +
      `Kartu terakhir di meja: ${label(g.buang)}\n\n` +
      `${this.daftarKartuTangan(p.kartu) || '(kosong)'}\n\n` +
      T('uno.g6', { v: p.kartu.length }) +
      T('uno.g7') +
      T('uno.g8');
  }

  /* ── lobi ────────────────────────────────────────────────────────────── */
  info(p = '.') {
    return `🎴 *UNO — CARA MAIN*\n\n` +
      T('uno.g9', { p: p }) +
      T('uno.g10', { p: p, MAX_PEMAIN: MAX_PEMAIN }) +
      T('uno.g11', { p: p }) +
      `*Kode kartu* (warna + nilai):\n` +
      `🟥 m = merah · 🟨 k = kuning · 🟩 h = hijau · 🟦 b = biru\n` +
      T('uno.g12') +
      `• putar balik: *mr / kr / hr / br*\n` +
      `• block (lewati): *ms / ks / hs / bs*\n` +
      `• tarik 2: *m+ / k+ / h+ / b+*\n\n` +
      T('uno.g13') +
      `• ${p}uno <kode> — pasang kartu, misal ${p}uno m5\n` +
      T('uno.g14', { p: p }) +
      T('uno.g15', { p: p }) +
      T('uno.g16', { p: p }) +
      `• ${p}uno status — lihat giliran & sisa kartu\n` +
      T('uno.g17', { p: p }) +
      T('uno.g18');
  }

  async bukaLobi(group, sender, nama, namaGrup) {
    const ada = this.game(group);
    if (ada) return { pesan: T('uno.g19', { v: ada.fase }) };
    const gameLain = kunci.activeGame(group, this.botId);
    if (gameLain && gameLain !== 'uno') {
      return { pesan: T('uno.g20', { v: gameLain }) };
    }

    const p = { pn: digit(sender), jid: sender, nama: this.bersihNama(nama), kartu: [] };
    const g = {
      fase: 'lobi',
      group: String(group),
      namaGrup: String(namaGrup || '').slice(0, 40),
      host: p,
      pemain: [p],
      arah: 1,
      giliran: 0,
      buang: null,
      tumpukan: [],
      sisaBuang: [],
      bolehLewat: false,
      deadline: Date.now() + DURASI_LOBI,
      dimulai: 0,
    };
    this.games.set(String(group), g);
    kunci.kunciDb(group, 'uno', this.botId);

    return {
      pesan: `🎴 *UNO DIBUKA*\n\nHost: *${p.nama}*\nPemain (1/${MAX_PEMAIN}):\n1. ${p.nama}\n\n` +
        T('uno.g21', { MIN_PEMAIN: MIN_PEMAIN }) +
        `Lobi tutup otomatis dalam 5 menit.`,
      mentions: [p.jid],
    };
  }

  bersihNama(n) {
    return String(n || 'Pemain').replace(/[\n\r]/g, ' ').slice(0, 24) || 'Pemain';
  }

  async gabung(group, sender, nama) {
    const g = this.game(group);
    if (!g) return { pesan: T('uno.g22') };
    if (g.fase !== 'lobi') return { pesan: T('uno.g23') };
    if (g.pemain.some((p) => digit(p.pn) === digit(sender))) {
      return { pesan: T('uno.g24') };
    }
    if (g.pemain.length >= MAX_PEMAIN) return { pesan: T('uno.g25', { MAX_PEMAIN: MAX_PEMAIN }) };

    const p = { pn: digit(sender), jid: sender, nama: this.bersihNama(nama), kartu: [] };
    g.pemain.push(p);
    g.deadline = Date.now() + DURASI_LOBI;

    return {
      pesan: `✅ *${p.nama}* ikut main.\n\nPemain (${g.pemain.length}/${MAX_PEMAIN}):\n` +
        g.pemain.map((x, i) => `${i + 1}. ${x.nama}`).join('\n') +
        T('uno.g26', { v: g.host.nama }),
      mentions: [p.jid],
    };
  }

  async mulai(group, sender) {
    const g = this.game(group);
    if (!g) return { pesan: T('uno.g27') };
    if (g.fase !== 'lobi') return { pesan: T('uno.g28') };
    if (digit(sender) !== digit(g.host.pn)) {
      return { pesan: T('uno.g29', { v: g.host.nama }) };
    }
    if (g.pemain.length < MIN_PEMAIN) {
      return { pesan: T('uno.g30', { MIN_PEMAIN: MIN_PEMAIN, v: g.pemain.length }) };
    }

    g.fase = 'jalan';
    g.tumpukan = this.buatDeck();
    g.sisaBuang = [];
    g.bolehLewat = false;
    g.dimulai = Date.now();

    for (const p of g.pemain) p.kartu = [];
    for (let i = 0; i < KARTU_AWAL; i++) {
      for (const p of g.pemain) {
        const k = this.ambilDariTumpukan(g);
        if (k) p.kartu.push(k);
      }
    }

    // Kartu pertama di meja: angka saja, biar nggak ada efek aneh di ronde pertama.
    let pertama = this.ambilDariTumpukan(g);
    while (pertama && urai(pertama).nilai !== undefined && !ANGKA.includes(urai(pertama).nilai)) {
      g.sisaBuang.push(pertama);
      pertama = this.ambilDariTumpukan(g);
    }
    g.buang = pertama || 'm5';
    g.giliran = 0;
    g.arah = 1;
    g.deadline = Date.now() + DURASI_GILIRAN;

    const gagalDm = [];
    for (const p of g.pemain) {
      if (!(await this.kirimDm(p, this.teksKartu(g, p, T('uno.g31'))))) gagalDm.push(p.nama);
    }

    const sekarang = g.pemain[g.giliran];
    return {
      pesan: T('uno.g32', { v: g.pemain.length, KARTU_AWAL: KARTU_AWAL }) +
        g.pemain.map((p, i) => `${i + 1}. ${p.nama}`).join('\n') +
        `\n\nKartu terakhir di meja: ${label(g.buang)}\n` +
        (gagalDm.length
          ? T('uno.g33', { v: gagalDm.join(', ') })
          : T('uno.g34')) +
        `\nGiliran pertama: *${sekarang.nama}*`,
      mentions: gagalDm.length ? g.pemain.filter((p) => gagalDm.includes(p.nama)).map((p) => p.jid) : [sekarang.jid],
    };
  }

  /* ── jalan ───────────────────────────────────────────────────────────── */
  _lanjut(g, langkah = 1) {
    const n = g.pemain.length;
    for (let i = 0; i < langkah; i++) g.giliran = (g.giliran + g.arah + n) % n;
    g.bolehLewat = false;
    g.deadline = Date.now() + DURASI_GILIRAN;
  }

  _tangan(g, jidMentah) {
    const p = this.pemainDari(g, jidMentah);
    return p;
  }

  async mainkan(group, sender, kodeMentah) {
    const g = this.game(group);
    if (!g) return { pesan: T('uno.g35') };
    if (g.fase !== 'jalan') return { pesan: T('uno.g36') };

    const p = this._tangan(g, sender);
    if (!p) return { pesan: T('uno.g37') };
    if (g.pemain[g.giliran] !== p) {
      const kini = g.pemain[g.giliran];
      return { pesan: T('uno.g38', { v: kini.nama }), mentions: [kini.jid] };
    }

    const u = urai(kodeMentah);
    if (!u) {
      return { pesan: T('uno.kode_nggak_dikenal') };
    }
    const kodePasang = p.kartu.find((k) => k.toLowerCase() === kodeMentah.trim().toLowerCase());
    if (!kodePasang) {
      return { pesan: T('uno.kartu_nggak_di_tangan', { kode: kodeMentah }) };
    }
    if (!this.cocok(kodePasang, g.buang)) {
      return {
        pesan: T('uno.g39', { kodePasang: kodePasang, v: label(g.buang) }) +
          T('uno.g40'),
      };
    }

    // Buang kartu
    p.kartu = p.kartu.filter((k) => k !== kodePasang);
    g.sisaBuang.push(g.buang);
    g.buang = kodePasang;
    g.bolehLewat = false;

    const efek = u.nilai;

    // Menang?
    if (!p.kartu.length) {
      await this.selesai(g, p, 'habis kartu');
      return { pesan: null };
    }

    if (efek === 'rev') {
      g.arah *= -1;
      // Dua pemain: putar balik = lawan dilewati (kamu main lagi).
      this._lanjut(g, g.pemain.length === 2 ? 2 : 1);
    } else if (efek === 'stop') {
      this._lanjut(g, 2);
    } else if (efek === 'draw2') {
      const korban = g.pemain[(g.giliran + g.arah + g.pemain.length) % g.pemain.length];
      const dapat = [];
      for (let i = 0; i < 2; i++) {
        const k = this.ambilDariTumpukan(g);
        if (k) { korban.kartu.push(k); dapat.push(k); }
      }
      this._lanjut(g, 2);
      await this.kirimDm(korban, T('uno.g42', { v: p.nama }) +
        `Kartu baru: ${dapat.map(label).join(', ') || '(tumpukan habis)'}\n\n` +
        this.daftarKartuTangan(korban.kartu));
    } else {
      this._lanjut(g, 1);
    }

    // DM kartu terbaru ke pemain yang barusan main
    await this.kirimDm(p, this.teksKartu(g, p, T('uno.g43')));

    const kini = g.pemain[g.giliran];
    const ket = efek === 'rev' ? `\n↔️ Putar balik! Arah main dibalik.`
      : efek === 'stop' ? T('uno.g44')
      : efek === 'draw2' ? T('uno.g45')
      : '';

    return {
      pesan: `🎴 *${p.nama}* pasang ${label(kodePasang)}${ket}\n\n` +
        T('uno.g46', { v: EMOJI[u.warna], v2: WARNA[u.warna] }) +
        `Giliran: *${kini.nama}* — sisa kartu: ${kini.kartu.length}`,
      mentions: [kini.jid],
    };
  }

  async ambilKartu(group, sender) {
    const g = this.game(group);
    if (!g) return { pesan: T('uno.g35') };
    if (g.fase !== 'jalan') return { pesan: T('uno.g47') };

    const p = this._tangan(g, sender);
    if (!p) return { pesan: T('uno.g37') };
    if (g.pemain[g.giliran] !== p) {
      const kini = g.pemain[g.giliran];
      return { pesan: T('uno.g48', { v: kini.nama }), mentions: [kini.jid] };
    }

    const dapat = [];
    let cocok = false;
    // Tarik sampai dapat kartu yang nyambung dengan meja (maks 3 kali).
    // Dulu cuma 1 kartu per giliran: kalau nggak cocok, giliran langsung lewat
    // dan game jadi lama karena kartu yang sama muter terus.
    for (let i = 0; i < 3; i++) {
      const k = this.ambilDariTumpukan(g);
      if (!k) break;
      p.kartu.push(k);
      dapat.push(k);
      if (this.cocok(k, g.buang)) { cocok = true; break; }
    }
    if (!dapat.length) return { pesan: T('uno.g49') };
    const labelDapat = dapat.map(label).join(', ');

    if (cocok) {
      g.bolehLewat = true;
      return {
        pesan: `🎴 *${p.nama}* ambil ${dapat.length} kartu.\n\n` +
          T('uno.g50'),
        mentions: [p.jid],
        dmPemain: p,
        dmTeks: T('uno.g51', { v: labelDapat }) +
          this.daftarKartuTangan(p.kartu) +
          '\n\nPasang: *.uno <kode>* · lewati: *.uno lewati*',
      };
    }

    this._lanjut(g, 1);
    const kini = g.pemain[g.giliran];
    return {
      pesan: `🎴 *${p.nama}* ambil ${dapat.length} kartu — nggak ada yang cocok, giliran lewat.\n\n` +
        T('uno.g46', { v: EMOJI[urai(g.buang).warna], v2: WARNA[urai(g.buang).warna] }) +
        `Giliran: *${kini.nama}* — sisa kartu: ${kini.kartu.length}`,
      mentions: [kini.jid],
      dmPemain: p,
      dmTeks: T('uno.g52', { v: labelDapat, v2: label(g.buang) }) +
        this.daftarKartuTangan(p.kartu),
    };
  }

  async lewati(group, sender) {
    const g = this.game(group);
    if (!g) return { pesan: T('uno.g35') };
    if (g.fase !== 'jalan') return { pesan: T('uno.g47') };

    const p = this._tangan(g, sender);
    if (!p) return { pesan: T('uno.g37') };
    if (g.pemain[g.giliran] !== p) {
      const kini = g.pemain[g.giliran];
      return { pesan: T('uno.g48', { v: kini.nama }), mentions: [kini.jid] };
    }
    if (!g.bolehLewat) {
      return { pesan: T('uno.g53') };
    }

    this._lanjut(g, 1);
    const kini = g.pemain[g.giliran];
    return {
      pesan: `⏭️ *${p.nama}* lewati giliran.\n\nGiliran: *${kini.nama}* — sisa kartu: ${kini.kartu.length}`,
      mentions: [kini.jid],
    };
  }

  async selesai(g, juara, alasan) {
    if (g.fase === 'selesai') return;
    g.fase = 'selesai';
    g.deadline = 0;
    kunci.bukaDb(g.group, 'uno', this.botId);

    const petaNama = new Map(g.pemain.map((p) => [p.jid, p.nama]));
    let hadiah = [];
    try {
      hadiah = (await bagiHadiah(this.db, this.botId, [juara.jid])) || [];
    } catch (e) { this.log('hadiah gagal', e?.message || e); }

    const baris = teksHadiah(hadiah, petaNama);
    const urutan = g.pemain
      .slice()
      .sort((a, b) => a.kartu.length - b.kartu.length)
      .map((p, i) => `${i + 1}. ${p.nama} — ${p.kartu.length} kartu`);

    await this.kirim(g.group,
      T('uno.g55', { v: juara.nama, alasan: alasan }) +
      `Sisa kartu:\n${urutan.join('\n')}\n` +
      (baris ? `\n${baris}` : ''),
      { mentions: hadiah.map((h) => h.jid) }
    );

    this.games.delete(g.group);
  }

  async batal(group, sender, bolehHentikan = false) {
    const g = this.game(group);
    if (!g) {
      kunci.bukaDb(group, 'uno', this.botId);   // sisa kunci tanpa game — lepas
      return { pesan: T('uno.g56') };
    }
    const boleh = bolehHentikan || digit(sender) === digit(g.host.pn) || g.fase === 'lobi';
    if (!boleh) {
      return { pesan: T('uno.g57') };
    }
    const siapa = this.bersihNama(g.pemain.find((p) => digit(p.pn) === digit(sender))?.nama || 'host');
    const dariLobi = g.fase === 'lobi';
    g.fase = 'selesai';
    kunci.bukaDb(group, 'uno', this.botId);
    this.games.delete(g.group);
    return { pesan: dariLobi
      ? `🛑 Lobi UNO dibatalkan oleh *${siapa}*. Silakan buka game lain.`
      : `🛑 Game UNO dihentikan oleh *${siapa}*.` };
  }

  kartuSaya(group, sender) {
    const g = this.game(group);
    if (!g) return { pesan: T('uno.g35') };
    const p = this._tangan(g, sender);
    if (!p) return { pesan: T('uno.g37') };
    if (g.fase === 'lobi') return { pesan: T('uno.g58') };
    return { pesan: null, dmPemain: p, dmTeks: this.teksKartu(g, p) };
  }

  status(group) {
    const g = this.game(group);
    if (!g) return { pesan: T('uno.g59') };
    if (g.fase === 'lobi') {
      return { pesan: `🎴 *Lobi UNO* (${g.pemain.length}/${MAX_PEMAIN})\n\n` +
        g.pemain.map((p, i) => `${i + 1}. ${p.nama}${p === g.host ? ' 👑' : ''}`).join('\n') +
        T('uno.g60') };
    }
    const kini = g.pemain[g.giliran];
    return {
      pesan: `🎴 *UNO — STATUS*\n\n` +
        `Kartu di meja: ${label(g.buang)}\n` +
        `Warna: ${EMOJI[urai(g.buang).warna]} ${WARNA[urai(g.buang).warna]}\n` +
        `Arah: ${g.arah === 1 ? '➡️ maju' : '⬅️ balik'}\n\n` +
        g.pemain.map((p, i) => `${i + 1}. ${p.nama} — ${p.kartu.length} kartu${p === kini ? ' ⬅️ giliran' : ''}`).join('\n'),
      mentions: [kini.jid],
    };
  }

  /* ── pengawas: lobi & giliran yang kelamaan ──────────────────────────── */
  _pasangPengawas() {
    if (this._pengawas) return;
    this._pengawas = setInterval(() => { this._cekTempo().catch(() => {}); }, 5000);
    this._pengawas.unref?.();
  }

  async _cekTempo() {
    const kini = Date.now();
    for (const g of [...this.games.values()]) {
      if (g.fase === 'lobi' && kini > g.deadline) {
        g.fase = 'selesai';
        kunci.bukaDb(g.group, 'uno', this.botId);
        this.games.delete(g.group);
        await this.kirim(g.group, T('uno.g61'));
      }
      if (g.fase === 'jalan' && kini > (g.deadline || 0)) {
        const p = g.pemain[g.giliran];
        const k = this.ambilDariTumpukan(g);
        if (k) p.kartu.push(k);
        this._lanjut(g, 1);
        const berikut = g.pemain[g.giliran];
        await this.kirim(g.group,
          `⏰ *${p.nama}* kelamaan (2 menit) — otomatis ambil 1 kartu & giliran lewat.\n\n` +
          T('uno.g46', { v: EMOJI[urai(g.buang).warna], v2: WARNA[urai(g.buang).warna] }) +
          `Giliran: *${berikut.nama}* — sisa kartu: ${berikut.kartu.length}`,
          { mentions: [berikut.jid] }
        );
        if (k) await this.kirimDm(p, `🎴 *KARTU BARU*\n${label(k)}\n\n${this.daftarKartuTangan(p.kartu)}`);
      }
    }
  }
}

module.exports = { Uno, urai, kode, label, WARNA, EMOJI, MIN_PEMAIN, MAX_PEMAIN, setBahasa };
