// Halaman ini dulunya inline <script>, jadi fungsi-fungsinya global.
// CSP sekarang nggak ngebolehin script inline, jadi dibungkus fungsi biasa —
// yang perlu dipanggil HTML diekspor ke window di bawah.
(function () {
  // ── Live stats ──────────────────────────────────────────────────
  function updateStats(s) {
    const short = n => n >= 1000 ? Math.round(n / 1000) + 'k' : String(n);
    const set = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.textContent = val;
    };
    set('stat-bots', (s.total_bots_online ?? 0).toLocaleString('id-ID'));
    set('stat-users', (s.total_users ?? 0).toLocaleString('id-ID'));
    set('stat-messages', (s.total_messages ?? 0).toLocaleString('id-ID'));
    if (s.total_commands) {
      set('stat-commands', Number(s.total_commands).toLocaleString('id-ID'));
      set('mk-cmds', Number(s.total_commands).toLocaleString('id-ID'));
      set('rfc-cmds', Number(s.total_commands).toLocaleString('id-ID'));
    }
    set('mk-msgs', short(s.total_messages ?? 0));
    set('mk-bots', short(s.total_bots_online ?? 0));
  }
  try {
    const ws = new WebSocket((location.protocol === 'https:' ? 'wss' : 'ws') + '://' + location.host);
    ws.onmessage = e => { try { const d = JSON.parse(e.data); if (d.type === 'stats') updateStats(d.payload); } catch {} };
    ws.onclose = () => setTimeout(() => { try { location.reload(); } catch {} }, 15000);
  } catch {}
  fetch('/api/stats').then(r => r.json()).then(d => { if (d.ok) updateStats(d.stats); }).catch(() => {});

  // ── Harga ───────────────────────────────────────────────────────
  // Diambil dari /api/plans, bukan ditulis ulang di HTML — kalau admin ubah
  // harga di /admin, landing ikut berubah (nggak ada angka yang bisa basi).
  // Isi kartunya dari `daftarPaket()` (act.js) — sama persis dengan /pricing.
  const T = (k, f, v) => { const x = (window.t ? window.t(k, v) : k); return x === k ? f : x; };
  const rupiah = n => 'Rp' + Number(n || 0).toLocaleString('id-ID');
  const grid = document.getElementById('price-grid');
  let paketData = null, hargaAnimasi = false;
  function gambarHarga() {
    const d = paketData;
    if (!d || !d.ok) return;
    grid.innerHTML = '';
    d.plans.forEach((p, idx) => {
      const k = daftarPaket(p, d.fitur || 0);
      const isPop = idx === 1 || p.name.toLowerCase().includes('pro') || p.name.toLowerCase().includes('premium');
      const tierKey = idx === 0 ? 'starter' : (idx === 1 ? 'pro' : 'enterprise');
      const taglines = {
        basic: 'Solusi awal otomatisasi bot personal & pengujian.',
        juragan: 'Kapasitas lebih besar untuk bisnis & operasional tim.',
        sultan: 'Performa maksimal tanpa batas untuk komunitas skala besar.'
      };
      const kunciTagline = taglines[p.id?.toLowerCase()] ? p.id.toLowerCase()
        : (taglines[p.name?.toLowerCase()] ? p.name.toLowerCase() : 'basic');
      const tagline = T('home.tagline_' + kunciTagline, taglines[kunciTagline]);
      const el = document.createElement('div');
      el.className = 'price-card' + (isPop ? ' price-card-popular' : '') + ' tier-' + tierKey;
      el.innerHTML =
        '<div class="pc-top-box">' +
          '<div class="pc-tier-header">' +
            '<span class="pc-tier-icon pc-icon-' + tierKey + '"></span>' +
            '<span class="pc-tier-title">' + p.name.toUpperCase() + '</span>' +
          '</div>' +
          '<div class="pc-tagline">' + tagline + '</div>' +
          '<div class="pc-price-wrap">' +
            '<span class="pc-price-val">' + rupiah(p.price) + '</span>' +
            '<span class="pc-price-cycle">' + T('home.plan_cycle', '/ ' + p.days + ' hari', { n: p.days }) + '</span>' +
          '</div>' +
        '</div>' +
        '<a class="btn pc-cta-btn ' + (isPop ? 'btn-pop' : 'btn-ghost') + '" href="/register">' +
          T('home.plan_cta', 'Get Started') + ' <svg class="arr-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="7" y1="17" x2="17" y2="7"/><polyline points="7 7 17 7 17 17"/></svg>' +
        '</a>' +
        '<div class="pc-feat-label">' + T('home.plan_feat_label', 'FEATURES &amp; CAPACITY') + '</div>' +
        '<ul class="pc-feat-list">' +
          k.baris.map(t => '<li><span class="pc-check-disc"><svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg></span><span>' + t + '</span></li>').join('') +
        '</ul>' +
        (k.extra ? '<div class="pc-extra-tag">' + k.extra + '</div>' : '');
      grid.appendChild(el);
    });

    if (!hargaAnimasi && window.gsap && window.ScrollTrigger) {
      hargaAnimasi = true;
      gsap.from('#price-grid .price-card', {
        scrollTrigger: { trigger: '#harga', start: 'top 82%' },
        y: 50, opacity: 0, stagger: 0.14, duration: 0.85, ease: 'power3.out'
      });
      ScrollTrigger.refresh();
    }
  }
  fetch('/api/plans').then(r => r.json()).then(d => { if (!d?.ok) return; paketData = d; gambarHarga(); }).catch(() => {});

  // ── Testimoni (3 Card Sempurna: Discord, WhatsApp, Telegram) ────
  const tst = [
    { n: "Fajar Nugraha", rk: 'home.tst_role_1', r: "Komunitas Gaming Discord", tk: 'home.tst_1', t: "Fitur music voice player di Discord jernih banget, ga pernah ngadat dan streaming instan. Rekomended buat server rame." },
    { n: "Siti Rahmawati", rk: 'home.tst_role_2', r: "Owner Online Shop WA", tk: 'home.tst_2', t: "Auto-responder WhatsApp bantu jawab ratusan chat pembeli tiap hari tanpa delay. Penjualan toko naik drastis." },
    { n: "Budi Santoso", rk: 'home.tst_role_3', r: "Admin Grup Telegram", tk: 'home.tst_3', t: "Fitur auto-moderasi anti-link dan antispam sangat ampuh ngebersihin grup dari spammer dan bot phising." }
  ];
  const g = document.getElementById("tst-grid");
  function gambarTesti() {
  g.innerHTML = '';
  const starSvg = '<svg width="14" height="14" viewBox="0 0 24 24" fill="#f59e0b" stroke="#f59e0b"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>';
  const starBlock = '<div class="tst-head"><div class="tst-stars">' + starSvg.repeat(5) + '</div><span class="tst-rating-tag">' + T('home.tst_rating', 'Rating') + '</span></div>';
  tst.forEach(x => {
    const el = document.createElement("div");
    el.className = "tst";
    el.innerHTML =
      starBlock +
      '<p class="tst-t">“' + T(x.tk, x.t) + '”</p>' +
      '<div class="tst-f"><i>' + x.n[0] + '</i><div><b>' + x.n + '</b><span>' + T(x.rk, x.r) + '</span></div></div>';
    g.appendChild(el);
  });
  }
  gambarTesti();

  // ── Auth modal ──────────────────────────────────────────────────
  function openAuth(mode) {
    document.getElementById('auth-overlay').classList.add('show');
    switchAuth(mode);
  }
  function closeAuth() { document.getElementById('auth-overlay').classList.remove('show'); }
  function switchAuth(mode) {
    const show = mode === 'register' ? 'auth-register' : 'auth-login';
    document.getElementById('auth-login').style.display  = show === 'auth-login'  ? 'block' : 'none';
    document.getElementById('auth-register').style.display = show === 'auth-register' ? 'block' : 'none';
  }
  document.getElementById('auth-overlay').addEventListener('click', e => { if (e.target === e.currentTarget) closeAuth(); });

  async function authFetch(url, body) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(body)
    });
    return res.json();
  }

  document.getElementById('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = document.getElementById('login-error');
    err.classList.remove('show');
    try {
      const data = await authFetch('/api/auth/login', {
        username: document.getElementById('login-username').value.trim(),
        password: document.getElementById('login-password').value
      });
      if (data.ok) location.href = '/dashboard';
      else { err.textContent = data.message; err.classList.add('show'); }
    } catch { err.textContent = 'Gagal terhubung ke server'; err.classList.add('show'); }
  });

  document.getElementById('register-form').addEventListener('submit', (e) => {
    e.preventDefault();
    location.href = '/register';
  });

  // Cek sesi via cookie — kalau sudah login, langsung ke dashboard
  fetch('/api/auth/me', { credentials: 'include' }).then(r => r.json()).then(d => {
    if (d.ok) location.href = '/dashboard';
  }).catch(() => {});
  // ── Floating Glass Pill Navbar on Scroll (Hysteresis Anti-Jitter) ──
  const navEl = document.querySelector('.top-nav') || document.querySelector('body.page-index > nav');
  if (navEl) {
    let isScrolled = false;
    const onNavScroll = function () {
      const y = window.scrollY || window.pageYOffset || 0;
      if (!isScrolled && y > 40) {
        isScrolled = true;
        navEl.classList.add('scrolled');
      } else if (isScrolled && y < 10) {
        isScrolled = false;
        navEl.classList.remove('scrolled');
      }
    };
    window.addEventListener('scroll', onNavScroll, { passive: true });
    onNavScroll();
  }

  // ── Scroll-spy navbar ───────────────────────────────────────────
  // Nggak mindahin apa pun, cuma nandain tautan yang lagi dibaca.
  // Batasnya sempit (-45% atas, -50% bawah) = pita tipis di tengah layar,
  // jadi cuma satu bagian yang "menang" walaupun dua section kelihatan.
  const tautan = Array.prototype.slice.call(document.querySelectorAll('.nav-links a[href^="#"]'));
  if (tautan.length && 'IntersectionObserver' in window) {
    const io = new IntersectionObserver(function (es) {
      es.forEach(function (e) {
        if (!e.isIntersecting) return;
        tautan.forEach(function (a) { a.classList.toggle('active', a.getAttribute('href') === '#' + e.target.id); });
      });
    }, { rootMargin: '-45% 0px -50% 0px' });
    tautan.forEach(function (a) { const s = document.querySelector(a.getAttribute('href')); if (s) io.observe(s); });
  }

  // ── GSAP + ScrollTrigger Staggered Bento Lift (Opsi 1) ───────────
  if (window.gsap && window.ScrollTrigger) {
    gsap.registerPlugin(ScrollTrigger);

    // 1. Section Headings & Labels Reveal
    document.querySelectorAll('body.page-index section .wrap > h2, body.page-index section .sec-label, body.page-index section .sub').forEach(function (el) {
      gsap.from(el, {
        scrollTrigger: { trigger: el, start: 'top 88%' },
        y: 35, opacity: 0, duration: 0.75, ease: 'power3.out'
      });
    });

    // 2. Stats cards stagger (once + clearProps untuk mencegah glitch posisi tangga)
    gsap.from('#stats .stat', {
      scrollTrigger: { trigger: '#stats', start: 'top 85%', once: true },
      y: 40, opacity: 0, stagger: 0.08, duration: 0.7, ease: 'power3.out',
      clearProps: 'transform,opacity'
    });

    // 3. Features bento cards stagger
    gsap.from('#features .card', {
      scrollTrigger: { trigger: '#features', start: 'top 80%' },
      y: 55, opacity: 0, stagger: 0.12, duration: 0.85, ease: 'power3.out'
    });

    // 4. How-to steps stagger
    gsap.from('#howto .step', {
      scrollTrigger: { trigger: '#howto', start: 'top 80%' },
      y: 50, opacity: 0, stagger: 0.12, duration: 0.8, ease: 'power3.out'
    });

    // 5. Testimonials cards stagger & left box
    gsap.from('#testimoni .tst', {
      scrollTrigger: { trigger: '#testimoni', start: 'top 80%' },
      y: 45, opacity: 0, stagger: 0.1, duration: 0.8, ease: 'power3.out'
    });
    const tstLeft = document.querySelector('.tst-left-box');
    if (tstLeft) {
      gsap.from(tstLeft, {
        scrollTrigger: { trigger: '#testimoni', start: 'top 82%' },
        y: 40, opacity: 0, duration: 0.85, ease: 'power3.out'
      });
    }

    // 6. Footer bersih tanpa overlapping animasi paksa
  }

  document.addEventListener('i18n:change', function () { gambarHarga(); gambarTesti(); });
  if (window.i18n && window.i18n.siap) window.i18n.siap().then(function () { gambarHarga(); gambarTesti(); });

window.toggleTheme = toggleTheme; window.openAuth = openAuth; window.closeAuth = closeAuth;
window.switchAuth = switchAuth;

})();
