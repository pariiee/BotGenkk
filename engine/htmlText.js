'use strict';

/**
 * engine/htmlText.js — normalisasi teks yang datang dari API/scraper.
 *
 * Beberapa endpoint Instagram mengembalikan nama/caption sebagai HTML entity,
 * mis. "&#x1d4f5;" untuk 𝓵. Menampilkan mentah membuat caption sulit dibaca.
 */

/** Decode entity numerik decimal/hex serta entity umum yang sering muncul. */
function decodeHtmlEntities(value) {
  let text = String(value ?? '');
  if (!text.includes('&')) return text;

  const named = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  };

  // Ulangi beberapa kali untuk entity yang tersarang, dengan batas aman.
  for (let pass = 0; pass < 3 && /&(?:#\d+|#x[0-9a-f]+|[a-z]+);/i.test(text); pass++) {
    text = text.replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi, (match, dec, hex, name) => {
      try {
        if (dec) return String.fromCodePoint(Number(dec));
        if (hex) return String.fromCodePoint(parseInt(hex, 16));
        const key = String(name).toLowerCase();
        return Object.prototype.hasOwnProperty.call(named, key) ? named[key] : match;
      } catch {
        return match; // code point tidak valid: biarkan apa adanya
      }
    });
  }
  return text;
}

/** Decode entity + unicode escape + rapikan whitespace untuk tampilan. */
function teksApi(value, max = 0) {
  let text = decodeHtmlEntities(value)
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\s+/g, ' ')
    .trim();
  if (max > 0 && text.length > max) text = text.slice(0, max - 1) + '…';
  return text;
}

module.exports = { decodeHtmlEntities, teksApi };
