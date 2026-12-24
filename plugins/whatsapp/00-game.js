'use strict';

/**
 * plugins/00-game.js
 * Semua mini game dalam satu file.
 *
 * Commands:
 *  .asahotak    → tebak jawaban (exact + fuzzy similarity)
 *  .clue       → hint konsonan disembunyikan
 *  .caklontong  → tebak absurd ala Cak Lontong, semua teks react 🤔
 *  .family100   → tebak banyak jawaban bersama-sama
 *  .fisika      → pilgan fisika A/B/C/D, skor per level
 *  .kuisislami  → pilgan islami A/B/C/D
 *  .nyerah      → reveal + reward (berlaku untuk game apapun yang aktif)
 *  .tebak-*     → tebakbendera, tebakanime, tebakchara, tebakgambar (gambar dari API)
 *
 * Rule: 1 grup = 1 game aktif (via sharedStore)
 */

const { rapikanError } = require('../../engine/pesanError');
const { db }      = require('../../engine/store');
const sharedStore = require('../../engine/gameStore');
const { bagiHadiah } = require('../../engine/hadiah');

// API YaPari v2 membungkus payload di `.data` (versi lama: `.results`). Terima keduanya.
const hasilApi = (r) => (r && (r.result || r.data || r.results)) || {};

const TIMEOUT_MS      = 60000;  // 60 detik (asahotak, caklontong)
const TIMEOUT_F100_MS = 120000; // 120 detik (family100)
const TIMEOUT_FISIKA  = 30000;  // 30 detik (fisika, kuisislami)
const TIMEOUT_MORSE_MS = 90000; // 90 detik (morse)

// Skor fisika per level
const FISIKA_SCORE = { easy: 150, medium: 300, hard: 500 };

// ─── Game tebakan berbasis API ───────────────────────────────────────────────
// GET {BASE_API}api/game/<slug> (header X-API-Key)
// Balasan: { success, result: { total, soal, jawaban } }
// Satu entri = satu perintah (.tebak-tebakan, .tebakan-receh, ...).
const GAME_API = {
  'tebak-tebakan':       { slug: 'tebak-tebakan',       emoji: '🤣', judul: 'TEBAK-TEBAKAN' },
  'tebak-abc5dasar':     { slug: 'tebak-abc5dasar',     emoji: '🔤', judul: 'TEBAK ABC 5 DASAR' },
  'tebak-nama-hewan':    { slug: 'tebak-nama-hewan',    emoji: '🐾', judul: 'TEBAK NAMA HEWAN' },
  'tebak-nama-buah':     { slug: 'tebak-nama-buah',     emoji: '🍎', judul: 'TEBAK NAMA BUAH' },
  'tebak-profesi':       { slug: 'tebak-profesi',       emoji: '👷', judul: 'TEBAK PROFESI' },
  'susun-kata-profesi':  { slug: 'susun-kata-profesi',  emoji: '🧩', judul: 'SUSUN KATA PROFESI' },
  'tebak-lirik-lagu':    { slug: 'tebak-lirik-lagu',    emoji: '🎵', judul: 'TEBAK LIRIK LAGU' },
  'tebakan-receh':       { slug: 'tebakan-receh',       emoji: '😆', judul: 'TEBAKAN RECEH' },
};

// Alias pendek → nama perintah utama (supaya `.tebakhewan` ikut jalan).
const ALIAS_GAME_API = {
  tebaktebakan:     'tebak-tebakan',
  tebakabc5dasar:   'tebak-abc5dasar',
  abc5dasar:        'tebak-abc5dasar',
  tebakhewan:       'tebak-nama-hewan',
  tebaknamahewan:   'tebak-nama-hewan',
  tebakbuah:        'tebak-nama-buah',
  tebaknamabuah:    'tebak-nama-buah',
  tebakprofesi:     'tebak-profesi',
  susunkataprofesi: 'susun-kata-profesi',
  tebaklirik:       'tebak-lirik-lagu',
  tebakliriklagu:   'tebak-lirik-lagu',
  tebakreceh:       'tebakan-receh',
};

/** Nama perintah utama kalau `cmd` adalah game berbasis API; null kalau bukan. */
function gameApiDari(cmd) {
  const k = String(cmd || '').toLowerCase();
  if (GAME_API[k]) return k;
  return ALIAS_GAME_API[k] || null;
}
// ─── Bank lokal tebak artis (dipakai kalau API /api/game/tebakartis gagal) ───
// Isi: nama artis/band, genre, asal, tahun debut/terbentuk, lagu populer.
const BANK_ARTIS = [
  { nama: 'Sheila on 7', genre: 'Pop rock', asal: 'Yogyakarta, Indonesia', tahun: 1996, lagu: ['Dan', 'Kukatakan Dengan Indah', 'Melompat Lebih Tinggi'] },
  { nama: 'Dewa 19', genre: 'Rock', asal: 'Surabaya, Indonesia', tahun: 1986, lagu: ['Kangen', 'Roman Picisan', 'Pupus'] },
  { nama: 'Padi', genre: 'Pop rock', asal: 'Surabaya, Indonesia', tahun: 1997, lagu: ['Semua Tak Sama', 'Begitu Indah', 'Kasih Tak Sampai'] },
  { nama: 'Noah', genre: 'Pop rock', asal: 'Bandung, Indonesia', tahun: 2000, lagu: ['Separuh Aku', 'Bintang di Surga', 'Andai Ku Bisa'] },
  { nama: 'Iwan Fals', genre: 'Folk rock', asal: 'Jakarta, Indonesia', tahun: 1979, lagu: ['Bento', 'Bongkar', 'Ibu'] },
  { nama: 'Slank', genre: 'Rock', asal: 'Jakarta, Indonesia', tahun: 1983, lagu: ['Terlalu Manis', 'Virus', 'Ku Tak Bisa'] },
  { nama: 'God Bless', genre: 'Hard rock', asal: 'Surabaya, Indonesia', tahun: 1973, lagu: ['Rumah Kita', 'Semut Hitam', 'Panggung Sandiwara'] },
  { nama: 'Koes Plus', genre: 'Pop lawas', asal: 'Surabaya, Indonesia', tahun: 1969, lagu: ['Kolam Susu', 'Bujangan', 'Tul Jaenak'] },
  { nama: 'Gigi', genre: 'Pop rock', asal: 'Jakarta, Indonesia', tahun: 1994, lagu: ['Janji', 'Nakal', '11 Januari'] },
  { nama: 'Ungu', genre: 'Pop rock', asal: 'Jakarta, Indonesia', tahun: 1996, lagu: ['Demi Waktu', 'Cinta Dalam Hati', 'Bayang Semu'] },
  { nama: "D'Masiv", genre: 'Pop rock', asal: 'Jakarta, Indonesia', tahun: 2003, lagu: ['Cinta Ini Membunuhku', 'Jangan Menyerah', 'Rindu Setengah Mati'] },
  { nama: 'Armada', genre: 'Pop', asal: 'Jakarta, Indonesia', tahun: 2007, lagu: ['Pergi Pagi Pulang Pagi', 'Asal Kau Bahagia', 'Mau Dibawa Kemana'] },
  { nama: 'ST12', genre: 'Pop melayu', asal: 'Bandung, Indonesia', tahun: 2004, lagu: ['Cinta Tak Harus Memiliki', 'Jangan Pernah Berubah', 'Puspa'] },
  { nama: 'Wali', genre: 'Pop melayu', asal: 'Cirebon, Indonesia', tahun: 1999, lagu: ['Cari Jodoh', 'Si Udin Bertanya', 'Dik'] },
  { nama: 'Kangen Band', genre: 'Pop melayu', asal: 'Lampung, Indonesia', tahun: 2005, lagu: ['Tentang Aku Kau dan Dia', 'Cinta Terlarang', 'Yolanda'] },
  { nama: 'Raisa', genre: 'Pop soul', asal: 'Jakarta, Indonesia', tahun: 2011, lagu: ['Could It Be', 'Serba Salah', 'Kali Kedua'] },
  { nama: 'Tulus', genre: 'Pop jazz', asal: 'Bukittinggi, Indonesia', tahun: 2011, lagu: ['Hati-Hati di Jalan', 'Monokrom', 'Pamit'] },
  { nama: 'Judika', genre: 'Pop rock', asal: 'Dairi, Sumatera Utara', tahun: 2007, lagu: ['Bukan Rayuan Gombal', 'Jadi Aku Sebentar Saja', 'Putus Atau Terus'] },
  { nama: 'Rossa', genre: 'Pop', asal: 'Sumedang, Indonesia', tahun: 1996, lagu: ['Tegar', 'Hati Yang Kau Sakiti', 'Jangan Tutup Dirimu'] },
  { nama: 'Andmesh', genre: 'Pop balada', asal: 'Kupang, NTT', tahun: 2019, lagu: ['Cinta Luar Biasa', 'Hanya Rindu', 'Kumau Dia'] },
  { nama: 'Mahalini', genre: 'Pop', asal: 'Denpasar, Bali', tahun: 2020, lagu: ['Sial', 'Melawan Restu', 'Bawa Dia Kembali'] },
  { nama: 'Tiara Andini', genre: 'Pop', asal: 'Jember, Indonesia', tahun: 2020, lagu: ['Pesan Terakhir', 'Maafkan Aku', 'Gemintang Hatiku'] },
  { nama: 'Nadin Amizah', genre: 'Folk pop', asal: 'Bandung, Indonesia', tahun: 2019, lagu: ['Bertaut', 'Sorai', 'Rayuan Perempuan Gila'] },
  { nama: 'Pamungkas', genre: 'Pop soul', asal: 'Jakarta, Indonesia', tahun: 2018, lagu: ['To the Bone', 'One Only', 'I Gotta Get Drunk'] },
  { nama: 'Hindia', genre: 'Indie pop', asal: 'Jakarta, Indonesia', tahun: 2019, lagu: ['Evaluasi', 'Secukupnya', 'Rumah ke Rumah'] },
  { nama: 'Fiersa Besari', genre: 'Folk', asal: 'Bandung, Indonesia', tahun: 2016, lagu: ['Waktu Yang Salah', 'Runtuh', 'April'] },
  { nama: 'Payung Teduh', genre: 'Folk jazz', asal: 'Jakarta, Indonesia', tahun: 2010, lagu: ['Akad', 'Untuk Perempuan Yang Sedang Dalam Pelukan', 'Berdua Saja'] },
  { nama: 'Efek Rumah Kaca', genre: 'Indie rock', asal: 'Jakarta, Indonesia', tahun: 2001, lagu: ['Melankolia', 'Cinta Melulu', 'Balerina'] },
  { nama: 'Fourtwnty', genre: 'Folk pop', asal: 'Jakarta, Indonesia', tahun: 2010, lagu: ['Zona Nyaman', 'Fana', 'Kusut'] },
  { nama: 'Radja', genre: 'Pop rock', asal: 'Jakarta, Indonesia', tahun: 1999, lagu: ['Yakin Aku Cinta Kamu', 'Jujur', 'Tulus'] },
  { nama: 'Coldplay', genre: 'Alternative rock', asal: 'London, Inggris', tahun: 1996, lagu: ['Yellow', 'Fix You', 'Viva La Vida'] },
  { nama: 'Ed Sheeran', genre: 'Pop akustik', asal: 'Halifax, Inggris', tahun: 2005, lagu: ['Shape of You', 'Perfect', 'Photograph'] },
  { nama: 'Taylor Swift', genre: 'Pop country', asal: 'Nashville, Amerika Serikat', tahun: 2006, lagu: ['Love Story', 'Blank Space', 'Anti-Hero'] },
  { nama: 'Bruno Mars', genre: 'Pop funk', asal: 'Honolulu, Amerika Serikat', tahun: 2004, lagu: ['Just the Way You Are', 'Grenade', 'Locked Out of Heaven'] },
  { nama: 'Billie Eilish', genre: 'Pop alternatif', asal: 'Los Angeles, Amerika Serikat', tahun: 2015, lagu: ['bad guy', 'lovely', 'Happier Than Ever'] },
  { nama: 'Queen', genre: 'Rock klasik', asal: 'London, Inggris', tahun: 1970, lagu: ['Bohemian Rhapsody', 'We Will Rock You', 'Don\u2019t Stop Me Now'] },
  { nama: 'The Beatles', genre: 'Rock klasik', asal: 'Liverpool, Inggris', tahun: 1960, lagu: ['Hey Jude', 'Let It Be', 'Come Together'] },
  { nama: 'Maroon 5', genre: 'Pop rock', asal: 'Los Angeles, Amerika Serikat', tahun: 1994, lagu: ['Sugar', 'Payphone', 'Memories'] },
  { nama: 'Linkin Park', genre: 'Nu metal', asal: 'California, Amerika Serikat', tahun: 1996, lagu: ['In the End', 'Numb', 'Faint'] },
  { nama: 'Nirvana', genre: 'Grunge', asal: 'Aberdeen, Amerika Serikat', tahun: 1987, lagu: ['Smells Like Teen Spirit', 'Come as You Are', 'Lithium'] },
  { nama: 'Metallica', genre: 'Heavy metal', asal: 'Los Angeles, Amerika Serikat', tahun: 1981, lagu: ['Nothing Else Matters', 'Enter Sandman', 'Master of Puppets'] },
  { nama: 'Radiohead', genre: 'Alternative rock', asal: 'Oxford, Inggris', tahun: 1985, lagu: ['Creep', 'Karma Police', 'No Surprises'] },
  { nama: 'BTS', genre: 'K-pop', asal: 'Seoul, Korea Selatan', tahun: 2013, lagu: ['Dynamite', 'Butter', 'Spring Day'] },
  { nama: 'BLACKPINK', genre: 'K-pop', asal: 'Seoul, Korea Selatan', tahun: 2016, lagu: ['How You Like That', 'DDU-DU DDU-DU', 'Shut Down'] },
  { nama: 'Adele', genre: 'Pop soul', asal: 'London, Inggris', tahun: 2006, lagu: ['Someone Like You', 'Rolling in the Deep', 'Hello'] },
  { nama: 'Dua Lipa', genre: 'Pop dance', asal: 'London, Inggris', tahun: 2015, lagu: ['Levitating', 'New Rules', 'Don\u2019t Start Now'] },
  { nama: 'The Weeknd', genre: 'R&B pop', asal: 'Toronto, Kanada', tahun: 2010, lagu: ['Blinding Lights', 'Save Your Tears', 'Starboy'] },
  { nama: 'One Direction', genre: 'Pop', asal: 'London, Inggris', tahun: 2010, lagu: ['What Makes You Beautiful', 'Night Changes', 'Story of My Life'] },
  { nama: 'Michael Jackson', genre: 'Pop', asal: 'Gary, Amerika Serikat', tahun: 1964, lagu: ['Billie Jean', 'Beat It', 'Thriller'] },
];

