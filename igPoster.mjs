import { createRequire } from 'node:module';
import { createCanvas, loadImage, GlobalFonts } from '@napi-rs/canvas';

/**
 * igPoster.mjs — poster profil Instagram untuk .stalkig/.igstalk.
 * renderIg(result) -> Buffer PNG 1080x1500.
 *
 * Avatar dan thumbnail recent_posts dimuat sejajar. Kegagalan salah satu
 * gambar tidak menggagalkan poster: avatar memakai inisial dan post kosong
 * memakai placeholder. Semua teks dari API dibersihkan dari karakter kontrol.
 */

const require = createRequire(import.meta.url);
const { teksApi } = require('./engine/htmlText.js');
for (const [weight, name] of [[500, 'M'], [800, 'B']]) {
  try {
    GlobalFonts.registerFromPath(require.resolve(`@fontsource/manrope/files/manrope-latin-${weight}-normal.woff2`), name);
  } catch { /* fallback font sistem tetap dipakai */ }
}

const FB = '"Noto Color Emoji", "Noto Sans CJK SC", "Noto Sans", "DejaVu Sans", sans-serif';
const W = 1080;
const H = 1500;
const bersih = (v) => teksApi(String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' '));

const ambil = async (url) => {
  if (!url || typeof url !== 'string' || !/^https?:\/\//i.test(url.replace(/&amp;/g, '&'))) return null;
  try {
    const r = await fetch(url.replace(/&amp;/g, '&'), {
      signal: AbortSignal.timeout(8000),
      headers: { 'User-Agent': 'Mozilla/5.0' },
    });
    if (!r.ok) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    return buf.length > 500 ? await loadImage(buf) : null;
  } catch {
    return null;
  }
};

export async function renderIg(d = {}) {
  const recentPosts = Array.isArray(d.recent_posts)
    ? d.recent_posts
    : (Array.isArray(d.posts) && typeof d.posts !== 'number' ? d.posts : []);
  const posts = recentPosts.slice(0, 6);
  const [avatar, ...thumbs] = await Promise.all([
    ambil(d.avatar || d.metadata?.avatar),
    ...posts.map((p) => ambil(p?.thumbnail || p?.image || p?.display_url || p?.media_url)),
  ]);

  const cv = createCanvas(W, H);
  const g = cv.getContext('2d');

  const grad = (x, y, w, h) => {
    const gr = g.createLinearGradient(x, y + h, x + w, y);
    [[0, '#FEDA75'], [0.25, '#FA7E1E'], [0.5, '#D62976'], [0.75, '#962FBF'], [1, '#4F5BD5']]
      .forEach(([stop, color]) => gr.addColorStop(stop, color));
    return gr;
  };
  const box = (x, y, w, h, color, r = 0) => {
    g.fillStyle = color;
    g.beginPath();
    g.roundRect(x, y, Math.max(1, w), Math.max(1, h), r);
    g.fill();
  };
  const text = (t, x, y, size, { font = 'M', color = '#17141F', align = 'left', max } = {}) => {
    g.font = `${size}px ${font}, ${FB}`;
    g.textAlign = align;
    g.fillStyle = color;
    g.textBaseline = 'alphabetic';
    let value = bersih(t);
    if (max && g.measureText(value).width > max) {
      const chars = [...value];
      while (chars.length && g.measureText(chars.join('') + '…').width > max) chars.pop();
      value = chars.join('') + '…';
    }
    g.fillText(value, x, y);
    return g.measureText(value).width;
  };
  const cover = (img, x, y, w, h) => {
    const k = Math.max(w / img.width, h / img.height);
    g.drawImage(img, x + (w - img.width * k) / 2, y + (h - img.height * k) / 2, img.width * k, img.height * k);
  };

  box(0, 0, W, H, '#FFFFFF');
  box(0, 0, W, 330, grad(0, 0, W, 330));
  box(40, 220, 1000, 500, '#FFFFFF', 44);

  // Avatar dengan cincin gradasi.
  const circle = (r, color) => {
    g.fillStyle = color;
    g.beginPath();
    g.arc(540, 230, r, 0, Math.PI * 2);
    g.fill();
  };
  circle(134, '#FFF');
  circle(124, grad(416, 106, 248, 248));
  circle(112, '#FFF');
  g.save();
  g.beginPath();
  g.arc(540, 230, 104, 0, Math.PI * 2);
  g.clip();
  if (avatar) {
    cover(avatar, 436, 126, 208, 208);
  } else {
    box(436, 126, 208, 208, '#EFEDF3');
    text(bersih(d.name || d.username || '?').slice(0, 1).toUpperCase(), 540, 262, 92, {
      font: 'B', color: '#8B8498', align: 'center',
    });
  }
  g.restore();

  // Nama + centang terverifikasi.
  const nameW = text(d.name || d.username || 'Instagram', 540, 430, 54, { font: 'B', align: 'center', max: 860 });
  if (d.metadata?.is_verified) {
    const x = Math.min(1000, 540 + nameW / 2 + 34);
    const y = 412;
    g.fillStyle = '#1D9BF0';
    g.beginPath();
    g.arc(x, y, 19, 0, Math.PI * 2);
    g.fill();
    g.strokeStyle = '#FFF';
    g.lineWidth = 4.5;
    g.lineCap = 'round';
    g.lineJoin = 'round';
    g.beginPath();
    g.moveTo(x - 9, y);
    g.lineTo(x - 2, y + 7);
    g.lineTo(x + 10, y - 7);
    g.stroke();
  }
  text(`@${bersih(d.username || 'instagram')}`, 540, 478, 30, { color: '#77707F', align: 'center', max: 900 });
  if (d.bio || d.metadata?.description) {
    text(bersih(d.bio || d.metadata?.description).replace(/\s+/g, ' '), 540, 524, 26, { align: 'center', max: 900 });
  }

  const stats = [
    [d.posts_formatted ?? d.metadata?.posts ?? d.posts ?? 0, 'Postingan'],
    [d.followers_formatted ?? d.metadata?.followers ?? d.followers ?? 0, 'Pengikut'],
    [d.following_formatted ?? d.metadata?.following ?? d.following ?? 0, 'Mengikuti'],
  ];
  stats.forEach(([value, label], i) => {
    const x = 68 + i * 318;
    box(x, 556, 308, 138, '#F6F4F9', 28);
    text(bersih(value), x + 154, 628, 56, { font: 'B', align: 'center', max: 280 });
    text(label, x + 154, 668, 24, { color: '#77707F', align: 'center' });
  });

  text('Postingan terbaru', 44, 790, 36, { font: 'B' });
  const size = 320;
  for (let i = 0; i < 6; i++) {
    const x = 44 + (i % 3) * (size + 16);
    const y = 820 + Math.floor(i / 3) * (size + 16);
    const post = posts[i];
    g.save();
    g.beginPath();
    g.roundRect(x, y, size, size, 26);
    g.clip();
    if (post) {
      if (thumbs[i]) cover(thumbs[i], x, y, size, size);
      else box(x, y, size, size, '#E9E6EF');
      box(x, y + size - 66, size, 66, 'rgba(15,10,25,.72)');
      text(bersih(post.caption).replace(/\s+/g, ' ') || 'Tanpa caption', x + 20, y + size - 24, 22, {
        color: '#FFF', max: size - 40,
      });
      if (post.type === 'video' || post.product_type === 'clips') {
        box(x + size - 104, y + 16, 88, 40, 'rgba(15,10,25,.72)', 20);
        text('Reel', x + size - 60, y + 44, 22, { font: 'B', color: '#FFF', align: 'center' });
      }
    } else {
      box(x, y, size, size, grad(x, y, size, size));
      text('Selengkapnya di', x + size / 2, y + 150, 28, { color: '#FFF', align: 'center' });
      text(`@${bersih(d.username || 'instagram')}`, x + size / 2, y + 196, 30, {
        font: 'B', color: '#FFF', align: 'center', max: size - 32,
      });
    }
    g.restore();
  }

  return cv.toBuffer('image/png');
}

export default renderIg;
