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
  }

  var janjiMuat = null;
  function muat(kode) {
    kode = normal(kode);
    if (janjiMuat && kamus.__bahasa === kode) return janjiMuat;

    var cache = simpanBaca(KUNCI_KAMUS + kode);
    if (cache) {
      try {
        var isi = JSON.parse(cache);
        if (isi && isi.__bahasa === kode) { kamus = isi; terapkan(); }
      } catch (e) { /* cache rusak — abaikan, ambil dari server */ }
    }

    janjiMuat = fetch('/api/i18n/' + kode, { headers: { Accept: 'application/json' } })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (d && d.entri) {
          kamus = d.entri;
          kamus.__bahasa = kode;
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
    document.addEventListener('DOMContentLoaded', function () { muat(bahasa); });
  } else {
    muat(bahasa);
  }
})();
