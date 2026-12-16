'use strict';

/**
 * engine/undercover.js — mesin game Undercover (sipil / undercover / Mr. White).
 *
 * Alur satu babak:
 *   bicara (bot memanggil pemain satu per satu dengan urutan acak; yang
 *           dipanggil mengirim petunjuknya di grup, langsung masuk daftar
 *           petunjuk — kata yang sama/terlalu mirip ditolak)
 *     → voting (poll di grup seperti werewolf; kalau poll tidak terbaca bisa
 *               manual .uc vote <nomor>; hasil dihitung begitu semua memilih
 *               atau waktunya habis)
 *       → kalau yang keluar Mr. White: fase `tebakan` (dia boleh menebak kata
 *         sipil lewat DM; benar = penyusup menang)
 *         → cek menang, lanjut babak berikutnya kalau belum ada pemenang.
 *
 * Catatan desain:
 *  - Status disimpan di DB (uc_games/uc_players/uc_aksi) supaya restart tidak
 *    menghapus game; fase yang deadline-nya lewat diselesaikan `prosesTempo`.
 *  - Peran + kata dikirim lewat DM. Kalau DM gagal (nomor belum pernah chat
 *    bot), pemain bisa ketik `.uc kartu` di DM untuk minta ulang.
 */

const crypto = require('crypto');
const kunci = require('./gameStore');
const { bagiHadiah, teksHadiah } = require('./hadiah');
const { tr, normal } = require('./i18n');

/**
 * Bahasa bawaan modul, dipakai instance yang belum pernah disetel. Plugin
 * menyetel bahasa per pengguna lewat `setBahasa(kode)` pada instance (tepat
 * setelah `mesin(botId)`); nilainya disimpan per instance, bukan di sini.
 */
let bahasa = 'id';

/** Kunci kamus nama peran; PERAN di bawah tetap menyimpan data mentah. */
const KUNCI_PERAN = { sipil: 'uc.peran_sipil', uc: 'uc.peran_undercover', white: 'uc.peran_mr_white' };
const namaPeran = (kode, lang) => (KUNCI_PERAN[kode] ? tr(lang || bahasa)(KUNCI_PERAN[kode]) : '?');

const MIN_PEMAIN = 4;
const MAX_PEMAIN = 12;
const MS_GILIRAN = 60 * 1000;
const MS_VOTING = 90 * 1000;
const MS_TEBAK = 60 * 1000;
const BATAS_PETUNJUK = 40;

/** Batas umur lobi tanpa aktivitas (15 menit), ditutup otomatis oleh pengawas. */
const MS_LOBI = 15 * 60 * 1000;

const PERAN = {
  sipil: { emoji: '👤', nama: 'Sipil' },
  uc: { emoji: '🕵️', nama: 'Undercover' },
  white: { emoji: '🤍', nama: 'Mr. White' },
};

/** Pasangan kata: [kata A, kata B]. Urutannya diacak saat pembagian. */
const PASANGAN = [
  ['Kopi', 'Teh'],
  ['Bakso', 'Soto'],
  ['Kucing', 'Anjing'],
  ['Pantai', 'Gunung'],
  ['Buku', 'Koran'],
  ['Sepeda', 'Motor'],
  ['Hujan', 'Gerimis'],
  ['Nasi', 'Bubur'],
  ['Pisang', 'Mangga'],
  ['Dokter', 'Perawat'],
  ['Guru', 'Dosen'],
  ['Kipas', 'AC'],
  ['Sandal', 'Sepatu'],
  ['Pensil', 'Pulpen'],
  ['TikTok', 'Instagram'],
  ['Netflix', 'YouTube'],
  ['Sate', 'Tongseng'],
  ['Es Teh', 'Es Jeruk'],
  ['Sawah', 'Kebun'],
  ['Kereta', 'Bus'],
  ['Pesawat', 'Helikopter'],
  ['Bulan', 'Bintang'],
  ['Martabak', 'Pizza'],
  ['Sambal', 'Kecap'],
  ['Bantal', 'Guling'],
  ['Selimut', 'Jaket'],
  ['Cermin', 'Kaca'],
  ['Pasar', 'Mal'],
  ['Warung', 'Kafe'],
  ['Dompet', 'Tas'],
  ['Kursi', 'Sofa'],
  ['Sapu', 'Pel'],
  ['Ikan', 'Udang'],
  ['Ayam', 'Bebek'],
  ['Baju', 'Kemeja'],
  ['Sepak Bola', 'Basket'],
  ['Gunting', 'Pisau'],
  ['Obat', 'Vitamin'],
  ['Kamera', 'HP'],
  ['Payung', 'Jas Hujan'],
  ['Wafel', 'Pancake'],
  ['Biskuit', 'Keripik'],
  ['Yogurt', 'Keju'],
  ['Madu', 'Sirup'],
  ['Garam', 'Merica'],
  ['Semangka', 'Melon'],
  ['Lemon', 'Jeruk Nipis'],
  ['Durian', 'Nangka'],
  ['Rambutan', 'Leci'],
  ['Anggur', 'Stroberi'],
  ['Kelapa', 'Nanas'],
  ['Wortel', 'Kentang'],
  ['Bayam', 'Kangkung'],
  ['Tahu', 'Tempe'],
  ['Sosis', 'Nugget'],
  ['Rendang', 'Gulai'],
  ['Rawon', 'Sop Buntut'],
  ['Boba', 'Milkshake'],
  ['Cendol', 'Es Campur'],
  ['Gelato', 'Es Krim'],
  ['Donat', 'Cupcake'],
  ['Cokelat', 'Karamel'],
  ['Bakwan', 'Cireng'],
  ['Kwetiau', 'Bihun'],
  ['Nasi Uduk', 'Nasi Kuning'],
  ['Pete', 'Jengkol'],
  ['Popcorn', 'Keripik Singkong'],
  ['Tahu Bulat', 'Cilok'],
  ['Seblak', 'Batagor'],
  ['Pempek', 'Otak-Otak'],
  ['Kue Lapis', 'Klepon'],
  ['Telur Dadar', 'Telur Rebus'],
  ['Sushi', 'Ramen'],
  ['Burger', 'Hot Dog'],
  ['Kentang Goreng', 'Onion Ring'],
  ['Sandwich', 'Wrap'],
  ['Susu Cokelat', 'Susu Vanila'],
  ['Matcha', 'Taro'],
  ['Latte', 'Cappuccino'],
  ['Bajaj', 'Angkot'],
  ['Ojek Online', 'Taksi'],
  ['Kapal Laut', 'Kapal Selam'],
  ['Truk', 'Pikap'],
  ['Skateboard', 'Sepatu Roda'],
  ['Laptop', 'Tablet'],
  ['Mouse', 'Touchpad'],
  ['Headset', 'Speaker'],
  ['Powerbank', 'Charger'],
  ['Flashdisk', 'Hardisk'],
  ['Printer', 'Scanner'],
  ['Wifi', 'Kuota'],
  ['WhatsApp', 'Telegram'],
  ['Shopee', 'Tokopedia'],
  ['Gojek', 'Grab'],
  ['Twitter', 'Facebook'],
  ['Spotify', 'SoundCloud'],
  ['Drakor', 'Anime'],
  ['Mobile Legends', 'Free Fire'],
  ['Roblox', 'Minecraft'],
  ['Kantin', 'Food Court'],
  ['Kos', 'Asrama'],
  ['Alfamart', 'Indomaret'],
  ['Apotek', 'Klinik'],
  ['Sekolah', 'Kampus'],
  ['Perpustakaan', 'Laboratorium'],
  ['Air Terjun', 'Danau'],
  ['Bandara', 'Stasiun'],
  ['Hotel', 'Vila'],
  ['Pasir', 'Batu'],
  ['Ombak', 'Arus'],
  ['Penyu', 'Lumba-lumba'],
  ['Gurita', 'Cumi'],
  ['Kepiting', 'Lobster'],
  ['Kupu-kupu', 'Capung'],
  ['Semut', 'Rayap'],
  ['Lebah', 'Tawon'],
  ['Hamster', 'Kelinci'],
  ['Elang', 'Gagak'],
  ['Cicak', 'Tokek'],
  ['Nyamuk', 'Lalat'],
  ['Ular', 'Biawak'],
  ['Katak', 'Kadal'],
  ['Petani', 'Nelayan'],
  ['Polisi', 'Tentara'],
  ['Pilot', 'Pramugari'],
  ['Barista', 'Kasir'],
  ['Programmer', 'Desainer'],
  ['Youtuber', 'Selebgram'],
  ['Kurir', 'Satpam'],
  ['Tukang Cukur', 'Penjahit'],
  ['Masinis', 'Sopir'],
  ['Atlet', 'Pelatih'],
  ['Penyanyi', 'Band'],
  ['Drum', 'Gitar'],
  ['Piano', 'Biola'],
  ['Angklung', 'Gamelan'],
  ['Wayang', 'Ketoprak'],
];

