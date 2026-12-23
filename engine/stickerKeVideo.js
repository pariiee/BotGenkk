'use strict';

/**
 * engine/stickerKeVideo.js — WebP (stiker) → MP4, dikerjakan LOKAL.
 *
 * Endpoint API `api/tools/webptomp4` SELALU membalas 500
 * ("Failed to konversi WebP ke MP4") untuk WebP statis maupun animasi
 * (diuji 2026-12-23 dengan dua jenis WebP). Jadi jalur API ditinggalkan.
 *
 * ffmpeg bawaan server TIDAK bisa men-decode WebP animasi
 * ("Decoding error: Invalid data found when processing input"), tetapi
 * decoder PNG-nya normal. Karena itu:
 *
 *   1. Setiap frame diekstrak lewat sharp (bukan ffmpeg),
 *   2. disimpan sebagai PNG berurutan,
 *   3. lalu ffmpeg menggabungkannya jadi MP4 H.264.
 *
 * Stiker statis (1 frame) juga ditangani: hasilnya MP4 gambar diam yang
 * diputar ulang, supaya perilakunya seragam dengan stiker animasi.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const sharp = require('sharp');

const MAX_FRAME = 240;      // batas aman supaya tidak menumpuk file
const FPS = 10;
const MAKS_DETIK = 8;

/** Jalankan ffmpeg, kembalikan { code, err }. */
function ffmpeg(args, cwd) {
  return new Promise((resolve) => {
    const p = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'], cwd });
    let err = '';
    p.stderr.on('data', (d) => { if (err.length < 8000) err += d.toString(); });
    p.on('error', (e) => resolve({ code: -1, err: e.message }));
    p.on('close', (code) => resolve({ code, err }));
  });
}

/**
 * @param {Buffer} webp  isi stiker
 * @returns {Promise<Buffer>} MP4
 */
async function stickerKeMp4(webp) {
  if (!Buffer.isBuffer(webp) || !webp.length) throw new Error('stiker kosong');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stkv-'));
  try {
    const meta = await sharp(webp, { animated: true }).metadata();
    const total = Math.min(MAX_FRAME, Math.max(1, Number(meta.pages) || 1));
    const lebar = Number(meta.width) || 512;
    const tinggi = Number(meta.pageHeight || meta.height) || 512;

    // Stiker transparan harus di-flatten ke latar putih: MP4 tidak punya alpha.
    for (let i = 0; i < total; i++) {
      const png = await sharp(webp, { page: i, animated: false })
        .flatten({ background: '#FFFFFF' })
        .png()
        .toBuffer();
      fs.writeFileSync(path.join(dir, `f${String(i).padStart(4, '0')}.png`), png);
      void lebar; void tinggi; // hanya dipakai untuk info bila perlu
    }

    const args = [
      '-y',
      '-framerate', String(FPS),
      '-i', 'f%04d.png',
      // libx264 butuh dimensi genap
      '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2',
      '-c:v', 'libx264',
      '-pix_fmt', 'yuv420p',
      '-t', String(MAKS_DETIK),
      '-movflags', '+faststart',
      'out.mp4',
    ];

    const r = await ffmpeg(args, dir);
    const out = path.join(dir, 'out.mp4');
    if (r.code !== 0 || !fs.existsSync(out)) {
      const ringkas = r.err.split('\n').filter((l) => /error|invalid|no such/i.test(l)).slice(0, 2).join(' | ');
      throw new Error(ringkas || `ffmpeg gagal (kode ${r.code})`);
    }
    const buf = fs.readFileSync(out);
    if (buf.length < 500) throw new Error('hasil MP4 terlalu kecil');
    return buf;
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* dibersihkan OS */ }
  }
}

module.exports = { stickerKeMp4 };
