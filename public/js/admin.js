// Halaman Administrator — user, pesanan, harga & benefit.
// Hanya admin tertinggi yang boleh masuk; server menolak 403 kalau bukan.
(function () {
  let paket = [];
  let paketUsage = {};   // { id_paket: jumlah user } dari server
  let paketMeta = null;  // { updated_at, updated_by, perubahan[] }
  let paketTakDikenal = []; // [{ plan, jumlah }] — paket hilang yang masih dipakai
  let userAktif = null;
  let cacheUser = [];

  async function api(path, opts = {}) {
    try {
      const res = await fetch(path, {
        ...opts,
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) }
      });
      if (res.status === 401) { location.href = '/'; return null; }
      // 403 = bukan admin. Dulu cuma diem-diem lempar ke /dashboard, jadi
      // kelihatan seperti halaman yang "balik sendiri". Kasih alasannya.
      if (res.status === 403) {
        const j = await res.json().catch(() => ({}));
        alert(j.message || 'Akses ditolak');
        location.href = '/dashboard';
        return null;
      }
      return res.json();
    } catch { return null; }
  }

  const rupiah = (n) => 'Rp' + Number(n || 0).toLocaleString('id-ID');
  const tanggal = (s) => s ? new Date(s).toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const tanggalJam = (s) => s ? new Date(s).toLocaleString('id-ID', { day: '2-digit', month: 'short', year: '2-digit', hour: '2-digit', minute: '2-digit' }) : '\u2014';

  // Server kirim created_at UTC (kolom MySQL default TIMESTAMP). Tanpa 'Z', JS
  // bacanya sebagai waktu lokal → jamnya meleset sebesar offset. (sama spt bot-detail.js)
  function logTime(v) {
    if (!v) return '';
    const s = /Z|[+-]\d\d:?\d\d$/.test(v) ? v : String(v).replace(' ', 'T') + 'Z';
    const d = new Date(s);
    return isNaN(d) ? String(v) : d.toLocaleTimeString('id-ID', { hour12: false });
  }

  // ── Custom Glassmorphic Dialog System (ganti prompt/confirm/alert bawaan) ──
  // Warna dialog dipaksa inline: CSS tema otomatis OS bisa membuat teks putih di atas kartu putih.
  function rapikanDialog(root) {
    try {
      const m = (getComputedStyle(document.body).backgroundColor || '').match(/[\d.]+/g);
      const dark = m && m.length >= 3 && (0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2]) < 110;
      const card = dark ? '#151822' : '#ffffff';
      const fg = dark ? '#f8fafc' : '#0f172a';
      const mut = dark ? '#94a3b8' : '#64748b';
      const line = dark ? 'rgba(255,255,255,.12)' : 'rgba(15,23,42,.10)';
      const box = root.querySelector('.modal');
      if (box) {
        box.style.setProperty('background', card, 'important');
        box.style.setProperty('border-color', line, 'important');
        box.style.setProperty('color', fg, 'important');
      }
      root.querySelectorAll('h2,h3,h4,strong').forEach(function (el) { el.style.setProperty('color', fg, 'important'); });
      root.querySelectorAll('p,.hint').forEach(function (el) { el.style.setProperty('color', mut, 'important'); });
      root.querySelectorAll('.btn-outline').forEach(function (b) {
        b.style.setProperty('background', card, 'important');
        b.style.setProperty('color', fg, 'important');
        b.style.setProperty('border', '1.5px solid ' + (dark ? 'rgba(255,255,255,.22)' : '#cbd5e1'), 'important');
      });
      root.querySelectorAll('pre').forEach(function (el) {
        el.style.setProperty('background', '#0f1115', 'important');
        el.style.setProperty('color', '#e2e8f0', 'important');
        el.style.setProperty('border-color', '#23262d', 'important');
      });
      root.querySelectorAll('.inp').forEach(function (i) {
        i.style.setProperty('background', dark ? '#0f1115' : '#f8fafc', 'important');
        i.style.setProperty('color', fg, 'important');
        i.style.setProperty('border-color', line, 'important');
      });
      const x = root.querySelector('.modal-close');
      if (x) x.style.setProperty('color', mut, 'important');
    } catch (e) {}
  }

  function customDialog({ title, message, hint = '', placeholder = '', defaultValue = '', okText = 'Oke', cancelText = 'Batal', isPrompt = false, isAlert = false, danger = false }) {
    return new Promise((resolve) => {
      const existing = document.getElementById('admin-dialog-overlay');
      if (existing) existing.remove();

      const overlay = document.createElement('div');
      overlay.id = 'admin-dialog-overlay';
      overlay.className = 'overlay';
      overlay.style.cssText = 'display:flex;align-items:center;justify-content:center;z-index:999999;';

      const okBtnCls = danger ? 'btn btn-danger btn-sm' : 'btn btn-dark btn-sm';
      const promptHtml = isPrompt ? `
        <div style="margin:16px 0 18px;">
          <input class="inp" id="dlg-inp" value="${esc(defaultValue)}" placeholder="${esc(placeholder)}" style="width:100%;height:44px;font-size:14px;box-sizing:border-box;" autocomplete="off" />
          ${hint ? `<div class="hint" style="margin-top:6px;font-size:12px;line-height:1.4;">${hint}</div>` : ''}
        </div>
      ` : '';

      overlay.innerHTML = `
        <div class="modal">
          <h3 style="margin:0 0 8px;font-size:18px;font-weight:700;letter-spacing:-.01em;">${esc(title)}</h3>
          <p style="margin:0;font-size:13.5px;line-height:1.55;white-space:pre-line;">${esc(message)}</p>
          ${promptHtml}
          <div style="display:flex;gap:10px;justify-content:flex-end;margin-top:${isPrompt ? '0' : '22px'};">
            ${!isAlert ? `<button type="button" class="btn btn-outline" id="dlg-cancel">${esc(cancelText)}</button>` : ''}
            <button type="button" class="${okBtnCls}" id="dlg-ok">${esc(okText)}</button>
          </div>
        </div>
      `;

      document.body.appendChild(overlay);
      rapikanDialog(overlay);

      const inp = overlay.querySelector('#dlg-inp');
      const btnOk = overlay.querySelector('#dlg-ok');
      const btnCancel = overlay.querySelector('#dlg-cancel');

      function close(val) {
        overlay.remove();
        resolve(val);
      }

      if (btnCancel) {
        btnCancel.addEventListener('click', () => close(isPrompt ? null : false));
      }
      btnOk.addEventListener('click', () => {
        close(isPrompt ? (inp ? inp.value : '') : true);
      });
      overlay.addEventListener('click', (e) => {
        if (e.target === overlay) close(isPrompt ? null : false);
      });

      if (inp) {
        inp.focus();
        inp.select();
        inp.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            btnOk.click();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            if (btnCancel) btnCancel.click();
            else close(null);
          }
        });
      } else {
        btnOk.focus();
      }
    });
  }

  function customConfirm({ title = 'Konfirmasi', message, okText = 'Lanjutkan', cancelText = 'Batal', danger = false }) {
    return customDialog({ title, message, okText, cancelText, danger, isPrompt: false });
  }

  function customPrompt({ title, message, hint = '', placeholder = '', defaultValue = '', okText = 'Simpan', cancelText = 'Batal' }) {
    return customDialog({ title, message, hint, placeholder, defaultValue, okText, cancelText, isPrompt: true });
  }

  // dipakai juga oleh halaman lain (mis. detail user)
  window.customConfirm = customConfirm;
  window.customPrompt = customPrompt;

  // ── Floating Action Popover Menu (3-dots ⋮) ─────────────────────────
  let menuAktif = null;
  function tutupAksiMenu() {
    if (menuAktif) {
      menuAktif.remove();
      menuAktif = null;
    }
    document.querySelectorAll('.btn-more.active').forEach(b => b.classList.remove('active'));
  }
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.action-popover') && !e.target.closest('.btn-more')) {
      tutupAksiMenu();
    }
  });
  window.addEventListener('scroll', tutupAksiMenu, { passive: true });
  window.addEventListener('resize', tutupAksiMenu, { passive: true });

  function bukaMenuAksi(e, btn, items) {
    e.stopPropagation();
    if (btn.classList.contains('active')) {
      tutupAksiMenu();
      return;
    }
    tutupAksiMenu();
    btn.classList.add('active');

    const pop = document.createElement('div');
    pop.className = 'action-popover';
    pop.innerHTML = items.map(it => {
      if (it.divider) return '<div class="act-divider"></div>';
      const cls = 'act-item' + (it.danger ? ' act-danger' : '');
      const ic = it.icon ? `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${it.icon}</svg>` : '';
      if (it.href) {
        return `<a href="${it.href}" class="${cls}">${ic}<span>${it.label}</span></a>`;
      }
      return `<button type="button" class="${cls}" data-act="${it.act}">${ic}<span>${it.label}</span></button>`;
    }).join('');

    document.body.appendChild(pop);
    menuAktif = pop;

    const rect = btn.getBoundingClientRect();
    const popWidth = 175;
    let left = rect.right + window.scrollX - popWidth;
    if (left < 10) left = 10;
    let top = rect.bottom + window.scrollY + 6;
    // Menu bot panjang (11 item). Kalau tidak muat ke bawah, buka ke atas
    // lalu batasi tingginya supaya tetap bisa digulir di layar HP.
    const maxBawah = window.innerHeight + window.scrollY - 10;
    const tinggiPop = pop.offsetHeight;
    if (top + tinggiPop > maxBawah) {
      const atas = rect.top + window.scrollY - tinggiPop - 6;
      top = atas >= window.scrollY + 10 ? atas : Math.max(window.scrollY + 10, maxBawah - tinggiPop);
    }
    if (top + tinggiPop > maxBawah) {
      pop.style.maxHeight = Math.max(180, maxBawah - top) + 'px';
      pop.style.overflowY = 'auto';
    }
    pop.style.top = top + 'px';
    pop.style.left = left + 'px';

    pop.querySelectorAll('.act-item').forEach(el => {
      el.addEventListener('click', () => {
        setTimeout(tutupAksiMenu, 60);
      });
    });
  }

  window.menuUser = function (id, username, isActive, el, e) {
    const uName = esc(username);
    const akun = cacheUser.find((x) => x.id === id) || {};
    const items = [
      { label: 'Edit Akun', act: `bukaUser(${id})`, icon: '<path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>' },
      { label: 'Atur Saldo', act: `bukaSaldo(${id}, '${uName}')`, icon: '<rect x="2" y="4" width="20" height="16" rx="2"/><line x1="2" y1="10" x2="22" y2="10"/>' },
      { label: 'Tambah Slot', act: `tambahSlotUser(${id})`, icon: '<rect x="3" y="3" width="18" height="18" rx="2"/><line x1="12" y1="8" x2="12" y2="16"/><line x1="8" y1="12" x2="16" y2="12"/>' }
    ];
    // Akun yang belum punya baris verifikasi masih tampil "Belum Verifikasi".
    // Admin bisa menandainya terverifikasi tanpa menunggu user klik tautan email.
    if (!akun.email_verified) {
      items.push({ label: 'Verifikasi Manual', act: `verifikasiUser(${id})`, icon: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><polyline points="9 12 11 14 15 10"/>' });
    }
    items.push(
      { label: isActive ? 'Matikan Akun' : 'Aktifkan Akun', act: `toggleAktif(${id}, ${isActive ? 0 : 1})`, icon: '<path d="M18.36 6.64a9 9 0 1 1-12.73 0"/><line x1="12" y1="2" x2="12" y2="12"/>' },
      { divider: true },
      { label: 'Hapus User', act: `hapusUser(${id}, '${uName}')`, danger: true, icon: '<polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>' }
    );
    bukaMenuAksi(e, el, items);
  };

  /** Salin teks ke clipboard + toast. Panel selalu HTTPS, jadi clipboard API ada. */
  window.salinTeks = async function (teks, label) {
    const t = String(teks || '').trim();
    if (!t) { showToast('Tidak ada yang bisa disalin', 'error'); return; }
    let beres = false;
    try {
      await navigator.clipboard.writeText(t);
      beres = true;
    } catch (e) {
      // Cadangan untuk browser yang memblokir clipboard API.
      const ta = document.createElement('textarea');
      ta.value = t;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-1000px';
      document.body.appendChild(ta);
      ta.select();
      try { beres = document.execCommand('copy'); } catch (_) { beres = false; }
      ta.remove();
    }
    showToast(beres ? (label || 'Teks') + ' disalin: ' + t : 'Gagal menyalin', beres ? 'success' : 'error');
  };

  // Catatan: bot dihentikan/dinyalakan lewat endpoint yang sama dengan halaman
  // Kontrol, jadi tidak ada logika baru di backend.
  window.nyalakanBot = async function (id, pakaiPairing) {
    const b = petaBot.get(Number(id)) || {};
    const nama = namaBot(id);
    const pairing = pakaiPairing === true || pakaiPairing === 1;
    const ok = await customConfirm({
      title: (pairing ? 'Minta Kode Pairing — ' : 'Nyalakan — ') + nama,
      message: pairing
        ? 'Bot akan dijalankan dengan kode pairing (bukan QR). Kode 8 digit muncul di log beberapa detik lagi — buka WhatsApp → Perangkat Tertaut → Tautkan dengan nomor telepon, lalu masukkan kodenya.'
        : 'Sesi bot akan dinyalakan. Kalau sesi masih tersimpan, bot langsung online tanpa scan ulang.' +
          (b.is_running ? ' Bot ini sedang jalan, jadi sesi lamanya akan diganti.' : ''),
      okText: pairing ? 'Minta Kode' : 'Nyalakan',
    });
    if (!ok) return;
    const d = await api('/api/bots/' + id + '/start', {
      method: 'POST',
      body: JSON.stringify({ use_pairing_code: pairing }),
    });
    showToast((d && d.message) || (d && d.ok ? 'Perintah dikirim' : 'Gagal menyalakan bot'), d && d.ok ? 'success' : 'error');
    if (!d || !d.ok) return;
    muatBot();
    if (pairing) {
      bukaLog(id);
      setTimeout(muatLog, 2500);
      setTimeout(muatLog, 6000);
    }
  };

  window.hentikanBot = async function (id) {
    const nama = namaBot(id);
    const ok = await customConfirm({
      title: 'Hentikan — ' + nama,
      message: 'Bot akan dihentikan dan tidak menyala sendiri sampai dinyalakan manual.',
      okText: 'Hentikan',
      danger: true,
    });
    if (!ok) return;
    const d = await api('/api/bots/' + id + '/stop', { method: 'POST' });
    showToast((d && d.message) || (d && d.ok ? 'Bot dihentikan' : 'Gagal menghentikan bot'), d && d.ok ? 'success' : 'error');
    if (d && d.ok) muatBot();
  };

  window.menuBot = function (id, slug, el, e) {
    const b = petaBot.get(Number(id)) || {};
    const nomor = String(b.bot_number || '').trim();
    const jalan = !!b.is_running;
    bukaMenuAksi(e, el, [
      { label: jalan ? 'Hentikan Bot' : 'Nyalakan Bot', act: jalan ? `hentikanBot(${id})` : `nyalakanBot(${id})`, icon: '<path d="M18.36 6.64a9 9 0 1 1-12.73 0"/><line x1="12" y1="2" x2="12" y2="12"/>' },
      { label: 'Minta Kode Pairing', act: `nyalakanBot(${id}, true)`, icon: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>' },
      nomor ? { label: 'Salin Nomor', act: `salinTeks('${nomor}', 'Nomor')`, icon: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>' } : null,
      { label: 'Salin Slug', act: `salinTeks('${slug}', 'Slug')`, icon: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>' },
      { divider: true },
      { label: 'Kontrol & Pairing', href: '/config/' + slug, icon: '<line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/>' },
      { label: 'Statistik Bot', href: '/bot/' + slug, icon: '<line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/>' },
      { label: 'Manajemen Ruang', href: '/ruang/' + slug, icon: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>' },
      { label: 'Lihat Log', act: `bukaLog(${id})`, icon: '<polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/>' },
      { label: 'Tambah Kuota', act: `aturKuota(${id})`, icon: '<circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="16"/><line x1="8" y1="12" x2="16" y2="12"/>' },
      { label: 'Reset Kuota', act: `resetKuota(${id})`, icon: '<polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/>' },
      { divider: true },
      { label: 'Hapus Bot', act: `hapusBot(${id})`, danger: true, icon: '<polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>' }
    ].filter(Boolean));
  };

  // ── Navigasi halaman per-page ─────────────────────────────────────
  const PAGE_MAP = {
    'user': { key: 'user', subId: 'sub-manage-users', title: 'Manajemen User', desc: 'Kelola akun pengguna, hak akses, dan paket langganan bot.' },
    'users': { key: 'user', subId: 'sub-manage-users', title: 'Manajemen User', desc: 'Kelola akun pengguna, hak akses, dan paket langganan bot.' },
    'bot': { key: 'bot', subId: 'sub-manage-bots', title: 'Manajemen Bot', desc: 'Pantau seluruh instans bot pengguna, status koneksi, dan kuota pesan.' },
    'bots': { key: 'bot', subId: 'sub-manage-bots', title: 'Manajemen Bot', desc: 'Pantau seluruh instans bot pengguna, status koneksi, dan kuota pesan.' },
    'order': { key: 'order', subId: 'sub-manage-orders', title: 'Pesanan & Pembayaran', desc: 'Daftar invoice, riwayat transaksi QRIS, dan rekap pendapatan sistem.' },
    'orders': { key: 'order', subId: 'sub-manage-orders', title: 'Pesanan & Pembayaran', desc: 'Daftar invoice, riwayat transaksi QRIS, dan rekap pendapatan sistem.' },
    'saldo': { key: 'saldo', subId: 'sub-manage-saldo', title: 'Saldo & Dompet User', desc: 'Kelola saldo member, mutasi dompet, dan rekonsiliasi buku besar.' },
    'harga': { key: 'harga', subId: 'sub-manage-harga', title: 'Harga & Benefit Paket', desc: 'Atur harga sewa slot bot, durasi paket, dan batasan kuota pesan.' },
    'sistem': { key: 'sistem', subId: 'sub-manage-sistem', title: 'Sistem & Server', desc: 'Pemantauan kesehatan server, resource CPU/RAM, dan broadcast pengumuman.' },
    'nodes': { key: 'nodes', subId: 'sub-manage-nodes', title: 'Manajemen Node', desc: 'Daftar server yang menjalankan bot, status koneksi, dan jumlah bot per node.' },
    'logs': { key: 'logs', subId: 'sub-manage-logs', title: 'Log Aktivitas Sistem', desc: 'Rekam jejak seluruh operasi sistem: autentikasi, aksi admin, cron otomatis, dan bot.' }
  };

  function tab(nama) {
    const info = PAGE_MAP[nama] || PAGE_MAP['users'];
    const key = info.key;

    ['user', 'bot', 'order', 'harga', 'saldo', 'sistem', 'nodes', 'logs'].forEach((t) => {
      const el = document.getElementById('pane-' + t);
      if (el) el.style.display = t === key ? '' : 'none';
    });

    const titleEl = document.getElementById('admin-page-title');
    const descEl = document.getElementById('admin-page-desc');
    if (titleEl) titleEl.textContent = info.title;
    if (descEl) descEl.textContent = info.desc;
    document.title = info.title + ' — Administrator';

    document.querySelectorAll('.nav-sub-item').forEach((a) => {
      a.classList.toggle('active', a.id === info.subId);
    });

    const sysLink = document.getElementById('nav-syslogs');
    if (sysLink) sysLink.classList.toggle('active', key === 'logs');

    aturAutoSistem(false);   // timer sistem hanya hidup selama pane-nya terbuka
    if (key === 'user') muatUser();
    if (key === 'bot') muatBot();
    if (key === 'order') { muatPendapatan(); muatOrder(); }
    if (key === 'harga') muatSetelan();
    if (key === 'saldo') muatSaldo();
    if (key === 'sistem') {
      const inp = document.getElementById('audit-tgl');
      if (inp && !inp.value) {
        const today = new Date();
        const y = today.getFullYear();
        const m = String(today.getMonth() + 1).padStart(2, '0');
        const day = String(today.getDate()).padStart(2, '0');
        inp.value = `${y}-${m}-${day}`;
      }
      muatSistem();
      muatAudit();
      muatPenerima();
      aturAutoSistem(true);
    }
    if (key === 'logs') muatLogSistem();
    if (key === 'nodes') muatNode();
  }

  // ── Bot semua user + log ───────────────────────────────────────
  let logBotId = null;
  // Salinan baris tabel bot terakhir — supaya prompt kuota bisa menyebut bonus
  // yang sedang berlaku tanpa membaca angka dari teks HTML.
  const petaBot = new Map();

  /**
   * Sel kuota pesan untuk tabel bot admin.
   *
   * Yang ditampilkan BATAS EFEKTIF (jatah paket + bonus top-up). Kalau hanya
   * jatah paket yang ditulis, admin melihat "15185 / 15000 (+2100)" seolah kuota
   * sudah lewat padahal batas sebenarnya 17100. Bonus tetap ditulis terpisah
   * supaya kelihatan berapa yang bukan dari paket.
   */
  /** Batas pesan masuk: dasar + bonus. 0 = tanpa batas (bukan habis). */
  function batasKuota(b) {
    const dasar = Number(b.receive_limit) || 0;
    const bonus = Number(b.bonus_kuota) || 0;
    return dasar > 0 ? dasar + bonus : 0;
  }

  function selKuota(b) {
    const terpakai = Number(b.received_count) || 0;
    const batas = batasKuota(b);
    const bonus = Number(b.bonus_kuota) || 0;
    const persen = batas > 0 ? Math.round((terpakai / batas) * 100) : 0;
    const lewat = batas > 0 && terpakai >= batas;
    const warna = lewat ? 'var(--red,#ef4444)' : (persen >= 80 ? '#B54708' : 'inherit');
    const tebal = lewat || persen >= 80 ? 'font-weight:700;' : '';
    return '<span style="color:' + warna + ';' + tebal + 'white-space:nowrap" title="' +
        terpakai.toLocaleString('id-ID') + ' dari ' + (batas > 0 ? batas.toLocaleString('id-ID') : 'tanpa batas') + ' pesan">' +
        terpakai.toLocaleString('id-ID') + ' / ' + (batas > 0 ? batas.toLocaleString('id-ID') : '∞') +
        (batas > 0 ? ' <small style="opacity:.7">(' + persen + '%)</small>' : '') +
      '</span>' +
      (bonus > 0 ? ' <small style="color:var(--green,#10b981)">+' + bonus + ' bonus</small>' : '');
  }

  /** Badge status sesi: qr_pending/connecting/connected/disconnected/belum pernah. */
  function statusBot(b) {
    const st = String(b.status || '').toLowerCase();
    if (b.is_running && st === 'connected') return '<span class="dot on"></span> Online';
    if (st === 'connected') return '<span class="dot on"></span> Siap (idle)';
    if (st === 'qr_pending') {
      return '<span style="display:inline-block;padding:1px 7px;border-radius:999px;font-size:10.5px;font-weight:700;' +
        'background:rgba(181,71,8,.12);color:#B54708;border:1px solid rgba(181,71,8,.3);white-space:nowrap">Perlu scan</span>';
    }
    if (st === 'connecting') {
      return '<span style="display:inline-block;padding:1px 7px;border-radius:999px;font-size:10.5px;font-weight:700;' +
        'background:rgba(122,99,240,.12);color:#5B47C7;border:1px solid rgba(122,99,240,.3);white-space:nowrap">Menyambung</span>';
    }
    if (st === 'disconnected') {
      const sebab = b.stop_reason ? ' <small style="opacity:.65">(' + esc(String(b.stop_reason)) + ')</small>' : '';
      return '<span class="dot off"></span> Offline' + sebab;
    }
    return '<span style="color:var(--mute);white-space:nowrap">Belum pernah jalan</span>';
  }

  /** "3 jam lalu" dari timestamp; 0/kosong = "—". */
  function lamaLalu(s) {
    const t = keWaktu(s);
    if (!t) return '<span style="color:var(--mute)">—</span>';
    const detik = Math.floor((Date.now() - t) / 1000);
    if (detik < 60) return 'baru saja';
    const mnt = Math.floor(detik / 60);
    if (mnt < 60) return mnt + ' mnt lalu';
    const jam = Math.floor(mnt / 60);
    if (jam < 24) return jam + ' jam lalu';
    const hari = Math.floor(jam / 24);
    if (hari < 30) return hari + ' hari lalu';
    return tanggal(s);
  }

  /** Filter cepat tabel bot (dihitung di browser setelah data diambil). */
  function cocokFilterBot(b, f) {
    if (!f) return true;
    const st = String(b.status || '').toLowerCase();
    if (f === 'perlu-scan') return st === 'qr_pending' || st === 'connecting';
    if (f === 'online') return st === 'connected';
    if (f === 'offline') return st !== 'connected';
    if (f === 'belum-jalan') return !keWaktu(b.last_online_at);
    if (f === 'kuota-habis') { const bt = batasKuota(b); return bt > 0 && Number(b.received_count || 0) >= bt; }
    if (f === 'mati-lama') {
      if (st === 'connected') return false;
      const t = keWaktu(b.last_online_at);
      return !t || Date.now() - t > 86400000;
    }
    return true;
  }

  async function muatBot() {
    // q dikirim ke server (LIKE di SQL) — bukan difilter di browser lagi.
    const q = (document.getElementById('cari-bot').value || '').trim();
    const d = await api('/api/bots?q=' + encodeURIComponent(q));
    if (!d?.ok) return showToast(d?.message || 'Gagal memuat bot', 'error');
    const f = document.getElementById('filter-bot')?.value || '';
    const rows = (d.bots || []).filter((b) => cocokFilterBot(b, f));
    const tb = document.getElementById('tbl-bot').querySelector('tbody');
    tb.innerHTML = '';
    petaBot.clear();
    rows.forEach((b) => petaBot.set(b.id, b));
    if (!rows.length) {
      tb.innerHTML = '<tr><td class="kosong" colspan="7">' + (q || f ? 'Tidak ada bot yang cocok dengan pencarian/filter.' : 'Belum ada bot.') + '</td></tr>';
      perbaruiBarMassalBot();
      return;
    }
    rows.forEach((b) => {
      const tr = document.createElement('tr');
      const platform = b.platform === 'zapo' ? 'whatsapp' : (b.platform || 'whatsapp');
      const mode = b.mode_akses === 'self'
        ? '<span title="Hanya melayani nomor owner" style="display:inline-block;font-size:10px;padding:0 6px;border-radius:999px;background:rgba(18,20,43,.07);color:#3A3850;font-weight:600">self</span>'
        : '<span title="Melayani semua orang" style="display:inline-block;font-size:10px;padding:0 6px;border-radius:999px;background:rgba(16,185,129,.12);color:#0E7A5F;font-weight:600">public</span>';
      tr.innerHTML =
        '<td><input type="checkbox" class="cek-bot" value="' + b.id + '"' + (dipilihBot.has(Number(b.id)) ? ' checked' : '') + ' /></td>' +
        '<td><a href="' + botHref(b) + '" style="color:inherit;text-decoration:none" title="' +
          esc('node: ' + (b.node_nama || b.node_id || '—') + ' · prefix: ' + (b.prefix || '.') + ' · ' + (b.cmd_count ?? 0) + ' command · dibuat ' + tanggal(b.created_at)) + '">' +
          '<b>' + esc(b.bot_name || '—') + '</b></a>' +
          '<div class="sub-bot" style="white-space:nowrap">' + esc(platform) + ' · ' + mode + '</div></td>' +
        '<td style="white-space:nowrap">' + (b.bot_number ? '<code style="background:rgba(18,20,43,.06);padding:2px 6px;border-radius:6px;font-size:11.5px">' + esc(b.bot_number) + '</code>' : '<span style="color:var(--mute)">—</span>') + '</td>' +
        '<td><b>' + esc(b.username || 'user#' + b.user_id) + '</b></td>' +
        '<td style="white-space:nowrap">' + statusBot(b) + '<div class="sub-bot">' + lamaLalu(b.last_online_at) + '</div></td>' +
        '<td>' + selKuota(b) + '</td>' +
        '<td class="aksi">' +
          '<button type="button" class="btn-aksi-power' + (b.is_running ? ' nyala' : '') + '" data-act="' + (b.is_running ? 'hentikanBot(' : 'nyalakanBot(') + b.id + ')" title="' + (b.is_running ? 'Hentikan bot' : 'Nyalakan bot') + '">' +
            '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 3v8"/><path d="M6.3 6.3a8 8 0 1 0 11.4 0"/></svg>' +
          '</button>' +
          (String(b.status || '').toLowerCase() === 'qr_pending' ?
            '<button type="button" class="btn-aksi-hubung" data-act="nyalakanBot(' + b.id + ', true)" title="Minta kode pairing 8 digit">Hubungkan</button>' : '') +
'<button type="button" class="btn-more" data-act="menuBot(' + b.id + ', \'' + botHref(b) + '\')" title="Pilihan aksi">' +
            '<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="2.2"/><circle cx="12" cy="12" r="2.2"/><circle cx="12" cy="19" r="2.2"/></svg>' +
          '</button>' +
        '</td>';
      tb.appendChild(tr);
    });
    perbaruiBarMassalBot();
  }

  /** Nama bot dari baris tabel yang sudah dimuat — biar prompt-nya menyebut nama. */
  function namaBot(id) {
    // Sumber utama: data dari API (petaBot). Lookup DOM di bawah cuma cadangan.
    const dariData = petaBot.get(id)?.bot_name;
    if (dariData) return dariData;
    const btn = document.querySelector('[data-act="bukaLog(' + id + ')"]');
    const tr = btn?.closest('tr');
    return tr?.querySelector('td b')?.textContent || ('bot #' + id);
  }

  /**
   * Tambah kuota bonus manual.
   *
   * Angka yang diketik DITAMBAHKAN ke bonus yang sudah ada — kalau menimpa,
   * bonus yang sudah dibeli user ikut hilang dan terbaca sebagai "admin
   * mencabut kuota". Angka minus dipakai untuk mengurangi kalau salah input.
   * Tetap pakai prompt bawaan, bukan modal baru: aksi ini jarang dipakai.
   */
  async function aturKuota(id) {
    const nama = namaBot(id);
    const bonusSekarang = Number(petaBot.get(id)?.bonus_kuota) || 0;
    const jawab = await customPrompt({
      title: 'Tambah Kuota Bonus',
      message: `Tambah kuota pesan untuk "${nama}".\nBonus yang berlaku sekarang ${bonusSekarang.toLocaleString('id-ID')} pesan — angka yang kamu ketik DITAMBAHKAN ke bonus ini.`,
      placeholder: 'mis. 1000',
      hint: 'Ketik angka minus (mis. -1000) kalau mau mengurangi. Ketik 0 untuk batal.'
    });
    if (jawab === null || jawab.trim() === '') return;

    const jumlah = parseInt(jawab, 10);
    if (!Number.isFinite(jumlah) || jumlah === 0) return showToast('Angka tidak valid', 'error');

    const d = await api('/api/admin/bots/' + id + '/kuota', {
      method: 'POST',
      body: JSON.stringify({ jumlah, mode: 'tambah' }),
    });
    showToast(d?.message || (d?.ok ? 'Kuota berhasil diperbarui' : 'Gagal'), d?.ok ? 'success' : 'error');
    if (d?.ok) muatBot();
  }

  /** Nolkan pemakaian kuota tanpa mengubah jatah paket maupun bonus. */
  async function resetKuota(id) {
    const nama = namaBot(id);
    const ok = await customConfirm({
      title: 'Reset Pemakaian Kuota',
      message: `Reset pemakaian kuota "${nama}" ke nol?\n\nPesan yang sudah terpakai akan dianggap 0 lagi. Jatah paket & bonus tidak berubah.`,
      okText: 'Reset Sekarang'
    });
    if (!ok) return;

    const d = await api('/api/admin/bots/' + id + '/reset-kuota', { method: 'POST' });
    showToast(d?.message || (d?.ok ? 'Pemakaian kuota di-reset ke nol' : 'Gagal'), d?.ok ? 'success' : 'error');
    if (d?.ok) muatBot();
  }

  function bukaLog(id) {
    logBotId = id;
    document.getElementById('log-judul').textContent = 'Log Bot #' + id;
    document.getElementById('log-overlay').classList.add('show');
    rapikanDialog(document.getElementById('log-overlay'));
    muatLog();
  }

  function tutupLog() { document.getElementById('log-overlay').classList.remove('show'); }

  async function muatLog() {
    if (!logBotId) return;
    const lv = document.getElementById('log-level').value;
    const d = await api('/api/bots/' + logBotId + '/logs?limit=200');
    const term = document.getElementById('terminal');
    term.innerHTML = '';
    const logs = (d?.logs || []).filter((l) => !lv || l.level === lv);
    if (!logs.length) { term.innerHTML = '<p class="log-line term-hint">// tidak ada log di level ini</p>'; return; }
    logs.forEach((l) => {
      const p = document.createElement('p');
      p.className = 'log-line log-' + (l.level || 'info');
      p.textContent = '[' + logTime(l.created_at) + '] ' + l.message;
      term.appendChild(p);
    });
  }

  // ── Manajemen User ─────────────────────────────────────────────
  async function muatUser() {
    const d = await api('/api/admin/users');
    if (!d?.ok) return showToast(d?.message || 'Gagal memuat user', 'error');
    cacheUser = d.users || [];
    renderUser();
  }

  const dipilih = new Set(); // id user yang dicentang buat aksi massal

  // API mengirim tanggal ISO ("2026-12-26T10:21:30.000Z"); data lama masih
  // "YYYY-MM-DD HH:MM:SS" (UTC). Dua-duanya harus kebaca, kalau tidak filter
  // tanggal selalu salah (semua dianggap kedaluwarsa).
  function keWaktu(s) {
    if (!s) return 0;
    const t = String(s);
    const iso = t.includes('T') ? t : t.replace(' ', 'T') + 'Z';
    const ms = new Date(iso).getTime();
    return Number.isFinite(ms) ? ms : 0;
  }

  function cocokFilter(u, f) {
    if (!f) return true;
    const waktu = keWaktu(u.plan_expired_at);
    const habis = !waktu || waktu < Date.now();
    const gratis = !u.plan || u.plan === 'user';
    if (f === 'aktif') return !!u.is_active;
    if (f === 'nonaktif') return !u.is_active;
    if (f === 'belum-verif') return !u.email_verified;
    if (f === 'gratis') return gratis;
    if (f === 'langganan') return !gratis && !habis;
    if (f === 'habis') return !gratis && habis;
    if (f === 'segera') return !gratis && !habis && waktu - Date.now() <= 7 * 86400000;
    if (f === 'trial') return !!u.trial_used_at;
    if (f === 'trial-ganda') return !!u.trial_ip_dup;
    if (f === 'autorenew') return !!u.auto_renew;
    if (f === 'saldo') return Number(u.saldo || 0) > 0;
    if (f === 'nonaktif30') {
      const la = keWaktu(u.last_aktif_at);
      return !la || Date.now() - la > 30 * 86400000;
    }
    return true;
  }

  // Sisa masa aktif dalam hari; merah kalau <=3 hari, oranye kalau <=7.
  function sisaMasa(s) {
    if (!s) return '<span style="color:var(--mute)">—</span>';
    const t = keWaktu(s);
    if (!t) return '—';
    const hari = Math.ceil((t - Date.now()) / 86400000);
    const judul = ' title="Berakhir: ' + esc(String(s)) + '"';
    if (hari < 0) return '<span style="color:#B42318;font-weight:600"' + judul + '>Kedaluwarsa</span>';
    if (hari === 0) return '<span style="color:#B42318;font-weight:600"' + judul + '>Hari ini</span>';
    if (hari <= 3) return '<span style="color:#B42318;font-weight:600"' + judul + '>' + hari + ' hari lagi</span>';
    if (hari <= 7) return '<span style="color:#B54708;font-weight:600"' + judul + '>' + hari + ' hari lagi</span>';
    return '<span' + judul + '>' + hari + ' hari lagi</span>';
  }

  function waktuLalu(s) {
    if (!s) return '<span style="color:var(--mute)">—</span>';
    const t = new Date(String(s).includes('T') ? s : String(s).replace(' ', 'T') + 'Z').getTime();
    if (!t) return '—';
    const menit = Math.floor(Math.max(0, Date.now() - t) / 60000);
    if (menit < 1) return 'baru saja';
    if (menit < 60) return menit + ' menit lalu';
    const jam = Math.floor(menit / 60);
    if (jam < 24) return jam + ' jam lalu';
    const hari = Math.floor(jam / 24);
    if (hari < 30) return hari + ' hari lalu';
    return tanggal(s);
  }

  function renderUser() {
    const q = (document.getElementById('cari-user').value || '').trim().toLowerCase();
    const f = document.getElementById('filter-user')?.value || '';
    const rows = cacheUser.filter((u) => {
      const cocokCari = !q || (u.username || '').toLowerCase().includes(q) || (u.email || '').toLowerCase().includes(q);
      return cocokCari && cocokFilter(u, f);
    });
    const tb = document.getElementById('tbl-user').querySelector('tbody');
    tb.innerHTML = '';
    rows.forEach((u) => {
      const emailBadge = u.email ? (
        u.email_verified
          ? ' <span class="badge" style="background:rgba(16,185,129,.12);color:#059669;border:1px solid rgba(16,185,129,.25);font-size:10px;padding:1px 6px;margin-left:4px;font-weight:600;">Terverifikasi</span>'
          : ' <span class="badge" style="background:rgba(245,158,11,.12);color:#d97706;border:1px solid rgba(245,158,11,.25);font-size:10px;padding:1px 6px;margin-left:4px;font-weight:600;">Belum Verifikasi</span>'
      ) : '';
      const gratis = !u.plan || u.plan === 'user';
      const tr = document.createElement('tr');
      tr.innerHTML =
        '<td><input type="checkbox" class="cek-user" value="' + u.id + '"' + (dipilih.has(Number(u.id)) ? ' checked' : '') + ' /></td>' +
        '<td><a href="/kountole/user/' + u.id + '" style="color:inherit;text-decoration:none"><b>' + esc(u.username) + '</b></a>' +
          (u.trial_ip_dup ? ' <span class="badge" title="IP/nomor trial dipakai akun lain" style="background:rgba(180,35,24,.10);color:#B42318;border:1px solid rgba(180,35,24,.25);font-size:10px;padding:1px 6px;font-weight:600;vertical-align:middle;">trial ganda</span>' : '') +
          (u.email ? '<br><small style="display:inline-flex;align-items:center;flex-wrap:wrap;gap:4px;margin-top:2px;">' + esc(u.email) + emailBadge + '</small>' : '') + '</td>' +
        '<td><span class="badge role-' + (u.role_efektif || u.role) + '">' + (u.role_label || u.role) + '</span></td>' +
        '<td style="white-space:nowrap">' + namaPaket(u) +
          (u.auto_renew ? ' <span title="Perpanjangan otomatis aktif" style="display:inline-block;font-size:10px;padding:1px 6px;border-radius:999px;background:rgba(122,99,240,.14);color:#5B47C7;border:1px solid rgba(122,99,240,.30);font-weight:600;vertical-align:middle;">auto</span>' : '') + '</td>' +
        '<td style="white-space:nowrap">' + sisaMasa(u.plan_expired_at) + '</td>' +
        '<td>' + (u.plan_slots ?? 'paket') + '</td>' +
        '<td style="white-space:nowrap">' + (u.bot_count ?? u.slots_used ?? 0) +
          (u.slots_max ? '<span style="color:var(--mute)">/' + u.slots_max + '</span>' : '') + '</td>' +
        '<td style="white-space:nowrap">' + (Number(u.saldo || 0) > 0 ? rupiah(u.saldo) : '<span style="color:var(--mute)">—</span>') + '</td>' +
        '<td style="white-space:nowrap">' + tanggal(u.created_at) + '</td>' +
        '<td>' + (u.is_active ? '<span class="dot on"></span> Aktif' : '<span class="dot off"></span> Nonaktif') + '</td>' +
        '<td style="white-space:nowrap">' + waktuLalu(u.last_aktif_at) + '</td>' +
        '<td class="aksi" style="white-space:nowrap">' +
          (gratis ? '' : '<button type="button" class="btn btn-outline btn-sm" data-act="perpanjangUser(' + u.id + ')" title="Perpanjang 30 hari" style="height:28px;padding:0 10px;font-size:12px;border-radius:8px;margin-right:6px;">+30 hari</button>') +
          '<button type="button" class="btn-more" data-act="menuUser(' + u.id + ', \'' + esc(u.username) + '\', ' + (u.is_active ? 1 : 0) + ')" title="Pilihan aksi">' +
            '<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="2.2"/><circle cx="12" cy="12" r="2.2"/><circle cx="12" cy="19" r="2.2"/></svg>' +
          '</button>' +
        '</td>';
      tb.appendChild(tr);
    });
    if (!rows.length) tb.innerHTML = '<tr><td colspan="12" class="kosong">Tidak ada user.</td></tr>';
    perbaruiBarMassal();
  }

  // Paket legacy (mis. trial/ultra) tidak ada di pricingStore → getPlan
  // mengembalikan "Gratis". Tampilkan nama aslinya biar tidak menyesatkan.
  function namaPaket(u) {
    const plan = String(u.plan || '').trim();
    if (!plan) return 'Gratis';
    if (u.plan_name && !(u.plan_name === 'Gratis' && plan !== 'user')) return u.plan_name;
    return plan.charAt(0).toUpperCase() + plan.slice(1);
  }

  let modePilih = false;

  function terapkanModePilih() {
    const pane = document.getElementById('pane-user');
    if (pane) pane.classList.toggle('mode-pilih', modePilih);
    const btn = document.getElementById('btn-mode-pilih');
    if (btn) btn.textContent = modePilih ? 'Batal pilih' : 'Pilih';
    if (!modePilih) {
      dipilih.clear();
      document.querySelectorAll('#tbl-user tbody .cek-user').forEach((c) => { c.checked = false; });
    }
    perbaruiBarMassal();
  }

  window.modePilih = function () {
    modePilih = !modePilih;
    terapkanModePilih();
  };

  function perbaruiBarMassal() {
    const bar = document.getElementById('bar-massal');
    const info = document.getElementById('massal-info');
    if (!bar) return;
    bar.style.setProperty('display', dipilih.size ? 'flex' : 'none', 'important');
    if (info) info.textContent = dipilih.size + ' akun dipilih';
    const semua = document.getElementById('cek-semua');
    const kotak = document.querySelectorAll('#tbl-user tbody .cek-user');
    if (semua) semua.checked = kotak.length > 0 && dipilih.size >= kotak.length;
  }

  window.bersihkanPilihan = function () {
    dipilih.clear();
    document.querySelectorAll('#tbl-user tbody .cek-user').forEach((c) => { c.checked = false; });
    perbaruiBarMassal();
  };

  window.perpanjangUser = async function (id) {
    const u = cacheUser.find((x) => Number(x.id) === Number(id)) || {};
    const ok = await customConfirm({
      title: 'Perpanjang paket',
      message: 'Tambah 30 hari untuk ' + (u.username || ('user #' + id)) + ' (' + (u.plan_name || u.plan || '-') + ')? Sisa masa aktif tetap dihitung.',
      okText: 'Perpanjang',
    });
    if (!ok) return;
    const d = await api('/api/admin/users/' + id + '/perpanjang', {
      method: 'POST',
      body: JSON.stringify({ hari: 30 }),
    });
    if (!d?.ok) return showToast(d?.message || 'Gagal memperpanjang paket', 'error');
    showToast(d.message || 'Paket diperpanjang', 'success');
    muatUser();
  };

  window.aksiMassal = async function (aksi) {
    const ids = Array.from(dipilih);
    if (!ids.length) return showToast('Belum ada akun yang dipilih', 'error');
    const teks = {
      aktif: 'Aktifkan akun', nonaktif: 'Nonaktifkan akun',
      verifikasi: 'Verifikasi akun', perpanjang: 'Perpanjang paket +30 hari',
    };
    const judul = teks[aksi] || aksi;
    const ok = await customConfirm({
      title: judul + ' (' + ids.length + ')',
      message: 'Berlaku untuk ' + ids.length + ' akun terpilih. Lanjutkan?',
      okText: judul,
      danger: aksi === 'nonaktif',
    });
    if (!ok) return;
    const d = await api('/api/admin/users/aksi-massal', {
      method: 'POST',
      body: JSON.stringify({ aksi, ids, hari: 30 }),
    });
    if (!d?.ok) return showToast(d?.message || 'Gagal menjalankan aksi', 'error');
    showToast(d.message || 'Aksi selesai', 'success');
    dipilih.clear();
    perbaruiBarMassal();
    muatUser();
  };

  // ── Mode pilih tabel bot (sama polanya dengan tabel user) ──────────
  let modePilihBot = false;
  const dipilihBot = new Set();

  function terapkanModePilihBot() {
    const pane = document.getElementById('pane-bot');
    if (pane) pane.classList.toggle('mode-pilih', modePilihBot);
    const btn = document.getElementById('btn-mode-pilih-bot');
    if (btn) btn.textContent = modePilihBot ? 'Batal pilih' : 'Pilih';
    if (!modePilihBot) {
      dipilihBot.clear();
      document.querySelectorAll('#tbl-bot tbody .cek-bot').forEach((c) => { c.checked = false; });
    }
    perbaruiBarMassalBot();
  }

  window.modePilihBot = function () {
    modePilihBot = !modePilihBot;
    terapkanModePilihBot();
  };

  function perbaruiBarMassalBot() {
    const bar = document.getElementById('bar-massal-bot');
    const info = document.getElementById('massal-info-bot');
    if (!bar) return;
    bar.style.setProperty('display', dipilihBot.size ? 'flex' : 'none', 'important');
    if (info) info.textContent = dipilihBot.size + ' bot dipilih';
    const semua = document.getElementById('cek-semua-bot');
    if (semua) {
      const kotak = document.querySelectorAll('#tbl-bot tbody .cek-bot');
      const dicentang = document.querySelectorAll('#tbl-bot tbody .cek-bot:checked');
      semua.checked = kotak.length > 0 && dicentang.length === kotak.length;
      semua.indeterminate = dicentang.length > 0 && dicentang.length < kotak.length;
    }
  }

  /**
   * Aksi massal bot. Diproses satu per satu (bukan paralel) supaya engine
   * tidak dibanjiri perintah start/stop sekaligus — tiap bot punya sesi sendiri.
   */
  window.aksiMassalBot = async function (aksi) {
    const ids = Array.from(dipilihBot);
    if (!ids.length) return showToast('Belum ada bot yang dipilih', 'error');
    const judul = aksi === 'stop' ? 'Stop bot' : 'Nyalakan ulang bot';
    const ok = await customConfirm({
      title: judul + ' (' + ids.length + ')',
      message: (aksi === 'stop'
        ? 'Bot terpilih akan dihentikan dan tidak menyala sendiri sampai dinyalakan manual.'
        : 'Sesi bot terpilih akan dimulai ulang. Log terminal ikut dibersihkan.') +
        ' Berlaku untuk ' + ids.length + ' bot. Lanjutkan?',
      okText: judul,
      danger: aksi === 'stop',
    });
    if (!ok) return;
    let sukses = 0, gagal = 0;
    for (const id of ids) {
      const d = await api('/api/bots/' + id + '/' + (aksi === 'stop' ? 'stop' : 'restart'), { method: 'POST' });
      if (d?.ok) sukses++; else gagal++;
    }
    showToast(sukses + ' bot berhasil' + (gagal ? ', ' + gagal + ' gagal' : ''), gagal ? 'error' : 'success');
    dipilihBot.clear();
    perbaruiBarMassalBot();
    muatBot();
  };

  document.addEventListener('change', (e) => {
    if (e.target.id === 'cek-semua') {
      document.querySelectorAll('#tbl-user tbody .cek-user').forEach((c) => {
        c.checked = e.target.checked;
        if (e.target.checked) dipilih.add(Number(c.value)); else dipilih.delete(Number(c.value));
      });
      return perbaruiBarMassal();
    }
    if (e.target.classList.contains('cek-user')) {
      const id = Number(e.target.value);
      if (e.target.checked) dipilih.add(id); else dipilih.delete(id);
      perbaruiBarMassal();
      return;
    }
    if (e.target.id === 'cek-semua-bot') {
      document.querySelectorAll('#tbl-bot tbody .cek-bot').forEach((c) => {
        c.checked = e.target.checked;
        if (e.target.checked) dipilihBot.add(Number(c.value)); else dipilihBot.delete(Number(c.value));
      });
      return perbaruiBarMassalBot();
    }
    if (e.target.classList.contains('cek-bot')) {
      const id = Number(e.target.value);
      if (e.target.checked) dipilihBot.add(id); else dipilihBot.delete(id);
      perbaruiBarMassalBot();
    }
  });
  document.getElementById('filter-bot')?.addEventListener('change', muatBot);
  document.getElementById('filter-order')?.addEventListener('change', muatOrder);
  document.getElementById('filter-user')?.addEventListener('change', renderUser);
  document.getElementById('cari-user')?.addEventListener('input', renderUser);
  let tCariBot = null;
  const kotakCariBot = document.getElementById('cari-bot');
  if (kotakCariBot) {
    kotakCariBot.addEventListener('input', () => {
      clearTimeout(tCariBot);
      tCariBot = setTimeout(() => { if (typeof muatBot === 'function') muatBot(); }, 350);
    });
    kotakCariBot.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { clearTimeout(tCariBot); if (typeof muatBot === 'function') muatBot(); }
    });
  }

  async function toggleAktif(id, aktif) {
    id = parseInt(id, 10);
    if (!id) return showToast('ID user tidak valid', 'error');
    const d = await api('/api/admin/users/' + id, {
      method: 'PATCH',
      body: JSON.stringify({ is_active: !!aktif })
    });
    if (!d?.ok) return showToast(d?.message || 'Gagal ubah status', 'error');
    showToast(aktif ? 'User diaktifkan' : 'User dimatikan', 'success');
    muatUser();
  }

  /** Verifikasi manual: aktifkan akun + tandai terverifikasi tanpa email. */
  async function verifikasiUser(id) {
    id = parseInt(id, 10);
    if (!id) return showToast('ID user tidak valid', 'error');
    if (!confirm('Verifikasi manual akun ini? Akun langsung aktif dan ditandai terverifikasi.')) return;
    const d = await api('/api/admin/users/' + id, {
      method: 'PATCH',
      body: JSON.stringify({ verifikasi: true })
    });
    if (!d?.ok) return showToast(d?.message || 'Gagal verifikasi user', 'error');
    showToast('User diverifikasi & diaktifkan', 'success');
    muatUser();
  }

  function bukaUser(id) {
    const u = cacheUser.find((x) => x.id === id);
    if (!u) return;
    userAktif = u;
    document.getElementById('mu-judul').textContent = 'Edit User: ' + u.username;
    document.getElementById('mu-role').value = u.role || 'user';

    const sel = document.getElementById('mu-plan');
    sel.innerHTML = '<option value="user">Gratis (Basic)</option>';
    paket.forEach((p) => {
      // Paket 'user' sudah ada di option default di atas; jangan dobel.
      if (p.id === 'user') return;
      const o = document.createElement('option');
      o.value = p.id;
      o.textContent = p.name + ' — ' + rupiah(p.price) + ' / ' + p.days + ' hari';
      sel.appendChild(o);
    });
    sel.value = u.plan || 'user';
    document.getElementById('mu-exp').value = u.plan_expired_at
      ? new Date(u.plan_expired_at).toISOString().slice(0, 10) : '';
    document.getElementById('mu-slot').value = u.plan_slots ?? '';
    document.getElementById('mu-pass').value = '';
    const elEmail = document.getElementById('mu-email');
    if (elEmail) elEmail.value = u.email || '';
    const elHasil = document.getElementById('mu-pass-hasil');
    if (elHasil) { elHasil.textContent = ''; elHasil.style.display = 'none'; }
    document.getElementById('mu-error').textContent = '';
    document.getElementById('modal-user').classList.add('show');
    rapikanDialog(document.getElementById('modal-user'));
  }

  function tutupUser() {
    document.getElementById('modal-user').classList.remove('show');
    userAktif = null;
  }

  // Pilih paket di Edit User -> slot & masa aktif ikut menyesuaikan paket.
  document.getElementById('mu-plan').addEventListener('change', (e) => {
    const p = paket.find((x) => x.id === e.target.value);
    if (!p) return;
    const slotEl = document.getElementById('mu-slot');
    const expEl = document.getElementById('mu-exp');
    const slotLama = userAktif && userAktif.plan_slots != null ? Number(userAktif.plan_slots) : null;
    if (slotEl.value === '' || Number(slotEl.value) === slotLama) slotEl.value = p.slots != null ? p.slots : slotEl.value;
    if (!expEl.value && p.days > 0) {
      expEl.value = new Date(Date.now() + p.days * 864e5).toISOString().slice(0, 10);
    }
  });

  async function simpanUser() {
    if (!userAktif) return;
    const role = document.getElementById('mu-role').value;
    const plan = document.getElementById('mu-plan').value;
    const exp = document.getElementById('mu-exp').value;
    const slot = document.getElementById('mu-slot').value;
    const pass = document.getElementById('mu-pass').value.trim();
    const err = document.getElementById('mu-error');
    const elEmail = document.getElementById('mu-email');
    const emailBaru = elEmail ? elEmail.value.trim() : '';

    const body = {
      role,
      plan,
      plan_expired_at: plan === 'user' ? null : (exp ? exp + ' 23:59:59' : null)
    };
    // Slot hanya dikirim kalau admin memang mengisinya. Kalau kosong, backend
    // memakai jatah bawaan paket (jangan kirim null -> slot jadi 0).
    if (slot !== '') body.plan_slots = Number(slot);
    if (pass) body.password = pass;
    if (emailBaru && emailBaru !== (userAktif.email || '')) body.email = emailBaru;

    const d = await api('/api/admin/users/' + userAktif.id, { method: 'PATCH', body: JSON.stringify(body) });
    if (!d?.ok) { err.textContent = d?.message || 'Gagal menyimpan'; err.classList.add('show'); return; }
    tutupUser();
    showToast('Data user ' + userAktif.username + ' berhasil diperbarui', 'success');
    muatUser();
  }

  // Tambah slot satuan langsung dari modal Edit Akun (+1 / +5).
  window.slotTambah = function (n) {
    const el = document.getElementById('mu-slot');
    if (!el) return;
    const kini = parseInt(el.value, 10);
    const dasar = Number.isFinite(kini) ? kini : (userAktif && userAktif.plan_slots != null ? Number(userAktif.plan_slots) : 0);
    el.value = dasar + Number(n || 0);
  };

  // Isi password acak biar admin tinggal salin dan kirim ke user.
  window.acakPassword = function () {
    const abjad = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let out = '';
    for (let i = 0; i < 10; i++) out += abjad[Math.floor(Math.random() * abjad.length)];
    document.getElementById('mu-pass').value = out;
    const el = document.getElementById('mu-pass-hasil');
    if (el) { el.textContent = 'Password baru: ' + out + ' (salin sekarang, tidak ditampilkan lagi)'; el.style.display = 'block'; }
  };

  // Tambah slot satuan ke satu user dari menu aksi di daftar user.
  window.tambahSlotUser = async function (id) {
    const u = cacheUser.find((x) => x.id === Number(id)) || {};
    const dasar = u.plan_slots != null ? Number(u.plan_slots) : Number(u.slots_max ?? 1);
    const jml = await customPrompt({
      title: 'Tambah Slot Bot',
      message: 'User "' + (u.username || id) + '" sekarang punya ' + dasar + ' slot bot. Mau ditambah berapa slot?',
      hint: 'Slot tambahan langsung aktif setelah disimpan.',
      placeholder: '1',
      defaultValue: '1',
      okText: 'Tambah Slot'
    });
    if (jml === null || jml === undefined) return;
    const n = parseInt(String(jml).trim(), 10);
    if (!Number.isFinite(n) || n <= 0) return showToast('Jumlah slot tidak valid', 'error');
    const d = await api('/api/admin/users/' + id, {
      method: 'PATCH',
      body: JSON.stringify({ plan_slots: dasar + n })
    });
    if (!d?.ok) return showToast(d?.message || 'Gagal menambah slot', 'error');
    showToast('Slot ' + (u.username || id) + ' jadi ' + (dasar + n), 'success');
    muatUser();
  };

  async function hapusUser(id, username) {
    const u = cacheUser.find((x) => x.id === Number(id));
    const name = (typeof username === 'string' && username ? username : null) || u?.username || ('User #' + id);
    const ok = await customConfirm({
      title: 'Hapus Akun Pengguna',
      message: `Hapus permanen akun "${name}" beserta seluruh bot dan data terkait?\n\nTindakan ini permanen dan tidak bisa dibatalkan!`,
      okText: 'Hapus Akun',
      danger: true
    });
    if (!ok) return;
    const d = await api('/api/admin/users/' + id, { method: 'DELETE' });
    if (!d?.ok) return showToast(d?.message || 'Gagal menghapus user', 'error');
    showToast('User ' + name + ' berhasil dihapus', 'success');
    muatUser();
  }

  // ── Pesanan ────────────────────────────────────────────────────
  async function muatOrder() {
    const st = document.getElementById('filter-order').value;
    const d = await api('/api/admin/billing/orders' + (st ? '?status=' + st : ''));
    if (!d?.ok) return showToast(d?.message || 'Gagal memuat pesanan', 'error');
    const tb = document.getElementById('tbl-order').querySelector('tbody');
    const daftar = d.orders || [];
    const jumlahEl = document.getElementById('ord-jumlah');
    if (jumlahEl) jumlahEl.textContent = daftar.length ? daftar.length + ' pesanan' : '';
    const labelStatus = { pending: 'Menunggu', paid: 'Lunas', rejected: 'Ditolak', cancelled: 'Dibatalkan', expired: 'Kedaluwarsa' };
    tb.innerHTML = '';
    daftar.forEach((o) => {
      const tr = document.createElement('tr');
      const tombol = o.status === 'pending'
        ? '<button class="btn btn-sm btn-dark" data-act="konfirmasi(\'' + o.order_id + '\')">Konfirmasi</button>' +
          '<button class="btn btn-sm btn-outline" data-act="tolak(\'' + o.order_id + '\')">Tolak</button>'
        : '<span class="m-sub">\u2014</span>';
      const gagalPaket = o.note && o.note.includes('paket gagal diterapkan');
      const badgeGagal = gagalPaket
        ? '<span class="badge" style="background:rgba(239,68,68,.14);color:var(--errTxt);margin-left:6px" title="' + (o.note || '').replace(/"/g, '&quot;') + '">paket gagal diterapkan</span>'
        : '';
      // Tautan bukti dibuka di tab baru; endpoint-nya cek sesi + peran sendiri.
      const tombolBukti = o.proof_url
        ? ' <a class="btn btn-sm btn-outline" href="/api/billing/orders/' + encodeURIComponent(o.order_id) + '/bukti" target="_blank" rel="noopener">Bukti</a>'
        : '';
      const cara = o.method === 'manual'
        ? 'QRIS Manual'
        : 'QRIS Gateway';
      const judulCara = o.method === 'manual'
        ? 'Dikonfirmasi manual oleh admin'
        : 'Dibayar otomatis lewat gateway QRIS';
      tr.innerHTML =
        '<td><code>' + esc(o.order_id) + '</code></td>' +
        '<td>' + esc(o.username || '\u2014') + '</td>' +
        '<td>' + esc(o.plan_name || o.plan || '\u2014') + '</td>' +
        '<td class="num">' + rupiah(o.amount) + '</td>' +
        '<td><span title="' + judulCara + '">' + cara + '</span></td>' +
        '<td><span class="badge st-' + esc(o.status) + '">' + esc(labelStatus[o.status] || o.status) + '</span>' + badgeGagal + '</td>' +
        '<td class="waktu">' + tanggalJam(o.created_at) + '</td>' +
        '<td class="aksi">' + tombol + tombolBukti + '</td>';
      tb.appendChild(tr);
    });
    if (!daftar.length) {
      tb.innerHTML = '<tr><td colspan="8" class="kosong" style="padding:48px 16px;text-align:center;">' +
        '<div style="display:flex;flex-direction:column;align-items:center;gap:10px;">' +
          '<div style="width:44px;height:44px;border-radius:12px;background:rgba(18,20,43,.04);display:grid;place-items:center;color:var(--mute)">' +
            '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><line x1="7" y1="8" x2="17" y2="8"/><line x1="7" y1="12" x2="13" y2="12"/></svg>' +
          '</div>' +
          '<div style="font-weight:700;color:var(--ink);font-size:14.5px;">Belum Ada Riwayat Pesanan</div>' +
          '<div style="font-size:13px;color:var(--mute);max-width:320px;line-height:1.45;">Setiap transaksi pembelian paket langganan atau top-up otomatis masuk ke sini.</div>' +
        '</div>' +
      '</td></tr>';
    }
  }

  async function konfirmasi(orderId) {
    const ok = await customConfirm({
      title: 'Konfirmasi Pembayaran',
      message: `Konfirmasi pembayaran pesanan "${orderId}"?\nPaket langganan user akan langsung diaktifkan.`,
      okText: 'Konfirmasi'
    });
    if (!ok) return;
    const d = await api('/api/admin/billing/orders/' + orderId + '/confirm', { method: 'POST' });
    if (!d?.ok) return showToast(d?.message || 'Gagal konfirmasi', 'error');
    showToast('Pembayaran dikonfirmasi', 'success');
    muatOrder();
  }

  async function tolak(orderId) {
    const alasan = await customPrompt({
      title: 'Tolak Pesanan',
      message: `Tolak pesanan "${orderId}"? Masukkan alasan penolakan jika diperlukan.`,
      placeholder: 'mis. Bukti transfer tidak valid / belum masuk'
    });
    if (alasan === null) return;
    const d = await api('/api/admin/billing/orders/' + orderId + '/reject', {
      method: 'POST',
      body: JSON.stringify({ reason: alasan })
    });
    if (!d?.ok) return showToast(d?.message || 'Gagal menolak', 'error');
    showToast('Pesanan ditolak', 'success');
    muatOrder();
  }

  // ── Harga & Benefit ────────────────────────────────────────────
  async function muatSetelan() {
    const d = await api('/api/admin/billing/settings');
    if (!d?.ok) return showToast(d?.message || 'Gagal memuat setelan', 'error');
    paket = d.plans || [];
    paketUsage = d.plan_usage || {};
    paketMeta = d.plans_meta || null;
    paketTakDikenal = d.plan_tak_dikenal || [];
    renderPaket();
    renderPaketMeta();
    document.getElementById('f-mode').value = d.pay_mode || d.settings?.pay_mode || 'both';
    document.getElementById('f-qris').value = d.qris_static_url || d.settings?.qris_static_url || '';
    document.getElementById('f-trial').value = d.trial_days ?? 5;
    const elSlots = document.getElementById('f-trial-slots');
    if (elSlots) elSlots.value = d.trial_slots ?? 1;
    const elOwner = document.getElementById('f-trial-owner');
    if (elOwner) elOwner.value = d.trial_owner_max ?? 1;
    const elQuota = document.getElementById('f-trial-quota');
    if (elQuota) elQuota.value = d.trial_receive_limit ?? 5000;
    const elAdOwner = document.getElementById('f-addon-owner');
    if (elAdOwner) elAdOwner.value = d.price_per_owner ?? 2500;
    const elAdQuota = document.getElementById('f-addon-quota');
    if (elAdQuota) elAdQuota.value = d.price_per_1k_quota ?? 5000;
    const ad = d.trial_ad || {};
    const elAdAktif = document.getElementById('f-trial-ad-aktif');
    if (elAdAktif) elAdAktif.checked = !!ad.aktif;
    const elAdInterval = document.getElementById('f-trial-ad-interval');
    if (elAdInterval) elAdInterval.value = ad.interval_hours ?? 6;
    const elAdPesan = document.getElementById('f-trial-ad-pesan');
    if (elAdPesan) elAdPesan.value = ad.pesan || '';
    const p = d.pengumuman || {};
    document.getElementById('f-peng-judul').value = p.judul || '';
    document.getElementById('f-peng-isi').value = p.isi || '';
    const c = d.cs || {};
    const setV = (id, v) => { const el = document.getElementById(id); if (el) el.value = v || ''; };
    setV('f-cs-wa', c.wa_admin);
    setV('f-cs-wagrup', c.wa_grup);
    setV('f-cs-tg', c.telegram_admin);
    setV('f-cs-tggrup', c.telegram_grup);
    setV('f-cs-dc', c.discord_admin);
    setV('f-cs-dcgrup', c.discord_server);
    setV('f-cs-catatan', c.catatan);
  }

  /** Simpan pengaturan halaman /cs (Customer Service). */
  async function simpanCS() {
    const err = document.getElementById('cs-error');
    if (err) err.textContent = '';
    const val = (id) => (document.getElementById(id)?.value || '').trim();
    const body = {
      cs: {
        wa_admin: val('f-cs-wa'),
        wa_grup: val('f-cs-wagrup'),
        telegram_admin: val('f-cs-tg'),
        telegram_grup: val('f-cs-tggrup'),
        discord_admin: val('f-cs-dc'),
        discord_server: val('f-cs-dcgrup'),
        catatan: val('f-cs-catatan'),
      },
    };
    const d = await api('/api/admin/billing/settings', { method: 'PUT', body: JSON.stringify(body) });
    if (!d?.ok) { if (err) err.textContent = d?.message || 'Gagal menyimpan'; return; }
    const aktif = d.cs && d.cs.aktif;
    showToast(aktif ? 'Customer Service disimpan' : 'Disimpan — halaman /cs nonaktif karena semua kontak kosong', aktif ? 'success' : 'info');
    muatSetelan();
  }


  function renderPaket() {
    const box = document.getElementById('daftar-paket');
    box.innerHTML = '';
    paket.forEach((p, i) => {
      const el = document.createElement('div');
      el.className = 'plan-card';
      el.style.cssText = 'background:var(--card);border:1px solid var(--edge);border-radius:18px;padding:20px;margin-bottom:16px;box-shadow:var(--shadow);';
      const tetap = p.id === 'user';
      el.innerHTML =
        '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px;padding-bottom:12px;border-bottom:1px solid var(--edge);">' +
          '<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">' +
            '<span style="font-size:15px;font-weight:700;color:var(--ink);">' + esc(p.name || ('Paket ' + (i + 1))) + '</span>' +
            (tetap
              ? '<span class="badge" style="background:rgba(107,114,128,.15);color:var(--mute);font-size:11px;">Default (Wajib)</span>'
              : '<span class="badge" style="background:rgba(37,99,235,.12);color:var(--acc);font-size:11px;">Paket Langganan</span>') +
            '<code style="font-size:11.5px;color:var(--mute);background:var(--subtle);padding:2px 6px;border-radius:6px;">' + esc(p.id) + '</code>' +
            '<span class="badge" style="background:var(--subtle);color:var(--mute);font-size:11px;">' +
              (paketUsage[p.id] ? 'dipakai ' + paketUsage[p.id] + ' user' : 'belum dipakai') +
            '</span>' +
          '</div>' +
          (tetap ? '' :
            '<button type="button" class="btn btn-outline btn-sm" data-act="hapusPaket(' + i + ')" style="color:var(--errTxt);border-color:rgba(239,68,68,.3);height:30px;padding:0 12px;font-size:12px;border-radius:8px;display:inline-flex;align-items:center;gap:5px;">' +
              '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>' +
              'Hapus Paket' +
            '</button>') +
        '</div>' +
        '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:14px;">' +
          '<div class="field" style="margin:0;">' +
            '<label style="font-size:11.5px;font-weight:600;color:var(--mute);margin-bottom:6px;display:block;">Nama Paket</label>' +
            '<input class="inp" data-f="name" data-i="' + i + '" value="' + esc(p.name || '') + '"' + (tetap ? ' readonly' : '') + ' style="height:38px;" />' +
          '</div>' +
          '<div class="field" style="margin:0;">' +
            '<label style="font-size:11.5px;font-weight:600;color:var(--mute);margin-bottom:6px;display:block;">ID Paket (Slug)</label>' +
            '<input class="inp" data-f="id" data-i="' + i + '" value="' + esc(p.id || '') + '"' + (tetap ? ' readonly' : '') + ' style="height:38px;" />' +
          '</div>' +
          '<div class="field" style="margin:0;">' +
            '<label style="font-size:11.5px;font-weight:600;color:var(--mute);margin-bottom:6px;display:block;">Harga Sewa (Rp)</label>' +
            '<input class="inp" type="number" min="0" data-f="price" data-i="' + i + '" value="' + (p.price || 0) + '"' + (tetap ? ' readonly' : '') + ' style="height:38px;" />' +
          '</div>' +
          '<div class="field" style="margin:0;">' +
            '<label style="font-size:11.5px;font-weight:600;color:var(--mute);margin-bottom:6px;display:block;">Masa Aktif (Hari)</label>' +
            '<input class="inp" type="number" min="0" data-f="days" data-i="' + i + '" value="' + (p.days ?? 30) + '" style="height:38px;" />' +
          '</div>' +
          '<div class="field" style="margin:0;">' +
            '<label style="font-size:11.5px;font-weight:600;color:var(--mute);margin-bottom:6px;display:block;">Slot Bot</label>' +
            '<input class="inp" type="number" min="0" data-f="slots" data-i="' + i + '" value="' + (p.slots ?? 1) + '" style="height:38px;" />' +
          '</div>' +
          '<div class="field" style="margin:0;">' +
            '<label style="font-size:11.5px;font-weight:600;color:var(--mute);margin-bottom:6px;display:block;">Pesan / Hari</label>' +
            '<input class="inp" type="number" min="1" data-f="daily_limit" data-i="' + i + '" value="' + (p.daily_limit || 20) + '" style="height:38px;" />' +
          '</div>' +
          '<div class="field" style="margin:0;">' +
            '<label style="font-size:11.5px;font-weight:600;color:var(--mute);margin-bottom:6px;display:block;">Total Pesan Diterima</label>' +
            '<input class="inp" type="number" min="0" data-f="receive_limit" data-i="' + i + '" value="' + (p.receive_limit || 0) + '" style="height:38px;" />' +
          '</div>' +
          '<div class="field" style="margin:0;">' +
            '<label style="font-size:11.5px;font-weight:600;color:var(--mute);margin-bottom:6px;display:block;">Maks Owner Number</label>' +
            '<input class="inp" type="number" min="0" data-f="owner_max" data-i="' + i + '" value="' + (p.owner_max || 0) + '" style="height:38px;" />' +
          '</div>' +
        '</div>' +
        '<div style="margin-top:14px;padding-top:12px;border-top:1px dashed var(--edge);display:flex;flex-wrap:wrap;gap:6px 14px;font-size:12px;color:var(--mute);">' +
          '<span><b style="color:var(--ink);">' + rupiah(p.price || 0) + '</b>' +
            (p.days > 0 ? ' / ' + p.days + ' hari' : '') +
            (p.days > 0 && p.price > 0 ? ' (' + rupiah(Math.round((p.price || 0) / p.days)) + '/hari)' : '') +
          '</span>' +
          '<span>' + (p.slots || 0) + ' slot bot</span>' +
          '<span>' + (p.daily_limit || 0) + ' pesan/hari</span>' +
          '<span>' + (p.receive_limit || 0) + ' pesan total</span>' +
          '<span>' + (p.owner_max || 0) + ' owner number</span>' +
        '</div>';
      box.appendChild(el);
    });
  }

  function tambahPaket() {
    // Baca dulu isian yang sudah diketik; kalau tidak, render ulang membuang
    // semua perubahan yang belum disimpan.
    bacaForm();
    const dipakai = new Set(paket.map((x) => x.id));
    let n = paket.length + 1;
    while (dipakai.has('paket' + n)) n += 1;
    paket.push({
      id: 'paket' + n, name: 'Paket Baru', price: 10000, slots: 1, days: 30,
      daily_limit: 25, owner_max: 2, receive_limit: 10000,
    });
    renderPaket();
  }

  async function hapusPaket(i) {
    bacaForm();
    const p = paket[i];
    if (!p) return;
    const n = paketUsage[p.id] || 0;
    const ok = await customConfirm({
      title: 'Hapus Paket',
      message: 'Hapus paket "' + (p.name || p.id) + '" dari daftar?' +
        (n > 0 ? '\n\nPaket ini masih dipakai ' + n + ' user — simpan akan ditolak server sampai user-nya dipindah.' : '') +
        '\n\nBelum tersimpan sampai Pak klik "Simpan Perubahan Paket".',
      okText: 'Hapus'
    });
    if (!ok) return;
    paket.splice(i, 1);
    renderPaket();
  }

  function bacaForm() {
    document.querySelectorAll('#daftar-paket [data-f]').forEach((inp) => {
      const p = paket[Number(inp.dataset.i)];
      if (!p) return;
      const f = inp.dataset.f;
      p[f] = (f === 'name' || f === 'id') ? inp.value.trim() : Number(inp.value || 0);
    });
    return paket;
  }

  /** Baris "Terakhir diubah …" di atas daftar paket (jejak audit ringan). */
  function renderPaketMeta() {
    const el = document.getElementById('paket-meta');
    if (!el) return;
    if (!paketMeta) { el.textContent = ''; return; }
    let html = 'Terakhir diubah: <b style="color:var(--ink);">' +
      esc(tanggalJam(paketMeta.updated_at) || paketMeta.updated_at || '—') + '</b>' +
      (paketMeta.updated_by ? ' oleh <b style="color:var(--ink);">' + esc(paketMeta.updated_by) + '</b>' : '') + '.';
    const ubah = paketMeta.perubahan || [];
    if (ubah.length) html += ' <span style="color:var(--mute);">Perubahan: ' + ubah.map((x) => esc(x)).join(' · ') + '</span>';
    el.innerHTML = html;

    // Paket yang sudah dihapus tapi masih dipakai user biasa: mereka jatuh ke
    // kuota default, bukan benefit yang dulu dibeli.
    const orph = document.getElementById('paket-orphan');
    if (orph) {
      orph.innerHTML = paketTakDikenal.length
        ? '<p style="margin:8px 0 0;color:#b45309;font-weight:700;font-size:12.5px;">⚠ Paket yang sudah tidak ada di daftar tapi masih dipakai user: ' +
          paketTakDikenal.map((x) => esc(x.plan) + ' (' + x.jumlah + ' user)').join(', ') +
          '. User ini memakai kuota default, bukan benefit paketnya.</p>'
        : '';
    }
  }

  /** Validasi lokal sebelum kirim: server tetap memeriksa ulang. */
  function validasiPaket() {
    const errs = [];
    const ids = new Set();
    paket.forEach((p, i) => {
      const label = (p.name || ('Paket ' + (i + 1))) + ': ';
      if (!p.id) errs.push(label + 'ID paket kosong.');
      else if (!/^[a-z0-9_]+$/.test(p.id)) errs.push(label + 'ID cuma boleh huruf kecil, angka, dan _ .');
      else if (ids.has(p.id)) errs.push('ID paket "' + p.id + '" dipakai lebih dari satu.');
      ids.add(p.id);
      if (!p.name) errs.push('Paket #' + (i + 1) + ': nama kosong.');
      if (p.id !== 'user') {
        if (!(Number(p.days) >= 1)) errs.push(label + 'masa aktif minimal 1 hari (0 hari = langsung kedaluwarsa saat dibeli).');
        if (!(Number(p.slots) >= 0)) errs.push(label + 'slot tidak boleh negatif.');
      }
      if (!(Number(p.daily_limit) >= 1)) errs.push(label + 'pesan/hari minimal 1.');
    });
    return errs;
  }

  async function simpanPaket() {
    const err = document.getElementById('paket-error');
    if (err) err.textContent = '';
    paket = bacaForm();

    const errs = validasiPaket();
    if (errs.length) {
      if (err) err.textContent = errs.slice(0, 3).join(' ');
      showToast(errs[0], 'error');
      return;
    }

    // Harga 0 untuk paket berbayar biasanya salah isi, tapi bisa juga promo —
    // jadi tanya sekali, jangan diblokir.
    const gratis = paket.filter((p) => p.id !== 'user' && !(Number(p.price) > 0)).map((p) => p.name || p.id);
    if (gratis.length) {
      const ok = await customConfirm({
        title: 'Paket Harga Rp0',
        message: 'Paket ini gratis (Rp0): ' + gratis.join(', ') + '.\n\nLanjut simpan?',
        okText: 'Simpan'
      });
      if (!ok) return;
    }

    const d = await api('/api/admin/billing/plans', { method: 'PUT', body: JSON.stringify({ plans: paket }) });
    if (!d?.ok) {
      const msg = d?.message || 'Gagal menyimpan paket';
      if (err) err.textContent = msg;
      showToast(msg, 'error');
      return;
    }
    showToast('Paket disimpan', 'success');
    muatSetelan();
  }

  async function simpanSetelan() {
    // Kartu iklan trial ada di page Sistem, kartu setelan lain di page Harga,
    // jadi pesan error ditulis ke kotak mana pun yang sedang tampil.
    const err = document.getElementById('harga-error');
    const errIklan = document.getElementById('iklan-error');
    err.textContent = '';
    if (errIklan) errIklan.textContent = '';
    const body = {
      pay_mode: document.getElementById('f-mode').value,
      qris_static_url: document.getElementById('f-qris').value.trim(),
      trial_days: Number(document.getElementById('f-trial').value || 5),
      trial_slots: Number(document.getElementById('f-trial-slots')?.value || 1),
      trial_owner_max: Number(document.getElementById('f-trial-owner')?.value || 1),
      trial_receive_limit: Number(document.getElementById('f-trial-quota')?.value || 5000),
      price_per_owner: Number(document.getElementById('f-addon-owner')?.value || 2500),
      price_per_1k_quota: Number(document.getElementById('f-addon-quota')?.value || 5000),
      trial_ad: {
        aktif: document.getElementById('f-trial-ad-aktif')?.checked || false,
        interval_hours: Math.max(1, Number(document.getElementById('f-trial-ad-interval')?.value || 6)),
        pesan: document.getElementById('f-trial-ad-pesan')?.value.trim() || ''
      }
    };
    const d = await api('/api/admin/billing/settings', { method: 'PUT', body: JSON.stringify(body) });
    if (!d?.ok) {
      const msg = d?.message || 'Gagal menyimpan setelan';
      err.textContent = msg;
      if (errIklan) errIklan.textContent = msg;
      return;
    }
    showToast('Setelan disimpan', 'success');
  }

  // Pengumuman dikirim tersendiri, bukan ikut `simpanSetelan`: admin sering
  // mengubah harga tanpa berniat menyentuh pengumuman, dan sebaliknya.
  // Namanya "kirim", bukan "simpan": user melihatnya sebagai kartu popup.
  async function kirimPengumuman() {
    // Kartu pengumuman pindah ke page Sistem; `harga-error` jadi cadangan.
    const err = document.getElementById('peng-error') || document.getElementById('harga-error');
    err.textContent = '';
    const isi = document.getElementById('f-peng-isi').value;
    const body = { pengumuman: { judul: document.getElementById('f-peng-judul').value, isi } };
    const d = await api('/api/admin/billing/settings', { method: 'PUT', body: JSON.stringify(body) });
    if (!d?.ok) { err.textContent = d?.message || 'Gagal mengirim pengumuman'; return; }
    // `aktif` ditentukan server dari ada/tidaknya isi: ada isi = tampil.
    showToast(isi.trim() ? 'Pengumuman dikirim ke dashboard user' : 'Pengumuman ditutup', 'success');
    muatSetelan();
  }

  // ── Tab "Sistem" ───────────────────────────────────────────────
  // Kesehatan, beban server, jejak aktivitas admin, pendapatan, broadcast.

  const fmtBytes = (bytes) => {
    const mbVal = Number(bytes || 0) / (1024 * 1024);
    if (mbVal >= 1024) return (mbVal / 1024).toFixed(1) + ' GB';
    return Math.round(mbVal) + ' MB';
  };
  const jam = (detik) => {
    const d = Math.floor(Number(detik || 0) / 86400);
    const j = Math.floor((Number(detik || 0) % 86400) / 3600);
    const m = Math.floor((Number(detik || 0) % 3600) / 60);
    return d ? `${d}h ${j}j` : j ? `${j}j ${m}m` : `${m}m`;
  };

  /** Satu kotak angka: label, nilai besar, keterangan kecil, plus bar progres opsional. */
  const kotak = (label, nilai, sub = '', progress = null, id = '') =>
    `<div${id ? ` id="${id}"` : ''} class="sys-item" style="padding:12px 14px;background:var(--subtle);border:1px solid var(--edge);border-radius:14px;min-width:0;overflow:hidden;">` +
    `<div class="lbl" style="font-size:11px;font-weight:700;color:var(--mute);letter-spacing:0.5px;text-transform:uppercase;margin-bottom:6px;">${esc(label)}</div>` +
    `<div class="val" style="font-size:16px;font-weight:700;color:var(--ink);line-height:1.2;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(nilai)}</div>` +
    (progress !== null
      ? `<div style="width:100%;height:4px;background:rgba(255,255,255,0.08);border-radius:99px;margin-top:8px;overflow:hidden;"><div style="width:${Math.min(100, Math.max(0, progress))}%;height:100%;background:${progress > 85 ? '#ef4444' : '#6366f1'};border-radius:99px;"></div></div>`
      : '') +
    (sub ? `<div class="sub" style="font-size:11px;color:var(--mute);margin-top:6px;line-height:1.3;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(sub)}</div>` : '') + `</div>`;

  /**
   * Tile "Kapasitas Server" — dipanggil saat pane dibuka (GET sekali) dan tiap
   * event WebSocket 'kapasitas'. Tanpa polling: server cuma kirim saat berubah
   * atau tiap 10 detik (heartbeat).
   */
  function renderKapasitas(k) {
    const tile = document.getElementById('kap-tile');
    if (!tile || !k || typeof k.slot !== 'number') return;
    const warna = k.sehat === 'penuh' ? '#ef4444' : k.sehat === 'waspada' ? '#f59e0b' : '#10b981';
    const val = tile.querySelector('.val');
    const sub = tile.querySelector('.sub');
    // terpakai / kapasitas — angka turunan dari server (engine/slotInfo);
    // fallback rumus yang sama kalau event WebSocket lama belum mengirimnya.
    const terpakai = Number(k.terpakai ?? k.botAktif ?? 0);
    const maks = Number(k.maks ?? (k.envMaks ? k.envMaks : terpakai + (Number(k.slot) || 0)));
    const sisa = Number(k.sisa ?? Math.max(0, maks - terpakai));
    if (val) { val.textContent = `${terpakai} / ${maks}`; val.style.color = warna; }
    if (sub) sub.textContent = `sisa ~${sisa} slot · ${k.perBotMB} MB/bot · pembatas: ${k.pembatas}`;
    tile.style.borderColor = warna + '55';
    tile.dataset.sehat = k.sehat;
    tile.title = `pembatas: ${k.pembatas} · RAM tersedia ${Math.round(k.tersediaMB)} MB · ` +
      `loop p95 ${k.loopP95Ms} ms · load ${k.loadPerCore} · bot aktif ${k.botAktif}` +
      (k.envMaks ? ` · batas env ${k.envMaks}` : '');
  }

  async function muatKapasitas() {
    try {
      const k = await api('/api/sistem/kapasitas');
      renderKapasitas(k);
    } catch { /* pane kapasitas opsional — jangan gagalkan seluruh halaman */ }
  }

  /** Pane Sistem sedang tampil? Dipakai timer auto-refresh. */
  function paneSistemTampil() {
    const p = document.getElementById('pane-sistem');
    return !!p && p.offsetParent !== null;
  }

  let sistemTimer = null;
  let bcPenerima = null;

  /**
   * Nyalakan/matikan muat ulang otomatis tiap 10 detik.
   * Dilewati saat tab browser di latar, supaya tidak menembak API terus-menerus.
   */
  function aturAutoSistem(nyala) {
    if (sistemTimer) { clearInterval(sistemTimer); sistemTimer = null; }
    if (!nyala) return;
    sistemTimer = setInterval(() => {
      if (document.hidden) return;
      if (!paneSistemTampil()) { aturAutoSistem(false); return; }
      muatSistem(true);
    }, 10000);
  }

  async function muatSistem(diam) {
    const senyap = diam === true;   // klik tombol mengirim argumen DOM, bukan boolean
    const el = document.getElementById('sys-sehat');
    if (!senyap) el.innerHTML = kotak('Memuat…', '—');
    const d = await api('/api/admin/sistem');
    if (!d?.ok) { if (!senyap) el.innerHTML = kotak('Gagal memuat', '—'); return; }

    const h = d.kesehatan || {};
    const pr = d.proses || {};
    const db = d.db || { ok: false };
    const dServer = new Date(d.waktuServer);
    const jamServer = dServer.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' }).replace(/\./g, ':');
    const tglServer = dServer.toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });

    const badge = document.getElementById('sys-status-badge');
    if (badge) {
      badge.textContent = h.ok ? 'Normal' : 'Bermasalah';
      badge.style.color = h.ok ? '#059669' : '#ef4444';
      badge.style.background = h.ok ? 'rgba(16,185,129,.12)' : 'rgba(239,68,68,.12)';
      badge.style.borderColor = h.ok ? 'rgba(16,185,129,.25)' : 'rgba(239,68,68,.25)';
    }

    el.innerHTML =
      kotak('Status', h.ok ? '✓ Sehat' : '⚠ Bermasalah', h.db ? 'DB tersambung' : 'DB TIDAK tersambung') +
      kotak('Kapasitas Server', '—', 'memuat…', null, 'kap-tile') +
      kotak('Bot online', String(h.bots_online ?? 0), `dari ${h.bots_harus_jalan ?? 0} slot user`) +
      kotak('Waktu server', jamServer, tglServer) +
      kotak('Memori proses', fmtBytes(pr.rss), `heap ${fmtBytes(pr.heapTerpakai)} / ${fmtBytes(pr.heapTotal)}`) +
      kotak('Database', db.ok ? (db.ms < 1 ? '<1 ms' : `${db.ms} ms`) : 'Terputus',
        db.ok ? (db.ms >= 200 ? 'lambat — cek antrean query' : 'respons SELECT 1') : 'tidak tersambung') +
      kotak('Versi', d.versi || '—', `Node ${pr.node || '—'}`);

    const alasan = document.getElementById('sys-alasan');
    alasan.textContent = (h.alasan || []).length ? h.alasan.join(' • ') : 'Semua modul backend & database beroperasi normal.';

    const r = d.resource || {};
    const ram = r.ram || {};
    const pakaiRam = ram.total ? Math.round((ram.terpakai / ram.total) * 100) : 0;
    const pakaiDisk = r.disk && r.disk.total ? Math.round((r.disk.terpakai / r.disk.total) * 100) : 0;

    document.getElementById('sys-resource').innerHTML =
      kotak('RAM', `${fmtBytes(ram.terpakai)} / ${fmtBytes(ram.total)}`, `${pakaiRam}% terpakai`, pakaiRam) +
      (r.disk
        ? kotak('Disk', `${fmtBytes(r.disk.terpakai)} / ${fmtBytes(r.disk.total)}`, `${pakaiDisk}% terpakai`, pakaiDisk)
        : kotak('Disk', '—', 'tidak terbaca')) +
      kotak('CPU', `${r.cpu?.inti ?? 0} inti`, (r.cpu?.load || []).map((n) => Number(n).toFixed(2)).join(' / ')) +
      kotak('Uptime proses', jam(r.uptimeProses), `sistem: ${jam(r.uptimeSistem)}`);
    document.getElementById('sys-load-catatan').textContent = r.cpu?.loadCatatan || 'Beban CPU & proses termonitor secara real-time.';

    const cap = document.getElementById('sys-terakhir');
    if (cap) {
      const t = new Date().toLocaleTimeString('id-ID', { hour12: false }).replace(/\./g, ':');
      cap.textContent = `Diperbarui ${t} · otomatis tiap 10 dtk`;
    }
    muatKapasitas();
  }

  // Paging audit: server membatasi 200 baris sekali kirim, sisanya lewat tombol.
  const auditState = { before: null, limit: 50, total: 0, dimuat: 0, tanggal: '' };

  async function muatAudit(tambah) {
    const tb = document.querySelector('#tbl-audit tbody');
    const tgl = document.getElementById('audit-tgl')?.value || '';
    const info = document.getElementById('audit-info');
    const more = document.getElementById('btn-audit-more');

    // Filter tanggal berubah → mulai dari halaman pertama.
    if (!tambah || auditState.tanggal !== tgl) { auditState.before = null; auditState.dimuat = 0; auditState.tanggal = tgl; }
    if (!tambah) tb.innerHTML = '<tr><td colspan="6" class="kosong">Memuat…</td></tr>';

    let url = '/api/admin/audit?limit=' + auditState.limit;
    if (auditState.before) url += '&before=' + auditState.before;
    if (tgl) url += '&date=' + encodeURIComponent(tgl);
    const d = await api(url);
    if (!d?.ok) {
      if (!tambah) tb.innerHTML = '<tr><td colspan="6" class="kosong">Gagal memuat log aktivitas.</td></tr>';
      if (info) info.textContent = '';
      if (more) more.style.display = 'none';
      return;
    }
    document.getElementById('audit-catatan').textContent = d.catatan || '';
    auditState.total = Number(d.total || 0);

    if (!d.logs?.length) {
      if (!tambah) {
        tb.innerHTML = '<tr><td colspan="6" class="kosong">Belum ada aktivitas admin' + (tgl ? ' pada tanggal ' + tgl : '') + '.</td></tr>';
      }
      if (info) info.textContent = auditState.total ? `${auditState.dimuat} dari ${auditState.total} baris` : '';
      if (more) more.style.display = 'none';
      return;
    }

    const html = d.logs.map((l) => {
      const kelas = l.method === 'DELETE' ? 'st-rejected'
        : ['POST', 'PUT', 'PATCH'].includes(l.method) ? 'st-pending' : '';
      return `
      <tr>
        <td>${esc(logTime(l.created_at))}<br><span class="hint">${esc(tanggal(l.created_at))}</span></td>
        <td>${esc(l.username || '—')}</td>
        <td><span class="badge ${kelas}">${esc(l.method)}</span></td>
        <td class="hint">${esc(l.path || '')}</td>
        <td>${esc(String(l.status ?? ''))}</td>
        <td class="hint">${esc(l.ip || '—')}</td>
      </tr>`;
    }).join('');

    if (tambah) tb.insertAdjacentHTML('beforeend', html);
    else tb.innerHTML = html;

    auditState.dimuat += d.logs.length;
    auditState.before = d.logs[d.logs.length - 1].id;
    if (info) {
      info.textContent = `${auditState.dimuat} dari ${auditState.total} baris` + (tgl ? ` · ${tgl}` : '');
    }
    if (more) {
      const ada = auditState.dimuat < auditState.total && d.logs.length >= auditState.limit;
      more.style.display = ada ? '' : 'none';
      more.onclick = ada ? () => muatAudit(true) : null;
    }
  }

  /** Ekspor log audit (ikut filter tanggal) — CSV, bukan JSON mentah. */
  function eksporAudit() {
    const tgl = document.getElementById('audit-tgl')?.value || '';
    unduhCsv('/api/admin/audit/export' + (tgl ? '?date=' + encodeURIComponent(tgl) : ''),
      'audit-admin' + (tgl ? '-' + tgl : '') + '.csv');
  }

  /** Berapa user yang akan menerima broadcast — dihitung server, bukan ditebak UI. */
  async function muatPenerima() {
    const el = document.getElementById('bc-penerima');
    if (!el) return;
    const d = await api('/api/admin/broadcast/penerima');
    if (!d?.ok) { el.textContent = 'Jumlah penerima tidak terbaca.'; bcPenerima = null; return; }
    bcPenerima = d;
    el.innerHTML = `<b style="color:var(--ink);">${Number(d.user || 0)}</b> user aktif · ` +
      `<b style="color:var(--ink);">${Number(d.bot_online || 0)}</b> bot online`;
  }

  // ── Log Aktivitas Sistem ───────────────────────────────────────────────
  // Tabel ini tumbuh terus (cron menulis tiap jam), jadi datanya dibaca
  // berhalaman dengan cursor `id < before` — bukan offset — supaya baris baru
  // yang masuk di atas tidak membuat halaman bergeser atau duplikat.
  const syslogState = { ids: new Set(), total: 0, ada: false, sibuk: false, terakhir: null };
  let syslogTimer = null;

  // Warna badge dibuat solid dengan teks putih: kontrasnya sama di tema
  // gelap maupun terang, tidak seperti teks berwarna di atas latar transparan
  // yang pudar di tema terang.
  const BADGE = (bg) => `style="background:${bg};color:#fff;font-weight:600;"`;
  const CAT_BADGE = {
    auth: BADGE('#2563eb'),
    admin: BADGE('#b45309'),
    cron: BADGE('#7e22ce'),
    billing: BADGE('#047857'),
    bot: BADGE('#0e7490'),
    system: BADGE('#475569')
  };
  const LVL_BADGE = {
    info: BADGE('#475569'),
    success: BADGE('#047857'),
    warn: BADGE('#b45309'),
    error: BADGE('#b91c1c')
  };

  function syslogQuery(before) {
    const qs = new URLSearchParams();
    const cat = document.getElementById('filter-syslog-cat')?.value || '';
    const lvl = document.getElementById('filter-syslog-lvl')?.value || '';
    const q = (document.getElementById('cari-syslog')?.value || '').trim();
    if (cat) qs.set('category', cat);
    if (lvl) qs.set('level', lvl);
    if (q) qs.set('q', q);
    if (before) qs.set('before', String(before));
    return qs;
  }

  function syslogBaris(l) {
    const tr = document.createElement('tr');
    tr.dataset.id = l.id;
    tr.innerHTML =
      '<td style="white-space:nowrap;font-size:12px;color:var(--mute);font-family:monospace;">' + esc(logTime(l.created_at)) + '<br><span style="font-size:11px;font-family:inherit;">' + esc(tanggal(l.created_at)) + '</span></td>' +
      '<td><span class="badge" ' + (CAT_BADGE[l.category] || '') + '>' + esc((l.category || '').toUpperCase()) + '</span></td>' +
      '<td><span class="badge" ' + (LVL_BADGE[l.level] || '') + '>' + esc((l.level || '').toUpperCase()) + '</span></td>' +
      '<td><b>' + esc(l.actor || 'system') + '</b></td>' +
      '<td><code style="font-size:11.5px;">' + esc(l.action) + '</code></td>' +
      '<td style="font-size:13px;line-height:1.45;color:var(--ink);">' + esc(l.message) + '</td>' +
      '<td style="text-align:right;"><code style="font-size:11.5px;color:var(--mute);">' + esc(l.ip || '\u2014') + '</code></td>';
    return tr;
  }

  function syslogInfo() {
    const el = document.getElementById('syslog-info');
    if (!el) return;
    el.textContent = syslogState.total
      ? `Menampilkan ${syslogState.ids.size} dari ${syslogState.total} catatan \u00b7 diperbarui ${logTime(syslogState.terakhir)}`
      : 'Belum ada catatan yang cocok dengan filter ini.';
    const btn = document.getElementById('btn-syslog-lagi');
    if (btn) btn.style.display = syslogState.ada ? '' : 'none';
  }

  // `reset` = mulai dari halaman pertama (ganti filter / tekan Muat Ulang).
  async function syslogMuat(reset) {
    const tb = document.querySelector('#tbl-syslog tbody');
    if (!tb || syslogState.sibuk) return;
    syslogState.sibuk = true;
    if (reset) {
      syslogState.ids = new Set();
      syslogState.total = 0;
      syslogState.ada = false;
      // Kosongkan dulu: kalau tidak, baris lama tetap di DOM sementara id-nya
      // sudah dibuang dari Set, jadi render berikutnya menambah baris kembar.
      tb.innerHTML = '';
    }
    const terakhir = reset ? 0 : Number(tb.lastElementChild?.dataset.id || 0);
    try {
      const d = await api('/api/admin/system-logs?' + syslogQuery(terakhir).toString());
      if (!d?.ok) throw new Error(d?.message || 'gagal');
      const logs = d.logs || [];
      const placeholder = tb.querySelector('td.kosong');
      if (reset && !logs.length) {
        tb.innerHTML = '<tr><td colspan="7" class="kosong">Belum ada catatan untuk filter ini.</td></tr>';
      } else {
        if (placeholder) placeholder.closest('tr').remove();
        logs.forEach((l) => {
          if (syslogState.ids.has(l.id)) return;
          syslogState.ids.add(l.id);
          tb.appendChild(syslogBaris(l));
        });
      }
      syslogState.total = Number(d.total || 0);
      syslogState.ada = !!d.ada_lagi && syslogState.ids.size < syslogState.total;
      syslogState.terakhir = new Date().toISOString();
      syslogInfo();
    } catch (_) {
      if (reset) tb.innerHTML = '<tr><td colspan="7" class="kosong">Gagal memuat log. Coba tekan Muat Ulang.</td></tr>';
    } finally {
      syslogState.sibuk = false;
    }
  }

  /** Dipanggil dari data-act: toolbar & tombol Muat Ulang (selalu halaman pertama). */
  async function muatLogSistem() { await syslogMuat(true); }
  /** Tombol "Muat lebih lama" → lanjutkan dari id terkecil yang sudah tampil. */
  async function muatLogLagi() { await syslogMuat(false); }

  /**
   * Segarkan diam-diam tiap 15 detik. Baris baru ditempel DI ATAS tanpa
   * mengubah posisi baca, dan dilewati kalau panel tidak dibuka, tab tidak
   * aktif, permintaan lain sedang jalan, atau admin sedang mengetik di kotak cari.
   */
  function mulaiAutoSyslog() {
    clearInterval(syslogTimer);
    syslogTimer = setInterval(async () => {
      const pane = document.getElementById('pane-logs');
      if (!pane || pane.style.display === 'none' || document.hidden || syslogState.sibuk) return;
      if (document.activeElement && document.activeElement.id === 'cari-syslog') return;
      try {
        const d = await api('/api/admin/system-logs?' + syslogQuery(null).toString());
        if (!d?.ok) return;
        const tb = document.querySelector('#tbl-syslog tbody');
        if (!tb) return;
        const baru = (d.logs || []).filter((l) => !syslogState.ids.has(l.id));
        if (baru.length) {
          // API mengirim terbaru dulu; balik supaya yang terbaru berakhir paling atas.
          const anchor = tb.firstElementChild;
          for (const l of baru.reverse()) {
            syslogState.ids.add(l.id);
            tb.insertBefore(syslogBaris(l), anchor);
          }
          const placeholder = tb.querySelector('td.kosong');
          if (placeholder) placeholder.closest('tr').remove();
          syslogState.terakhir = new Date().toISOString();
        }
        syslogState.total = Number(d.total || 0);
        syslogState.ada = syslogState.ids.size < syslogState.total;
        syslogInfo();
      } catch (_) { /* diam, coba lagi putaran berikutnya */ }
    }, 15000);
  }

  /** Unduh log sesuai filter aktif sebagai CSV. */
  async function eksporSyslog() {
    try {
      const r = await fetch('/api/admin/system-logs/export?' + syslogQuery(null).toString(), { credentials: 'include' });
      if (!r.ok) { showToast('Gagal mengekspor log', 'error'); return; }
      const blob = await r.blob();
      const cocok = (r.headers.get('content-disposition') || '').match(/filename="?([^";]+)/);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = cocok ? cocok[1] : 'log-sistem.csv';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      showToast('Log diekspor ke CSV', 'success');
    } catch (_) { showToast('Gagal mengekspor log', 'error'); }
  }

  async function muatPendapatan() {
    const dari = document.getElementById('rp-tgl-dari')?.value;
    const sampai = document.getElementById('rp-tgl-sampai')?.value;
    let url = '/api/admin/pendapatan';
    if (dari && sampai) {
      url += `?from=${encodeURIComponent(dari)}&to=${encodeURIComponent(sampai)}`;
    }
    const d = await api(url);
    if (!d?.ok) return;
    const r = d.ringkas || {};
    document.getElementById('rp-ringkas').innerHTML =
      kotak('Total lunas', rupiah(r.total_lunas), `${r.jumlah_lunas} pesanan`) +
      kotak('Menunggu', String(r.jumlah_pending ?? 0), 'belum dibayar') +
      kotak('Rata-rata', r.jumlah_lunas ? rupiah(Math.round(r.total_lunas / r.jumlah_lunas)) : rupiah(0), 'per pesanan');

    // Grafik batang CSS
    const seri = d.seri || [];
    const puncak = Math.max(1, ...seri.map((s) => s.total));
    document.getElementById('grafik-pendapatan').innerHTML = seri.map((s) => {
      const persen = s.total > 0 ? Math.max(4, Math.round((s.total / puncak) * 100)) : 2;
      const tgl = String(s.tgl).slice(8) + '/' + String(s.tgl).slice(5, 7);
      return `<div class="bar-wrap" title="${esc(s.tgl)} — ${esc(rupiah(s.total))} (${s.jumlah})">
        <div class="bar" style="height:${persen}%"></div>
        <div class="bar-lbl">${esc(tgl)}</div>
      </div>`;
    }).join('');
  }

  // ── Tab Saldo & Dompet ─────────────────────────────────────────
  // Daftar user dulu dipotong LIMIT 200 tanpa penanda, jadi user bersaldo 0
  // di urutan bawah bisa hilang tanpa kelihatan. Server sekarang mengirim
  // `total`, halamannya menampilkan posisi + tombol halaman.
  const saldoState = { q: '', offset: 0, limit: 50, total: 0 };
  const ledgerState = { offset: 0, limit: 50, dari: '', sampai: '', total: 0 };

  const TIPE_LABEL = {
    topup: 'Top up', perpanjang: 'Perpanjang', auto: 'Auto perpanjang', adjust: 'Penyesuaian',
  };
  const tipeLabel = (t) => TIPE_LABEL[t] || t;

  // Enter di kotak cari = mulai pencarian dari halaman pertama.
  (function pasangCariSaldo() {
    const el = document.getElementById('cari-saldo');
    if (!el) return;
    el.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      saldoState.offset = 0;
      saldoState.q = (el.value || '').trim();
      muatSaldo();
    });
  })();

  async function unduhCsv(url, nama) {
    try {
      const res = await fetch(url, { credentials: 'include' });
      if (!res.ok) { showToast('Gagal mengunduh berkas.', 'error'); return; }
      const blob = await res.blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = nama;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    } catch { showToast('Gagal mengunduh berkas.', 'error'); }
  }

  function eksporSaldo() {
    const q = (document.getElementById('cari-saldo')?.value || '').trim();
    unduhCsv('/api/admin/wallet/export?jenis=saldo' + (q ? '&q=' + encodeURIComponent(q) : ''),
      'dompet-saldo.csv');
  }

  function eksporJurnalUser() {
    if (!saldoAktif) return;
    let url = '/api/admin/wallet/export?jenis=ledger&user=' + saldoAktif;
    if (ledgerState.dari) url += '&dari=' + encodeURIComponent(ledgerState.dari);
    if (ledgerState.sampai) url += '&sampai=' + encodeURIComponent(ledgerState.sampai);
    unduhCsv(url, 'jurnal-user-' + saldoAktif + '.csv');
  }

  function halamanSaldo(dir) {
    const next = saldoState.offset + Number(dir) * saldoState.limit;
    if (next < 0) return;
    if (Number(dir) > 0 && saldoState.offset + saldoState.limit >= saldoState.total) return;
    saldoState.offset = next;
    muatSaldo();
  }

  async function muatSaldo() {
    const cariEl = document.getElementById('cari-saldo');
    if (cariEl) saldoState.q = (cariEl.value || '').trim();
    const qs = new URLSearchParams({ limit: saldoState.limit, offset: saldoState.offset });
    if (saldoState.q) qs.set('q', saldoState.q);

    const [d, k, p] = await Promise.all([
      api('/api/admin/wallet/users?' + qs.toString()),
      api('/api/admin/wallet/konsistensi'),
      api('/api/admin/wallet/pendapatan'),
    ]);

    // ── Rincian pendapatan ──
    if (p?.ok) {
      const t = p.topup || { jumlah: 0, total: 0 };
      const l = p.paket_langsung || { jumlah: 0, total: 0 };
      document.getElementById('saldo-pendapatan').innerHTML =
        kotak('Dari top up saldo', rupiah(t.total), `${t.jumlah} transaksi`) +
        kotak('Dari paket langsung', rupiah(l.total), `${l.jumlah} transaksi`);
      const noteEl = document.getElementById('saldo-pendapatan-note');
      if (noteEl && p.catatan) noteEl.textContent = p.catatan;
    } else {
      document.getElementById('saldo-pendapatan').innerHTML = '<p class="m-sub" style="margin:0">Gagal memuat.</p>';
    }

    // ── Saldo beredar + rekonsiliasi ──
    if (k?.ok) {
      document.getElementById('saldo-beredar').innerHTML =
        `<div style="font-size:28px;font-weight:800;color:var(--ink);letter-spacing:-0.5px;margin:8px 0;">${esc(k.saldo_beredar_text || rupiah(k.saldo_beredar))}</div>`;

      const kk = document.getElementById('saldo-konsistensi');
      if (k.konsisten) {
        kk.innerHTML = '<p style="margin:0;color:#059669;font-weight:600;display:flex;align-items:center;gap:6px;">' +
          '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>' +
          'Semua saldo pengguna cocok dengan riwayat mutasi.</p>';
      } else {
        kk.innerHTML = '<p style="margin:0 0 8px;color:#b91c1c;font-weight:700">' +
          `⚠ Terdeteksi ${k.menyimpang.length} pengguna dengan selisih saldo vs mutasi</p>` +
          '<div class="tbl-wrap"><table class="tbl"><thead><tr>' +
          '<th>User</th><th style="text-align:right">Saldo Akun</th><th style="text-align:right">Total Mutasi</th>' +
          '<th style="text-align:right">Selisih</th><th style="text-align:right">Aksi</th></tr></thead><tbody>' +
          k.menyimpang.map((u) => '<tr>' +
            `<td><b>${esc(u.username)}</b></td>` +
            `<td style="text-align:right">${rupiah(u.saldo)}</td>` +
            `<td style="text-align:right">${rupiah(u.jurnal_total)}</td>` +
            `<td style="text-align:right;color:#b91c1c;font-weight:700">${rupiah(u.selisih)}</td>` +
            `<td style="text-align:right"><button type="button" class="btn btn-outline btn-sm" data-act="selaraskan(${u.id}, '${esc(u.username)}')" style="height:28px;padding:0 12px;font-size:12px;border-radius:8px;">Selaraskan</button></td>` +
            '</tr>').join('') +
          '</tbody></table></div><p class="m-sub" style="margin:8px 0 0">Selaraskan = saldo disamakan ke total jurnal, selisihnya dibukukan sebagai satu baris penyesuaian (tidak dihapus).</p>';
      }

      // Order top up lunas yang tidak pernah masuk dompet. Perbandingan saldo
      // vs jurnal TIDAK bisa menangkap ini: saldo bisa tetap "cocok" karena
      // jurnalnya memang tidak pernah dibuat.
      const on = document.getElementById('saldo-order-nganggur');
      if (on) {
        const list = k.order_tanpa_jurnal || [];
        if (!list.length) {
          on.innerHTML = '<p style="margin:0;color:#059669;font-weight:600;display:flex;align-items:center;gap:6px;">' +
            '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>' +
            'Tidak ada order top up lunas yang belum masuk dompet.</p>';
        } else {
          on.innerHTML = '<p style="margin:0 0 8px;color:#b45309;font-weight:700">' +
            `⚠ ${list.length} order top up sudah lunas tapi belum dikredit ke dompet</p>` +
            '<div class="tbl-wrap"><table class="tbl"><thead><tr>' +
            '<th>Order</th><th>User</th><th style="text-align:right">Nominal</th><th>Lunas</th>' +
            '<th style="text-align:right">Aksi</th></tr></thead><tbody>' +
            list.map((o) => '<tr>' +
              `<td><code style="font-size:11px">${esc(o.order_id)}</code></td>` +
              `<td><b>${esc(o.username)}</b></td>` +
              `<td style="text-align:right;font-weight:700">${rupiah(o.amount)}</td>` +
              `<td class="muted">${esc(tanggalJam(o.paid_at))}</td>` +
              `<td style="text-align:right"><button type="button" class="btn btn-dark btn-sm" data-act="kreditOrder('${esc(o.order_id)}')" style="height:28px;padding:0 12px;font-size:12px;border-radius:8px;">Kreditkan</button></td>` +
              '</tr>').join('') +
            '</tbody></table></div>';
        }
      }
    }

    // ── Tabel user ──
    const tbody = document.querySelector('#tbl-saldo tbody');
    const info = document.getElementById('saldo-info');
    const nav = document.getElementById('saldo-nav');
    if (!d?.ok) {
      tbody.innerHTML = '<tr><td colspan="7" class="kosong">Gagal memuat saldo.</td></tr>';
      if (info) info.textContent = '';
      if (nav) nav.innerHTML = '';
      return;
    }

    saldoState.total = Number(d.total || 0);
    const mulai = d.users.length ? saldoState.offset + 1 : 0;
    const akhir = saldoState.offset + d.users.length;
    if (info) {
      info.textContent = saldoState.total
        ? `Menampilkan ${mulai}–${akhir} dari ${saldoState.total} user` +
          (saldoState.q ? ` (cari: "${saldoState.q}")` : '')
        : (saldoState.q ? `Tidak ada user yang cocok dengan "${saldoState.q}".` : 'Belum ada user.');
    }
    if (nav) {
      nav.innerHTML = saldoState.total > saldoState.limit
        ? `<button type="button" class="btn btn-outline" data-act="halamanSaldo(-1)" ${saldoState.offset === 0 ? 'disabled' : ''}>‹ Sebelumnya</button>` +
          `<button type="button" class="btn btn-outline" data-act="halamanSaldo(1)" ${akhir >= saldoState.total ? 'disabled' : ''}>Berikutnya ›</button>`
        : '';
    }

    if (!d.users.length) {
      tbody.innerHTML = '<tr><td colspan="7" class="kosong">Tidak ada user.</td></tr>';
      return;
    }

    tbody.innerHTML = d.users.map((u) => {
      const auto = u.auto_renew
        ? (u.auto_renew_status === 'saldo_kurang'
            ? '<span class="badge st-rejected">saldo kurang</span>'
            : u.auto_renew_status === 'sukses'
              ? '<span class="badge st-paid">sukses</span>'
              : '<span class="badge">aktif</span>') +
          (u.auto_renew_status_at
            ? `<div class="muted" style="font-size:10.5px;margin-top:2px">${esc(tanggalJam(u.auto_renew_status_at))}</div>`
            : '<div class="muted" style="font-size:10.5px;margin-top:2px">belum jalan</div>')
        : '<span class="muted">mati</span>';
      const selisih = Number(u.selisih || 0);
      const selisihBadge = selisih === 0
        ? '<span class="badge" style="background:rgba(16,185,129,.12);color:#059669;border:1px solid rgba(16,185,129,.25);font-size:11px;padding:2px 8px;font-weight:600;">Rp0 (Cocok)</span>'
        : `<span class="badge" style="background:rgba(239,68,68,.12);color:#ef4444;border:1px solid rgba(239,68,68,.25);font-size:11px;padding:2px 8px;font-weight:700;">Selisih ${rupiah(selisih)}</span>`;
      return '<tr>' +
        `<td><b>${esc(u.username)}</b>${u.email ? `<div class="muted" style="font-size:10.5px;word-break:break-all">${esc(u.email)}</div>` : ''}</td>` +
        `<td>${esc(u.plan || '—')}</td>` +
        `<td style="text-align:right;font-weight:700">${rupiah(u.saldo)}</td>` +
        `<td style="text-align:right" class="muted">${rupiah(u.jurnal_total)}<br><span style="font-size:11px">${u.jurnal_baris} baris</span></td>` +
        `<td style="text-align:right">${selisihBadge}</td>` +
        `<td>${auto}</td>` +
        `<td class="aksi" style="text-align:right;"><button type="button" class="btn btn-outline btn-sm" data-act="bukaSaldo(${u.id}, '${esc(u.username)}')" style="height:28px;padding:0 12px;font-size:12px;border-radius:8px;">Atur Saldo</button></td>` +
        '</tr>';
    }).join('');
  }

  let saldoAktif = null;

  async function bukaSaldo(userId, username) {
    saldoAktif = userId;
    ledgerState.dari = '';
    ledgerState.sampai = '';
    ledgerState.offset = 0;
    const dariEl = document.getElementById('ms-dari');
    const sampaiEl = document.getElementById('ms-sampai');
    if (dariEl) dariEl.value = '';
    if (sampaiEl) sampaiEl.value = '';
    document.getElementById('ms-judul').textContent = 'Saldo — ' + username;
    document.getElementById('f-adj-jumlah').value = '';
    document.getElementById('f-adj-alasan').value = '';
    document.getElementById('modal-saldo').classList.add('open');
    rapikanDialog(document.getElementById('modal-saldo'));
    await muatLedgerSaldo();
  }

  function resetFilterLedger() {
    ledgerState.dari = '';
    ledgerState.sampai = '';
    const dariEl = document.getElementById('ms-dari');
    const sampaiEl = document.getElementById('ms-sampai');
    if (dariEl) dariEl.value = '';
    if (sampaiEl) sampaiEl.value = '';
    muatLedgerSaldo();
  }

  // tambah=true → lanjutkan halaman berikutnya (append), bukan reset.
  async function muatLedgerSaldo(tambah) {
    if (!saldoAktif) return;
    const dariEl = document.getElementById('ms-dari');
    const sampaiEl = document.getElementById('ms-sampai');
    if (tambah !== true) {
      ledgerState.dari = (dariEl?.value || '').trim();
      ledgerState.sampai = (sampaiEl?.value || '').trim();
      ledgerState.offset = 0;
    }
    const qs = new URLSearchParams({ limit: ledgerState.limit, offset: ledgerState.offset });
    if (ledgerState.dari) qs.set('dari', ledgerState.dari);
    if (ledgerState.sampai) qs.set('sampai', ledgerState.sampai);

    const ringkas = document.getElementById('ms-ringkas');
    const ringkasTipe = document.getElementById('ms-ringkas-tipe');
    const tbody = document.querySelector('#tbl-ms-ledger tbody');
    const info = document.getElementById('ms-ledger-info');
    const more = document.getElementById('ms-ledger-more');

    const d = await api('/api/admin/wallet/users/' + saldoAktif + '/ledger?' + qs.toString());
    if (!d?.ok) {
      ringkas.innerHTML = '<p class="m-sub">Gagal memuat.</p>';
      tbody.innerHTML = '';
      if (ringkasTipe) ringkasTipe.textContent = '';
      if (info) info.textContent = '';
      if (more) more.innerHTML = '';
      return;
    }

    ringkas.innerHTML = `<div class="m-sub">Saldo sekarang</div>` +
      `<div style="font-size:24px;font-weight:800">${rupiah(d.saldo)}</div>`;

    const r = d.ringkas || [];
    const masuk = r.filter((x) => x.total > 0).reduce((a, b) => a + b.total, 0);
    const keluar = r.filter((x) => x.total < 0).reduce((a, b) => a + b.total, 0);
    if (ringkasTipe) {
      ringkasTipe.innerHTML = r.length
        ? `Masuk <b style="color:#059669">${rupiah(masuk)}</b> · Keluar <b style="color:#b91c1c">${rupiah(Math.abs(keluar))}</b>` +
          '<br>' + r.map((x) => `${esc(tipeLabel(x.tipe))} ${x.jumlah}x (${x.total > 0 ? '+' : '−'}${rupiah(Math.abs(x.total))})`).join(' · ')
        : 'Belum ada mutasi pada rentang ini.';
    }

    const baris = d.ledger.map((x) => {
      const naik = Number(x.jumlah) >= 0;
      return '<tr>' +
        `<td class="muted">${esc(tanggalJam(x.created_at))}</td>` +
        `<td>${esc(tipeLabel(x.tipe))}</td>` +
        `<td style="text-align:right;font-weight:700;color:${naik ? '#059669' : '#b91c1c'}">` +
          `${naik ? '+' : '−'}${rupiah(Math.abs(x.jumlah))}</td>` +
        `<td style="text-align:right" class="muted">${rupiah(x.saldo_sesudah)}</td>` +
        `<td class="muted" style="font-size:11px;word-break:break-all;max-width:170px">${esc(x.ref || '—')}</td>` +
        `<td class="muted">${esc(x.alasan || '—')}</td>` +
        '</tr>';
    }).join('');

    if (tambah === true) tbody.innerHTML += baris;
    else tbody.innerHTML = baris || '<tr><td colspan="6" class="kosong">Belum ada pergerakan.</td></tr>';

    ledgerState.offset = (Number(d.offset) || 0) + d.ledger.length;
    ledgerState.total = Number(d.total || 0);
    if (info) {
      info.textContent = ledgerState.total
        ? `Menampilkan ${ledgerState.offset} dari ${ledgerState.total} baris` +
          (ledgerState.dari || ledgerState.sampai
            ? ` (${ledgerState.dari || '…'} s/d ${ledgerState.sampai || '…'})`
            : '')
        : '';
    }
    if (more) {
      more.innerHTML = ledgerState.offset < ledgerState.total
        ? '<button type="button" class="btn btn-outline" data-act="muatLedgerSaldo(true)">Muat lebih banyak</button>'
        : '';
    }
  }

  function tutupSaldo() {
    document.getElementById('modal-saldo').classList.remove('open');
    saldoAktif = null;
  }

  async function selaraskan(userId, username) {
    const ok = await customConfirm({
      title: 'Selaraskan Saldo',
      message: `Samakan saldo ${username} dengan total jurnalnya?\n\nSelisihnya dibukukan sebagai satu baris penyesuaian, jadi jejaknya tetap ada.`,
      okText: 'Selaraskan'
    });
    if (!ok) return;
    const d = await api('/api/admin/wallet/users/' + userId + '/selaraskan', {
      method: 'POST', body: JSON.stringify({}),
    });
    if (!d?.ok) { showToast(d?.message || 'Gagal menyelaraskan saldo.', 'error'); return; }
    showToast(d.message || 'Saldo diselaraskan.', 'success');
    muatSaldo();
  }

  async function kreditOrder(orderId) {
    const ok = await customConfirm({
      title: 'Kreditkan Order',
      message: `Kreditkan order ${orderId} ke dompet pemiliknya?\n\nPastikan uangnya memang sudah masuk — ini menambah saldo user.`,
      okText: 'Kreditkan'
    });
    if (!ok) return;
    const d = await api('/api/admin/wallet/orders/' + encodeURIComponent(orderId) + '/kredit', {
      method: 'POST', body: JSON.stringify({}),
    });
    if (!d?.ok) { showToast(d?.message || 'Gagal mengkreditkan order.', 'error'); return; }
    showToast(d.message || 'Order dikreditkan.', 'success');
    muatSaldo();
  }

  async function simpanAdjust() {
    if (!saldoAktif) return;
    const jumlah = parseInt(String(document.getElementById('f-adj-jumlah').value || '').replace(/[^\d-]/g, ''), 10);
    const alasan = (document.getElementById('f-adj-alasan').value || '').trim();

    if (!Number.isInteger(jumlah) || jumlah === 0) {
      showToast('Jumlah harus bilangan bulat dan tidak nol.', 'error');
      return;
    }
    if (!alasan) {
      showToast('Alasan penyesuaian wajib diisi.', 'error');
      return;
    }
    const ok = await customConfirm({
      title: 'Sesuaikan Saldo',
      message: `Ubah saldo user ini sebesar ${jumlah > 0 ? '+' : ''}${rupiah(jumlah)}?\n\nAlasan: ${alasan}`,
      okText: 'Simpan Saldo'
    });
    if (!ok) return;

    const d = await api('/api/admin/wallet/users/' + saldoAktif + '/adjust', {
      method: 'POST', body: JSON.stringify({ jumlah, alasan }),
    });
    if (!d?.ok) { showToast(d?.message || 'Gagal menyimpan saldo.', 'error'); return; }
    showToast(d.message || 'Saldo berhasil disesuaikan.', 'success');
    document.getElementById('f-adj-jumlah').value = '';
    document.getElementById('f-adj-alasan').value = '';
    await muatLedgerSaldo();
    muatSaldo();
  }

  async function kirimBroadcast() {
    const teks = (document.getElementById('bc-teks').value || '').trim();
    const hasil = document.getElementById('bc-hasil');
    if (!teks) { hasil.textContent = 'Pesan masih kosong.'; return; }
    const sasaran = bcPenerima
      ? `${Number(bcPenerima.user || 0)} user aktif (${Number(bcPenerima.bot_online || 0)} bot online)`
      : 'SEMUA pengguna aktif';
    const ok = await customConfirm({
      title: 'Kirim Pesan Siaran',
      message: `Kirim pesan siaran ke ${sasaran}?\n\nPesan hanya sampai lewat bot milik user sendiri, ` +
        `jadi user yang bot-nya mati tidak menerima apa pun.\nPanjang pesan: ${teks.length} karakter.`,
      okText: 'Kirim Sekarang'
    });
    if (!ok) return;

    hasil.textContent = 'Mengirim…';
    const d = await api('/api/admin/broadcast', {
      method: 'POST',
      body: JSON.stringify({ teks }),
    });
    if (!d?.ok) { hasil.textContent = d?.message || 'Gagal mengirim.'; return; }
    hasil.textContent = d.message;
    if (d.gagal === 0) {
      document.getElementById('bc-teks').value = '';
      const hitung = document.getElementById('bc-panjang');
      if (hitung) { hitung.textContent = '0'; hitung.style.color = 'var(--ink)'; }
    }
    muatAudit();
    muatPenerima();
  }

  async function hapusBot(id) {
    const nama = namaBot(id);
    const ok = await customConfirm({
      title: 'Hapus Bot',
      message: `Hapus bot "${nama}" secara permanen?\n\nFolder sesi ikut dihapus dan bot harus scan QR ulang jika dibuat lagi. Tindakan ini tidak bisa dibatalkan.`,
      okText: 'Hapus Bot',
      danger: true
    });
    if (!ok) return;

    const d = await api('/api/bots/' + id, { method: 'DELETE' });
    if (!d?.ok) return showToast(d?.message || 'Gagal menghapus bot', 'error');
    showToast('Bot berhasil dihapus', 'success');
    muatBot();
  }

  document.addEventListener('DOMContentLoaded', async () => {
    const segmen = location.pathname.split('/').filter(Boolean)[1] || (location.hash || '').replace('#', '') || 'users';
    tab(segmen);

    if (!window.__mePromise) {
      window.__mePromise = fetch('/api/auth/me', { credentials: 'include' }).then(function (r) { return r.json(); });
    }
    const d = await window.__mePromise;
    if (!d?.ok || !d.user) { location.href = '/'; return; }
    if (!d.user.is_admin) {
      alert('Halaman ini cuma untuk Administrator (' + (d.user.role_label || d.user.role) + '). Kalau role kamu baru diubah, login ulang dulu.');
      location.href = '/dashboard';
      return;
    }
    const topAv = document.getElementById('top-avatar-txt');
    if (topAv) topAv.textContent = (d.user.username || '?')[0].toUpperCase();
    // Dua elemen ini milik dashboard user, bukan halaman admin. Tanpa guard,
    // getElementById(...) = null bikin TypeError dan sisa init() tak pernah
    // jalan (daftar paket & setelan harga kosong di /kountole/*).
    const elGreet = document.getElementById('greeting');
    if (elGreet) elGreet.textContent = 'Administrator';
    const elNavAdmin = document.getElementById('nav-admin');
    if (elNavAdmin) elNavAdmin.style.display = '';

    const pl = await api('/api/plans');
    if (pl?.ok) paket = pl.plans;

    muatSetelan();

    let syslogDebounce = null;
    document.getElementById('cari-syslog')?.addEventListener('input', () => {
      clearTimeout(syslogDebounce);
      syslogDebounce = setTimeout(muatLogSistem, 350);
    });
    mulaiAutoSyslog();

    document.getElementById('btn-filter-rp')?.addEventListener('click', () => {
      muatPendapatan();
    });
    document.getElementById('btn-reset-rp')?.addEventListener('click', () => {
      const d1 = document.getElementById('rp-tgl-dari');
      const d2 = document.getElementById('rp-tgl-sampai');
      if (d1) d1.value = '';
      if (d2) d2.value = '';
      muatPendapatan();
    });
    document.getElementById('cari-saldo')?.addEventListener('input', () => {
      muatSaldo();
    });

    document.getElementById('btn-filter-audit')?.addEventListener('click', () => {
      muatAudit();
    });
    const bcTeks = document.getElementById('bc-teks');
    if (bcTeks) {
      bcTeks.addEventListener('input', () => {
        const n = bcTeks.value.length;
        const el = document.getElementById('bc-panjang');
        if (!el) return;
        el.textContent = String(n);
        el.style.color = n > 1800 ? '#ef4444' : 'var(--ink)';
      });
    }
    document.getElementById('btn-reset-audit')?.addEventListener('click', () => {
      const inp = document.getElementById('audit-tgl');
      if (inp) {
        const today = new Date();
        const y = today.getFullYear();
        const m = String(today.getMonth() + 1).padStart(2, '0');
        const day = String(today.getDate()).padStart(2, '0');
        inp.value = `${y}-${m}-${day}`;
      }
      muatAudit();
    });
  });

  // ── Node (server bot) ──────────────────────────────────────────
  async function muatNode() {
    const tb = document.querySelector('#tbl-node tbody');
    if (!tb) return;
    const d = await api('/api/admin/nodes');
    if (!d || !d.ok) { tb.innerHTML = '<tr><td class="kosong" colspan="6">Gagal memuat node.</td></tr>'; return; }
    const rows = d.nodes || [];
    if (!rows.length) { tb.innerHTML = '<tr><td class="kosong" colspan="6">Belum ada node.</td></tr>'; return; }
    tb.innerHTML = '';
    rows.forEach((n) => {
      const tr = document.createElement('tr');
      const status = n.online
        ? '<span class="dot on"></span> Online' + (n.ip ? ' <small style="color:var(--mute)">' + esc(n.ip) + '</small>' : '')
        : '<span class="dot off"></span> Offline';
      const aksi = n.id === 'local'
        ? '<span style="font-size:12px;color:var(--mute)">bawaan panel</span>'
        : '<button class="btn btn-outline btn-sm" data-act="perintahNode(\'' + esc(n.id) + '\')">Perintah</button> ' +
          '<button class="btn btn-outline btn-sm" data-act="toggleNode(\'' + esc(n.id) + '\',' + (n.aktif ? 'false' : 'true') + ')">' +
          (n.aktif ? 'Nonaktifkan' : 'Aktifkan') + '</button> ' +
          '<button class="btn btn-sm" style="color:#e5484d;border-color:#e5484d" data-act="hapusNode(\'' + esc(n.id) + '\')">Hapus</button>';
      tr.innerHTML =
        '<td><b>' + esc(n.nama) + '</b><br><code style="font-size:11.5px;color:var(--mute)">' + esc(n.id) + '</code>' +
          (n.aktif ? '' : ' <span class="badge">nonaktif</span>') + '</td>' +
        '<td>' + status + '</td>' +
        '<td>' + n.bot_online + ' / ' + n.jumlah_bot + '</td>' +
        '<td>' + esc(n.versi || '—') + '</td>' +
        '<td>' + (n.terakhir_online ? esc(new Date(n.terakhir_online).toLocaleString('id-ID')) : '—') + '</td>' +
        '<td style="text-align:right">' + aksi + '</td>';
      tb.appendChild(tr);
    });
  }

  function bukaNodeBaru() {
    const f = document.getElementById('node-form');
    if (f) f.style.display = '';
    const inp = document.getElementById('node-id');
    if (inp) inp.focus();
  }

  function tutupNodeBaru() {
    const f = document.getElementById('node-form');
    if (f) f.style.display = 'none';
    const a = document.getElementById('node-id');
    const b = document.getElementById('node-nama');
    if (a) a.value = '';
    if (b) b.value = '';
  }

  async function simpanNodeBaru() {
    const id = (document.getElementById('node-id').value || '').trim().toLowerCase();
    const nama = (document.getElementById('node-nama').value || '').trim();
    if (!id || !nama) { showToast('ID dan nama node wajib diisi', 'error'); return; }
    const d = await api('/api/admin/nodes', { method: 'POST', body: JSON.stringify({ id, nama }) });
    if (!d || !d.ok) { showToast((d && d.message) || 'Gagal menambah node', 'error'); return; }
    showToast(d.message || 'Node ditambahkan', 'success');
    tutupNodeBaru();
    muatNode();
  }

  async function toggleNode(id, aktif) {
    const d = await api('/api/admin/nodes/' + encodeURIComponent(id), { method: 'PATCH', body: JSON.stringify({ aktif }) });
    if (!d || !d.ok) { showToast((d && d.message) || 'Gagal memperbarui node', 'error'); return; }
    showToast(d.message || 'Node diperbarui', 'success');
    muatNode();
  }

  async function perintahNode(id) {
    const d = await api('/api/admin/nodes/' + encodeURIComponent(id) + '/perintah');
    if (!d || !d.ok) { showToast((d && d.message) || 'Gagal menyiapkan perintah', 'error'); return; }
    document.getElementById('np-judul').textContent = 'Pasang Node: ' + (d.nama || d.id);
    document.getElementById('np-teks').textContent = d.perintah || '';
    const warn = document.getElementById('np-warn');
    if (warn) {
      warn.style.display = d.aktifPanel ? 'none' : '';
      warn.textContent = d.aktifPanel ? '' : 'Mode multi-node masih mati di panel. Nyalakan MULTI_NODE=1 di .env lalu restart panel sebelum node bisa tersambung.';
    }
    document.getElementById('modal-node-perintah').classList.add('show');
    rapikanDialog(document.getElementById('modal-node-perintah'));
  }

  function tutupPerintahNode() {
    document.getElementById('modal-node-perintah').classList.remove('show');
  }

  async function salinPerintahNode() {
    const teks = (document.getElementById('np-teks').textContent || '').trim();
    if (!teks) return;
    try {
      await navigator.clipboard.writeText(teks);
      showToast('Perintah disalin', 'success');
    } catch (e) {
      const r = document.createRange();
      r.selectNodeContents(document.getElementById('np-teks'));
      const s = window.getSelection();
      s.removeAllRanges(); s.addRange(r);
      showToast('Teks sudah diblok, tekan Ctrl+C', 'info');
    }
  }

  async function hapusNode(id) {
    const ok = await customConfirm({
      title: 'Hapus node?',
      message: 'Node "' + id + '" akan dihapus dari daftar. Node yang masih memegang bot atau masih online tidak bisa dihapus.',
      okText: 'Hapus',
      danger: true,
    });
    if (!ok) return;
    const d = await api('/api/admin/nodes/' + encodeURIComponent(id), { method: 'DELETE' });
    if (!d || !d.ok) { showToast((d && d.message) || 'Gagal menghapus node', 'error'); return; }
    showToast(d.message || 'Node dihapus', 'success');
    muatNode();
  }

  window.tab = tab;
  window.muatNode = muatNode;
  window.bukaNodeBaru = bukaNodeBaru;
  window.tutupNodeBaru = tutupNodeBaru;
  window.simpanNodeBaru = simpanNodeBaru;
  window.toggleNode = toggleNode;
  window.perintahNode = perintahNode;
  window.tutupPerintahNode = tutupPerintahNode;
  window.salinPerintahNode = salinPerintahNode;
  window.hapusNode = hapusNode;
  window.muatUser = muatUser;
  window.muatPendapatan = muatPendapatan;
  window.muatSaldo = muatSaldo;
  window.muatAudit = muatAudit;
  window.toggleAktif = toggleAktif;
  window.verifikasiUser = verifikasiUser;
  window.bukaUser = bukaUser;
  window.tutupUser = tutupUser;
  window.simpanUser = simpanUser;
  window.hapusUser = hapusUser;
  window.bukaSaldo = bukaSaldo;
  window.muatBot = muatBot;
  window.aturKuota = aturKuota;
  window.resetKuota = resetKuota;
  window.bukaLog = bukaLog;
  window.tutupLog = tutupLog;
  window.muatLog = muatLog;
  window.muatOrder = muatOrder;
  window.konfirmasi = konfirmasi;
  window.tolak = tolak;
  window.tambahPaket = tambahPaket;
  window.hapusPaket = hapusPaket;
  window.simpanPaket = simpanPaket;
  window.simpanSetelan = simpanSetelan;
  window.kirimPengumuman = kirimPengumuman;
  window.simpanCS = simpanCS;
  window.hapusBot = hapusBot;
  window.muatSistem = muatSistem;
  window.eksporAudit = eksporAudit;
  window.muatAudit = muatAudit;
  window.muatLogSistem = muatLogSistem;
  window.muatLogLagi = muatLogLagi;
  window.eksporSyslog = eksporSyslog;
  window.muatPendapatan = muatPendapatan;
  window.muatSaldo = muatSaldo;
  window.bukaSaldo = bukaSaldo;
  window.tutupSaldo = tutupSaldo;
  window.simpanAdjust = simpanAdjust;
  window.muatLedgerSaldo = muatLedgerSaldo;
  window.resetFilterLedger = resetFilterLedger;
  window.eksporSaldo = eksporSaldo;
  window.eksporJurnalUser = eksporJurnalUser;
  window.selaraskan = selaraskan;
  window.kreditOrder = kreditOrder;
  window.halamanSaldo = halamanSaldo;
  window.kirimBroadcast = kirimBroadcast;

  let ws = null;
  function connectWS() {
    try { if (ws) ws.close(); } catch {}
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(proto + '://' + location.host);
    ws.onopen = () => ws.send(JSON.stringify({ type: 'subscribe_user' }));
    ws.onmessage = (e) => {
      try {
        const d = JSON.parse(e.data);
        if (d.type === 'kapasitas') { renderKapasitas(d); return; }
        if (d.type === 'status' || d.type === 'order' || d.type === 'balance') {
          const activePane = document.querySelector('section[id^="pane-"][style*="display: block"]');
          if (activePane) {
            if (activePane.id === 'pane-bot') muatBot();
            else if (activePane.id === 'pane-order') muatOrder();
            else if (activePane.id === 'pane-saldo') muatSaldo();
          }
        }
      } catch {}
    };
    ws.onclose = () => setTimeout(connectWS, 4000);
  }
  connectWS();
})();
