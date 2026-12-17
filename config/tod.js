'use strict';
/**
 * config/tod.js — bank Truth / Dare yang bisa dimainkan secara digital.
 * Semua tantangan bisa dikerjakan lewat chat: voice note, screenshot,
 * ubah nama grup, kirim foto, status WA, dll. Tidak butuh teman offline.
 */

const TRUTH = [
  'Apa hal paling memalukan yang pernah kamu lakuin di depan orang banyak?',
  'Siapa orang terakhir yang kamu stalk di media sosial?',
  'Pernah bohong ke orang tua soal nilai sekolah? Ceritain.',
  'Apa kebiasaan anehmu yang nggak banyak orang tahu?',
  'Kalau harus hapus satu aplikasi di HP-mu, apa yang paling berat dilepas?',
  'Pernah nangis karena film kartun? Film apa?',
  'Apa hal yang kamu beli tapi nggak pernah dipakai?',
  'Siapa yang paling sering kamu chat tengah malam?',
  'Pernah pura-pura sakit biar nggak masuk sekolah/kerja?',
  'Apa julukan paling aneh yang pernah kamu dapat?',
  'Kalau bisa tukar hidup sama satu orang di grup ini, siapa?',
  'Apa lagu guilty pleasure yang kamu dengerin diam-diam?',
  'Pernah baca chat orang lain tanpa izin?',
  'Apa hal paling norak yang pernah kamu posting?',
  'Berapa lama kamu bisa nggak pegang HP?',
  'Apa mimpi paling aneh yang masih kamu ingat?',
  'Pernah ngaku-ngaku paham sesuatu padahal nggak?',
  'Apa hal yang kamu sembunyiin dari teman-temanmu?',
  'Apa kesalahan terbesar yang pernah kamu ulang dua kali?',
  'Pernah pura-pura nggak lihat chat seseorang? Kenapa?',
  'Apa hal paling kekanakan yang masih kamu lakuin?',
  'Berapa uang terakhir yang kamu habiskan buat hal nggak penting?',
  'Apa yang paling kamu takutin soal masa depan?',
  'Screenshot chat terakhir yang bikin kamu ketawa? Ceritain isinya.',
  'Apa online shop terakhir yang kamu buka, dan apa yang kamu incar?',
  'Pernah nge-foto makanan cuma buat diposting lalu nggak dimakan?',
  'Apa notifikasi HP yang paling sering kamu abaikan?',
  'Kalau ada satu hal soal dirimu yang bisa kamu ubah, apa?',
];

const DARE = [
  'Kirim voice note 5 detik nyanyi lagu apa aja. Nggak boleh nggak jelas.',
  'Ganti nama tampilanmu di grup ini jadi "Aku Kalah TOD" selama 10 menit.',
  'Kirim screenshot chat terakhir kamu (sensor bagian pribadinya).',
  'Ketik 5 pesan berikutnya pakai HURUF BESAR SEMUA.',
  'Kirim foto barang paling dekat dari posisimu sekarang.',
  'Post status WA: "Lagi main truth or dare, jangan ganggu." selama 15 menit.',
  'Kirim 10 emoji acak berurutan tanpa spasi.',
  'Sebut 3 hal yang kamu suka dari anggota grup ini, tag orangnya.',
  'Kirim pantun 2 baris tentang admin grup ini.',
  'Voice note: bilang "aku keren" 3x dengan gaya berbeda.',
  'Kirim foto mukamu sekarang (boleh selfie, boleh ekspresi lucu).',
  'Tulis puisi 3 baris tentang mie instan, kirim di chat.',
  'Tag 1 orang di grup, puji dia satu kalimat jujur.',
  'Voice note: tiru suara penyanyi dangdut 5 detik.',
  'Kirim screenshot isi galeri foto terakhirmu (boleh pilih yang aman).',
  'Ubah deskripsi/bio WA-mu jadi "Sedang patroli" selama 30 menit.',
  'Ketik namamu pakai emoji, tanpa huruf (misal 🐱🅰️).',
  'Kirim voice note ngucapin selamat pagi walaupun sekarang malam.',
  'Sebutkan 3 kebiasaanmu yang bikin orang bingung.',
  'Kirim foto langit dari jendela terdekat.',
  'Buat 1 teka-teki receh di chat, jawabannya harus kamu kasih setelah 3 orang nebak.',
  'Kirim pesan "Aku lagi ditantang bot" ke 1 kontak pilihanmu.',
  'Tulis 3 kata yang paling sering kamu pakai di chat.',
  'Kirim voice note ketawa palsu 3 detik, harus kedengeran niat.',
  'Ganti foto profil WA jadi gambar yang paling jelek di galerimu selama 15 menit.',
  'Ketik review 1 kalimat buat bot ini, jujur boleh nyindir.',
  'Kirim emoji yang paling menggambarkan harimu, alasannya 1 kalimat.',
  'Sebutkan 1 rahasia kecil yang aman dibagikan ke grup ini.',
];

const pilih = (jenis) => {
  const bank = String(jenis || '').toLowerCase().startsWith('d') ? DARE : TRUTH;
  return bank[Math.floor(Math.random() * bank.length)];
};

module.exports = { TRUTH, DARE, pilih };