// Nama polos: huruf kecil, tanpa tanda baca, tanpa spasi ganda
function namaPolos(s) {
  return String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

// Satu clue artis siap kirim (dipakai juga oleh .clue)
function kartuArtis(data, p, T) {
  const lagu = (data.lagu || []).slice(0, 3).map(l => `_"${l}"_`).join(', ');
  const baris = [
    data.kategori ? T('game.g1', { v: data.kategori }) : '',
    data.genre ? T('game.g2', { v: data.genre }) : '',
    data.asal ? T('game.g146', { v: data.asal }) : '',
    data.tahun ? T('game.g3', { v: data.tahun }) : '',
    lagu ? `💽 Lagu: ${lagu}` : '',
  ].filter(Boolean);
  if (!baris.length) baris.push(data.gambar ? T('game.g4') : T('game.g5'));
  return (
    T('game.g6') +
    (baris.length ? baris.join('\n') + '\n\n' : '') +
    `┌─────────────────\n` +
    T('game.g7', { v: TIMEOUT_MS / 1000 }) +
    T('game.g8') +
    T('game.g9', { p: p }) +
    T('game.g10', { p: p }) +
    `└─────────────────`
  );
}


// ─── Helper: angka acak dalam range ──────────────────────────────────────────
function randInt(min, max) { return Math.floor(Math.random() * (max - min + 1)) + min; }

// ─── Simple string similarity (Dice coefficient) ─────────────────────────────
function similarity(a, b) {
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const getBigrams = str => {
    const bigrams = new Set();
    for (let i = 0; i < str.length - 1; i++) bigrams.add(str.slice(i, i + 2));
    return bigrams;
  };
  const biA = getBigrams(a);
  const biB = getBigrams(b);
  let intersection = 0;
  for (const bi of biA) if (biB.has(bi)) intersection++;
  return (2 * intersection) / (biA.size + biB.size);
}

// ─── Random reward — salah satu dari 5 tipe ──────────────────────────────────
const REWARD_TYPES = [
  { field: 'money',      emoji: '💰', label: 'Money'     },
  { field: 'xp',         emoji: '⭐', label: 'XP'        },
  { field: 'healt',      emoji: '❤️',  label: 'HP'        },
  { field: 'lim',        emoji: '⚡', label: 'lim'       },
  { field: 'bank_money', emoji: '🏦', label: 'Money bank' },
];

async function giveReward(botId, sender, minVal, maxVal) {
  const type   = REWARD_TYPES[Math.floor(Math.random() * REWARD_TYPES.length)];
  const amount = randInt(minVal, maxVal);
  try {
    await db.rpg.tambah(botId, sender, { [type.field]: amount }, { terdaftarSaja: true });
  } catch { /* non-critical */ }
  return { ...type, amount };
}

// ─── Reward ke banyak partisipan (caklontong) ─────────────────────────────────
async function rewardParticipants(botId, participants) {
  const results = [];
  for (const sender of participants) {
    const r = await giveReward(botId, sender, 50, 150);
    results.push({ sender, ...r });
  }
  return results;
}

// ─── Build papan skor family100 ───────────────────────────────────────────────
function buildBoard(jawabanList, found) {
  return jawabanList.map((jaw, i) => {
    const f = found.get(i);
    return f ? `${i + 1}. ✅ *${jaw}*` : `${i + 1}. ____`;
  }).join('\n');
}

// ─── Store wrappers ───────────────────────────────────────────────────────────
// ─── Bank lokal petak umpet ──────────────────────────────────────────────────
// Bot "ngumpet" di satu tempat, pemain menebak nama tempatnya.
// Tiap tempat punya 3 clue bertingkat: makin sering `.clue`, makin jelas.
const PETAK_TEMPAT = [
  { nama: 'dapur', emoji: '🍳', alias: ['dapur', 'ruang masak'], clue: ['Di sini bau bawang dan minyak panas.', 'Ada kompor, wajan, dan piring kotor menumpuk.', 'Aku ngumpet di balik meja tempat orang masak.'] },
  { nama: 'kamar mandi', emoji: '🚿', alias: ['kamar mandi', 'km', 'wc', 'mandi'], clue: ['Ada air, sabun, dan handuk basah.', 'Suara shower paling sering terdengar dari sini.', 'Aku sembunyi di balik pintu, dekat gayung.'] },
  { nama: 'gudang', emoji: '📦', alias: ['gudang', 'gudang belakang'], clue: ['Bau debu dan kardus lama.', 'Banyak barang nggak kepakai, ada sapu juga.', 'Aku ngumpet di antara tumpukan kardus.'] },
  { nama: 'kolong kasur', emoji: '🛏️', alias: ['kolong kasur', 'bawah kasur', 'kasur'], clue: ['Gelap dan berdebu, aku suka di sini.', 'Orang tidur tepat di atasku.', 'Aku ngumpet di bawah tempat tidur.'] },
  { nama: 'lemari pakaian', emoji: '🚪', alias: ['lemari', 'lemari pakaian', 'almari'], clue: ['Bau kapur barus dan kain.', 'Kalau dibuka, isinya baju bergantungan.', 'Aku nyempil di antara baju-baju.'] },
  { nama: 'teras rumah', emoji: '🏠', alias: ['teras', 'teras rumah', 'depan rumah'], clue: ['Aku di luar rumah, tapi masih beratap.', 'Ada sandal berbaris dan kursi kayu.', 'Tamu biasanya berhenti dulu di sini.'] },
  { nama: 'atap rumah', emoji: '🏚️', alias: ['atap', 'atap rumah', 'genteng'], clue: ['Posisiku paling tinggi di rumah.', 'Kalau hujan, aku yang paling berisik.', 'Aku duduk di atas genteng.'] },
  { nama: 'garasi', emoji: '🚗', alias: ['garasi', 'garasi rumah'], clue: ['Ada bau bensin dan oli.', 'Tempat kendaraan beristirahat.', 'Aku ngumpet di samping motor.'] },
  { nama: 'warung kopi', emoji: '☕', alias: ['warung', 'warung kopi', 'warkop'], clue: ['Bau kopi dan gorengan.', 'Banyak bapak-bapak ngobrol sambil merokok.', 'Aku di balik meja warung tetangga.'] },
  { nama: 'sekolah', emoji: '🏫', alias: ['sekolah', 'ruang kelas', 'kelas'], clue: ['Ada papan tulis dan kursi berbaris.', 'Bel berbunyi, murid berhamburan.', 'Aku sembunyi di belakang papan tulis.'] },
  { nama: 'masjid', emoji: '🕌', alias: ['masjid', 'musala', 'musholla'], clue: ['Ada sajadah dan wangi karpet.', 'Suara adzan paling kencang dari sini.', 'Aku ngumpet di saf paling belakang.'] },
  { nama: 'pasar', emoji: '🏪', alias: ['pasar', 'pasar pagi'], clue: ['Ramai, ada tawar-menawar.', 'Bau ikan segar dan sayur.', 'Aku sembunyi di balik gerobak sayur.'] },
  { nama: 'kantin', emoji: '🍜', alias: ['kantin', 'kantin sekolah'], clue: ['Bau mie instan dan es teh.', 'Jam istirahat paling ramai di sini.', 'Aku di bawah bangku kantin.'] },
  { nama: 'kebun belakang', emoji: '🌿', alias: ['kebun', 'kebun belakang', 'belakang rumah'], clue: ['Ada tanah, daun, dan suara serangga.', 'Pohon pisang tumbuh di sini.', 'Aku ngumpet di balik rimbunnya daun.'] },
  { nama: 'sumur', emoji: '🪣', alias: ['sumur', 'sumur belakang'], clue: ['Aku dekat air yang dalam.', 'Ada timba dan tali menggantung.', 'Aku jongkok di bibir sumur.'] },
  { nama: 'jembatan', emoji: '🌉', alias: ['jembatan', 'jembatan desa'], clue: ['Ada suara air mengalir di bawahku.', 'Orang lewat sambil melihat ke bawah.', 'Aku ngumpet di bawah jembatan.'] },
  { nama: 'halte bus', emoji: '🚏', alias: ['halte', 'halte bus', 'terminal'], clue: ['Orang berdiri menunggu lama.', 'Ada jadwal ditempel dan atap sempit.', 'Aku duduk di bangku halte.'] },
  { nama: 'perpustakaan', emoji: '📚', alias: ['perpustakaan', 'perpus'], clue: ['Sunyi, cuma suara halaman dibalik.', 'Bau buku lama.', 'Aku nyempil di rak paling ujung.'] },
  { nama: 'bioskop', emoji: '🎬', alias: ['bioskop', 'cinema', 'xxi'], clue: ['Gelap, cuma lampu kecil menyala.', 'Ada suara keras dari layar besar.', 'Aku ngumpet di barisan kursi paling belakang.'] },
  { nama: 'pohon mangga', emoji: '🥭', alias: ['pohon mangga', 'mangga', 'pohon'], clue: ['Aku di tempat tinggi dan berdaun rimbun.', 'Buahnya manis kalau musimnya.', 'Aku duduk di dahan pohon mangga.'] },
  { nama: 'kulkas', emoji: '🧊', alias: ['kulkas', 'freezer'], clue: ['Dingin dan gelap, ada lampu kalau dibuka.', 'Isinya makanan biar nggak basi.', 'Aku ngumpet di rak bawah kulkas.'] },
  { nama: 'pos ronda', emoji: '🏮', alias: ['pos ronda', 'ronda', 'gardu'], clue: ['Ada kentongan dan bangku panjang.', 'Ramai kalau malam, sepi kalau siang.', 'Aku sembunyi di balik pos ronda.'] },
  { nama: 'toko bangunan', emoji: '🧱', alias: ['toko bangunan', 'toko material'], clue: ['Bau semen dan cat.', 'Banyak karung dan pipa.', 'Aku ngumpet di antara karung semen.'] },
  { nama: 'parkiran', emoji: '🅿️', alias: ['parkiran', 'parkir', 'basement'], clue: ['Banyak kendaraan, sedikit orang.', 'Ada garis putih di lantai.', 'Aku sembunyi di antara dua mobil.'] },
  { nama: 'kamar tidur', emoji: '🛌', alias: ['kamar', 'kamar tidur', 'kamar utama'], clue: ['Ada bantal dan selimut.', 'Lampu biasanya dimatikan di sini.', 'Aku ngumpet di balik pintu kamar.'] },
];

// Normalisasi tebakan: huruf kecil, buang tanda baca, rapikan spasi.
function normalPetak(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

const petakStore = {
  has:    (jid) => sharedStore.has(jid) && sharedStore.get(jid).game === 'petak',
  get:    (jid) => sharedStore.get(jid),
  set:    (jid, data) => sharedStore.set(jid, { ...data, game: 'petak' }),
  delete: (jid) => sharedStore.delete(jid),
};

const asahotakStore = {
  has:    (jid) => sharedStore.has(jid) && sharedStore.get(jid).game === 'asahotak',
  get:    (jid) => sharedStore.get(jid),
  set:    (jid, data) => sharedStore.set(jid, { ...data, game: 'asahotak' }),
  delete: (jid) => sharedStore.delete(jid),
};

const clStore = {
  has:    (jid) => sharedStore.has(jid) && sharedStore.get(jid).game === 'caklontong',
  get:    (jid) => sharedStore.get(jid),
  set:    (jid, data) => sharedStore.set(jid, { ...data, game: 'caklontong' }),
  delete: (jid) => sharedStore.delete(jid),
};

const f100Store = {
  has:    (jid) => sharedStore.has(jid) && sharedStore.get(jid).game === 'family100',
  get:    (jid) => sharedStore.get(jid),
  set:    (jid, data) => sharedStore.set(jid, { ...data, game: 'family100' }),
  delete: (jid) => sharedStore.delete(jid),
};

const fisikaStore = {
  has:    (jid) => sharedStore.has(jid) && sharedStore.get(jid).game === 'fisika',
  get:    (jid) => sharedStore.get(jid),
  set:    (jid, data) => sharedStore.set(jid, { ...data, game: 'fisika' }),
  delete: (jid) => sharedStore.delete(jid),
};

const islamiStore = {
  has:    (jid) => sharedStore.has(jid) && sharedStore.get(jid).game === 'kuisislami',
  get:    (jid) => sharedStore.get(jid),
  set:    (jid, data) => sharedStore.set(jid, { ...data, game: 'kuisislami' }),
  delete: (jid) => sharedStore.delete(jid),
};

const mathStore = {
  has:    (jid) => sharedStore.has(jid) && sharedStore.get(jid).game === 'math',
  get:    (jid) => sharedStore.get(jid),
  set:    (jid, data) => sharedStore.set(jid, { ...data, game: 'math' }),
  delete: (jid) => sharedStore.delete(jid),
};

const siapakahakuStore = {
  has:    (jid) => sharedStore.has(jid) && sharedStore.get(jid).game === 'siapakahaku',
  get:    (jid) => sharedStore.get(jid),
  set:    (jid, data) => sharedStore.set(jid, { ...data, game: 'siapakahaku' }),
  delete: (jid) => sharedStore.delete(jid),
};

const singkatanStore = {
  has:    (jid) => sharedStore.has(jid) && sharedStore.get(jid).game === 'singkatan',
  get:    (jid) => sharedStore.get(jid),
  set:    (jid, data) => sharedStore.set(jid, { ...data, game: 'singkatan' }),
  delete: (jid) => sharedStore.delete(jid),
};

const susunKataStore = {
  has:    (jid) => sharedStore.has(jid) && sharedStore.get(jid).game === 'susunkata',
  get:    (jid) => sharedStore.get(jid),
  set:    (jid, data) => sharedStore.set(jid, { ...data, game: 'susunkata' }),
  delete: (jid) => sharedStore.delete(jid),
};

const tebakAnimeStore = {
  has:    (jid) => sharedStore.has(jid) && sharedStore.get(jid).game === 'tebakanime',
  get:    (jid) => sharedStore.get(jid),
  set:    (jid, data) => sharedStore.set(jid, { ...data, game: 'tebakanime' }),
  delete: (jid) => sharedStore.delete(jid),
};

const tebakBenderaStore = {
  has:    (jid) => sharedStore.has(jid) && sharedStore.get(jid).game === 'tebakbendera',
  get:    (jid) => sharedStore.get(jid),
  set:    (jid, data) => sharedStore.set(jid, { ...data, game: 'tebakbendera' }),
  delete: (jid) => sharedStore.delete(jid),
};

const tebakCharaStore = {
  has:    (jid) => sharedStore.has(jid) && sharedStore.get(jid).game === 'tebakchara',
  get:    (jid) => sharedStore.get(jid),
  set:    (jid, data) => sharedStore.set(jid, { ...data, game: 'tebakchara' }),
  delete: (jid) => sharedStore.delete(jid),
};

const tebakGambarStore = {
  has:    (jid) => sharedStore.has(jid) && sharedStore.get(jid).game === 'tebakgambar',
  get:    (jid) => sharedStore.get(jid),
  set:    (jid, data) => sharedStore.set(jid, { ...data, game: 'tebakgambar' }),
  delete: (jid) => sharedStore.delete(jid),
};

const tebakArtisStore = {
  has:    (jid) => sharedStore.has(jid) && sharedStore.get(jid).game === 'tebakartis',
  get:    (jid) => sharedStore.get(jid),
  set:    (jid, data) => sharedStore.set(jid, { ...data, game: 'tebakartis' }),
  delete: (jid) => sharedStore.delete(jid),
};

const tebakFilmStore = {
  has:    (jid) => sharedStore.has(jid) && sharedStore.get(jid).game === 'tebakfilm',
  get:    (jid) => sharedStore.get(jid),
  set:    (jid, data) => sharedStore.set(jid, { ...data, game: 'tebakfilm' }),
  delete: (jid) => sharedStore.delete(jid),
};


// ─── Game Morse: tebak kata dari sandi Morse ────────────────────────────────
const MORSE_KODE = {
  A: '.-',   B: '-...', C: '-.-.', D: '-..',  E: '.',    F: '..-.', G: '--.',  H: '....',
  I: '..',   J: '.---', K: '-.-',  L: '.-..', M: '--',   N: '-.',   O: '---',  P: '.--.',
  Q: '--.-', R: '.-.',  S: '...',  T: '-',    U: '..-',  V: '...-', W: '.--',  X: '-..-',
  Y: '-.--', Z: '--..',
};
// Kata utuh → '.... . .-.. .-.. ---' (spasi antar huruf, ' / ' antar kata)
const morseDari = (kata) =>
  String(kata).toUpperCase().trim().split(/\s+/)
    .map(w => w.split('').map(c => MORSE_KODE[c] || '?').join(' '))
    .join('  /  ');

// Bank lokal morse: kata umum. `petunjuk` sengaja TIDAK ditampilkan ke pemain
// (mode asah otak: cuma sandi morse yang dikasih).
const BANK_MORSE = [
  { kata: 'BUKU', petunjuk: 'lembaran kertas berisi tulisan' },
  { kata: 'MEJA', petunjuk: 'perabot untuk menulis atau makan' },
  { kata: 'KURSI', petunjuk: 'perabot untuk duduk' },
  { kata: 'PINTU', petunjuk: 'jalan keluar masuk ruangan' },
  { kata: 'JENDELA', petunjuk: 'lubang kaca di dinding' },
  { kata: 'SEPATU', petunjuk: 'alas kaki' },
  { kata: 'KOPI', petunjuk: 'minuman pahit berwarna hitam' },
  { kata: 'NASI', petunjuk: 'makanan pokok orang Indonesia' },
  { kata: 'AYAM', petunjuk: 'hewan yang berkokok pagi hari' },
  { kata: 'KUCING', petunjuk: 'hewan berbulu yang mengeong' },
  { kata: 'ANJING', petunjuk: 'hewan penjaga rumah yang menggonggong' },
  { kata: 'IKAN', petunjuk: 'hewan air yang berenang dengan sirip' },
  { kata: 'BURUNG', petunjuk: 'hewan bersayap yang terbang' },
  { kata: 'GAJAH', petunjuk: 'hewan besar berbelalai' },
  { kata: 'HARIMAU', petunjuk: 'hewan belang pemakan daging' },
  { kata: 'PISANG', petunjuk: 'buah kuning berbentuk panjang' },
  { kata: 'JERUK', petunjuk: 'buah bulat berwarna oranye' },
  { kata: 'MANGGA', petunjuk: 'buah manis berwarna hijau kekuningan' },
  { kata: 'SEMANGKA', petunjuk: 'buah besar, merah, dan berair' },
  { kata: 'DURIAN', petunjuk: 'buah berduri dengan bau tajam' },
  { kata: 'RAMBUTAN', petunjuk: 'buah kecil berbulu merah' },
  { kata: 'MATAHARI', petunjuk: 'bintang pusat tata surya' },
  { kata: 'BULAN', petunjuk: 'satelit bumi yang tampak di malam hari' },
  { kata: 'BINTANG', petunjuk: 'cahaya kecil di langit malam' },
  { kata: 'AWAN', petunjuk: 'kumpulan uap di langit' },
  { kata: 'HUJAN', petunjuk: 'air yang turun dari langit' },
  { kata: 'ANGIN', petunjuk: 'udara yang bergerak' },
  { kata: 'LAUT', petunjuk: 'perairan luas yang berasa asin' },
  { kata: 'GUNUNG', petunjuk: 'dataran tinggi yang menjulang' },
  { kata: 'PANTAI', petunjuk: 'tepi laut yang berpasir' },
  { kata: 'SAWAH', petunjuk: 'tempat menanam padi' },
  { kata: 'PASAR', petunjuk: 'tempat orang jual beli' },
  { kata: 'SEKOLAH', petunjuk: 'tempat belajar murid dan guru' },
  { kata: 'GURU', petunjuk: 'orang yang mengajar di kelas' },
  { kata: 'DOKTER', petunjuk: 'orang yang mengobati pasien' },
  { kata: 'PETANI', petunjuk: 'orang yang menanam padi' },
  { kata: 'NELAYAN', petunjuk: 'orang yang mencari ikan di laut' },
  { kata: 'KAPAL', petunjuk: 'kendaraan besar yang berlayar' },
  { kata: 'SEPEDA', petunjuk: 'kendaraan roda dua yang dikayuh' },
  { kata: 'MOBIL', petunjuk: 'kendaraan roda empat' },
  { kata: 'KERETA', petunjuk: 'kendaraan yang berjalan di atas rel' },
  { kata: 'PESAWAT', petunjuk: 'kendaraan yang terbang di udara' },
  { kata: 'KUNCI', petunjuk: 'alat untuk membuka gembok' },
  { kata: 'LEMARI', petunjuk: 'perabot penyimpan pakaian' },
  { kata: 'SAPU', petunjuk: 'alat untuk membersihkan lantai' },
  { kata: 'GARPU', petunjuk: 'alat makan yang bertaji' },
  { kata: 'SENDOK', petunjuk: 'alat makan untuk menyuap' },
  { kata: 'GELAS', petunjuk: 'wadah untuk minum' },
  { kata: 'PIRING', petunjuk: 'wadah datar untuk makan' },
  { kata: 'LAMPU', petunjuk: 'sumber cahaya di ruangan' },
  { kata: 'JAM', petunjuk: 'penunjuk waktu' },
  { kata: 'PENSIL', petunjuk: 'alat tulis berbahan kayu' },
  { kata: 'KERTAS', petunjuk: 'lembaran tipis untuk menulis' },
  { kata: 'BOLA', petunjuk: 'benda bulat untuk bermain' },
  { kata: 'GITAR', petunjuk: 'alat musik berdawai yang dipetik' },
  { kata: 'BENDERA', petunjuk: 'kain lambang sebuah negara' },
  { kata: 'MERDEKA', petunjuk: 'kata yang diteriakkan tiap 17 Agustus' },
  { kata: 'PAHLAWAN', petunjuk: 'pejuang pembela negara' },
  { kata: 'HITUNG', petunjuk: 'kegiatan menjumlah angka' },
  { kata: 'ANGKA', petunjuk: 'lambang sebuah bilangan' },
];

const morseStore = {
  has:    (jid) => sharedStore.has(jid) && sharedStore.get(jid).game === 'morse',
  get:    (jid) => sharedStore.get(jid),
  set:    (jid, data) => sharedStore.set(jid, { ...data, game: 'morse' }),
  delete: (jid) => sharedStore.delete(jid),
};

// ─── Bank lokal tebak film (dipakai kalau API /api/game/tebakfilm gagal) ─────
const BANK_FILM = [
  { judul: 'Laskar Pelangi', tahun: 2008, genre: 'Drama', sutradara: 'Riri Riza', pemain: ['Cut Mini', 'Ikranagara'] },
  { judul: 'Ada Apa dengan Cinta?', tahun: 2002, genre: 'Romantis', sutradara: 'Rudi Soedjarwo', pemain: ['Dian Sastrowardoyo', 'Nicholas Saputra'] },
  { judul: 'Pengabdi Setan', tahun: 2017, genre: 'Horor', sutradara: 'Joko Anwar', pemain: ['Tara Basro', 'Bront Palarae'] },
  { judul: 'Pengabdi Setan 2: Communion', tahun: 2022, genre: 'Horor', sutradara: 'Joko Anwar', pemain: ['Tara Basro', 'Endy Arfian'] },
  { judul: 'Impetigore', tahun: 2019, genre: 'Horor', sutradara: 'Joko Anwar', pemain: ['Tara Basro', 'Marissa Anita'] },
  { judul: 'Marlina si Pembunuh dalam Empat Babak', tahun: 2017, genre: 'Drama', sutradara: 'Mouly Surya', pemain: ['Marsha Timothy', 'Egi Fedly'] },
  { judul: 'The Raid', tahun: 2011, genre: 'Aksi', sutradara: 'Gareth Evans', pemain: ['Iko Uwais', 'Joe Taslim'] },
  { judul: 'The Raid 2', tahun: 2014, genre: 'Aksi', sutradara: 'Gareth Evans', pemain: ['Iko Uwais', 'Arifin Putra'] },
  { judul: 'Dilan 1990', tahun: 2018, genre: 'Romantis', sutradara: 'Fajar Bustomi', pemain: ['Iqbaal Ramadhan', 'Vanesha Prescilla'] },
  { judul: 'Habibie & Ainun', tahun: 2012, genre: 'Biografi', sutradara: 'Faozan Rizal', pemain: ['Reza Rahadian', 'Bunga Citra Lestari'] },
  { judul: 'Warkop DKI Reborn', tahun: 2016, genre: 'Komedi', sutradara: 'Anggy Umbara', pemain: ['Vino G. Bastian', 'Tora Sudiro'] },
  { judul: 'KKN di Desa Penari', tahun: 2022, genre: 'Horor', sutradara: 'Awi Suryadi', pemain: ['Adinda Thomas', 'Marthino Lio'] },
  { judul: 'Sewu Dino', tahun: 2023, genre: 'Horor', sutradara: 'Kimo Stamboel', pemain: ['Mikha Tambayong', 'Rio Dewanto'] },
  { judul: 'Ngeri-Ngeri Sedap', tahun: 2022, genre: 'Komedi drama', sutradara: 'Bene Dion Rajagukguk', pemain: ['Arswendy Bening Swara', 'Tika Panggabean'] },
  { judul: 'Gundala', tahun: 2019, genre: 'Superhero', sutradara: 'Joko Anwar', pemain: ['Abimana Aryasatya', 'Tara Basro'] },
  { judul: 'Mencuri Raden Saleh', tahun: 2022, genre: 'Aksi', sutradara: 'Angga Dwimas Sasongko', pemain: ['Iqbaal Ramadhan', 'Angga Yunanda'] },
  { judul: 'Pengabdi Setan 2', tahun: 2022, genre: 'Horor', sutradara: 'Joko Anwar', pemain: ['Tara Basro', 'Nasarius Sudaryono'] },
  { judul: 'Ada Apa Dengan Cinta 2', tahun: 2016, genre: 'Romantis', sutradara: 'Riri Riza', pemain: ['Dian Sastrowardoyo', 'Nicholas Saputra'] },
  { judul: 'Titanic', tahun: 1997, genre: 'Romansa', sutradara: 'James Cameron', pemain: ['Leonardo DiCaprio', 'Kate Winslet'] },
  { judul: 'Avatar', tahun: 2009, genre: 'Fiksi ilmiah', sutradara: 'James Cameron', pemain: ['Sam Worthington', 'Zoe Saldana'] },
  { judul: 'Inception', tahun: 2010, genre: 'Fiksi ilmiah', sutradara: 'Christopher Nolan', pemain: ['Leonardo DiCaprio', 'Joseph Gordon-Levitt'] },
  { judul: 'Interstellar', tahun: 2014, genre: 'Fiksi ilmiah', sutradara: 'Christopher Nolan', pemain: ['Matthew McConaughey', 'Anne Hathaway'] },
  { judul: 'The Dark Knight', tahun: 2008, genre: 'Superhero', sutradara: 'Christopher Nolan', pemain: ['Christian Bale', 'Heath Ledger'] },
  { judul: 'Oppenheimer', tahun: 2023, genre: 'Biografi', sutradara: 'Christopher Nolan', pemain: ['Cillian Murphy', 'Robert Downey Jr.'] },
  { judul: 'Parasite', tahun: 2019, genre: 'Thriller', sutradara: 'Bong Joon-ho', pemain: ['Song Kang-ho', 'Choi Woo-shik'] },
  { judul: 'Everything Everywhere All at Once', tahun: 2022, genre: 'Aksi komedi', sutradara: 'Daniel Kwan & Daniel Scheinert', pemain: ['Michelle Yeoh', 'Ke Huy Quan'] },
  { judul: 'Avengers: Endgame', tahun: 2019, genre: 'Superhero', sutradara: 'Anthony & Joe Russo', pemain: ['Robert Downey Jr.', 'Chris Evans'] },
  { judul: 'Spider-Man: No Way Home', tahun: 2021, genre: 'Superhero', sutradara: 'Jon Watts', pemain: ['Tom Holland', 'Zendaya'] },
  { judul: 'Joker', tahun: 2019, genre: 'Drama', sutradara: 'Todd Phillips', pemain: ['Joaquin Phoenix', 'Robert De Niro'] },
  { judul: 'The Godfather', tahun: 1972, genre: 'Kriminal', sutradara: 'Francis Ford Coppola', pemain: ['Marlon Brando', 'Al Pacino'] },
  { judul: 'Pulp Fiction', tahun: 1994, genre: 'Kriminal', sutradara: 'Quentin Tarantino', pemain: ['John Travolta', 'Samuel L. Jackson'] },
  { judul: 'Forrest Gump', tahun: 1994, genre: 'Drama', sutradara: 'Robert Zemeckis', pemain: ['Tom Hanks', 'Robin Wright'] },
  { judul: 'The Shawshank Redemption', tahun: 1994, genre: 'Drama', sutradara: 'Frank Darabont', pemain: ['Tim Robbins', 'Morgan Freeman'] },
  { judul: 'Fight Club', tahun: 1999, genre: 'Thriller', sutradara: 'David Fincher', pemain: ['Brad Pitt', 'Edward Norton'] },
  { judul: 'Whiplash', tahun: 2014, genre: 'Drama musik', sutradara: 'Damien Chazelle', pemain: ['Miles Teller', 'J.K. Simmons'] },
  { judul: 'La La Land', tahun: 2016, genre: 'Musikal', sutradara: 'Damien Chazelle', pemain: ['Ryan Gosling', 'Emma Stone'] },
  { judul: 'Spirited Away', tahun: 2001, genre: 'Animasi', sutradara: 'Hayao Miyazaki', pemain: ['Rumi Hiiragi', 'Miyu Irino'] },
  { judul: 'Your Name', tahun: 2016, genre: 'Animasi', sutradara: 'Makoto Shinkai', pemain: ['Ryunosuke Kamiki', 'Mone Kamishiraishi'] },
  { judul: "Howl's Moving Castle", tahun: 2004, genre: 'Animasi', sutradara: 'Hayao Miyazaki', pemain: ['Chieko Baisho', 'Takuya Kimura'] },
  { judul: 'Toy Story', tahun: 1995, genre: 'Animasi', sutradara: 'John Lasseter', pemain: ['Tom Hanks', 'Tim Allen'] },
  { judul: 'Frozen', tahun: 2013, genre: 'Animasi', sutradara: 'Chris Buck & Jennifer Lee', pemain: ['Idina Menzel', 'Kristen Bell'] },
  { judul: 'Coco', tahun: 2017, genre: 'Animasi', sutradara: 'Lee Unkrich', pemain: ['Anthony Gonzalez', 'Gael Garcia Bernal'] },
  { judul: 'Dune', tahun: 2021, genre: 'Fiksi ilmiah', sutradara: 'Denis Villeneuve', pemain: ['Timothee Chalamet', 'Rebecca Ferguson'] },
  { judul: 'John Wick', tahun: 2014, genre: 'Aksi', sutradara: 'Chad Stahelski', pemain: ['Keanu Reeves', 'Michael Nyqvist'] },
  { judul: 'Mad Max: Fury Road', tahun: 2015, genre: 'Aksi', sutradara: 'George Miller', pemain: ['Tom Hardy', 'Charlize Theron'] },
  { judul: 'Get Out', tahun: 2017, genre: 'Horor thriller', sutradara: 'Jordan Peele', pemain: ['Daniel Kaluuya', 'Allison Williams'] },
  { judul: 'The Conjuring', tahun: 2013, genre: 'Horor', sutradara: 'James Wan', pemain: ['Vera Farmiga', 'Patrick Wilson'] },
  { judul: 'Train to Busan', tahun: 2016, genre: 'Horor aksi', sutradara: 'Yeon Sang-ho', pemain: ['Gong Yoo', 'Ma Dong-seok'] },
  { judul: "Harry Potter and the Sorcerer's Stone", tahun: 2001, genre: 'Fantasi', sutradara: 'Chris Columbus', pemain: ['Daniel Radcliffe', 'Emma Watson'] },
  { judul: 'The Lord of the Rings: The Fellowship of the Ring', tahun: 2001, genre: 'Fantasi', sutradara: 'Peter Jackson', pemain: ['Elijah Wood', 'Ian McKellen'] },
  { judul: 'Star Wars: A New Hope', tahun: 1977, genre: 'Fiksi ilmiah', sutradara: 'George Lucas', pemain: ['Mark Hamill', 'Harrison Ford'] },
  { judul: 'Jurassic Park', tahun: 1993, genre: 'Petualangan', sutradara: 'Steven Spielberg', pemain: ['Sam Neill', 'Laura Dern'] },
  { judul: 'The Matrix', tahun: 1999, genre: 'Fiksi ilmiah', sutradara: 'The Wachowskis', pemain: ['Keanu Reeves', 'Laurence Fishburne'] },
];

// Judul polos untuk pencocokan: buang tanda baca + artikel depan
function judulPolos(s) {
  return String(s || '')
    .toLowerCase().normalize('NFKD')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^(the|a|an) /, '')
    .trim();
}

// Satu kartu clue film siap kirim (dipakai juga oleh .clue)
function kartuFilm(data, p, T) {
  const pemain = (data.pemain || []).slice(0, 2).join(' • ');
  const baris = [
    data.genre ? T('game.g11', { v: data.genre }) : '',
    data.tahun ? T('game.g12', { v: data.tahun }) : '',
    data.sutradara ? T('game.g13', { v: data.sutradara }) : '',
    pemain ? T('game.g14', { pemain: pemain }) : '',
  ].filter(Boolean);
  if (!baris.length) baris.push(T('game.g15'));
  return (
    T('game.g16') +
    baris.join('\n') + '\n\n' +
    `┌─────────────────\n` +
    T('game.g7', { v: TIMEOUT_MS / 1000 }) +
    T('game.g17') +
    T('game.g9', { p: p }) +
    T('game.g10', { p: p }) +
    `└─────────────────`
  );
}

// ─── Helper: build soal pilgan (dipakai fisika & kuisislami) ─────────────────
function parsePilgan(pilihan, jawaban) {
  const huruf      = ['A', 'B', 'C', 'D'];
  const jawabanIdx = pilihan.findIndex(p => p.toLowerCase() === jawaban.toLowerCase());
  const jawabanHuruf = huruf[jawabanIdx >= 0 ? jawabanIdx : 0];
  const pilihanTeks  = pilihan.map((p, i) => `${huruf[i]}. ${p}`).join('\n');
  return { jawabanHuruf, pilihanTeks };
}

// Perintah untuk menghentikan game yang sedang aktif di grup
function cmdBatal(game) {
  switch (String(game || '')) {
    case 'uno': return '.uno batal';
    case 'Undercover': return '.uc stop';
    case 'Werewolf': return '.ww batal';
    case 'poker': return '.poker batal';
    default: return '.nyerah';
  }
}

// ─── Main handler ─────────────────────────────────────────────────────────────
module.exports = async function gameHandler(ctx) {
  const T = typeof ctx.t === 'function' ? ctx.t : (k, v) => k;
  const { command, reply, react, client, jid, sender, msg, botData, isCmd } = ctx;
  const p = botData.prefix;

  const rawMsg   = msg?.message || {};
  const teksUser = (
    rawMsg?.extendedTextMessage?.text ||
    rawMsg?.conversation ||
    rawMsg?.imageMessage?.caption ||
    ''
  ).trim();

  const botIdAktif = ctx.botId !== undefined ? ctx.botId : botData.id;
  const activeGame = sharedStore.activeGame(jid, botIdAktif);
  // Log [GAME] hanya saat ada game aktif (bukan tiap pesan)
  if (activeGame) {
    console.log(`[GAME] jid=${jid} isCmd=${isCmd} activeGame=${activeGame} teks="${teksUser}"`);
  }

  // ── ASAHOTAK: cek jawaban di setiap pesan ────────────────────────────────────
  if (activeGame === 'asahotak') {
    const session   = asahotakStore.get(jid);
    const teksLower = teksUser.toLowerCase();
    const jawaban   = session.jawaban.toLowerCase().trim();
    const sim       = teksLower ? similarity(teksLower, jawaban) : -1;

    console.log(`[ASAHOTAK] teksUser="${teksLower}" jawaban="${jawaban}" sim=${sim >= 0 ? sim.toFixed(2) : 'n/a'}`);

    if (teksLower) {
      if (teksLower === jawaban || sim >= 0.85) {
        clearTimeout(session.timer);
        asahotakStore.delete(jid);
        const minR = session.hintUsed ? 150 : 300;
        const maxR = session.hintUsed ? 300 : 500;
        const r    = await giveReward(botData.id, sender, minR, maxR);
        const nama = ctx.pushName || sender.split('@')[0];
        await reply(
          T('game.g18') +
          T('game.g19', { nama: nama }) +
          T('game.g20', { v: session.jawaban }) +
          `${r.emoji} +${r.amount} ${r.label}${session.hintUsed ? ' '+T('game.g147') : ''}`
        );
        return true;
      } else if (sim >= 0.65) {
        await client.message.send(jid, { text: T('game.g21'), quoted: msg });
        return true;
      } else if (!isCmd) {
        await react('❌');
        return true;
      }
    }
  }

  // ── CAKLONTONG: cek jawaban + catat partisipan ───────────────────────────
  // ── PETAK UMPET: cek tebakan nama tempat ─────────────────────────────────────
  if (activeGame === 'petak' && teksUser && !isCmd) {
    const s = petakStore.get(jid);
    if (s) {
      const tebak    = normalPetak(teksUser);
      const kandidat = [s.tempat.nama, ...(s.tempat.alias || [])].map(normalPetak);
      const kena     = kandidat.some(k => k === tebak) || kandidat.some(k => similarity(tebak, k) >= 0.85);

      if (kena) {
        clearTimeout(s.timer);
        petakStore.delete(jid);
        const minR = s.clueShown > 0 ? 150 : 300;
        const maxR = s.clueShown > 0 ? 350 : 600;
        const r    = await giveReward(botData.id, sender, minR, maxR);
        const nama = ctx.pushName || sender.split('@')[0];
        await reply(
          `🎉 *KETEMU!* ${s.tempat.emoji}\n\n` +
          `*${nama}* nemu aku di *${s.tempat.nama}*.\n` +
          `${r.emoji} +${r.amount} ${r.label}` +
          (s.clueShown > 0 ? ` _(pakai ${s.clueShown} clue)_` : ' _(tanpa clue!)_')
        );
        return true;
      }

      if (kandidat.some(k => similarity(tebak, k) >= 0.6)) {
        await reply('🤏 *Hampir!* Nama tempatnya beda tipis. Coba lagi.');
        return true;
      }

      await react('❌');
      return true;
    }
  }

  if (activeGame === 'caklontong' && teksUser && !isCmd) {
    const session   = clStore.get(jid);
    const teksLower = teksUser.toLowerCase().trim();
    const jawaban   = session.answer.toLowerCase().trim();
    const sim       = similarity(teksLower, jawaban);
    console.log(`[CAKLONTONG] tebakan dari ${sender}: "${teksLower}" jawaban="${jawaban}" sim=${sim.toFixed(2)}`);

    session.participants.add(sender);

    if (teksLower === jawaban || sim >= 0.85) {
      clearTimeout(session.timer);
      clStore.delete(jid);
      const r    = await giveReward(botData.id, sender, 200, 400);
      const nama = ctx.pushName || sender.split('@')[0];
      await reply(
        T('game.g18') +
        T('game.g19', { nama: nama }) +
        T('game.g20', { v: session.answer }) +
        `${r.emoji} +${r.amount} ${r.label}\n\n` +
        `📖 _${session.detail}_`
      );
    } else if (sim >= 0.65) {
      await react('🤔');
    } else {
      await react('❌');
    }
    return true;
  }

  // ── FAMILY100: cek jawaban ke semua yang belum ditemukan ─────────────────────
  if (activeGame === 'family100' && teksUser && !isCmd) {
    const session   = f100Store.get(jid);
    const teksLower = teksUser.toLowerCase();
    let matched = false;
    let hampir  = false;

    for (let i = 0; i < session.sisa.length; i++) {
      const jawLower = session.sisa[i].toLowerCase();
      const sim      = similarity(teksLower, jawLower);
      console.log(`[F100] teks="${teksLower}" vs "${jawLower}" sim=${sim.toFixed(2)}`);

      if (teksLower === jawLower || sim >= 0.85) {
        const jawabanAsli = session.sisa[i];
        const origIdx     = session.jawaban.findIndex(j => j.toLowerCase() === jawLower);
        session.sisa.splice(i, 1);
        session.found.set(origIdx, { jawaban: jawabanAsli, finder: sender });

        const h     = (await bagiHadiah(db, botData.id, [sender]))[0];
        const nama  = ctx.pushName || sender.split('@')[0];
        const hadiah = h
          ? `💰 +${h.money} money · ⭐ +${h.xp} XP` +
            (h.naik ? T('game.g24', { v: h.level }) : '') +
            (h.energi ? ` · ⚡ +${h.energi}` : '')
          : T('game.g25');

        const board = buildBoard(session.jawaban, session.found);
        const sisa  = session.sisa.length;

        await react('✅');
        await client.message.send(jid,
          T('game.g26', { nama: nama }) +
          T('game.g27', { jawabanAsli: jawabanAsli, hadiah: hadiah }) +
          T('game.g28', { v: session.found.size, v2: session.jawaban.length }) +
          `${board}\n\n` +
          (sisa > 0 ? T('game.g29', { sisa: sisa }) : '')
        );

        matched = true;

        if (session.sisa.length === 0) {
          clearTimeout(session.timer);
          f100Store.delete(jid);
          await client.message.send(jid,
            T('game.g30') +
            T('game.g31', { v: session.soal }) +
            `${board}\n\n` +
            T('game.g32')
          );
        }
        break;
      } else if (sim >= 0.65) {
        hampir = true;
      }
    }

    if (!matched) {
      await react(hampir ? '🤔' : '❌');
    }
    return true;
  }

  // ── FISIKA: deteksi A/B/C/D ───────────────────────────────────────────────
  if (activeGame === 'fisika' && teksUser && !isCmd) {
    const teksUp  = teksUser.toUpperCase();
    const session = fisikaStore.get(jid);
    if (session && ['A', 'B', 'C', 'D'].includes(teksUp)) {
      console.log(`[FISIKA] jawaban=${teksUp} benar=${session.jawabanHuruf}`);
      if (teksUp === session.jawabanHuruf) {
        clearTimeout(session.timer);
        fisikaStore.delete(jid);
        const baseMin = FISIKA_SCORE[session.level] || 300;
        const baseMax = baseMin + Math.floor(baseMin * 0.3);
        const r       = await giveReward(botData.id, sender, baseMin, baseMax);
        const nama    = ctx.pushName || sender.split('@')[0];
        await reply(
          T('game.g18') +
          T('game.g19', { nama: nama }) +
          T('game.g33', { v: session.jawabanHuruf, v2: session.jawaban }) +
          `${r.emoji} +${r.amount} ${r.label}\n\n` +
          `📖 _${session.deskripsi}_`
        );
      } else {
        await react('❌');
      }
      return true;
    }
  }

  // ── KUISISLAMI: deteksi A/B/C/D ──────────────────────────────────────────
  if (activeGame === 'kuisislami' && teksUser && !isCmd) {
    const teksUp  = teksUser.toUpperCase();
    const session = islamiStore.get(jid);
    if (session && ['A', 'B', 'C', 'D'].includes(teksUp)) {
      console.log(`[KUISISLAMI] jawaban=${teksUp} benar=${session.jawabanHuruf}`);
      if (teksUp === session.jawabanHuruf) {
        clearTimeout(session.timer);
        islamiStore.delete(jid);
        const r    = await giveReward(botData.id, sender, 200, 400);
        const nama = ctx.pushName || sender.split('@')[0];
        await reply(
          T('game.g18') +
          T('game.g19', { nama: nama }) +
          T('game.g33', { v: session.jawabanHuruf, v2: session.jawaban }) +
          `${r.emoji} +${r.amount} ${r.label}\n\n` +
          `📖 _${session.deskripsi}_`
        );
      } else {
        await react('❌');
      }
      return true;
    }
  }
  // ── MATH: deteksi A/B/C/D ────────────────────────────────────────────────
  if (activeGame === 'math' && teksUser && !isCmd) {
    const teksUp  = teksUser.toUpperCase();
    const session = mathStore.get(jid);
    if (session && ['A', 'B', 'C', 'D'].includes(teksUp)) {
      console.log(`[MATH] jawaban=${teksUp} benar=${session.jawabanHuruf}`);
      if (teksUp === session.jawabanHuruf) {
        clearTimeout(session.timer);
        mathStore.delete(jid);
        const baseMin = FISIKA_SCORE[session.level] || 300;
        const baseMax = baseMin + Math.floor(baseMin * 0.3);
        const r       = await giveReward(botData.id, sender, baseMin, baseMax);
        const nama    = ctx.pushName || sender.split('@')[0];
        await reply(
          T('game.g18') +
          T('game.g19', { nama: nama }) +
          T('game.g33', { v: session.jawabanHuruf, v2: session.jawaban }) +
          `${r.emoji} +${r.amount} ${r.label}\n\n` +
          `📖 _${session.deskripsi}_`
        );
      } else {
        await react('❌');
      }
      return true;
    }
  }

  // ── SIAPAKAHAKU: deteksi jawaban teks bebas ───────────────────────────────
  if (activeGame === 'siapakahaku' && teksUser && !isCmd) {
    const session   = siapakahakuStore.get(jid);
    const teksLower = teksUser.toLowerCase();
    const jawaban   = session.jawaban.toLowerCase().trim();
    const sim       = similarity(teksLower, jawaban);
    console.log(`[SIAPAKAHAKU] teks="${teksLower}" jawaban="${jawaban}" sim=${sim.toFixed(2)}`);
    if (teksLower === jawaban || sim >= 0.85) {
      clearTimeout(session.timer);
      siapakahakuStore.delete(jid);
      const r    = await giveReward(botData.id, sender, 200, 400);
      const nama = ctx.pushName || sender.split('@')[0];
      await reply(
        T('game.g18') +
        T('game.g19', { nama: nama }) +
        T('game.g20', { v: session.jawaban }) +
        `${r.emoji} +${r.amount} ${r.label}`
      );
    } else if (sim >= 0.65) {
      await client.message.send(jid, { text: T('game.g21'), quoted: msg });
    } else {
      await react('❌');
    }
    return true;
  }

  // ── SINGKATAN: deteksi jawaban kepanjangan ────────────────────────────────
  if (activeGame === 'singkatan' && teksUser && !isCmd) {
    const session   = singkatanStore.get(jid);
    const teksLower = teksUser.toLowerCase();
    const jawaban   = session.kepanjangan.toLowerCase().trim();
    const sim       = similarity(teksLower, jawaban);
    console.log(`[SINGKATAN] teks="${teksLower}" jawaban="${jawaban}" sim=${sim.toFixed(2)}`);
    if (teksLower === jawaban || sim >= 0.85) {
      clearTimeout(session.timer);
      singkatanStore.delete(jid);
      const r    = await giveReward(botData.id, sender, 150, 350);
      const nama = ctx.pushName || sender.split('@')[0];
      await reply(
        T('game.g18') +
        T('game.g19', { nama: nama }) +
        T('game.g34', { v: session.singkatan, v2: session.kepanjangan }) +
        `${r.emoji} +${r.amount} ${r.label}\n\n` +
        `📖 _${session.deskripsi}_`
      );
    } else if (sim >= 0.65) {
      await client.message.send(jid, { text: T('game.g21'), quoted: msg });
    } else {
      await react('❌');
    }
    return true;
  }
  // ── SUSUNKATA: deteksi jawaban teks bebas ─────────────────────────────────
  if (activeGame === 'susunkata' && teksUser && !isCmd) {
    const session   = susunKataStore.get(jid);
    const teksUpper = teksUser.toUpperCase().trim();
    const jawaban   = session.jawaban.toUpperCase().trim();
    const sim       = similarity(teksUpper, jawaban);
    console.log(`[SUSUNKATA] teks="${teksUpper}" jawaban="${jawaban}" sim=${sim.toFixed(2)}`);
    if (teksUpper === jawaban || sim >= 0.85) {
      clearTimeout(session.timer);
      susunKataStore.delete(jid);
      const r    = await giveReward(botData.id, sender, 150, 300);
      const nama = ctx.pushName || sender.split('@')[0];
      await reply(
        T('game.g18') +
        T('game.g19', { nama: nama }) +
        T('game.g35', { v: session.soal, v2: session.jawaban }) +
        `${r.emoji} +${r.amount} ${r.label}`
      );
    } else if (sim >= 0.65) {
      await client.message.send(jid, { text: T('game.g21'), quoted: msg });
    } else {
      await react('❌');
    }
    return true;
  }
  // ── TEBAKANIME: deteksi jawaban teks bebas ────────────────────────────────
  if (activeGame === 'tebakanime' && teksUser && !isCmd) {
    const session   = tebakAnimeStore.get(jid);
    const teksLower = teksUser.toLowerCase().trim();
    const jawaban   = session.jawaban.toLowerCase().trim();
    const jawabanBersih = jawaban.replace(/\s*\(.*?\)\s*/g, '').trim();
    const sim1 = similarity(teksLower, jawaban);
    const sim2 = similarity(teksLower, jawabanBersih);
    const sim  = Math.max(sim1, sim2);
    console.log(`[TEBAKANIME] teks="${teksLower}" jawaban="${jawaban}" sim=${sim.toFixed(2)}`);
    if (teksLower === jawaban || teksLower === jawabanBersih || sim >= 0.85) {
      clearTimeout(session.timer);
      tebakAnimeStore.delete(jid);
      const r    = await giveReward(botData.id, sender, 200, 500);
      const nama = ctx.pushName || sender.split('@')[0];
      await reply(
        T('game.g18') +
        T('game.g36', { nama: nama }) +
        T('game.g37', { v: session.jawaban }) +
        `${r.emoji} +${r.amount} ${r.label}\n\n` +
        T('game.g38', { v: session.score, v2: session.tipe, v3: session.tahunRilis })
      );
    } else if (sim >= 0.65) {
      await client.message.send(jid, { text: T('game.g21'), quoted: msg });
    } else {
      await react('❌');
    }
    return true;
  }
  // ── TEBAKARTIS: deteksi jawaban teks bebas ───────────────────────────────
  if (activeGame === 'tebakartis' && teksUser && !isCmd) {
    const session   = tebakArtisStore.get(jid);
    const teksLower = namaPolos(teksUser);
    const jawaban   = namaPolos(session.nama);
    const sim       = similarity(teksLower, jawaban);
    console.log(`[TEBAKARTIS] teks="${teksLower}" jawaban="${jawaban}" sim=${sim.toFixed(2)}`);
    if (teksLower === jawaban || sim >= 0.85) {
      clearTimeout(session.timer);
      tebakArtisStore.delete(jid);
      const r    = await giveReward(botData.id, sender, 200, 500);
      const nama = ctx.pushName || sender.split('@')[0];
      await reply(
        T('game.g18') +
        T('game.g36', { nama: nama }) +
        T('game.g39', { v: session.nama }) +
        `${r.emoji} +${r.amount} ${r.label}` +
        (session.lagu?.length ? `\n\n💽 _${session.lagu.slice(0, 2).join(' • ')}_` : '')
      );
    } else if (sim >= 0.65) {
      await client.message.send(jid, { text: T('game.g21'), quoted: msg });
    } else {
      await react('❌');
    }
    return true;
  }
  // ── TEBAKFILM: deteksi jawaban teks bebas ────────────────────────────────
  if (activeGame === 'tebakfilm' && teksUser && !isCmd) {
    const session   = tebakFilmStore.get(jid);
    const teksLower = judulPolos(teksUser);
    const jawaban   = judulPolos(session.judul);
    const sim       = similarity(teksLower, jawaban);
    console.log(`[TEBAKFILM] teks="${teksLower}" jawaban="${jawaban}" sim=${sim.toFixed(2)}`);
    if (teksLower === jawaban || sim >= 0.85) {
      clearTimeout(session.timer);
      tebakFilmStore.delete(jid);
      const r    = await giveReward(botData.id, sender, 200, 500);
      const nama = ctx.pushName || sender.split('@')[0];
      await reply(
        T('game.g18') +
        T('game.g36', { nama: nama }) +
        T('game.g40', { v: session.judul }) +
        `${r.emoji} +${r.amount} ${r.label}` +
        (session.tahun || session.genre || session.sutradara
          ? `\n\n📅 ${[session.tahun, session.genre, session.sutradara].filter(Boolean).join(' | ')}`
          : '')
      );
    } else if (sim >= 0.65) {
      await client.message.send(jid, { text: T('game.g21'), quoted: msg });
    } else {
      await react('❌');
    }
    return true;
  }
  // ── TEBAKBENDERA: deteksi jawaban teks bebas ──────────────────────────────
  if (activeGame === 'tebakbendera' && teksUser && !isCmd) {
    const session   = tebakBenderaStore.get(jid);
    const teksLower = teksUser.toLowerCase().trim();
    const jawaban   = session.nama.toLowerCase().trim();
    const sim       = similarity(teksLower, jawaban);
    console.log(`[TEBAKBENDERA] teks="${teksLower}" jawaban="${jawaban}" sim=${sim.toFixed(2)}`);
    if (teksLower === jawaban || sim >= 0.85) {
      clearTimeout(session.timer);
      tebakBenderaStore.delete(jid);
      const r    = await giveReward(botData.id, sender, 150, 350);
      const nama = ctx.pushName || sender.split('@')[0];
      await reply(
        T('game.g18') +
        T('game.g36', { nama: nama }) +
        T('game.g41', { v: session.bendera, v2: session.nama }) +
        `${r.emoji} +${r.amount} ${r.label}`
      );
    } else if (sim >= 0.65) {
      await client.message.send(jid, { text: T('game.g21'), quoted: msg });
    } else {
      await react('❌');
    }
    return true;
  }

  // ── TEBAKCHARA: deteksi jawaban teks bebas ────────────────────────────────
  if (activeGame === 'tebakchara' && teksUser && !isCmd) {
    const session   = tebakCharaStore.get(jid);
    const teksLower = teksUser.toLowerCase().trim();
    // jawaban format "Lastname, Firstname" — coba juga "Firstname Lastname"
    const jawabanAsli  = session.name.toLowerCase().trim();
    const jawabanBalik = jawabanAsli.includes(',')
      ? jawabanAsli.split(',').map(s => s.trim()).reverse().join(' ')
      : jawabanAsli;
    const sim1 = similarity(teksLower, jawabanAsli);
    const sim2 = similarity(teksLower, jawabanBalik);
    const sim  = Math.max(sim1, sim2);
    console.log(`[TEBAKCHARA] teks="${teksLower}" jawaban="${jawabanAsli}" sim=${sim.toFixed(2)}`);
    if (teksLower === jawabanAsli || teksLower === jawabanBalik || sim >= 0.85) {
      clearTimeout(session.timer);
      tebakCharaStore.delete(jid);
      const r    = await giveReward(botData.id, sender, 200, 450);
      const nama = ctx.pushName || sender.split('@')[0];
      await reply(
        T('game.g18') +
        T('game.g36', { nama: nama }) +
        T('game.g42', { v: session.name }) +
        `${r.emoji} +${r.amount} ${r.label}\n\n` +
        T('game.g43', { v: session.anime[0] || '-' })
      );
    } else if (sim >= 0.65) {
      await client.message.send(jid, { text: T('game.g21'), quoted: msg });
    } else {
      await react('❌');
    }
    return true;
  }

  // ── TEBAKGAMBAR: deteksi jawaban teks bebas (fuzzy, sama kaya sodara-sodaranya) ──
  if (activeGame === 'tebakgambar' && teksUser && !isCmd) {
    const session   = tebakGambarStore.get(jid);
    if (!session) return false;   // soal udah kedaluwarsa — biarin lewat biasa
    const teksLower = teksUser.toLowerCase().trim();
    const jawaban   = session.jawaban.toLowerCase().trim();
    const sim       = similarity(teksLower, jawaban);
    console.log(`[TEBAKGAMBAR] teks="${teksLower}" jawaban="${jawaban}" sim=${sim.toFixed(2)}`);
    if (teksLower === jawaban || sim >= 0.85) {
      clearTimeout(session.timer);
      tebakGambarStore.delete(jid);
      const r    = await giveReward(botData.id, sender, 150, 350);
      const nama = ctx.pushName || sender.split('@')[0];
      await reply(
        T('game.g18') +
        T('game.g36', { nama: nama }) +
        T('game.g44', { v: session.jawaban, v2: session.index }) +
        `${r.emoji} +${r.amount} ${r.label}`
      );
    } else if (sim >= 0.65) {
      await client.message.send(jid, { text: T('game.g21'), quoted: msg });
    } else {
      await react('❌');
    }
    return true;
  }


  // ── MORSE: deteksi jawaban teks bebas ─────────────────────────────────────
  if (activeGame === 'morse' && teksUser && !isCmd) {
    const session = morseStore.get(jid);
    if (!session) return false;   // sesi udah kedaluwarsa — biarin lewat biasa
    // Cuma anggap tebakan kalau isinya huruf semua & pendek — biar chat biasa
    // nggak di-react ❌ tiap kali ada yang ngobrol di grup.
    if (!/^[a-zA-Z ]+$/.test(teksUser) || teksUser.length > 20) return false;
    const teks    = teksUser.toLowerCase().replace(/\s+/g, ' ').trim();
    const jawaban = session.kata.toLowerCase();
    const sim     = similarity(teks, jawaban);
    console.log(`[MORSE] teks="${teks}" jawaban="${jawaban}" sim=${sim.toFixed(2)}`);
    if (teks === jawaban || sim >= 0.85) {
      clearTimeout(session.timer);
      morseStore.delete(jid);
      const h     = (await bagiHadiah(db, botData.id, [sender]))[0];
      const nama  = ctx.pushName || sender.split('@')[0];
      const hadiah = h
        ? `💰 +${h.money} money · ⭐ +${h.xp} XP` +
          (h.naik ? T('game.g24', { v: h.level }) : '') +
          (h.energi ? ` · ⚡ +${h.energi}` : '')
        : T('game.g25');
      await reply(
        '✅ *BENAR!*\n\n' +
        '👤 ' + nama + '\n' +
        '📡 `' + session.sandi + '`\n' +
        '💬 Jawaban: *' + session.kata + '*\n' +
        hadiah
      );
    } else if (sim >= 0.65) {
      await client.message.send(jid, { text: '🤏 Hampir! Hurufnya cuma beda sedikit, coba lagi.', quoted: msg });
    } else {
      await react('❌');
    }
    return true;
  }

  // ── GAME API: deteksi jawaban teks bebas ───────────────────────────────────
  const apiGameAktif = gameApiDari(activeGame);
  if (apiGameAktif && teksUser && !isCmd) {
    const session = sharedStore.get(jid);
    if (!session) return false;
    const teksLower = teksUser.toLowerCase().replace(/\s+/g, ' ').trim();
    const jawaban = String(session.jawaban || '').toLowerCase().trim();
    const jawabanBersih = jawaban.replace(/\s*\(.*?\)\s*/g, '').trim();
    const sim = Math.max(similarity(teksLower, jawaban), similarity(teksLower, jawabanBersih));
    console.log(`[${apiGameAktif.toUpperCase()}] teks="${teksLower}" jawaban="${jawaban}" sim=${sim.toFixed(2)}`);
    if (teksLower === jawaban || teksLower === jawabanBersih || sim >= 0.85) {
      clearTimeout(session.timer);
      sharedStore.delete(jid);
      const r = await giveReward(botData.id, sender, 150, 350);
      const nama = ctx.pushName || sender.split('@')[0];
      await reply(
        T('game.g18') +
        `👤 ${nama}\n` +
        `💬 Jawaban: *${session.jawaban}*\n` +
        `${r.emoji} +${r.amount} ${r.label}`
      );
    } else if (sim >= 0.65) {
      await client.message.send(jid, { text: T('game.g21'), quoted: msg });
    } else {
      await react('❌');
    }
    return true;
  }

  // ── GAME API: mulai game ───────────────────────────────────────────────────
  const apiGame = gameApiDari(command);
  if (apiGame) {
    const cfg = GAME_API[apiGame];
    if (activeGame === apiGame) {
      const s = sharedStore.get(jid);
      await reply(`❓ ${s.soal}\n\nKetik jawabanmu atau *${p}nyerah* untuk skip.`);
      return true;
    }
    if (activeGame) {
      await reply(
        T('game.g46', { activeGame: activeGame }) +
        (sharedStore.dbBacked(jid)
          ? T('game.g47', { v: cmdBatal(activeGame) })
          : T('game.g48', { p: p }))
      );
      return true;
    }
    try {
      const axios = require('axios');
      await react(cfg.emoji);
      const { data } = await axios.get(`${process.env.BASE_API}api/game/${cfg.slug}`, {
        headers: { 'X-API-Key': process.env.KEY_API },
        timeout: 15000,
      });
      const soal = hasilApi(data).soal;
      const jawaban = hasilApi(data).jawaban;
      if (!soal || !jawaban) throw new Error(T('game.g49'));

      const caption =
        `🎮 *${cfg.judul}*\n\n` +
        `❓ ${soal}\n\n` +
        `┌─────────────────\n` +
        T('game.g7', { v: TIMEOUT_MS / 1000 }) +
        `│ 🏳️ Skip: ketik *${p}nyerah*\n` +
        `└─────────────────`;

      await reply(caption);

      const timer = setTimeout(async () => {
        if (sharedStore.has(jid) && sharedStore.get(jid).game === apiGame) {
          sharedStore.delete(jid);
          try {
            await client.message.send(jid, `⏰ *Waktu habis!*\n\n💬 Jawaban: *${jawaban}*`);
          } catch { /* non-critical */ }
        }
      }, TIMEOUT_MS);

      sharedStore.set(jid, { game: apiGame, soal, jawaban, timer, starter: sender });
    } catch (e) {
      await react('❌');
      await reply(T('game.g52', { v: rapikanError(e) }));
    }
    return true;
  }

  switch (command) {

    // ── asahotak — mulai game ──────────────────────────────────────────────────
    case 'asahotak': {
      if (activeGame === 'asahotak') {
        const s = asahotakStore.get(jid);
        await reply(T('game.g45', { v: s.soal, p: p }));
        return true;
      } else if (activeGame) {
        await reply(
          T('game.g46', { activeGame: activeGame }) +
          (sharedStore.dbBacked(jid)
            ? T('game.g47', { v: cmdBatal(activeGame) })
            : T('game.g48', { p: p }))
        );
        return true;
      }

      try {
        const axios = require('axios');
        await react('🧠');

        const { data } = await axios.get(`${process.env.BASE_API}api/game/asahotak`, {
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 15000,
        });

        const soal    = hasilApi(data).soal;
        const jawaban = hasilApi(data).jawaban;
        if (!soal || !jawaban) throw new Error(T('game.g49'));

        const caption =
          T('game.g50') +
          `❓ ${soal}\n\n` +
          `┌─────────────────\n` +
          T('game.g7', { v: TIMEOUT_MS / 1000 }) +
          T('game.g9', { p: p }) +
          T('game.g10', { p: p }) +
          `└─────────────────`;

        const sentMsg = await reply(caption);
        const msgId   = sentMsg?.key?.id || sentMsg?.id || `asahotak_${Date.now()}`;

        const timer = setTimeout(async () => {
          if (asahotakStore.has(jid)) {
            asahotakStore.delete(jid);
            try {
              await client.message.send(jid, T('game.g51', { jawaban: jawaban }));
            } catch { /* non-critical */ }
          }
        }, TIMEOUT_MS);

        asahotakStore.set(jid, { soal, jawaban, msgId, timer, hintUsed: false, starter: sender });

      } catch (e) {
        await react('❌');
        await reply(T('game.g52', { v: rapikanError(e) }));
      }
      return true;
    }

    // ── clue — bantuan universal untuk semua game aktif ─────────────────────
    case 'clue': {
      if (!activeGame) {
        await reply(T('game.g53'));
        return true;
      }

      // petak umpet — clue bertingkat (maks 3)
      if (activeGame === 'petak') {
        const s = petakStore.get(jid);
        if (s) {
          const maks = s.tempat.clue.length;
          if (s.clueShown >= maks) {
            await reply(`🔍 Clue sudah habis (${maks}/${maks}). Tinggal tebak, atau \`.nyerah\`.`);
            return true;
          }
          const clue = s.tempat.clue[s.clueShown];
          s.clueShown++;
          await reply(
            `🔍 *CLUE ${s.clueShown}/${maks}*\n\n${clue}\n\n` +
            `_Sisa clue: ${maks - s.clueShown} — ketik nama tempatnya kalau sudah tau._`
          );
          return true;
        }
      }

      // asahotak — sembunyikan konsonan (sama seperti .clue)
      if (activeGame === 'asahotak') {
        const s = asahotakStore.get(jid);
        s.hintUsed = true;
        const clue = s.jawaban.replace(/[bcdfghjklmnpqrstvwxyz]/gi, '_');
        await reply(T('game.g54', { clue: clue }));
        return true;
      }

      // caklontong — sembunyikan vokal dari jawaban
      if (activeGame === 'caklontong') {
        const s    = clStore.get(jid);
        const clue = s.answer.replace(/[aiueo]/gi, '_');
        await reply(T('game.g55', { clue: clue }));
        return true;
      }

      // family100 — huruf pertama setiap jawaban yang belum ditemukan
      if (activeGame === 'family100') {
        const s    = f100Store.get(jid);
        const clue = s.sisa.map((j, i) => `• ${j[0].toUpperCase()}${'_'.repeat(j.length - 1)}`).join('\n');
        await reply(T('game.g56', { clue: clue }));
        return true;
      }

      // fisika/kuisislami/math — eliminasi 1 pilihan salah (50/50)
      if (activeGame === 'fisika' || activeGame === 'kuisislami' || activeGame === 'math') {
        const store   = activeGame === 'fisika' ? fisikaStore : activeGame === 'kuisislami' ? islamiStore : mathStore;
        const s       = store.get(jid);
        const huruf   = ['A', 'B', 'C', 'D'];
        // Kumpulkan pilihan salah
        const salah   = huruf.filter(h => h !== s.jawabanHuruf);
        // Eliminasi satu secara random
        const elim    = salah[Math.floor(Math.random() * salah.length)];
        const sisa    = huruf.filter(h => h !== elim);
        const teks    = sisa.map((h, i) => `${h}. ${s.pilihan[huruf.indexOf(h)]}`).join('\n');
        await reply(T('game.g57', { elim: elim, teks: teks }));
        return true;
      }

      // morse — buka huruf depan, makin sering makin kebuka
      if (activeGame === 'morse') {
        const s = morseStore.get(jid);
        if (s) {
          const n    = Math.min(s.kata.length, 2 + s.clueShown);
          s.clueShown++;
          const pola = s.kata.split(' ')
            .map(w => w.split('').map((c, i) => (i < n ? c : '_')).join(' '))
            .join('   /   ');
          await reply(
            '🔍 *CLUE MORSE*\n\n' +
            '`' + pola + '`\n\n' +
            '_Balas katanya, atau `' + p + 'nyerah`._'
          );
          return true;
        }
      }

      // siapakahaku — reveal huruf pertama dan terakhir
      if (activeGame === 'siapakahaku') {
        const s    = siapakahakuStore.get(jid);
        const kata = s.jawaban.split(' ').map(w =>
          w.length <= 2 ? w : `${w[0]}${'_'.repeat(w.length - 2)}${w[w.length - 1]}`
        ).join(' ');
        await reply(T('game.g58', { kata: kata }));
        return true;
      }

      // singkatan — reveal huruf pertama setiap kata kepanjangan
      if (activeGame === 'singkatan') {
        const s    = singkatanStore.get(jid);
        const clue = s.kepanjangan.split(' ').map(w => `${w[0]}${'_'.repeat(w.length - 1)}`).join(' ');
        await reply(T('game.g59', { clue: clue }));
        return true;
      }

      // susunkata — reveal posisi 2 huruf yang benar
      if (activeGame === 'susunkata') {
        const s      = susunKataStore.get(jid);
        const jaw    = s.jawaban.toUpperCase();
        // Pilih 2 posisi random untuk di-reveal
        const posisi = [];
        while (posisi.length < Math.min(2, jaw.length)) {
          const p = Math.floor(Math.random() * jaw.length);
          if (!posisi.includes(p)) posisi.push(p);
        }
        const clue = jaw.split('').map((h, i) => posisi.includes(i) ? h : '_').join('');
        await reply(T('game.g60', { clue: clue }));
        return true;
      }

      // tebakanime — reveal studio + tahun rilis
      if (activeGame === 'tebakanime') {
        const s = tebakAnimeStore.get(jid);
        await reply(T('game.g61', { v: s.studio, v2: s.tahunRilis, v3: s.tipe }));
        return true;
      }

      // tebakartis — reveal huruf awal nama + 1 lagu
      if (activeGame === 'tebakartis') {
        const s = tebakArtisStore.get(jid);
        const pola = String(s.nama).split(' ').map(w => `${w[0]}${'_'.repeat(Math.max(w.length - 1, 0))}`).join(' ');
        await reply(
          T('game.g62') +
          T('game.g63', { v: s.petunjuk || pola, v2: String(s.nama).replace(/[\s]/g, '').length }) +
          (s.tahun ? T('game.g64', { v: s.tahun }) : '') +
          (s.lagu?.length ? T('game.g65', { v: s.lagu[0] }) : '')
        );
        return true;
      }

      // tebakfilm — reveal huruf awal judul + tahun
      if (activeGame === 'tebakfilm') {
        const s = tebakFilmStore.get(jid);
        const pola = String(s.judul).split(' ').map(w =>
          /^[a-z0-9]/i.test(w) ? `${w[0]}${'_'.repeat(Math.max(w.length - 1, 0))}` : w
        ).join(' ');
        await reply(
          T('game.g66') +
          `🔤 \`${pola}\`\n` +
          (s.tahun ? T('game.g12', { v: s.tahun }) : '') +
          (s.genre ? ` | 🎭 ${s.genre}` : '') +
          (s.sutradara ? T('game.g67', { v: s.sutradara }) : '') +
          (!s.tahun && !s.genre && !s.sutradara ? T('game.g68') : '')
        );
        return true;
      }

      // tebakbendera — reveal huruf pertama nama negara
      if (activeGame === 'tebakbendera') {
        const s    = tebakBenderaStore.get(jid);
        const clue = s.nama.split(' ').map(w => `${w[0]}${'_'.repeat(w.length - 1)}`).join(' ');
        await reply(T('game.g69', { v: s.bendera, clue: clue }));
        return true;
      }

      // tebakchara — reveal jumlah karakter dalam nama
      if (activeGame === 'tebakchara') {
        const s    = tebakCharaStore.get(jid);
        const clue = s.name.split(',').map(w => w.trim()).map(w =>
          `${w[0]}${'_'.repeat(w.length - 1)}`
        ).join(', ');
        await reply(T('game.g70', { clue: clue, v: s.anime[0] || '-' }));
        return true;
      }

      // tebakgambar — reveal jumlah kata (spasi dipertahankan biar kebaca)
      if (activeGame === 'tebakgambar') {
        const s = tebakGambarStore.get(jid);
        if (!s) { await reply(T('game.g71')); return true; }
        const pet = s.jawaban.split(' ').map(w => `${w[0]}${'_'.repeat(w.length - 1)}`).join(' ');
        await reply(T('game.g72', { pet: pet, v: s.jawaban.replace(/[^\s]/g, '_'), v2: s.jawaban.length }));
        return true;
      }

      await reply(T('game.g73', { activeGame: activeGame }));
      return true;
    }

    // ── caklontong — mulai game ───────────────────────────────────────────────
    // ── petak umpet — mulai game ──────────────────────────────────────────────
    case 'petak':
    case 'umpet': {
      if (activeGame === 'petak') {
        await reply(`🙈 Ronde petak umpet masih jalan, aku masih ngumpet.\nKetik nama tempatnya, atau \`${p}clue\` buat hint.`);
        return true;
      } else if (activeGame) {
        await reply(
          T('game.g46', { activeGame: activeGame }) +
          (sharedStore.dbBacked(jid)
            ? T('game.g47', { v: cmdBatal(activeGame) })
            : T('game.g48', { p: p }))
        );
        return true;
      }

      const tempat = PETAK_TEMPAT[Math.floor(Math.random() * PETAK_TEMPAT.length)];
      const timer  = setTimeout(async () => {
        if (petakStore.has(jid)) {
          petakStore.delete(jid);
          try {
            await client.message.send(jid, {
              text: `⏰ *Waktu habis!* Aku keluar dari persembunyian.\n\n` +
                `Aku tadi ngumpet di *${tempat.nama}* ${tempat.emoji}\n\n` +
                `Main lagi: \`${p}petak\``,
            });
          } catch { /* non-critical */ }
        }
      }, 120000);

      petakStore.set(jid, { tempat, clueShown: 0, timer, starter: sender });
      await react('🙈');
      await reply(
        `🙈 *PETAK UMPET* ${tempat.emoji}\n\n` +
        `Aku ngumpet di salah satu tempat. Tebak di mana!\n` +
        `Ketik nama tempatnya langsung (contoh: *dapur*).\n\n` +
        `┌─────────────────\n` +
        `⏱️ Waktu: *120 detik*\n` +
        `🔍 Buntu? \`${p}clue\` (maks ${tempat.clue.length}x, hadiah makin kecil)\n` +
        `🏳️ Menyerah? \`${p}nyerah\`\n` +
        `└─────────────────`
      );
      return true;
    }

    case 'caklontong': {
      if (activeGame === 'caklontong') {
        const s = clStore.get(jid);
        await reply(T('game.g74', { v: s.question, p: p }));
        return true;
      } else if (activeGame) {
        await reply(
          T('game.g46', { activeGame: activeGame }) +
          (sharedStore.dbBacked(jid)
            ? T('game.g47', { v: cmdBatal(activeGame) })
            : T('game.g48', { p: p }))
        );
        return true;
      }

      try {
        const axios = require('axios');
        await react('😂');

        const { data } = await axios.get(`${process.env.BASE_API}api/game/caklontong`, {
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 15000,
        });

        const question = hasilApi(data).question;
        const answer   = hasilApi(data).answer;
        const detail   = hasilApi(data).detail || '';
        if (!question || !answer) throw new Error(T('game.g49'));

        const caption =
          T('game.g75') +
          `❓ ${question}\n\n` +
          `┌─────────────────\n` +
          T('game.g7', { v: TIMEOUT_MS / 1000 }) +
          T('game.g76', { p: p }) +
          `└─────────────────\n\n` +
          T('game.g77');

        await reply(caption);

        const timer = setTimeout(async () => {
          if (clStore.has(jid)) {
            const s = clStore.get(jid);
            clStore.delete(jid);
            await rewardParticipants(botData.id, s.participants);
            const jumlah = s.participants.size;
            try {
              await client.message.send(jid,
                T('game.g78') +
                T('game.g79', { v: s.question }) +
                T('game.g80', { v: s.answer }) +
                `📖 _${s.detail}_\n\n` +
                (jumlah > 0
                  ? T('game.g81', { jumlah: jumlah })
                  : T('game.g82'))
              );
            } catch { /* non-critical */ }
          }
        }, TIMEOUT_MS);

        clStore.set(jid, { question, answer, detail, timer, participants: new Set(), starter: sender });

      } catch (e) {
        await react('❌');
        await reply(T('game.g52', { v: rapikanError(e) }));
      }
      return true;
    }

    // ── family100 — mulai game ────────────────────────────────────────────────
    case 'family100': {
      if (activeGame === 'family100') {
        const s     = f100Store.get(jid);
        const board = buildBoard(s.jawaban, s.found);
        await reply(T('game.g83', { v: s.soal, board: board, p: p }));
        return true;
      } else if (activeGame) {
        await reply(
          T('game.g46', { activeGame: activeGame }) +
          (sharedStore.dbBacked(jid)
            ? T('game.g47', { v: cmdBatal(activeGame) })
            : T('game.g48', { p: p }))
        );
        return true;
      }

      try {
        const axios = require('axios');
        await react('👨‍👩‍👧‍👦');

        const { data } = await axios.get(`${process.env.BASE_API}api/game/family100`, {
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 15000,
        });

        const soal    = hasilApi(data).soal;
        const jawaban = hasilApi(data).jawaban;
        if (!soal || !Array.isArray(jawaban) || jawaban.length === 0)
          throw new Error(T('game.g49'));

        const jawabanUniq = [...new Set(jawaban)];
        const boardAwal   = jawabanUniq.map((_, i) => `${i + 1}. ____`).join('\n');

        const caption =
          T('game.g84') +
          `❓ ${soal}\n\n` +
          `${boardAwal}\n\n` +
          `┌─────────────────\n` +
          T('game.g7', { v: TIMEOUT_F100_MS / 1000 }) +
          T('game.g9', { p: p }) +
          T('game.g10', { p: p }) +
          `└─────────────────\n\n` +
          T('game.g85');

        await reply(caption);

        const timer = setTimeout(async () => {
          if (f100Store.has(jid)) {
            const s     = f100Store.get(jid);
            const board = buildBoard(s.jawaban, s.found);
            f100Store.delete(jid);
            try {
              await client.message.send(jid,
                T('game.g78') +
                T('game.g31', { v: s.soal }) +
                `${board}\n\n` +
                (s.sisa.length > 0
                  ? T('game.g86', { v: s.sisa.map(j => `• ${j}`).join('\n') })
                  : T('game.g87'))
              );
            } catch { /* non-critical */ }
          }
        }, TIMEOUT_F100_MS);

        f100Store.set(jid, {
          soal,
          jawaban:  jawabanUniq,
          sisa:     [...jawabanUniq],
          found:    new Map(),
          timer,
          starter:  sender,
        });

      } catch (e) {
        await react('❌');
        await reply(T('game.g52', { v: rapikanError(e) }));
      }
      return true;
    }

    // ── fisika — mulai game pilgan ────────────────────────────────────────────
    case 'fisika': {
      if (activeGame === 'fisika') {
        const s = fisikaStore.get(jid);
        await reply(T('game.g88', { v: s.soal, p: p }));
        return true;
      } else if (activeGame) {
        await reply(
          T('game.g46', { activeGame: activeGame }) +
          (sharedStore.dbBacked(jid)
            ? T('game.g47', { v: cmdBatal(activeGame) })
            : T('game.g48', { p: p }))
        );
        return true;
      }

      try {
        const axios = require('axios');
        await react('⚛️');

        const { data } = await axios.get(`${process.env.BASE_API}api/game/fisika`, {
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 15000,
        });

        const soal      = hasilApi(data).soal;
        const pilihan   = hasilApi(data).pilihan;
        const jawaban   = hasilApi(data).jawaban;
        const deskripsi = hasilApi(data).deskripsi || '';
        const level     = hasilApi(data).level || 'medium';
        if (!soal || !Array.isArray(pilihan) || !jawaban) throw new Error(T('game.g49'));

        const { jawabanHuruf, pilihanTeks } = parsePilgan(pilihan, jawaban);
        const levelEmoji = level === 'hard' ? '🔴' : level === 'medium' ? '🟡' : '🟢';

        const caption =
          T('game.g89') +
          T('game.g90', { levelEmoji: levelEmoji, v: level.toUpperCase() }) +
          `❓ ${soal}\n\n` +
          `${pilihanTeks}\n\n` +
          `┌─────────────────\n` +
          T('game.g7', { v: TIMEOUT_FISIKA / 1000 }) +
          T('game.g91') +
          T('game.g9', { p: p }) +
          T('game.g10', { p: p }) +
          `└─────────────────`;

        await reply(caption);

        const timer = setTimeout(async () => {
          if (fisikaStore.has(jid)) {
            fisikaStore.delete(jid);
            try {
              await client.message.send(jid,
                T('game.g78') +
                T('game.g92', { jawabanHuruf: jawabanHuruf, jawaban: jawaban }) +
                `📖 _${deskripsi}_`
              );
            } catch { /* non-critical */ }
          }
        }, TIMEOUT_FISIKA);

        fisikaStore.set(jid, { soal, pilihan, jawaban, jawabanHuruf, deskripsi, level, timer, starter: sender });

      } catch (e) {
        await react('❌');
        await reply(T('game.g52', { v: rapikanError(e) }));
      }
      return true;
    }

    // ── math — mulai game pilgan ──────────────────────────────────────────────
    case 'math': {
      if (activeGame === 'math') {
        const s = mathStore.get(jid);
        await reply(T('game.g93', { v: s.soal, p: p }));
        return true;
      } else if (activeGame) {
        await reply(
          T('game.g46', { activeGame: activeGame }) +
          (sharedStore.dbBacked(jid)
            ? T('game.g47', { v: cmdBatal(activeGame) })
            : T('game.g48', { p: p }))
        );
        return true;
      }

      try {
        const axios = require('axios');
        await react('🔢');

        const { data } = await axios.get(`${process.env.BASE_API}api/game/math`, {
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 15000,
        });

        const soal      = hasilApi(data).soal;
        const pilihan   = hasilApi(data).jawabanGanda;
        const jawaban   = hasilApi(data).jawaban;
        const deskripsi = hasilApi(data).deskripsi || '';
        const level     = hasilApi(data).level || 'medium';
        if (!soal || !Array.isArray(pilihan) || !jawaban) throw new Error(T('game.g49'));

        const { jawabanHuruf, pilihanTeks } = parsePilgan(pilihan, jawaban);
        const levelEmoji = level === 'hard' ? '🔴' : level === 'medium' ? '🟡' : '🟢';

        const caption =
          T('game.g94') +
          T('game.g90', { levelEmoji: levelEmoji, v: level.toUpperCase() }) +
          `❓ ${soal}\n\n` +
          `${pilihanTeks}\n\n` +
          `┌─────────────────\n` +
          T('game.g7', { v: TIMEOUT_FISIKA / 1000 }) +
          T('game.g91') +
          T('game.g9', { p: p }) +
          T('game.g10', { p: p }) +
          `└─────────────────`;

        await reply(caption);

        const timer = setTimeout(async () => {
          if (mathStore.has(jid)) {
            mathStore.delete(jid);
            try {
              await client.message.send(jid,
                T('game.g78') +
                T('game.g92', { jawabanHuruf: jawabanHuruf, jawaban: jawaban }) +
                `📖 _${deskripsi}_`
              );
            } catch { /* non-critical */ }
          }
        }, TIMEOUT_FISIKA);

        mathStore.set(jid, { soal, pilihan, jawaban, jawabanHuruf, deskripsi, level, timer, starter: sender });

      } catch (e) {
        await react('❌');
        await reply(T('game.g52', { v: rapikanError(e) }));
      }
      return true;
    }

    // ── morse — mulai tebak kata dari sandi Morse ─────────────────────────────
    case 'morse':
    case 'tebakmorse': {
      if (activeGame === 'morse') {
        const s = morseStore.get(jid);
        await reply(
          '📡 *SOAL MORSE MASIH AKTIF*\n\n' +
          '```' + s.sandi + '```\n\n' +
          'Balas kata jawabannya, atau *' + p + 'nyerah* buat skip.'
        );
        return true;
      } else if (activeGame) {
        await reply(
          T('game.g46', { activeGame: activeGame }) +
          (sharedStore.dbBacked(jid)
            ? T('game.g47', { v: cmdBatal(activeGame) })
            : T('game.g48', { p: p }))
        );
        return true;
      }

      await react('📡');
      const pilih = BANK_MORSE[Math.floor(Math.random() * BANK_MORSE.length)];
      const kata  = pilih.kata.toUpperCase();
      const sandi = morseDari(kata);

      const timer = setTimeout(async () => {
        if (!morseStore.has(jid)) return;
        morseStore.delete(jid);
        try {
          await client.message.send(jid,
            '⏰ *Waktu habis!*\n\n' +
            'Jawabannya: *' + kata + '*\n' +
            '📡 `' + sandi + '`'
          );
        } catch { /* non-critical */ }
      }, TIMEOUT_MORSE_MS);

      morseStore.set(jid, { kata, sandi, clueShown: 0, timer, starter: sender });

      await reply(
        '📡 *TEBAK KATA MORSE*\n\n' +
        '```' + sandi + '```\n\n' +
        'Balas langsung kata jawabannya (tanpa prefix).\n' +
        '💡 *' + p + 'clue* buka sebagian huruf · *' + p + 'nyerah* menyerah\n' +
        '⏱️ ' + (TIMEOUT_MORSE_MS / 1000) + ' detik'
      );
      return true;
    }

    // ── kuisislami — mulai game pilgan ────────────────────────────────────────
    case 'kuisislami': {      if (activeGame === 'kuisislami') {
        const s = islamiStore.get(jid);
        await reply(T('game.g95', { v: s.soal, p: p }));
        return true;
      } else if (activeGame) {
        await reply(
          T('game.g46', { activeGame: activeGame }) +
          (sharedStore.dbBacked(jid)
            ? T('game.g47', { v: cmdBatal(activeGame) })
            : T('game.g48', { p: p }))
        );
        return true;
      }

      try {
        const axios = require('axios');
        await react('🕌');

        const { data } = await axios.get(`${process.env.BASE_API}api/game/kuisislami`, {
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 15000,
        });

        const soal      = hasilApi(data).soal;
        const pilihan   = hasilApi(data).pilihan;
        const jawaban   = hasilApi(data).jawaban;
        const deskripsi = hasilApi(data).deskripsi || '';
        if (!soal || !Array.isArray(pilihan) || !jawaban) throw new Error(T('game.g49'));

        const { jawabanHuruf, pilihanTeks } = parsePilgan(pilihan, jawaban);

        const caption =
          T('game.g96') +
          `❓ ${soal}\n\n` +
          `${pilihanTeks}\n\n` +
          `┌─────────────────\n` +
          T('game.g7', { v: TIMEOUT_FISIKA / 1000 }) +
          T('game.g91') +
          T('game.g9', { p: p }) +
          T('game.g10', { p: p }) +
          `└─────────────────`;

        await reply(caption);

        const timer = setTimeout(async () => {
          if (islamiStore.has(jid)) {
            islamiStore.delete(jid);
            try {
              await client.message.send(jid,
                T('game.g78') +
                T('game.g92', { jawabanHuruf: jawabanHuruf, jawaban: jawaban }) +
                `📖 _${deskripsi}_`
              );
            } catch { /* non-critical */ }
          }
        }, TIMEOUT_FISIKA);

        islamiStore.set(jid, { soal, pilihan, jawaban, jawabanHuruf, deskripsi, timer, starter: sender });

      } catch (e) {
        await react('❌');
        await reply(T('game.g52', { v: rapikanError(e) }));
      }
      return true;
    }

    // ── siapakahaku — mulai game ──────────────────────────────────────────────
    case 'siapakahaku': {
      if (activeGame === 'siapakahaku') {
        const s = siapakahakuStore.get(jid);
        await reply(T('game.g97', { v: s.soal, p: p }));
        return true;
      } else if (activeGame) {
        await reply(
          T('game.g46', { activeGame: activeGame }) +
          (sharedStore.dbBacked(jid)
            ? T('game.g47', { v: cmdBatal(activeGame) })
            : T('game.g48', { p: p }))
        );
        return true;
      }

      try {
        const axios = require('axios');
        await react('🕵️');

        const { data } = await axios.get(`${process.env.BASE_API}api/game/siapakahaku`, {
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 15000,
        });

        const soal    = hasilApi(data).soal;
        const jawaban = hasilApi(data).jawaban;
        if (!soal || !jawaban) throw new Error(T('game.g49'));

        const caption =
          T('game.g98') +
          `❓ ${soal}\n\n` +
          `┌─────────────────\n` +
          T('game.g7', { v: TIMEOUT_MS / 1000 }) +
          T('game.g9', { p: p }) +
          T('game.g10', { p: p }) +
          `└─────────────────`;

        await reply(caption);

        const timer = setTimeout(async () => {
          if (siapakahakuStore.has(jid)) {
            siapakahakuStore.delete(jid);
            try {
              await client.message.send(jid, T('game.g99', { jawaban: jawaban }));
            } catch { /* non-critical */ }
          }
        }, TIMEOUT_MS);

        siapakahakuStore.set(jid, { soal, jawaban, timer, starter: sender });

      } catch (e) {
        await react('❌');
        await reply(T('game.g52', { v: rapikanError(e) }));
      }
      return true;
    }

    // ── singkatan — mulai game ────────────────────────────────────────────────
    case 'singkatan': {
      if (activeGame === 'singkatan') {
        const s = singkatanStore.get(jid);
        await reply(T('game.g100', { v: s.singkatan, p: p }));
        return true;
      } else if (activeGame) {
        await reply(
          T('game.g46', { activeGame: activeGame }) +
          (sharedStore.dbBacked(jid)
            ? T('game.g47', { v: cmdBatal(activeGame) })
            : T('game.g48', { p: p }))
        );
        return true;
      }

      try {
        const axios = require('axios');
        await react('🔤');

        const { data } = await axios.get(`${process.env.BASE_API}api/game/singkatan`, {
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 15000,
        });

        const singkatan    = hasilApi(data).singkatan;
        const kepanjangan  = hasilApi(data).kepanjangan;
        const deskripsi    = hasilApi(data).deskripsi || '';
        if (!singkatan || !kepanjangan) throw new Error(T('game.g49'));

        const caption =
          T('game.g101') +
          T('game.g102', { singkatan: singkatan }) +
          `┌─────────────────\n` +
          T('game.g7', { v: TIMEOUT_MS / 1000 }) +
          T('game.g9', { p: p }) +
          T('game.g10', { p: p }) +
          `└─────────────────`;

        await reply(caption);

        const timer = setTimeout(async () => {
          if (singkatanStore.has(jid)) {
            singkatanStore.delete(jid);
            try {
              await client.message.send(jid,
                T('game.g78') +
                T('game.g103', { singkatan: singkatan, kepanjangan: kepanjangan }) +
                `📖 _${deskripsi}_`
              );
            } catch { /* non-critical */ }
          }
        }, TIMEOUT_MS);

        singkatanStore.set(jid, { singkatan, kepanjangan, deskripsi, timer, starter: sender });

      } catch (e) {
        await react('❌');
        await reply(T('game.g52', { v: rapikanError(e) }));
      }
      return true;
    }

    // ── susunkata — mulai game ────────────────────────────────────────────────
    case 'susunkata': {
      if (activeGame === 'susunkata') {
        const s = susunKataStore.get(jid);
        await reply(T('game.g104', { v: s.soal, p: p }));
        return true;
      } else if (activeGame) {
        await reply(
          T('game.g46', { activeGame: activeGame }) +
          (sharedStore.dbBacked(jid)
            ? T('game.g47', { v: cmdBatal(activeGame) })
            : T('game.g48', { p: p }))
        );
        return true;
      }

      try {
        const axios = require('axios');
        await react('🔀');

        const { data } = await axios.get(`${process.env.BASE_API}api/game/susunkata`, {
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 15000,
        });

        const soal    = hasilApi(data).soal;
        const jawaban = hasilApi(data).jawaban;
        const tipe    = hasilApi(data).tipe || '';
        if (!soal || !jawaban) throw new Error(T('game.g49'));

        const caption =
          T('game.g105') +
          T('game.g106', { tipe: tipe }) +
          T('game.g107') +
          `*${soal}*\n\n` +
          `┌─────────────────\n` +
          T('game.g7', { v: TIMEOUT_MS / 1000 }) +
          T('game.g9', { p: p }) +
          T('game.g10', { p: p }) +
          `└─────────────────`;

        await reply(caption);

        const timer = setTimeout(async () => {
          if (susunKataStore.has(jid)) {
            susunKataStore.delete(jid);
            try {
              await client.message.send(jid,
                T('game.g78') +
                `💡 *${soal}* → *${jawaban}*`
              );
            } catch { /* non-critical */ }
          }
        }, TIMEOUT_MS);

        susunKataStore.set(jid, { soal, jawaban, tipe, timer, starter: sender });

      } catch (e) {
        await react('❌');
        await reply(T('game.g52', { v: rapikanError(e) }));
      }
      return true;
    }

    // ── tebakchara — mulai game ───────────────────────────────────────────────
    case 'tebakchara': {
      if (activeGame === 'tebakchara') {
        await reply(T('game.g108', { p: p }));
        return true;
      } else if (activeGame) {
        await reply(
          T('game.g46', { activeGame: activeGame }) +
          (sharedStore.dbBacked(jid)
            ? T('game.g47', { v: cmdBatal(activeGame) })
            : T('game.g48', { p: p }))
        );
        return true;
      }

      try {
        const axios = require('axios');
        await react('🎭');

        const { data } = await axios.get(`${process.env.BASE_API}api/game/tebakchara`, {
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 15000,
        });

        const name  = hasilApi(data).name;
        const image = hasilApi(data).image;
        const anime = hasilApi(data).anime || [];
        const desc  = hasilApi(data).desc || '';
        if (!name || !image) throw new Error(T('game.g49'));

        // Download + konversi ke JPEG
        const sharp     = require('sharp');
        const imgResp   = await axios.get(image, { responseType: 'arraybuffer', timeout: 15000 });
        const imgBuffer = await sharp(Buffer.from(imgResp.data)).jpeg({ quality: 90 }).toBuffer();

        const caption =
          T('game.g109') +
          (anime.length
            ? T('game.g110', { v: anime.slice(0, 2).join(', '), v2: anime.length > 2 ? `, +${anime.length - 2} lagi` : '' })
            : (desc ? `🎌 ${desc}\n\n` : '')) +
          T('game.g111') +
          `┌─────────────────\n` +
          T('game.g7', { v: TIMEOUT_MS / 1000 }) +
          T('game.g112') +
          T('game.g9', { p: p }) +
          T('game.g10', { p: p }) +
          `└─────────────────`;

        await client.message.send(jid, {
          type:     'image',
          media:    imgBuffer,
          mimetype: 'image/jpeg',
          caption,
        });

        const timer = setTimeout(async () => {
          if (tebakCharaStore.has(jid)) {
            tebakCharaStore.delete(jid);
            try {
              await client.message.send(jid, T('game.g113', { name: name }));
            } catch { /* non-critical */ }
          }
        }, TIMEOUT_MS);

        tebakCharaStore.set(jid, { name, image, anime, timer, starter: sender });

      } catch (e) {
        await react('❌');
        await reply(T('game.g52', { v: rapikanError(e) }));
      }
      return true;
    }

    // ── tebakbendera — mulai game ─────────────────────────────────────────────
    case 'tebakbendera': {
      if (activeGame === 'tebakbendera') {
        const s = tebakBenderaStore.get(jid);
        await reply(T('game.g114', { v: s.bendera, p: p }));
        return true;
      } else if (activeGame) {
        await reply(
          T('game.g46', { activeGame: activeGame }) +
          (sharedStore.dbBacked(jid)
            ? T('game.g47', { v: cmdBatal(activeGame) })
            : T('game.g48', { p: p }))
        );
        return true;
      }

      try {
        const axios = require('axios');
        await react('🌍');

        const { data } = await axios.get(`${process.env.BASE_API}api/game/tebakbendera`, {
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 15000,
        });

        const bendera = hasilApi(data).bendera;
        const nama    = hasilApi(data).nama;
        if (!bendera || !nama) throw new Error(T('game.g49'));

        const caption =
          T('game.g115') +
          `${bendera}\n\n` +
          T('game.g116') +
          `┌─────────────────\n` +
          T('game.g7', { v: TIMEOUT_MS / 1000 }) +
          T('game.g9', { p: p }) +
          T('game.g10', { p: p }) +
          `└─────────────────`;

        await reply(caption);

        const timer = setTimeout(async () => {
          if (tebakBenderaStore.has(jid)) {
            tebakBenderaStore.delete(jid);
            try {
              await client.message.send(jid, T('game.g117', { bendera: bendera, nama: nama }));
            } catch { /* non-critical */ }
          }
        }, TIMEOUT_MS);

        tebakBenderaStore.set(jid, { bendera, nama, timer, starter: sender });

      } catch (e) {
        await react('❌');
        await reply(T('game.g52', { v: rapikanError(e) }));
      }
      return true;
    }

    // ── tebakanime — mulai game ───────────────────────────────────────────────
    case 'tebakanime': {
      if (activeGame === 'tebakanime') {
        const s = tebakAnimeStore.get(jid);
        await reply(T('game.g118', { p: p }));
        return true;
      } else if (activeGame) {
        await reply(
          T('game.g46', { activeGame: activeGame }) +
          (sharedStore.dbBacked(jid)
            ? T('game.g47', { v: cmdBatal(activeGame) })
            : T('game.g48', { p: p }))
        );
        return true;
      }

      try {
        const axios = require('axios');
        await react('🎌');

        const { data } = await axios.get(`${process.env.BASE_API}api/game/tebakanime`, {
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 15000,
        });

        const gambar     = hasilApi(data).gambar;
        const deskripsi  = hasilApi(data).deskripsi || '';
        const tahunRilis = hasilApi(data).tahun_rilis || '?';
        const tipe       = hasilApi(data).tipe || '?';
        const genre      = hasilApi(data).genre || [];
        const studio     = hasilApi(data).studio || '?';
        const score      = hasilApi(data).score || '?';
        const jawaban    = hasilApi(data).jawaban;
        if (!gambar || !jawaban) throw new Error(T('game.g49'));

        // Download gambar dan konversi ke JPEG supaya tampil di semua platform
        const imgResp   = await axios.get(gambar, { responseType: 'arraybuffer', timeout: 15000 });
        const sharp     = require('sharp');
        const imgBuffer = await sharp(Buffer.from(imgResp.data)).jpeg({ quality: 90 }).toBuffer();

        const caption =
          T('game.g119') +
          T('game.g120', { tipe: tipe, tahunRilis: tahunRilis }) +
          T('game.g121', { v: genre.join(', ') }) +
          T('game.g122', { studio: studio }) +
          T('game.g123', { score: score }) +
          `_${deskripsi.length > 200 ? deskripsi.slice(0, 200) + '...' : deskripsi}_\n\n` +
          `┌─────────────────\n` +
          T('game.g7', { v: TIMEOUT_MS / 1000 }) +
          T('game.g124') +
          T('game.g9', { p: p }) +
          T('game.g10', { p: p }) +
          `└─────────────────`;

        await client.message.send(jid, {
          type:     'image',
          media:    imgBuffer,
          mimetype: 'image/jpeg',
          caption,
        });

        const timer = setTimeout(async () => {
          if (tebakAnimeStore.has(jid)) {
            tebakAnimeStore.delete(jid);
            try {
              await client.message.send(jid, T('game.g125', { jawaban: jawaban }));
            } catch { /* non-critical */ }
          }
        }, TIMEOUT_MS);

        tebakAnimeStore.set(jid, { gambar, jawaban, deskripsi, tahunRilis, tipe, genre, studio, score, timer, starter: sender });

      } catch (e) {
        await react('❌');
        await reply(T('game.g52', { v: rapikanError(e) }));
      }
      return true;
    }

    // ── tebakartis — mulai game (API /api/game/tebakartis, cadangan bank lokal) ─
    case 'tebakartis':
    case 'tebak-artis': {
      if (activeGame === 'tebakartis') {
        const s = tebakArtisStore.get(jid);
        await reply(T('game.g126', { p: p }));
        return true;
      } else if (activeGame) {
        await reply(
          T('game.g46', { activeGame: activeGame }) +
          (sharedStore.dbBacked(jid)
            ? T('game.g47', { v: cmdBatal(activeGame) })
            : T('game.g48', { p: p }))
        );
        return true;
      }

      let soal = null;
      try {
        const axios = require('axios');
        await react('🎤');

        // 1) coba API dulu (kalau sedang hidup)
        try {
          let data = null;
          for (let i = 0; i < 3; i++) {
            try {
              ({ data } = await axios.get(`${process.env.BASE_API}api/game/tebakartis`, {
                headers: { 'X-API-Key': process.env.KEY_API },
                timeout: 12000,
              }));
              if (data && (data.success === true && (data.result || data.results))) break;
            } catch { data = null; }
            if (i < 2) await new Promise(r => setTimeout(r, 600));
          }
          const d = hasilApi(data);
          const nama = d.jawaban || d.artis || d.nama || d.name || '';
          if (nama) {
            let asal = d.asal || d.negara || d.country || '';
            if (/world|global|international|dunia/i.test(String(asal))) asal = '';
            soal = {
              nama: String(nama),
              gambar: d.gambar || d.image || d.foto || d.photo || d.thumbnail || '',
              genre: d.genre || (d.kategori && !/world|dunia/i.test(d.kategori) ? d.kategori : ''),
              asal,
              tahun: d.tahun || d.tahun_debut || d.debut || '',
              lagu: Array.isArray(d.lagu) ? d.lagu : (Array.isArray(d.songs) ? d.songs : []),
              petunjuk: d.petunjuk || '',
              inisial: d.inisial || '',
            };
            // lengkapi info yang tidak dikirim API dari bank lokal
            const kunci = (v) => String(v).toLowerCase().replace(/[^a-z0-9]/g, '');
            const bank = BANK_ARTIS.find(x => kunci(x.nama) === kunci(soal.nama));
            if (bank) {
              soal.genre = soal.genre || bank.genre;
              soal.asal  = soal.asal  || bank.asal;
              soal.tahun = soal.tahun || bank.tahun;
              if (!soal.lagu.length) soal.lagu = bank.lagu;
            }
            const kat = String(d.kategori || d.negara || '');
            soal.kategori = /world|dunia|global/i.test(kat) ? '' : kat;
          }
        } catch { /* API mati → pakai bank lokal */ }

        // 2) cadangan: bank lokal
        if (!soal) {
          const acak = BANK_ARTIS[Math.floor(Math.random() * BANK_ARTIS.length)];
          soal = { ...acak, gambar: '' };
        }

        const caption = kartuArtis(soal, p, T);

        if (soal.gambar) {
          try {
            const axios2 = require('axios');
            const imgResp   = await axios2.get(soal.gambar, { responseType: 'arraybuffer', timeout: 15000 });
            const sharp     = require('sharp');
            const imgBuffer = await sharp(Buffer.from(imgResp.data)).jpeg({ quality: 90 }).toBuffer();
            await client.message.send(jid, { type: 'image', media: imgBuffer, mimetype: 'image/jpeg', caption });
          } catch {
            await reply(caption);
          }
        } else {
          await reply(caption);
        }

        const timer = setTimeout(async () => {
          if (tebakArtisStore.has(jid)) {
            tebakArtisStore.delete(jid);
            try {
              await client.message.send(jid, T('game.g127', { v: soal.nama }));
            } catch { /* non-critical */ }
          }
        }, TIMEOUT_MS);

        tebakArtisStore.set(jid, { ...soal, timer, starter: sender });

      } catch (e) {
        await react('❌');
        await reply(T('game.g128', { v: rapikanError(e) }));
      }
      return true;
    }

    // ── tebakfilm — mulai game (API /api/game/tebakfilm, cadangan bank lokal) ──
    case 'tebakfilm':
    case 'tebak-film': {
      if (activeGame === 'tebakfilm') {
        const s = tebakFilmStore.get(jid);
        await reply(T('game.g129', { p: p }));
        return true;
      } else if (activeGame) {
        await reply(
          T('game.g46', { activeGame: activeGame }) +
          (sharedStore.dbBacked(jid)
            ? T('game.g47', { v: cmdBatal(activeGame) })
            : T('game.g48', { p: p }))
        );
        return true;
      }

      let soal = null;
      try {
        const axios = require('axios');
        await react('🎬');

        try {
          let data = null;
          for (let i = 0; i < 3; i++) {
            try {
              ({ data } = await axios.get(`${process.env.BASE_API}api/game/tebakfilm`, {
                headers: { 'X-API-Key': process.env.KEY_API },
                timeout: 12000,
              }));
              if (data && (data.success === true && (data.result || data.results))) break;
            } catch { data = null; }
            if (i < 2) await new Promise(r => setTimeout(r, 600));
          }
          const d = hasilApi(data);
          const judul = d.jawaban || d.judul || d.title || d.film || '';
          if (judul) {
            soal = {
              judul: String(judul),
              video: d.video || d.clip || d.url_video || d.videoUrl || '',
              gambar: d.gambar || d.image || d.poster || d.cover || '',
              genre: d.genre || '',
              tahun: d.tahun || d.year || d.rilis || '',
              sutradara: d.sutradara || d.director || '',
              pemain: Array.isArray(d.pemain) ? d.pemain : (Array.isArray(d.cast) ? d.cast : []),
            };
          }
        } catch { /* API mati → bank lokal */ }

        if (!soal) {
          const acak = BANK_FILM[Math.floor(Math.random() * BANK_FILM.length)];
          soal = { ...acak, gambar: '' };
        }

        const caption = kartuFilm(soal, p, T);

        if (soal.video) {
          try {
            const axios2  = require('axios');
            const vidResp = await axios2.get(soal.video, {
              responseType: 'arraybuffer', timeout: 30000,
              maxContentLength: 80 * 1024 * 1024,
            });
            await client.message.send(jid, {
              type: 'video',
              media: Buffer.from(vidResp.data),
              mimetype: 'video/mp4',
              caption,
            });
          } catch {
            await reply(caption);
          }
        } else if (soal.gambar) {
          try {
            const axios2  = require('axios');
            const imgResp = await axios2.get(soal.gambar, { responseType: 'arraybuffer', timeout: 15000 });
            const sharp   = require('sharp');
            const poster  = await sharp(Buffer.from(imgResp.data)).jpeg({ quality: 90 }).toBuffer();
            await client.message.send(jid, { type: 'image', media: poster, mimetype: 'image/jpeg', caption });
          } catch {
            await reply(caption);
          }
        } else {
          await reply(caption);
        }

        const timer = setTimeout(async () => {
          if (tebakFilmStore.has(jid)) {
            tebakFilmStore.delete(jid);
            try {
              await client.message.send(jid, T('game.g130', { v: soal.judul }));
            } catch { /* non-critical */ }
          }
        }, TIMEOUT_MS);

        tebakFilmStore.set(jid, { ...soal, timer, starter: sender });

      } catch (e) {
        await react('❌');
        await reply(T('game.g131', { v: rapikanError(e) }));
      }
      return true;
    }

    // ── tebakgambar — mulai game (gambar dari endpoint /api/game/tebak-gambar) ──
    case 'tebakgambar':
    case 'tebak-gambar': {
      if (activeGame === 'tebakgambar') {
        const s = tebakGambarStore.get(jid);
        await reply(T('game.g132', { v: s.index, p: p }));
        return true;
      } else if (activeGame) {
        await reply(
          T('game.g46', { activeGame: activeGame }) +
          (sharedStore.dbBacked(jid)
            ? T('game.g47', { v: cmdBatal(activeGame) })
            : T('game.g48', { p: p }))
        );
        return true;
      }

      try {
        const axios = require('axios');
        await react('🖼️');

        const { data } = await axios.get(`${process.env.BASE_API}api/game/tebak-gambar`, {
          headers: { 'X-API-Key': process.env.KEY_API },
          timeout: 15000,
        });

        const index   = hasilApi(data).index;
        const gambar  = hasilApi(data).image;
        const jawaban = hasilApi(data).answer;
        if (!gambar || !jawaban) throw new Error(T('game.g49'));

        // Download + konversi JPEG, sama kaya tebakanime biar tampil di semua platform
        const imgResp   = await axios.get(gambar, { responseType: 'arraybuffer', timeout: 15000 });
        const sharp     = require('sharp');
        const imgBuffer = await sharp(Buffer.from(imgResp.data)).jpeg({ quality: 90 }).toBuffer();

        const caption =
          T('game.g133', { index: index }) +
          T('game.g134') +
          `┌─────────────────\n` +
          T('game.g7', { v: TIMEOUT_MS / 1000 }) +
          T('game.g135') +
          T('game.g9', { p: p }) +
          T('game.g10', { p: p }) +
          `└─────────────────`;

        await client.message.send(jid, {
          type:     'image',
          media:    imgBuffer,
          mimetype: 'image/jpeg',
          caption,
        });

        const timer = setTimeout(async () => {
          if (tebakGambarStore.has(jid)) {
            tebakGambarStore.delete(jid);
            try {
              await client.message.send(jid, T('game.g136', { jawaban: jawaban }));
            } catch { /* non-critical */ }
          }
        }, TIMEOUT_MS);

        tebakGambarStore.set(jid, { index, gambar, jawaban, timer, starter: sender });

      } catch (e) {
        await react('❌');
        await reply(T('game.g52', { v: rapikanError(e) }));
      }
      return true;
    }

    // ── nyerah — universal stop untuk semua game ─────────────────────────────
    case 'nyerah':
    case 'stopasotak': {
      if (!activeGame) {
        await reply(T('game.g53'));
        return true;
      }

      // Kunci game ber-DB (Undercover/Werewolf) bukan sesi kuis: jangan
      // diselesaikan dari .nyerah, biar kuncinya tidak ikut terlepas.
      if (sharedStore.dbBacked(jid)) {
        await reply(
          T('game.g137', { activeGame: activeGame }) +
          T('game.g138')
        );
        return true;
      }

      const session   = sharedStore.get(jid);
      const isStarter = session?.starter === sender;
      if (!isStarter && !ctx.isOwner && !ctx.isAdmin) {
        await reply(T('game.g139'));
        return true;
      }

      // Game tebakan berbasis API — tampilkan jawabannya.
      const apiGameNyerah = gameApiDari(activeGame);
      if (apiGameNyerah) {
        const s = sharedStore.get(jid);
        clearTimeout(s?.timer);
        sharedStore.delete(jid);
        await reply(
          T('game.g140') +
          T('game.g141', { v: s?.jawaban || '-' })
        );
        return true;
      }

      if (activeGame === 'asahotak') {
        const s = asahotakStore.get(jid);
        clearTimeout(s.timer);
        asahotakStore.delete(jid);
        await reply(
          T('game.g140') +
          T('game.g79', { v: s.soal }) +
          T('game.g141', { v: s.jawaban })
        );
        return true;
      }

      if (activeGame === 'petak') {
        const s = petakStore.get(jid);
        clearTimeout(s.timer);
        petakStore.delete(jid);
        await reply(
          `🏳️ *MENYERAH*\n\n` +
          `Aku ngumpet di *${s.tempat.nama}* ${s.tempat.emoji}\n` +
          `Clue dipakai: *${s.clueShown}/${s.tempat.clue.length}*\n\n` +
          `Main lagi: \`.petak\``
        );
        return true;
      }

      if (activeGame === 'caklontong') {
        const s = clStore.get(jid);
        clearTimeout(s.timer);
        clStore.delete(jid);
        await rewardParticipants(botData.id, s.participants);
        const jumlah = s.participants.size;
        await reply(
          T('game.g140') +
          T('game.g79', { v: s.question }) +
          T('game.g80', { v: s.answer }) +
          `📖 _${s.detail}_\n\n` +
          (jumlah > 0
            ? T('game.g81', { jumlah: jumlah })
            : T('game.g82'))
        );
        return true;
      }

      if (activeGame === 'family100') {
        const s     = f100Store.get(jid);
        const board = buildBoard(s.jawaban, s.found);
        clearTimeout(s.timer);
        f100Store.delete(jid);
        await reply(
          T('game.g140') +
          T('game.g31', { v: s.soal }) +
          `${board}\n\n` +
          (s.sisa.length > 0
            ? T('game.g86', { v: s.sisa.map(j => `• ${j}`).join('\n') })
            : T('game.g87'))
        );
        return true;
      }

      if (activeGame === 'fisika') {
        const s = fisikaStore.get(jid);
        clearTimeout(s.timer);
        fisikaStore.delete(jid);
        await reply(
          T('game.g140') +
          T('game.g92', { jawabanHuruf: s.jawabanHuruf, jawaban: s.jawaban }) +
          `📖 _${s.deskripsi}_`
        );
        return true;
      }

      if (activeGame === 'kuisislami') {
        const s = islamiStore.get(jid);
        clearTimeout(s.timer);
        islamiStore.delete(jid);
        await reply(
          T('game.g140') +
          T('game.g92', { jawabanHuruf: s.jawabanHuruf, jawaban: s.jawaban }) +
          `📖 _${s.deskripsi}_`
        );
        return true;
      }

      if (activeGame === 'math') {
        const s = mathStore.get(jid);
        clearTimeout(s.timer);
        mathStore.delete(jid);
        await reply(
          T('game.g140') +
          T('game.g92', { jawabanHuruf: s.jawabanHuruf, jawaban: s.jawaban }) +
          `📖 _${s.deskripsi}_`
        );
        return true;
      }

      if (activeGame === 'morse') {
        const s = morseStore.get(jid);
        clearTimeout(s.timer);
        morseStore.delete(jid);
        await reply(
          '🏳️ *MENYERAH*\n\n' +
          '📡 `' + s.sandi + '`\n' +
          '💬 Jawabannya: *' + s.kata + '*\n\n' +
          'Main lagi: `' + p + 'morse`'
        );
        return true;
      }

      if (activeGame === 'siapakahaku') {
        const s = siapakahakuStore.get(jid);
        clearTimeout(s.timer);
        siapakahakuStore.delete(jid);
        await reply(
          T('game.g140') +
          T('game.g141', { v: s.jawaban })
        );
        return true;
      }

      if (activeGame === 'singkatan') {
        const s = singkatanStore.get(jid);
        clearTimeout(s.timer);
        singkatanStore.delete(jid);
        await reply(
          T('game.g140') +
          T('game.g103', { singkatan: s.singkatan, kepanjangan: s.kepanjangan }) +
          `📖 _${s.deskripsi}_`
        );
        return true;
      }

      if (activeGame === 'susunkata') {
        const s = susunKataStore.get(jid);
        clearTimeout(s.timer);
        susunKataStore.delete(jid);
        await reply(
          T('game.g140') +
          `💡 *${s.soal}* → *${s.jawaban}*`
        );
        return true;
      }

      if (activeGame === 'tebakanime') {
        const s = tebakAnimeStore.get(jid);
        clearTimeout(s.timer);
        tebakAnimeStore.delete(jid);
        await reply(
          T('game.g140') +
          T('game.g37', { v: s.jawaban }) +
          T('game.g38', { v: s.score, v2: s.tipe, v3: s.tahunRilis })
        );
        return true;
      }

      if (activeGame === 'tebakartis') {
        const s = tebakArtisStore.get(jid);
        clearTimeout(s.timer);
        tebakArtisStore.delete(jid);
        await reply(
          T('game.g140') +
          T('game.g39', { v: s.nama }) +
          (s.asal ? `🌏 ${s.asal}` : '') +
          (s.lagu?.length ? `\n💽 _${s.lagu.slice(0, 2).join(' • ')}_` : '')
        );
        return true;
      }

      if (activeGame === 'tebakfilm') {
        const s = tebakFilmStore.get(jid);
        clearTimeout(s.timer);
        tebakFilmStore.delete(jid);
        await reply(
          T('game.g140') +
          T('game.g142', { v: s.judul }) +
          (s.tahun || s.genre ? `\n📅 ${[s.tahun, s.genre].filter(Boolean).join(' | ')}` : '') +
          (s.sutradara ? `\n🎥 ${s.sutradara}` : '') +
          (s.pemain?.length ? `\n⭐ ${s.pemain.join(' • ')}` : '')
        );
        return true;
      }

      if (activeGame === 'tebakbendera') {
        const s = tebakBenderaStore.get(jid);
        clearTimeout(s.timer);
        tebakBenderaStore.delete(jid);
        await reply(
          T('game.g140') +
          T('game.g143', { v: s.bendera, v2: s.nama })
        );
        return true;
      }

      if (activeGame === 'tebakchara') {
        const s = tebakCharaStore.get(jid);
        clearTimeout(s.timer);
        tebakCharaStore.delete(jid);
        await reply(
          T('game.g140') +
          T('game.g144', { v: s.name }) +
          T('game.g43', { v: s.anime[0] || '-' })
        );
        return true;
      }

      if (activeGame === 'tebakgambar') {
        const s = tebakGambarStore.get(jid);
        clearTimeout(s.timer);
        tebakGambarStore.delete(jid);
        await reply(
          T('game.g140') +
          T('game.g145', { v: s.jawaban, v2: s.index })
        );
        return true;
      }

      return true;
    }


    // ── .truth / .wyr — game ringan tanpa sesi ───────────────────────────────
    case 'truth': {
      const { pilih: pilihTod } = require('../../config/tod');
      await reply(`💬 *TRUTH*\n\n${pilihTod('truth')}\n\n_Jawab jujur ya, di chat aja._`);
      return true;
    }

    // ── .tod — bot yang roll: dapat TRUTH atau DARE ─────────────────────────
    case 'tod':
    case 'roltod':
    case 'rollingtod': {
      const { pilih: pilihTod } = require('../../config/tod');
      const minta = String((ctx.args || [])[0] || '').toLowerCase();
      const jenis = minta.startsWith('t') ? 'truth'
                  : minta.startsWith('d') ? 'dare'
                  : (Math.random() < 0.5 ? 'truth' : 'dare');
      const isi = pilihTod(jenis);
      if (jenis === 'truth') {
        await reply(`🎲 *ROLL TO DARE*\nBot pilih: *TRUTH* 💬\n\n${isi}\n\n_Jawab di chat, nggak boleh bohong._`);
      } else {
        await reply(`🎲 *ROLL TO DARE*\nBot pilih: *DARE* 🔥\n\n${isi}\n\n_Kirim buktinya di chat ya._`);
      }
      return true;
    }

    case 'wyr': {
      const WYR = [
        ['Bisa terbang', 'Bisa menghilang'],
        ['Nggak pernah kena sinyal jelek', 'Nggak pernah kena batre low'],
        ['Makan mie instan tiap hari', 'Nggak boleh makan nasi sebulan'],
        ['Kaya tapi nggak punya teman', 'Banyak teman tapi pas-pasan'],
        ['Bisa baca pikiran orang', 'Bisa lihat masa depan 1 hari'],
        ['HP flagship tiap tahun', 'Motor bagus sekali seumur hidup'],
        ['Kerja dari rumah selamanya', 'Kerja di kantor tapi gajinya 2x'],
        ['Nggak bisa tidur 3 hari', 'Nggak bisa makan 3 hari'],
        ['Selalu datang tepat waktu', 'Selalu diingat semua orang'],
        ['Punya kucing yang ngerti bahasa manusia', 'Punya anjing yang bisa nyari uang'],
        ['Liburan gratis tiap bulan', 'Gaji naik 2x tiap tahun'],
        ['Bisa masak enak', 'Bisa benerin semua barang rusak'],
        ['Nggak pernah ngantri', 'Nggak pernah macet'],
        ['Tinggal di gunung yang tenang', 'Tinggal di kota yang serba cepat'],
        ['Pintar matematika', 'Pintar bahasa asing'],
        ['Punya memori fotografis', 'Punya kecepatan baca 10x'],
        ['Selalu menang debat', 'Selalu dipilih jadi ketua'],
        ['Bisa ngobrol sama hewan', 'Bisa ngobrol sama tumbuhan'],
        ['Nggak pernah salah pilih', 'Nggak pernah nyesel'],
        ['Jadi terkenal tapi privasi hilang', 'Jadi biasa tapi bebas'],
        ['Makanan favorit gratis seumur hidup', 'Tiket pesawat gratis seumur hidup'],
        ['Bisa tidur 2 jam cukup', 'Nggak butuh makan 3 hari'],
        ['Punya grup WA yang nggak pernah sepi', 'Punya waktu sendiri yang banyak'],
        ['Bisa teleport ke mana aja 3x sehari', 'Bisa berhenti waktu 10 detik sehari'],
        ['Selalu jujur walau nyakitin', 'Selalu bisa bikin orang senang'],
      ];
      const pilih = WYR[Math.floor(Math.random() * WYR.length)];
      await reply(`🤔 *WOULD YOU RATHER*\n\n🅰️ ${pilih[0]}\n\n   atau\n\n🅱️ ${pilih[1]}\n\n_Balas A atau B, alasannya juga ya._`);
      return true;
    }

    default:
      return false;
  }
};

// Command yang kena limit untuk user biasa
module.exports.limitedCmds = new Set(['asahotak', 'clue', 'caklontong', 'family100', 'fisika', 'kuisislami', 'math', 'morse', 'tebakmorse', 'siapakahaku', 'singkatan', 'susunkata', 'tebakanime', 'tebakbendera', 'tebakchara', 'tebakgambar', 'nyerah',
  'tebak-tebakan', 'tebak-abc5dasar', 'tebak-nama-hewan', 'tebak-nama-buah',
  'tebak-profesi', 'susun-kata-profesi', 'tebak-lirik-lagu', 'tebakan-receh']);
