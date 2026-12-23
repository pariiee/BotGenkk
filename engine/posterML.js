'use strict';

/**
 * engine/posterML.js — Poster hasil stalk Mobile Legends.
 *
 * Poster dari API (tmpfiles) digambar pakai font yang TIDAK punya huruf CJK,
 * jadi nama seperti "太陽" tampil sebagai kotak. Poster di sini digambar sendiri
 * dengan sharp + Noto Sans CJK (terpasang di server), jadi huruf China/Korea/
 * Jepang tampil benar.
 */

const sharp = require('sharp');

// Font yang tersedia di server. Noto Sans CJK tercatat beberapa keluarga
// (SC/TC/JP/KR) dalam satu berkas .ttc — semuanya didaftarkan supaya glyph
// apa pun kebetulan dapat.
const FONT = "'Noto Sans CJK SC','Noto Sans CJK JP','Noto Sans CJK TC','Noto Sans CJK KR','DejaVu Sans',sans-serif";

const esc = (s) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&apos;');

/** Buang karakter kontrol yang tidak bisa dirender. */
const bersih = (s) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim();

const W = 1080;
const PAD = 56;

/** Potong teks panjang agar tidak keluar kanvas (perkiraan lebar glyph). */
function potong(teks, maks, ukuranFont) {
  const t = bersih(teks);
  if (!t) return '';
  const perkiraanLebar = ukuranFont * 0.62;
  const batas = Math.floor(maks / perkiraanLebar);
  return t.length > batas ? t.slice(0, Math.max(1, batas - 1)) + '…' : t;
}

/**
 * Gambar poster profil MLBB.
 * @param {object} p  objek profile dari API
 * @param {object} st objek stats dari API
 * @returns {Promise<Buffer>} PNG
 */
async function posterML(p, st) {
  const nama = potong(p.name || 'Tanpa Nama', W - PAD * 2, 68);
  const rank = bersih(p.rank?.fullName || p.rank?.name || '-');
  const lokasi = Array.isArray(p.location) ? p.location.filter(Boolean).join(', ') : '';

  const baris = [];
  const push = (label, nilai) => {
    if (nilai === undefined || nilai === null || nilai === '') return;
    baris.push({ label, nilai: bersih(nilai) });
  };
  const num = (n) => Number(n || 0).toLocaleString('id-ID');

  push('Role ID', `${p.roleId} (${p.zoneId})`);
  push('Level', String(p.level ?? '-'));
  push('Rank', `${rank}${p.rankPoints !== undefined ? ' · ' + p.rankPoints + ' poin' : ''}`);
  push('Lokasi', lokasi);
  push('Total Match', st.totalMatches !== undefined ? num(st.totalMatches) : '');
  if (st.wins !== undefined && st.losses !== undefined) {
    push('Menang / Kalah', `${num(st.wins)} / ${num(st.losses)}`);
  }
  push('Winrate', st.winRate !== undefined ? `${st.winRate}%` : '');
  push('MVP', st.mvp !== undefined ? num(st.mvp) : '');
  push('Rata-rata KDA', st.avg?.kda !== undefined ? String(st.avg.kda) : '');
  push('Hero / Skin', p.heroCount !== undefined ? `${num(p.heroCount)} / ${num(p.skinCount || 0)}` : '');
  push('Likes', p.battleLikes !== undefined ? num(p.battleLikes) : '');
  push('Skor Kredit', p.creditScore !== undefined
    ? (Number(p.creditScore) > 100 ? String(p.creditScore) : `${p.creditScore}/100`)
    : '');
  push('Terakhir Login', p.lastLoginPht || '');

  // Susun jadi dua kolom supaya tidak terlalu panjang ke bawah.
  const kolom = 2;
  const perBaris = Math.ceil(baris.length / kolom);
  const tinggiBaris = 64;
  const tinggiAtas = 300;                  // judul + nama
  const tinggiInfo = perBaris * tinggiBaris + 90;
  const tinggiKill = 150;
  const H = tinggiAtas + tinggiInfo + tinggiKill + 90;

  let svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">`;
  svg += `<rect width="100%" height="100%" fill="#f4f2ee"/>`;

  // Header
  svg += `<rect x="0" y="0" width="${W}" height="${tinggiAtas}" fill="#171717"/>`;
  svg += `<text x="${PAD}" y="70" font-family="${FONT}" font-size="26" fill="#ff8a3d" letter-spacing="4">MOBILE LEGENDS</text>`;
  svg += `<text x="${PAD}" y="88" font-family="${FONT}" font-size="20" fill="#8b8b8b"> </text>`;

  // Nama — bisa huruf CJK, aman karena font mendukung
  svg += `<text x="${PAD}" y="190" font-family="${FONT}" font-size="68" font-weight="700" fill="#ffffff">${esc(nama)}</text>`;

  // Rank badge
  const badgeW = Math.min(W - PAD * 2, 40 + rank.length * 22);
  svg += `<rect x="${PAD}" y="225" width="${badgeW}" height="46" rx="10" fill="#ff8a3d"/>`;
  svg += `<text x="${PAD + 20}" y="257" font-family="${FONT}" font-size="26" font-weight="700" fill="#171717">${esc(potong(rank, badgeW - 40, 26))}</text>`;

  // Kolom info
  baris.forEach((b, i) => {
    const k = i % kolom;
    const r = Math.floor(i / kolom);
    const x = PAD + k * ((W - PAD * 2) / kolom);
    const y = tinggiAtas + 56 + r * tinggiBaris;
    svg += `<text x="${x}" y="${y}" font-family="${FONT}" font-size="21" fill="#8a8a8a">${esc(b.label)}</text>`;
    svg += `<text x="${x}" y="${y + 30}" font-family="${FONT}" font-size="28" font-weight="700" fill="#171717">${esc(potong(b.nilai, (W - PAD * 2) / kolom - 24, 28))}</text>`;
  });

  // Kill beruntun
  const k = st.kills || {};
  const kills = [
    ['Savage', k.penta], ['Maniac', k.quadra], ['Triple', k.triple], ['Double', k.double],
  ].filter(([, v]) => Number(v) > 0);

  if (kills.length) {
    let y = tinggiAtas + tinggiInfo;
    svg += `<rect x="${PAD}" y="${y - 46}" width="${W - PAD * 2}" height="2" fill="#dcd8d1"/>`;
    svg += `<text x="${PAD}" y="${y}" font-family="${FONT}" font-size="21" fill="#8a8a8a">KILL BERUNTUN</text>`;
    y += 62;
    const lebar = (W - PAD * 2) / kills.length;
    kills.forEach(([label, v], i) => {
      const x = PAD + i * lebar;
      svg += `<text x="${x}" y="${y}" font-family="${FONT}" font-size="40" font-weight="700" fill="#171717">${num(v)}</text>`;
      svg += `<text x="${x}" y="${y + 30}" font-family="${FONT}" font-size="21" fill="#8a8a8a">${label}</text>`;
    });
  }

  svg += `<text x="${PAD}" y="${H - 30}" font-family="${FONT}" font-size="19" fill="#b0aca5">BotGenk · botgenk.biz.id</text>`;
  svg += `</svg>`;

  return sharp(Buffer.from(svg)).png({ compressionLevel: 9 }).toBuffer();
}

module.exports = { posterML, FONT };
