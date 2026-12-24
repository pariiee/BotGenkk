import { createRequire } from 'node:module';
import { createCanvas, loadImage, GlobalFonts } from '@napi-rs/canvas';

/**
 * profileCard.mjs — kartu profil .me untuk BotGenk (zapo-js).
 *
 * renderProfile(data) -> Buffer PNG 1400x1000.
 *
 * Catatan implementasi:
 *  - Font Anton & Manrope didaftarkan sekali saat modul dimuat. Nama internal
 *    ("H", "T", "TB") sengaja pendek supaya string `font` tidak kepanjangan.
 *  - Fallback CJK/emoji ditulis sebagai bagian dari string `font` — canvas
 *    memilih per-glyph, jadi nama berhuruf China tetap tampil, bukan kotak.
 *  - `box()` pada berkas asli dipanggil dengan angka untuk `r` di beberapa
 *    tempat (bukan array), jadi sudut potong foto tidak pernah aktif. Di sini
 *    radius menerima angka ATAU array 4 sudut.
 *  - Semua teks yang datang dari data user dibersihkan dari karakter kontrol.
 */

const require = createRequire(import.meta.url);

const FONT_FILES = [
  ['@fontsource/anton/files/anton-latin-400-normal.woff2', 'H'],
  ['@fontsource/manrope/files/manrope-latin-500-normal.woff2', 'T'],
  ['@fontsource/manrope/files/manrope-latin-800-normal.woff2', 'TB'],
];

let fontSiap = false;
function pastikanFont() {
  if (fontSiap) return;
  for (const [paket, nama] of FONT_FILES) {
    try {
      GlobalFonts.registerFromPath(require.resolve(paket), nama);
    } catch { /* font hilang: nama tetap dipakai, canvas pakai fallback */ }
  }
  fontSiap = true;
}

const C = {
  out: '#C2C1BF',   // latar luar (abu)
  ink: '#0B0B0B',   // bingkai hitam
  bg: '#E7E4D6',    // krem
  white: '#FFFFFF',
  yellow: '#EEF758', // aksen
  mute: '#55544E',
  line: '#CFCBBB',
};

const FALLBACK = '"Noto Sans CJK SC", "Noto Sans", "DejaVu Sans", "Noto Color Emoji", sans-serif';
const num = (v) => Number(v || 0).toLocaleString('id-ID');

/**
 * Seperti `num`, tapi nilai yang memang BUKAN angka dikembalikan apa adanya.
 * Limit untuk role selain user dikirim sebagai "∞" (tak terbatas); memaksakan
 * Number("∞") menghasilkan NaN, dan itulah yang dulu tampil di kartu.
 */
const numAtauTeks = (v) => {
  const s = String(v ?? '').trim();
  if (!s) return '0';
  const n = Number(s);
  return Number.isFinite(n) ? n.toLocaleString('id-ID') : s;
};
const bersih = (s) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim();

const W = 1400;
const H = 1000;

/**
 * @param {object} d
 * @param {Buffer|Uint8Array} [d.avatar]  foto profil (opsional)
 * @returns {Promise<Buffer>} PNG
 */