const bare = (j) => String(j || '').split('@')[0].split(':')[0];

function hashOpsi(teks) {
  return crypto.createHash('sha256').update(String(teks)).digest('hex');
}

/** "3. Budi" -> 3. Dipakai waktu membaca label opsi poll. */
function nomorDariLabel(label) {
  const m = String(label || '').match(/^\s*(\d{1,2})\s*[.)]/);
  return m ? Number(m[1]) : null;
}

function acak(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * Susunan peran untuk n pemain.
 *   4–5  : 1 undercover
 *   6–8  : 1 undercover + 1 Mr. White
 *   9–11 : 2 undercover + 1 Mr. White
 *   12+  : 3 undercover + 1 Mr. White
 * Mr. White hanya masuk kalau diaktifkan untuk grup itu.
 */
function bagiPeran(n, whiteAktif) {
  const uc = n <= 8 ? 1 : n <= 11 ? 2 : 3;
  const white = whiteAktif && n >= 6 ? 1 : 0;
  const sipil = Math.max(0, n - uc - white);
  const daftar = [];
  for (let i = 0; i < uc; i++) daftar.push('uc');
  for (let i = 0; i < white; i++) daftar.push('white');
  for (let i = 0; i < sipil; i++) daftar.push('sipil');
  return daftar;
}

/** Suara terbanyak; seri dikembalikan `seri: true`. */
function pilihTerbanyak(petaSuara) {
  let max = 0;
  let kandidat = [];
  for (const [target, jumlah] of petaSuara.entries()) {
    if (jumlah > max) { max = jumlah; kandidat = [target]; }
    else if (jumlah === max) kandidat.push(target);
  }
  if (!kandidat.length || max === 0) return { target: null, seri: false, kandidat: [] };
  if (kandidat.length > 1) return { target: null, seri: true, kandidat };
  return { target: kandidat[0], seri: false, kandidat };
}

const normalKata = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9]/g, '');

function jarakEdit(a, b) {
  const m = a.length;
  const n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[n];
}

/** Tebakan dianggap benar kalau sama (abaikan spasi/tanda baca) atau beda 1 huruf. */
function tebakanBenar(tebakan, kunci) {
  const a = normalKata(tebakan);
  const b = normalKata(kunci);
  if (!a || !b) return false;
  if (a === b) return true;
  if (b.length >= 4 && Math.abs(a.length - b.length) <= 1 && jarakEdit(a, b) <= 1) return true;
  return false;
}

class Undercover {
  constructor({ db, botId, log, client }) {
    this.db = db;
    this.botId = Number(botId);
    this.log = log || (() => {});
    this._klien = client || null;
    this.bahasa = bahasa; // instance baru mewarisi bahasa terakhir yang diset
  }

  /**
   * Setel bahasa semua pesan WhatsApp instance ini. Kode tak dikenal jatuh ke 'id'.
   * Plugin memanggilnya tepat setelah `mesin(botId)`; bahasa disimpan per
   * instance supaya dua pengguna berbeda bahasa tidak saling menimpa saat ada
   * `await` di tengah jalan.
   * @param {string} k 'id' | 'en'
   * @returns {string} kode bahasa yang akhirnya dipakai
   */
  setBahasa(k) {
    this.bahasa = normal(k);
    bahasa = this.bahasa; // instance berikutnya mewarisi setelan terakhir
    return this.bahasa;
  }

  /** Teks kamus untuk bahasa instance ini; placeholder {nama} diisi `vars`. */
  T(k, v) {
    return tr(this.bahasa)(k, v);
  }

