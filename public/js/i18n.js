/* public/js/i18n.js — terjemahan sisi web (ID/EN)
 *
 * Cara pakai di HTML:
 *   <span data-i18n="nav.dashboard">Dasbor</span>
 *   <input data-i18n-ph="auth.email" placeholder="Email" />
 *   <a data-i18n-title="nav.profil" title="Profil">…</a>
 * Tombol bahasa:
 *   <button data-lang-btn="id">IND</button>
 *   <button data-lang-btn="en">EN</button>
 * JS dinamis:
 *   window.t('mess.loading')            -> teks sesuai bahasa aktif
 *   window.i18n.setLang('en')
 *   document.addEventListener('i18n:change', …)  // gambar ulang teks dinamis
 *
 * Kamus diambil dari server: GET /api/i18n/:lang (sumber: config/lang/*.js),
 * disimpan di localStorage supaya pindah halaman tidak berkedip.
 */
(function () {
  'use strict';

  var KUNCI_SIMPAN = 'yb-lang';
  var KUNCI_KAMUS = 'yb-dict-';
  var VERSI_KAMUS = 13;   // naikkan setiap kamus berubah agar cache localStorage ikut segar
  var DUKUNG = ['id', 'en'];
  var BAWAAN = 'id';

  function simpanBaca(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function simpanTulis(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }

  function normal(kode) {
    var s = String(kode || '').toLowerCase().slice(0, 2);
    return DUKUNG.indexOf(s) >= 0 ? s : BAWAAN;
  }

  var bahasa = normal(simpanBaca(KUNCI_SIMPAN));
  var kamus = {};

  function t(kunci, vars) {
    var teks = kamus[kunci];
    if (teks === undefined) return kunci;
    if (!vars) return teks;
    return String(teks).replace(/\{(\w+)\}/g, function (cocok, nama) {
      return Object.prototype.hasOwnProperty.call(vars, nama) ? String(vars[nama]) : cocok;
    });
  }

  function terapkan(root) {
    var akar = root || document;
    akar.querySelectorAll('[data-i18n]').forEach(function (el) {
      el.textContent = t(el.getAttribute('data-i18n'));
    });
    akar.querySelectorAll('[data-i18n-ph]').forEach(function (el) {
      el.setAttribute('placeholder', t(el.getAttribute('data-i18n-ph')));
    });
    akar.querySelectorAll('[data-i18n-title]').forEach(function (el) {
      el.setAttribute('title', t(el.getAttribute('data-i18n-title')));
    });
    akar.querySelectorAll('[data-i18n-aria]').forEach(function (el) {
      el.setAttribute('aria-label', t(el.getAttribute('data-i18n-aria')));
    });

    document.querySelectorAll('[data-lang-btn]').forEach(function (btn) {
      var aktif = normal(btn.getAttribute('data-lang-btn')) === bahasa;
      btn.classList.toggle('is-active', aktif);
      btn.setAttribute('aria-pressed', aktif ? 'true' : 'false');
    });

    document.documentElement.setAttribute('lang', bahasa === 'en' ? 'en' : 'id');
    document.documentElement.setAttribute('data-lang', bahasa);
    siapPola();
    if (document.body) terjemahIsi(akar);
  }

  /* ── Mode otomatis: isi halaman diterjemahkan lewat kunci "src.<teks>" ──
     Halaman panel punya ratusan potongan teks; menandai satu per satu tidak
     praktis. Cukup daftarkan pasangan "teks Indonesia" → "teks Inggris" di
     kamus dengan prefiks src., termasuk teks yang dirender JS. */
  var LEWATI = { SCRIPT: 1, STYLE: 1, SVG: 1, CODE: 1, PRE: 1, TEXTAREA: 1, NOSCRIPT: 1, IFRAME: 1, CANVAS: 1 };
  var ATTR_ISI = ['placeholder', 'title', 'aria-label', 'alt'];
  var asliAttr = new WeakMap();
  function adaKunci(k) { return Object.prototype.hasOwnProperty.call(kamus, k); }
  /* Kunci yang memuat {n}/{a}/{b} diperlakukan sebagai pola, dipakai untuk teks
     yang disusun JS dengan angka (mis. "Sisa 28 hari" → "{n} days left"). */
  var pola = [];
  function siapPola() {
    pola = [];
    Object.keys(kamus).forEach(function (k) {
      if (k.indexOf('{') < 0 || k.slice(0, 4) !== 'src.') return;
      var kunci = k.slice(4), nama = [], re = '';
      for (var i = 0; i < kunci.length; i++) {
        var c = kunci.charAt(i);
        if (c === '{') {
          var tutup = kunci.indexOf('}', i);
          nama.push(kunci.slice(i + 1, tutup));
          re += '(.+?)';
          i = tutup;
        } else {
          re += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        }
      }
      pola.push([new RegExp('^' + re + '$'), kamus[k], nama]);
    });
    pola.sort(function (a, b) { return b[0].source.length - a[0].source.length; });
  }
  function cariPola(teks) {
    for (var i = 0; i < pola.length; i++) {
      var m = teks.match(pola[i][0]);
      if (!m) continue;
      var nilai = pola[i][1], nama = pola[i][2];
      for (var j = 0; j < nama.length; j++) {
        nilai = nilai.split('{' + nama[j] + '}').join(m[j + 1]);
      }
      return nilai;
    }
    return null;
  }

  var asliJudul = null;
  function satuTerjemah(teks) {
    var rapi = String(teks).trim();
    if (!rapi) return null;
    var kunci = 'src.' + rapi;
    if (adaKunci(kunci)) return kamus[kunci];
    return pola.length ? cariPola(rapi) : null;
  }
  function terjemahJudul() {
    if (!document.title) return;
    if (asliJudul === null) asliJudul = document.title;
    if (bahasa === 'id') {
      if (document.title !== asliJudul) document.title = asliJudul;
      return;
    }
    var hasil = asliJudul.split(' | ').map(function (bagian) {
      var utuh = satuTerjemah(bagian);
      if (utuh !== null) return utuh;
      return bagian.split(' \u2014 ').map(function (x) {
        var y = satuTerjemah(x);
        return y === null ? x : y;
      }).join(' \u2014 ');
    }).join(' | ');
    if (document.title !== hasil) document.title = hasil;
  }

  function terjemahIsi(akar) {
    terjemahJudul();
    var root = akar || document.body;
    if (!root) return;
    var it = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
    var n;
    while ((n = it.nextNode())) {
      var el = n.parentNode;
      if (!el || LEWATI[el.nodeName]) continue;
      if (el.closest && el.closest('[data-i18n], [data-i18n-off]')) continue;
      var teks = n.nodeValue, rapi = teks.trim();
      if (rapi.length < 2) continue;
      if (bahasa === 'id') {
        if (n.__asli !== undefined && n.nodeValue !== n.__asli) n.nodeValue = n.__asli;
        continue;
      }
      var kunci = 'src.' + rapi, hasil = null;
      if (adaKunci(kunci)) hasil = kamus[kunci];
      else if (pola.length) hasil = cariPola(rapi);
      if (hasil === null) continue;
      if (n.__asli === undefined) n.__asli = teks;
      var baru = teks.replace(rapi, hasil);
      if (baru !== n.nodeValue) n.nodeValue = baru;
    }
    var semua = root.querySelectorAll ? root.querySelectorAll('[placeholder], [title], [aria-label], [alt]') : [];
    Array.prototype.forEach.call(semua, function (el) {
      var simpan = asliAttr.get(el);
      if (!simpan) { simpan = {}; asliAttr.set(el, simpan); }
      ATTR_ISI.forEach(function (a) {
        if (!el.hasAttribute(a)) return;
        if (a === 'title' && el.hasAttribute('data-i18n-title')) return;
        if (a === 'aria-label' && el.hasAttribute('data-i18n-aria')) return;
        if (a === 'placeholder' && el.hasAttribute('data-i18n-ph')) return;
        var isi = el.getAttribute(a);
        if (bahasa === 'id') { if (simpan[a] !== undefined && isi !== simpan[a]) el.setAttribute(a, simpan[a]); return; }
        var kunci = 'src.' + String(isi).trim();
        if (!adaKunci(kunci)) return;
        if (simpan[a] === undefined) simpan[a] = isi;
        if (isi !== kamus[kunci]) el.setAttribute(a, kamus[kunci]);
      });
    });
  }

  function pantauIsi() {
    if (!window.MutationObserver || !document.body) return;
    var jeda = null;
    new MutationObserver(function () {
      if (bahasa === 'id' || jeda) return;
      jeda = setTimeout(function () { jeda = null; terjemahIsi(document.body); }, 200);
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
  }

  var janjiMuat = null;
  function muat(kode) {
    kode = normal(kode);
    if (janjiMuat && kamus.__bahasa === kode) return janjiMuat;

    var cache = simpanBaca(KUNCI_KAMUS + kode);
    if (cache) {
      try {
        var isi = JSON.parse(cache);
        if (isi && isi.__bahasa === kode && Number(isi.__v) === VERSI_KAMUS) { kamus = isi; terapkan(); }
      } catch (e) { /* cache rusak — abaikan, ambil dari server */ }
    }

    janjiMuat = fetch('/api/i18n/' + kode + '?v=' + VERSI_KAMUS, { cache: 'no-store', headers: { Accept: 'application/json' } })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (d && d.entri) {
          kamus = d.entri;
          kamus.__bahasa = kode;
          kamus.__v = VERSI_KAMUS;
          simpanTulis(KUNCI_KAMUS + kode, JSON.stringify(kamus));
        }
        terapkan();
        return kamus;
      })
      .catch(function () { return kamus; });
    return janjiMuat;
  }

  function setLang(kode) {
    bahasa = normal(kode);
    simpanTulis(KUNCI_SIMPAN, bahasa);
    return muat(bahasa).then(function () {
      terapkan();
      document.dispatchEvent(new CustomEvent('i18n:change', { detail: { lang: bahasa } }));
      return bahasa;
    });
  }

  document.addEventListener('click', function (ev) {
    var btn = ev.target.closest ? ev.target.closest('[data-lang-btn]') : null;
    if (!btn) return;
    ev.preventDefault();
    setLang(btn.getAttribute('data-lang-btn'));
  });

  window.t = t;
  window.i18n = {
    get lang() { return bahasa; },
    t: t,
    terapkan: terapkan,
    setLang: setLang,
    siap: function () { return janjiMuat || muat(bahasa); }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { muat(bahasa); pantauIsi(); });
  } else {
    muat(bahasa);
    pantauIsi();
  }
})();