export async function renderProfile(d = {}) {
  pastikanFont();

  const cv = createCanvas(W, H);
  const g = cv.getContext('2d');

  /** Kotak membulat; `r` boleh angka atau [kiri-atas, kanan-atas, kanan-bawah, kiri-bawah]. */
  const box = (x, y, w, h, fill, r = 24, stroke) => {
    const w2 = Math.max(1, w);
    const h2 = Math.max(1, h);
    g.beginPath();
    g.roundRect(x, y, w2, h2, r);
    g.fillStyle = fill;
    g.fill();
    if (stroke) {
      g.strokeStyle = stroke;
      g.lineWidth = 2;
      g.stroke();
    }
  };

  /**
   * Tulis teks dengan pengecilan otomatis bila melebihi `max`.
   * `align` dihormati termasuk saat mengecil.
   */
  const text = (t, x, y, size, { font = 'T', color = C.ink, align = 'left', max } = {}) => {
    const isi = bersih(t);
    if (!isi) return;
    let s = size;
    g.font = `${s}px ${font}, ${FALLBACK}`;
    if (max) {
      const w = g.measureText(isi).width;
      if (w > max && w > 0) {
        s = Math.max(8, Math.floor((s * max) / w));
        g.font = `${s}px ${font}, ${FALLBACK}`;
      }
    }
    g.fillStyle = color;
    g.textAlign = align;
    g.textBaseline = 'alphabetic';
    g.fillText(isi, x, y);
  };

  // ── Bingkai ────────────────────────────────────────────────────────────
  box(0, 0, W, H, C.out, 0);
  box(48, 48, 1304, 904, C.ink, 40);
  box(60, 60, 1280, 880, C.bg, 30);

  // Takik navigasi hitam (trapesium) di atas
  g.fillStyle = C.ink;
  g.beginPath();
  g.moveTo(330, 56);
  g.lineTo(372, 118);
  g.lineTo(1028, 118);
  g.lineTo(1070, 56);
  g.closePath();
  g.fill();

  text('BotGenk', 100, 110, 34, { font: 'TB' });
  text('Profile RPG', 700, 98, 22, { color: C.white, align: 'center' });

  // Lencana role (kanan)
  const role = bersih(d.role || (d.premium ? 'Premium' : 'Free'));
  box(1150, 80, 150, 46, C.white, 23, C.ink);
  text(role, 1225, 110, 21, { font: 'TB', align: 'center', max: 130 });

  // ── Identitas ──────────────────────────────────────────────────────────
  const nama = bersih(d.name || 'member').toUpperCase();
  text(nama, 100, 318, 170, { font: 'H', max: 820 });
  text(d.number, 102, 372, 28, { color: C.mute });
  if (d.username) text(`@${bersih(d.username)}`, 102, 408, 24, { color: C.mute });

  // ── Foto profil: bingkai kuning, sisi kiri bersudut besar ──────────────
  const FX = 970;
  const FY = 160;
  const FW = 330;
  const FH = 390;
  const IW = 286; // bagian gambar (sisa kanan = aksen kuning)

  box(FX, FY, FW, FH, C.yellow, [90, 24, 24, 24]);
  g.save();
  g.beginPath();
  g.roundRect(FX, FY, IW, FH, [90, 0, 0, 0]);
  g.clip();
  g.fillStyle = C.line;
  g.fillRect(FX, FY, IW, FH);

  let adaFoto = false;
  if (d.avatar && d.avatar.length) {
    try {
      const img = await loadImage(Buffer.from(d.avatar));
      if (img?.width && img?.height) {
        // cover: penuhi area, jaga rasio, tengah
        const k = Math.max(IW / img.width, FH / img.height);
        const dw = img.width * k;
        const dh = img.height * k;
        g.drawImage(img, FX + (IW - dw) / 2, FY + (FH - dh) / 2, dw, dh);
        adaFoto = true;
      }
    } catch { /* foto rusak/tidak terbaca: pakai inisial */ }
  }
  if (!adaFoto) {
    const inisial = bersih(d.name || '?').slice(0, 1).toUpperCase() || '?';
    text(inisial, FX + IW / 2, FY + FH / 2 + 70, 200, { font: 'H', align: 'center', color: C.mute });
  }
  g.restore();

  // ── Level & rank ───────────────────────────────────────────────────────
  box(100, 440, 250, 110, C.ink);
  text(`LEVEL ${num(d.level)}`, 225, 516, 54, { font: 'H', color: C.yellow, align: 'center', max: 210 });
  text(d.rank, 376, 486, 34, { font: 'TB', max: 540 });
  text(`XP ${num(d.xp)} / ${num(d.xpNeeded)}`, 920, 486, 24, { color: C.mute, align: 'right' });

  box(376, 508, 544, 26, C.white, 13, C.ink);
  const rasio = Number(d.xpNeeded) > 0 ? Math.min(1, Math.max(0, Number(d.xp) / Number(d.xpNeeded))) : 0;
  const xpW = 544 * rasio;
  if (xpW > 0) box(376, 508, Math.max(26, xpW), 26, C.yellow, 13, C.ink);

  // ── Saldo ──────────────────────────────────────────────────────────────
  [['Money', num(d.money)], ['Bank', num(d.bank)], ['Limit', numAtauTeks(d.limit)]].forEach(([l, v], i) => {
    const x = 100 + i * 405;
    box(x, 580, 390, 130, C.white, 24, C.ink);
    text(l, x + 30, 620, 22, { color: C.mute });
    text(v, x + 30, 684, 56, { font: 'H', max: 330 });
  });

  // ── Stat & gear ────────────────────────────────────────────────────────
  box(100, 732, 795, 175, C.white, 24, C.ink);
  [['Health', d.health], ['Energi', d.energy]].forEach(([l, v], i) => {
    const y = 778 + i * 46;
    const nilai = Math.max(0, Math.min(100, Number(v) || 0));
    const w = 300 * (nilai / 100);
    text(l, 130, y, 22, { font: 'TB' });
    box(230, y - 17, 300, 20, C.line, 10);
    if (w > 0) box(230, y - 17, Math.max(20, w), 20, C.ink, 10);
    text(`${nilai}/100`, 546, y, 20, { color: C.mute });
  });
  [['Senjata', d.weapon], ['Armor', d.armor], ['Kerja', d.job]].forEach(([l, v], i) => {
    text(l, 640, 766 + i * 50, 18, { color: C.mute });
    text(v, 640, 790 + i * 50, 21, { font: 'TB', max: 235 });
  });
  text(d.registered ? 'Terdaftar' : 'Belum terdaftar', 130, 878, 20, { color: C.mute });

  // ── Status ─────────────────────────────────────────────────────────────
  box(915, 732, 385, 175, C.yellow, 24, C.ink);
  text(d.premium ? 'Premium sampai' : 'Belum premium', 945, 778, 22);
  text(d.premium ? d.premiumExpired : '-', 945, 832, 48, { font: 'H', max: 325 });
  text(`Claim terakhir: ${bersih(d.lastClaim) || '-'}`, 945, 880, 20);

  return cv.toBuffer('image/png');
}

export default renderProfile;