  /**
   * Store dibaca ulang tiap akses (lihat catatan Werewolf: saat boot,
   * require bisa berada di tengah siklus sehingga db.undercover kosong sesaat).
   */
  get uc() {
    if (this.db && this.db.undercover) return this.db.undercover;
    if (!this._dbCache || !this._dbCache.undercover) {
      this._dbCache = require('./store').db;
    }
    return this._dbCache.undercover;
  }

  // ── util ───────────────────────────────────────────────────────────────────
  /** Klien dibaca ulang tiap kirim: setelah reconnect objeknya berganti. */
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

  async kirimDm(pemain, teks) {
    const kandidat = [];
    const tambah = (x) => {
      const s = x ? String(x) : '';
      if (s && !kandidat.includes(s)) kandidat.push(s);
    };
    tambah(pemain.pn);
    tambah(pemain.jid);

    // Sebagian akun menolak kiriman ke nomornya (nomor tidak dibagikan);
    // alamat sah untuk mereka adalah LID. Cari padanannya di buku kontak.
    try {
      const toko = this.klien()?.stores?.contacts;
      for (const nomor of [pemain.pn, pemain.jid]) {
        if (!nomor) continue;
        const rec = await toko?.getByPhoneNumber?.(String(nomor));
        tambah(rec?.jid || rec?.lid);
      }
    } catch { /* tanpa padanan -> tetap coba kandidat yang ada */ }

    for (const k of kandidat) {
      if (await this.kirim(k, teks)) return true;
    }
    this.log('dm semua alamat gagal', kandidat.join(', '));
    return false;
  }

  labelPemain(pemain) {
    return pemain.map((p) => `${p.nomor}. ${p.nama}`);
  }

  /** hash sha256(label) -> nomor. Label harus persis sama dengan opsi poll. */
  petaOpsi(pemain) {
    const peta = new Map();
    for (const label of this.labelPemain(pemain)) peta.set(hashOpsi(label), nomorDariLabel(label));
    return peta;
  }

  /** Opsi poll bisa datang sebagai Buffer/Uint8Array/objek; jadi hex dulu. */
  keHex(b) {
    if (!b) return null;
    if (typeof b === 'string') return /^[0-9a-f]{64}$/i.test(b) ? b.toLowerCase() : null;
    if (Buffer.isBuffer(b)) return b.toString('hex');
    if (b instanceof Uint8Array) return Buffer.from(b).toString('hex');
    if (typeof b === 'object') {
      const kunci = Object.keys(b).map(Number).filter((n) => !Number.isNaN(n)).sort((a, c) => a - c);
      if (!kunci.length) return null;
      return Buffer.from(kunci.map((k) => b[k])).toString('hex');
    }
    return null;
  }

  /** '@62812...' buat diketik di teks; `mentions` tetap dikirim terpisah. */
  tag(jid) {
    return '@' + bare(jid);
  }

  /** Daftar jid urutan giliran; rusak/tidak ada -> daftar kosong. */
  uraiAntrian(g) {
    try {
      const a = JSON.parse(g?.antrian || '[]');
      return Array.isArray(a) ? a.map(String) : [];
    } catch {
      return [];
    }
  }

  /** Rapikan teks petunjuk: buang tag, rapatkan spasi, potong panjangnya. */
  rapikanPetunjuk(teks) {
    const bersih = String(teks || '')
      .replace(/@\d+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return bersih ? bersih.slice(0, BATAS_PETUNJUK) : '';
  }

  /** Alasan penolakan kalau kata sama/terlalu mirip petunjuk yang sudah masuk. */
  petunjukBentrok(kata, lama) {
    const n = normalKata(kata);
    if (!n) return null;
    for (const t of lama) {
      const l = normalKata(t);
      if (!l) continue;
      if (l === n) return this.T('uc.alasan_sudah_dipakai');
      if (n.length >= 4 && Math.abs(l.length - n.length) <= 1 && jarakEdit(l, n) <= 1) {
        return this.T('uc.alasan_terlalu_mirip', { kata: t });
      }
    }
    return null;
  }

  /** Daftar petunjuk babak ini, urut sesuai giliran bicara. */
  async daftarPetunjuk(g) {
    const pemain = await this.pemain(g.id);
    const aksi = await this.uc.aksi.daftar(g.id, g.babak, 'bicara');
    return aksi
      .map((a, i) => {
        const p = pemain.find((x) => String(x.jid) === String(a.pelaku));
        return `${i + 1}. ${p ? p.nama : '?'} : ${a.target}`;
      })
      .join('\n');
  }

  pnDari(sender) {
    const s = String(sender || '');
    return s.endsWith('@s.whatsapp.net') ? s : null;
  }

  /**
   * Cari baris pemain dari jid apa pun. Suara poll datang sebagai `@lid`
   * walau pendaftarannya tersimpan sebagai nomor (atau sebaliknya), jadi
   * bentuk pasangannya dicari lewat peta LID<->nomor dan buku kontak.
   */
  async cariPemain(gameId, jidMentah) {
    const mentah = String(jidMentah || '');
    const nomor = bare(mentah);
    const kandidat = [mentah];
    const tambah = (j) => {
      const s = j ? String(j) : '';
      if (s && !kandidat.includes(s)) kandidat.push(s);
    };
    if (nomor) kandidat.push(nomor, `${nomor}@s.whatsapp.net`);

    try {
      const { lidToPn, pnToLid, lidToPnAsync, pnToLidAsync } = require('./jid');
      tambah(lidToPn(mentah));
      tambah(pnToLid(mentah));
      tambah(await lidToPnAsync(this.klien(), mentah));
      tambah(await pnToLidAsync(this.klien(), mentah));
    } catch { /* peta LID belum siap -> lanjut kandidat lain */ }

    try {
      const rec = await this.klien()?.stores?.contacts?.getByPhoneNumber?.(nomor);
      tambah(rec?.jid);
      tambah(rec?.lid);
    } catch { /* tanpa kontak -> pakai kandidat yang ada */ }

    return this.uc.pemain.cariDiGame(gameId, [...new Set(kandidat.filter(Boolean))]);
  }

  async game(groupJid) {
    return this.uc.game.aktif(this.botId, groupJid);
  }

  /** Nama game lain yang sedang memakai grup ini (null kalau bebas). */
  gameLain(groupJid) {
    const nama = kunci.activeGame(groupJid, this.botId);
    return nama && nama !== 'Undercover' ? nama : null;
  }

  async pemain(gameId) {
    return this.uc.pemain.daftar(gameId);
  }

  // ── info & daftar ──────────────────────────────────────────────────────────
  info() {
    return this.T('uc.info_kartu', {
      min: MIN_PEMAIN,
      max: MAX_PEMAIN,
      detik_giliran: MS_GILIRAN / 1000,
      detik_voting: MS_VOTING / 1000,
    });
  }

  daftarNama(pemain) {
    return pemain.map((p) => `${p.nomor}. ${p.nama}${p.hidup ? '' : ' ☠️'}`).join('\n');
  }

  async bukaLobi(groupJid, sender, nama) {
    const ada = await this.game(groupJid);
    if (ada) return { pesan: this.T('uc.game_berjalan') };

    const lain = this.gameLain(groupJid);
    if (lain) {
      return { pesan: this.T('uc.game_lain_aktif', { game: lain }) };
    }

    const whiteAktif = await this.uc.setting.white(this.botId, groupJid);
    const id = await this.uc.game.buat(this.botId, groupJid, sender, whiteAktif);
    await this.uc.pemain.tambah(id, sender, nama, this.pnDari(sender), 1);
    kunci.kunciDb(groupJid, 'Undercover', this.botId);   // 1 grup = 1 game
    await this.uc.game.ubah(id, { deadline: new Date(Date.now() + MS_LOBI) });

    return {
      pesan: this.T('uc.lobi_dibuka', {
        nama,
        min: MIN_PEMAIN,
        white: whiteAktif ? this.T('uc.white_status_aktif') : this.T('uc.white_status_nonaktif'),
      }),
    };
  }

  async gabung(groupJid, sender, nama) {
    const g = await this.game(groupJid);
    if (!g) return { pesan: this.T('uc.belum_ada_lobi') };
    if (g.status !== 'lobby') return { pesan: this.T('uc.sudah_jalan_tidak_bisa_join') };

    const ada = await this.uc.pemain.satu(g.id, sender);
    if (ada) return { pesan: this.T('uc.sudah_ikut', { nomor: ada.nomor, nama: ada.nama }) };

    const n = await this.uc.pemain.jumlah(g.id);
    if (n >= MAX_PEMAIN) return { pesan: this.T('uc.lobi_penuh', { maks: MAX_PEMAIN }) };

    await this.uc.pemain.tambah(g.id, sender, nama, this.pnDari(sender), n + 1);
    await this.uc.game.ubah(g.id, { deadline: new Date(Date.now() + MS_LOBI) });   // aktivitas → umur lobi diperpanjang
    const pemain = await this.pemain(g.id);
    return {
      pesan: this.T('uc.join_berhasil', {
        nama,
        jumlah: pemain.length,
        daftar: this.daftarNama(pemain),
      }),
    };
  }

  async keluar(groupJid, sender) {
    const g = await this.game(groupJid);
    if (!g || g.status !== 'lobby') return { pesan: this.T('uc.tidak_ada_lobi_ditinggal') };
    const p = await this.uc.pemain.satu(g.id, sender);
    if (!p) return { pesan: this.T('uc.tidak_ikut_lobi') };

    await this.uc.pemain.hapus(g.id, sender);
    if (String(p.jid) === String(g.host_jid)) {
      await this.uc.game.tutup(g.id, null);
      kunci.bukaDb(groupJid, 'Undercover', this.botId);
      return { pesan: this.T('uc.host_keluar') };
    }

    // Rapikan nomor urut supaya tidak bolong.
    const sisa = await this.pemain(g.id);
    for (let i = 0; i < sisa.length; i++) {
      if (Number(sisa[i].nomor) !== i + 1) await this.uc.pemain.ubah(g.id, sisa[i].jid, { nomor: i + 1 });
    }
    return { pesan: this.T('uc.keluar_lobi', { nama: p.nama, daftar: this.daftarNama(await this.pemain(g.id)) }) };
  }

  // ── mulai & pembagian peran ───────────────────────────────────────────────
  async mulai(groupJid, sender, isAdmin) {
    const g = await this.game(groupJid);
    if (!g) return { pesan: this.T('uc.belum_ada_lobi') };
    if (g.status !== 'lobby') return { pesan: this.T('uc.game_sudah_jalan') };
    if (String(g.host_jid) !== String(sender) && !isAdmin) {
      return { pesan: this.T('uc.hanya_host_mulai') };
    }

    const pemain = await this.pemain(g.id);
    if (pemain.length < MIN_PEMAIN) {
      return { pesan: this.T('uc.kurang_pemain', { jumlah: pemain.length, min: MIN_PEMAIN }) };
    }

    const whiteAktif = !!g.white_aktif;
    const peran = acak(bagiPeran(pemain.length, whiteAktif));

    const [kataA, kataB] = PASANGAN[Math.floor(Math.random() * PASANGAN.length)];
    const tukar = Math.random() < 0.5;
    const kataSipil = tukar ? kataB : kataA;
    const kataUc = tukar ? kataA : kataB;

    await this.uc.game.ubah(g.id, {
      babak: 1,
      kata_sipil: kataSipil,
      kata_uc: kataUc,
      poll_msg_id: null,
      tersangka_jid: null,
    });

    const gagalDm = [];
    for (let i = 0; i < pemain.length; i++) {
      const p = pemain[i];
      const r = peran[i];
      await this.uc.pemain.ubah(g.id, p.jid, { peran: r, hidup: 1, cara_mati: null });
      const kartu = this.kartuPeran(r, kataSipil, kataUc, 1);
      if (!(await this.kirimDm({ ...p, peran: r }, kartu))) gagalDm.push(p.nama);
    }

    await this.kirim(g.group_jid,
      this.T('uc.babak1_mulai', {
        jumlah: pemain.length,
        daftar: this.daftarNama(pemain),
        dm_gagal: gagalDm.length ? this.T('uc.dm_gagal_grup', { daftar: gagalDm.join(', ') }) : '',
      })
    );

    // Giliran bicara babak 1 dibuka di sini supaya urutannya sudah diacak.
    await this.mulaiBicara(g.id, 1);
    return { pesan: null };
  }

  kartuPeran(peran, kataSipil, kataUc, babak) {
    if (peran === 'white') {
      return this.T('uc.kartu_white', { babak });
    }
    if (peran === 'uc') {
      return this.T('uc.kartu_uc', { babak, kata: kataUc });
    }
    return this.T('uc.kartu_sipil', { babak, kata: kataSipil });
  }

  /** Kirim ulang kartu peran ke pemain yang minta (lewat DM). */
  async kartu(jid) {
    const g = await this.gameDariPemain(jid);
    if (!g) return { pesan: this.T('uc.tidak_ikut_game') };
    if (!g.kata_sipil) return { pesan: this.T('uc.game_belum_mulai') };

    const p = await this.cariPemain(g.id, jid);
    if (!p) return { pesan: this.T('uc.tidak_ikut_game') };
    return { pesan: this.kartuPeran(p.peran, g.kata_sipil, g.kata_uc, g.babak) };
  }

  async gameDariPemain(jid) {
    const daftar = await this.uc.game.semuaAktif();
    for (const g of daftar) {
      if (Number(g.bot_id) !== this.botId) continue;
      const p = await this.cariPemain(g.id, jid);
      if (p) return g;
    }
    return null;
  }

  // ── fase bicara → voting ────────────────────────────────────────────────
  /** Buka voting: poll di grup (cara werewolf), cadangan .uc vote <nomor>. */
  async mulaiVoting(gameId) {
    const g = await this.uc.game.satu(gameId);
    if (!g || g.status !== 'bicara') return;

    const hidup = (await this.pemain(gameId)).filter((p) => p.hidup);
    if (hidup.length < 2) return this.selesaikanDiam(g);

    const opsi = this.labelPemain(hidup);
    let hasil = false;
    try {
      hasil = await this.kirim(g.group_jid, {
        type: 'poll',
        name: this.T('uc.poll_nama', { babak: g.babak }),
        options: opsi,
        selectableCount: 1,
      });
    } catch (err) {
      this.log('poll gagal', err?.message || err);
    }
    const pollId = hasil && hasil !== true
      ? (hasil.key?.id || hasil.message?.key?.id || hasil.messageId || hasil.id || null)
      : null;
    if (!pollId) this.log('poll tanpa id, voting tetap jalan (poll_msg_id null)');

    await this.uc.game.ubah(gameId, {
      status: 'voting',
      poll_msg_id: pollId,
      deadline: new Date(Date.now() + MS_VOTING),
    });

    const petunjuk = await this.daftarPetunjuk(await this.uc.game.satu(gameId));
    await this.kirim(g.group_jid,
      this.T('uc.voting_dibuka', {
        babak: g.babak,
        petunjuk: petunjuk ? this.T('uc.petunjuk_blok', { daftar: petunjuk }) : '',
        daftar: this.daftarNama(hidup),
        detik: MS_VOTING / 1000,
      })
    );
  }

  /**
   * Satu suara dari grup. Begitu semua pemain hidup memilih, hasilnya langsung
   * dihitung — tidak perlu menunggu deadline.
   */
  async vote(groupJid, jid, nomor) {
    const g = await this.game(groupJid);
    if (!g || g.status !== 'voting') return { pesan: this.T('uc.bukan_fase_voting') };
    const p = await this.cariPemain(g.id, jid);
    if (!p || !p.hidup) return { pesan: this.T('uc.hanya_hidup_vote') };

    const target = Number(nomor);
    const hidup = (await this.pemain(g.id)).filter((x) => x.hidup);
    const korban = hidup.find((x) => Number(x.nomor) === target);
    if (!korban) return { pesan: this.T('uc.nomor_tidak_valid') };
    if (String(korban.jid) === String(p.jid)) return { pesan: this.T('uc.tidak_vote_diri') };

    await this.uc.aksi.simpan(g.id, g.babak, 'voting', p.jid, String(target));

    if (await this.selesaiBilaLengkap(await this.uc.game.satu(g.id))) {
      return { pesan: this.T('uc.vote_terakhir', { pemilih: p.nama, target: korban.nama }) };
    }

    const aksi = await this.uc.aksi.daftar(g.id, g.babak, 'voting');
    const sudah = new Set(aksi.map((a) => String(a.pelaku)));
    const belum = hidup.filter((x) => !sudah.has(String(x.jid)));
    return {
      pesan: this.T('uc.vote_masuk', {
        pemilih: p.nama,
        target: korban.nama,
        sudah: sudah.size,
        total: hidup.length,
        belum: belum.map((x) => x.nama).join(', '),
      }),
    };
  }

  /**
   * Suara dari poll grup. Balikan true kalau suara itu memang untuk game kita
   * (event-nya dipakai bareng plugin lain, jadi jangan asal klaim).
   */
  async suaraPoll(ev) {
    if (ev?.kind !== 'poll_vote') return false;
    const targetId = ev?.targetMessageId || null;
    const grupJid = ev?.key?.remoteJid || null;
    const mentah = ev?.decrypted?.pollVote?.selectedOptions || [];
    const namaOpsi = ev?.decrypted?.selectedOptionNames || [];

    const daftar = await this.uc.game.semuaAktif();
    let g = targetId
      ? daftar.find((x) => Number(x.bot_id) === this.botId && String(x.poll_msg_id) === String(targetId))
      : null;
    // Cadangan: id pesan poll bisa beda bentuk/hilang. Satu game per grup,
    // jadi grup + fase voting sudah cukup memastikan game-nya yang mana.
    if (!g && grupJid) {
      g = daftar.find((x) =>
        Number(x.bot_id) === this.botId &&
        x.status === 'voting' &&
        String(x.group_jid) === String(grupJid)
      );
    }
    if (!g || g.status !== 'voting') return false;

    const hidup = (await this.pemain(g.id)).filter((p) => p.hidup);
    const peta = this.petaOpsi(hidup);

    const nomorList = [];
    for (const b of mentah) {
      const hex = this.keHex(b);
      if (!hex) continue;
      const nomor = peta.get(hex);
      if (nomor) nomorList.push(nomor);
    }
    if (!nomorList.length) {
      for (const label of namaOpsi) {
        const nomor = nomorDariLabel(label);
        if (nomor) nomorList.push(nomor);
      }
    }
    if (!nomorList.length) {
      this.log('poll_vote: opsi tidak terpetakan', mentah.map((b) => this.keHex(b)).join(','));
      return true;
    }

    const korban = hidup.find((p) => Number(p.nomor) === Number(nomorList[0]));
    if (!korban) return true;

    const pemilihJid = ev?.key?.participant || ev?.key?.remoteJid || null;
    if (!pemilihJid) return true;

    const pemilih = await this.cariPemain(g.id, pemilihJid);
    if (!pemilih || !pemilih.hidup) {
      this.log('poll_vote: pemilih tidak dikenal', pemilihJid);
      return true;
    }
    if (String(pemilih.jid) === String(korban.jid)) return true;  // vote diri sendiri

    await this.uc.aksi.simpan(g.id, g.babak, 'voting', pemilih.jid, String(korban.nomor));
    await this.selesaiBilaLengkap(await this.uc.game.satu(g.id));
    return true;
  }

  /** Hitung hasil begitu semua pemain hidup sudah memilih (poll & manual). */
  async selesaiBilaLengkap(g) {
    if (!g || g.status !== 'voting') return false;

    this._hitung = this._hitung || new Set();
    if (this._hitung.has(g.id)) return false;      // suara terakhir bisa datang hampir bersamaan
    this._hitung.add(g.id);
    try {
      const hidup = (await this.pemain(g.id)).filter((p) => p.hidup);
      const aksi = await this.uc.aksi.daftar(g.id, g.babak, 'voting');
      const sudah = new Set(aksi.map((a) => String(a.pelaku)));
      if (hidup.some((x) => !sudah.has(String(x.jid)))) return false;
      await this.selesaikanVoting(await this.uc.game.satu(g.id));
      return true;
    } finally {
      this._hitung.delete(g.id);
    }
  }

  // ── hasil voting ──────────────────────────────────────────────────────────
  async selesaikanVoting(g) {
    const pemain = await this.pemain(g.id);
    const hidup = pemain.filter((p) => p.hidup);
    const aksi = await this.uc.aksi.daftar(g.id, g.babak, 'voting');

    const suara = new Map();
    for (const a of aksi) {
      const pelaku = pemain.find((p) => String(p.jid) === String(a.pelaku));
      if (!pelaku || !pelaku.hidup) continue;
      suara.set(String(a.target), (suara.get(String(a.target)) || 0) + 1);
    }

    const hasil = pilihTerbanyak(suara);
    const keluar = hasil.target !== null
      ? hidup.find((p) => Number(p.nomor) === Number(hasil.target))
      : null;

    const catatan = hidup
      .filter((p) => suara.get(String(p.nomor)))
      .map((p) => `${p.nama}: ${suara.get(String(p.nomor))}`)
      .join('\n');

    if (!keluar) {
      await this.kirim(g.group_jid,
        this.T(hasil.seri ? 'uc.hasil_seri' : 'uc.hasil_kosong', {
          babak: g.babak,
          catatan: catatan ? catatan + '\n\n' : '',
        })
      );
      return this.mulaiBicara(g.id, g.babak + 1);
    }

    await this.uc.pemain.ubah(g.id, keluar.jid, { hidup: 0, cara_mati: 'divote' });
    const info = PERAN[keluar.peran] || { emoji: '', nama: '?' };

    await this.kirim(g.group_jid,
      this.T('uc.hasil_keluar', {
        babak: g.babak,
        catatan: catatan ? catatan + '\n\n' : '',
        nama: keluar.nama,
        peran: namaPeran(keluar.peran, this.bahasa),
        emoji: info.emoji,
      })
    );

    if (keluar.peran === 'white') {
      return this.mulaiTebakan(g.id, keluar);
    }

    const sisa = (await this.pemain(g.id)).filter((p) => p.hidup);
    const menang = this.cekMenang(sisa);
    if (menang) return this.selesai(g.id, menang);
    return this.mulaiBicara(g.id, g.babak + 1);
  }

  // ── Mr. White menebak ─────────────────────────────────────────────────────
  async mulaiTebakan(gameId, white) {
    const g = await this.uc.game.satu(gameId);
    if (!g) return;

    await this.uc.game.ubah(gameId, {
      status: 'tebakan',
      tersangka_jid: white.jid,
      deadline: new Date(Date.now() + MS_TEBAK),
    });

    const terkirim = await this.kirimDm(white,
      this.T('uc.white_dm_tebak', { detik: MS_TEBAK / 1000 })
    );

    await this.kirim(g.group_jid,
      this.T('uc.white_eliminasi_grup', {
        nama: white.nama,
        detik: MS_TEBAK / 1000,
        dm_gagal: terkirim ? '' : this.T('uc.white_dm_gagal', { nama: white.nama }),
      })
    );
  }

  /** Tebakan Mr. White (lewat DM). */
  async tebak(jid, teks) {
    const g = await this.gameDariPemain(jid);
    if (!g || g.status !== 'tebakan') return { pesan: this.T('uc.bukan_waktu_tebak') };

    const p = await this.cariPemain(g.id, jid);
    if (!p || String(p.jid) !== String(g.tersangka_jid)) {
      return { pesan: this.T('uc.hanya_white_tebak') };
    }
    const kata = String(teks || '').trim();
    if (!kata) return { pesan: this.T('uc.format_tebak') };

    await this.uc.aksi.simpan(g.id, g.babak, 'tebak', p.jid, kata);
    return this.selesaikanTebakan(await this.uc.game.satu(g.id));
  }

  async selesaikanTebakan(g) {
    if (!g || g.status !== 'tebakan') return { pesan: '' };
    const pemain = await this.pemain(g.id);
    const white = pemain.find((p) => String(p.jid) === String(g.tersangka_jid));
    if (!white) return this.selesai(g.id, 'sipil');

    const aksi = await this.uc.aksi.daftar(g.id, g.babak, 'tebak');
    const tebakan = aksi.find((a) => String(a.pelaku) === String(white.jid));
    const benar = tebakan && tebakanBenar(tebakan.target, g.kata_sipil);

    if (benar) {
      await this.kirim(g.group_jid,
        this.T('uc.tebak_benar', {
          nama: white.nama,
          tebakan: tebakan.target,
          kata: g.kata_sipil,
        })
      );
      await this.selesai(g.id, 'penyusup');
      return { pesan: '' };
    }

    await this.kirim(g.group_jid,
      tebakan
        ? this.T('uc.tebak_salah', { nama: white.nama, tebakan: tebakan.target })
        : this.T('uc.tidak_menebak', { nama: white.nama })
    );

    const sisa = (await this.pemain(g.id)).filter((p) => p.hidup);
    const menang = this.cekMenang(sisa);
    if (menang) return this.selesai(g.id, menang);
    return this.mulaiBicara(g.id, g.babak + 1);
  }

  // ── fase bicara (giliran satu per satu) ────────────────────────────────
  /**
   * Babak bicara: urutan pemain hidup diacak, bot memanggil satu per satu.
   * Teks apa pun dari pemain yang sedang dipanggil masuk daftar petunjuk
   * (lihat `petunjuk`), lalu giliran pindah ke pemain berikutnya.
   */
  async mulaiBicara(gameId, babak) {
    const g = await this.uc.game.satu(gameId);
    if (!g) return;

    const hidup = (await this.pemain(gameId)).filter((p) => p.hidup);
    if (hidup.length < 2) return this.selesaikanDiam(g);

    const antrian = acak(hidup.map((p) => String(p.jid)));
    await this.uc.game.ubah(gameId, {
      status: 'bicara',
      babak,
      antrian: JSON.stringify(antrian),
      giliran: 0,
      deadline: new Date(Date.now() + MS_GILIRAN),
      poll_msg_id: null,
    });

    await this.kirim(g.group_jid,
      this.T('uc.babak_giliran', {
        babak,
        jumlah: hidup.length,
        daftar: hidup.map((p) => p.nama).join(', '),
        detik: MS_GILIRAN / 1000,
      })
    );
    return this.tagGiliran(gameId);
  }

  /** Tag pemain yang sedang dapat giliran. Habis semua -> mulai voting. */
  async tagGiliran(gameId) {
    const g = await this.uc.game.satu(gameId);
    if (!g || g.status !== 'bicara') return;

    const antrian = this.uraiAntrian(g);
    const giliran = Number(g.giliran) || 0;
    if (giliran >= antrian.length) return this.mulaiVoting(gameId);

    const pemain = await this.pemain(gameId);
    const p = pemain.find((x) => String(x.jid) === String(antrian[giliran]));
    if (!p || !p.hidup) {
      await this.uc.game.ubah(gameId, { giliran: giliran + 1 });
      return this.tagGiliran(gameId);
    }

    return this.kirim(g.group_jid,
      this.T('uc.giliran_tag', {
        nomor: giliran + 1,
        total: antrian.length,
        tag: this.tag(p.jid),
        nama: p.nama,
      }),
      { mentions: [p.jid] }
    );
  }

  /**
   * Teks bebas dari grup. Balikan null kalau bukan urusan fase bicara; kalau
   * pengirimnya pemain yang sedang dipanggil, teksnya dicatat jadi petunjuknya.
   */
  async petunjuk(groupJid, sender, teksMentah) {
    const g = await this.game(groupJid);
    if (!g || g.status !== 'bicara') return null;

    const p = await this.cariPemain(g.id, sender);
    if (!p || !p.hidup) return null;

    const antrian = this.uraiAntrian(g);
    const giliran = Number(g.giliran) || 0;
    if (!antrian[giliran] || String(antrian[giliran]) !== String(p.jid)) return null;

    const kata = this.rapikanPetunjuk(teksMentah);
    if (!kata) {
      return {
        pesan: this.T('uc.petunjuk_kosong', { nama: p.nama, maks: BATAS_PETUNJUK }),
      };
    }

    const lama = await this.uc.aksi.daftar(g.id, g.babak, 'bicara');
    const bentrok = this.petunjukBentrok(kata, lama.map((a) => a.target));
    if (bentrok) return { pesan: this.T('uc.petunjuk_bentrok', { kata, alasan: bentrok, nama: p.nama }) };

    await this.uc.aksi.simpan(g.id, g.babak, 'bicara', p.jid, kata);
    await this.uc.game.ubah(g.id, {
      giliran: giliran + 1,
      deadline: new Date(Date.now() + MS_GILIRAN),
    });

    const daftar = await this.daftarPetunjuk(g);
    if (giliran + 1 >= antrian.length) {
      await this.kirim(g.group_jid, this.T('uc.semua_bicara', { babak: g.babak, daftar }));
      await this.mulaiVoting(g.id);
      return {};
    }

    await this.kirim(g.group_jid, this.T('uc.petunjuk_masuk', { nama: p.nama, kata, babak: g.babak, daftar }));
    await this.tagGiliran(g.id);
    return {};
  }

  /** Deadline satu giliran lewat: pemain itu dilewati, lanjut ke berikutnya. */
  async lewatiGiliran(gameId) {
    const g = await this.uc.game.satu(gameId);
    if (!g || g.status !== 'bicara') return;

    const antrian = this.uraiAntrian(g);
    const giliran = Number(g.giliran) || 0;
    if (giliran >= antrian.length) return this.mulaiVoting(gameId);

    const pemain = await this.pemain(gameId);
    const p = pemain.find((x) => String(x.jid) === String(antrian[giliran]));
    await this.uc.game.ubah(gameId, {
      giliran: giliran + 1,
      deadline: new Date(Date.now() + MS_GILIRAN),
    });
    await this.kirim(g.group_jid, this.T('uc.giliran_dilewati', { nama: p ? p.nama : this.T('uc.pemain_default') }));
    return this.tagGiliran(gameId);
  }

  /** Nama pemain yang sedang dapat giliran (dipakai .uc status). */
  async namaGiliran(g) {
    const jid = this.uraiAntrian(g)[Number(g.giliran) || 0];
    if (!jid) return null;
    const p = (await this.pemain(g.id)).find((x) => String(x.jid) === String(jid));
    return p ? p.nama : null;
  }

  // ── menang / selesai / batal ──────────────────────────────────────────────
  /** 'sipil' | 'penyusup' | null */
  cekMenang(hidup) {
    const penyusup = hidup.filter((p) => p.peran === 'uc' || p.peran === 'white').length;
    const sipil = hidup.filter((p) => p.peran === 'sipil').length;
    if (penyusup === 0) return 'sipil';
    if (penyusup >= sipil) return 'penyusup';
    return null;
  }

  async selesai(gameId, pemenang) {
    const g = await this.uc.game.satu(gameId);
    if (!g || g.status === 'selesai') return;

    const pemain = await this.pemain(gameId);
    const baris = pemain
      .map((p) => `${p.nomor}. ${p.nama} — ${namaPeran(p.peran, this.bahasa)} ${PERAN[p.peran]?.emoji || ''}${p.hidup ? '' : ' ☠️'}`)
      .join('\n');

    await this.uc.game.tutup(gameId, pemenang);
    await this.uc.aksi.hapusGame(gameId);
    kunci.bukaDb(g.group_jid, 'Undercover', this.botId);

    // Hadiah kemenangan: penyusup termasuk Mr. White (dia menang bareng UC).
    const sisiMenang = pemenang === 'sipil' ? ['sipil'] : ['uc', 'white'];
    const pemenangPemain = pemain.filter((p) => sisiMenang.includes(String(p.peran)));
    const hadiah = await bagiHadiah(this.db, this.botId, pemenangPemain.map((p) => p.jid));
    const petaNama = Object.fromEntries(pemain.map((p) => [String(p.jid), p.nama]));
    const barisHadiah = teksHadiah(hadiah, petaNama);

    const judul = pemenang === 'sipil'
      ? this.T('uc.judul_sipil_menang')
      : pemenang === 'penyusup'
        ? this.T('uc.judul_penyusup_menang')
        : this.T('uc.judul_dibatalkan');

    await this.kirim(g.group_jid,
      this.T('uc.selesai_body', {
        judul,
        kata_sipil: g.kata_sipil || '?',
        kata_uc: g.kata_uc || '?',
        baris,
        hadiah: barisHadiah ? `${barisHadiah}\n\n` : '',
      }),
      barisHadiah ? { mentions: hadiah.map((h) => h.jid) } : undefined
    );
  }

  async selesaikanDiam(g) {
    const pemain = await this.pemain(g.id);
    const menang = this.cekMenang(pemain.filter((p) => p.hidup));
    return this.selesai(g.id, menang || 'penyusup');
  }

  /**
   * Hentikan game. `paksa` = lewati syarat host/admin (dipakai `.uc stop`,
   * yang di plugin hanya dibuka untuk owner bot atau admin grup).
   */
  async batal(groupJid, sender, isAdmin, alasan, paksa) {
    const g = await this.game(groupJid);
    if (!g) return { pesan: this.T('uc.tidak_ada_game') };
    if (!paksa && String(g.host_jid) !== String(sender) && !isAdmin) {
      return { pesan: this.T('uc.hanya_host_batal') };
    }
    await this.uc.game.tutup(g.id, null);
    await this.uc.aksi.hapusGame(g.id);
    kunci.bukaDb(groupJid, 'Undercover', this.botId);
    return {
      pesan: this.T('uc.game_dihentikan', { sufiks: alasan ? ` (${alasan})` : '' }),
    };
  }

  async status(groupJid) {
    const g = await this.game(groupJid);
    if (!g) return { pesan: this.T('uc.status_tidak_ada') };

    const pemain = await this.pemain(g.id);
    const fase = {
      lobby: this.T('uc.fase_lobby'),
      bicara: this.T('uc.fase_bicara', { babak: g.babak }),
      voting: this.T('uc.fase_voting', { babak: g.babak }),
      tebakan: this.T('uc.fase_tebakan', { babak: g.babak }),
    }[g.status] || g.status;

    const giliranNama = g.status === 'bicara' ? await this.namaGiliran(g) : null;

    const sisaDetik = g.deadline
      ? Math.max(0, Math.round((new Date(g.deadline).getTime() - Date.now()) / 1000))
      : null;

    return {
      pesan: this.T('uc.status_body', {
        fase,
        jumlah: pemain.length,
        daftar: this.daftarNama(pemain),
        hidup: g.status === 'lobby' ? '' : this.T('uc.status_hidup', { jumlah: pemain.filter((p) => p.hidup).length }),
        giliran: giliranNama ? this.T('uc.status_giliran', { nama: giliranNama }) : '',
        waktu: sisaDetik !== null ? this.T('uc.status_waktu', { detik: sisaDetik }) : '',
        host: g.status === 'lobby' ? this.T('uc.status_host') : '',
      }),
    };
  }

  // ── pengawas waktu ───────────────────────────────────────────────────────
  /**
   * Samakan kunci grup dengan isi DB. Dipanggil pengawas tiap 10 detik:
   * sesudah restart, kunci game yang masih jalan dipasang lagi di sini, dan
   * kunci yang game-nya sudah tamat dilepas.
   */
  async sinkronKunci() {
    const aktif = (await this.uc.game.semuaAktif()).filter((g) => Number(g.bot_id) === this.botId);
    const punya = new Set(aktif.map((g) => String(g.group_jid)));
    for (const jid of punya) kunci.kunciDb(jid, 'Undercover', this.botId);
    for (const [jid, isi] of kunci.daftarKunciDb()) {
      if (isi.game === 'Undercover' && isi.botId === this.botId && !punya.has(jid)) {
        kunci.bukaDb(jid, 'Undercover', this.botId);
      }
    }
  }

  /** Lobi yang tidak ada aktivitas sampai deadline ditutup otomatis. */
  async tutupLobiBasi(g) {
    await this.uc.game.tutup(g.id, null);
    await this.uc.aksi.hapusGame(g.id);
    kunci.bukaDb(g.group_jid, 'Undercover', this.botId);
    await this.kirim(g.group_jid, this.T('uc.lobi_kedaluwarsa'));
  }

  async prosesTempo() {
    const tempo = await this.uc.game.tempo(this.botId, new Date());
    for (const g of tempo) {
      try {
        if (g.status === 'lobby') await this.tutupLobiBasi(g);
        else if (g.status === 'bicara') await this.lewatiGiliran(g.id);
        else if (g.status === 'voting') await this.selesaikanVoting(g);
        else if (g.status === 'tebakan') await this.selesaikanTebakan(await this.uc.game.satu(g.id));
      } catch (e) {
        this.log('tempo gagal', `game ${g.id}`, e?.message || e);
      }
    }
  }
}

module.exports = {
  Undercover,
  // dipakai tes offline
  _internal: {
    bagiPeran, pilihTerbanyak, hashOpsi, nomorDariLabel, acak,
    normalKata, jarakEdit, tebakanBenar, PERAN, PASANGAN,
    MIN_PEMAIN, MAX_PEMAIN, MS_GILIRAN, MS_VOTING, MS_TEBAK, BATAS_PETUNJUK,
  },
};
