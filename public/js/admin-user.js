// Halaman detail satu user (admin). Semua angka & status diambil dari
// /api/admin/users/:id/detail supaya tidak ada hitungan dobel di browser.
(function () {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const rp = (n) => 'Rp' + Number(n || 0).toLocaleString('id-ID');
  const tgl = (s) => (s ? new Date(String(s).includes('T') ? s : String(s).replace(' ', 'T') + 'Z')
    .toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' }) : '—');
  const jam = (s) => (s ? new Date(String(s).includes('T') ? s : String(s).replace(' ', 'T') + 'Z')
    .toLocaleString('id-ID', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }) : '—');

  const id = (location.pathname.match(/\/kountole\/user\/(\d+)/) || [])[1];
  if (!id) { location.href = '/kountole/users'; return; }

  let data = null;

  async function api(path, opts = {}) {
    try {
      const res = await fetch(path, {
        ...opts,
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
      });
      if (res.status === 401 || res.status === 403) { location.href = '/dashboard'; return null; }
      return res.json();
    } catch { return null; }
  }

  const konfirmasi = (opts) => (typeof window.uiConfirm === 'function')
    ? window.uiConfirm(opts.message, { title: opts.title, okText: opts.okText, cancelText: opts.cancelText, danger: opts.danger })
    : Promise.resolve(window.confirm(opts.message));

  function sisaHari(s) {
    if (!s) return null;
    const t = new Date(String(s).includes('T') ? s : String(s).replace(' ', 'T') + 'Z').getTime();
    return Math.ceil((t - Date.now()) / 864e5);
  }

  function kartu(judul, isi, catatan) {
    return '<div class="card" style="padding:16px 18px;">' +
      '<div style="font-size:11.5px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:var(--mute);margin-bottom:6px;">' + esc(judul) + '</div>' +
      '<div style="font-size:16px;font-weight:700;color:var(--ink);line-height:1.3;">' + isi + '</div>' +
      (catatan ? '<div style="font-size:12px;color:var(--mute);margin-top:4px;">' + catatan + '</div>' : '') +
      '</div>';
  }

  function render(d) {
    const u = d.user || {};
    const naik = Number(u.saldo || 0) < 0;
    const habis = u.langganan_aktif ? false : true;
    const sisa = sisaHari(u.plan_expired_at);

    document.title = u.username + ' — Detail User';
    document.getElementById('du-nama').textContent = u.username;
    document.getElementById('du-sub').innerHTML =
      '<span class="badge role-' + esc(u.role_efektif || u.role) + '">' + esc(u.role || '-') + '</span> ' +
      (u.is_active ? '<span class="dot on"></span> Aktif' : '<span class="dot off"></span> Nonaktif') + ' ' +
      (u.email ? ' · ' + esc(u.email) + (u.email_verified ? ' ✓ terverifikasi' : ' · belum verifikasi') : '') +
      ' · daftar ' + tgl(u.created_at);

    document.getElementById('du-kartu').innerHTML =
      kartu('Paket', esc((u.plan_name && !(u.plan_name === 'Gratis' && u.plan && u.plan !== 'user')) ? u.plan_name : (u.plan ? u.plan.charAt(0).toUpperCase() + u.plan.slice(1) : 'Gratis')),
        (u.plan && u.plan !== 'user')
          ? (habis ? '<span style="color:#dc2626">Sudah habis</span>' : 'Aktif, sisa ' + sisa + ' hari')
          : 'Paket gratis (tanpa masa aktif)') +
      kartu('Berakhir', tgl(u.plan_expired_at), u.auto_renew ? 'Auto-renew: ya' : 'Auto-renew: tidak') +
      kartu('Saldo', rp(u.saldo), naik ? '<span style="color:#dc2626">Saldo minus</span>' : 'Siap dipakai perpanjangan') +
      kartu('Slot bot', (u.plan_slots ?? 'paket') + ' slot', (d.bots || []).length + ' bot terdaftar') +
      kartu('Total pembayaran', rp(u.total_bayar), 'Akumulasi order berstatus paid') +
      kartu('Terakhir aktif', u.last_aktif_at ? jam(u.last_aktif_at) : 'Belum ada', u.last_aktif_at ? '' : 'Sejak kolom ini dipasang');

    // Tombol aksi cepat
    const b = [];
    if (u.plan && u.plan !== 'user') {
      b.push('<button class="btn" data-aksi="perpanjang" style="height:34px;padding:0 14px;font-size:13px;border-radius:9px;">Perpanjang +30 hari</button>');
    }
    b.push('<button class="btn btn-outline" data-aksi="toggle" style="height:34px;padding:0 14px;font-size:13px;border-radius:9px;">' + (u.is_active ? 'Nonaktifkan akun' : 'Aktifkan akun') + '</button>');
    if (!u.email_verified) {
      b.push('<button class="btn btn-outline" data-aksi="verifikasi" style="height:34px;padding:0 14px;font-size:13px;border-radius:9px;">Verifikasi manual</button>');
    }
    b.push('<a class="btn btn-outline" href="/kountole/users" style="height:34px;padding:0 14px;font-size:13px;border-radius:9px;display:inline-flex;align-items:center;">Kelola di daftar user</a>');
    document.getElementById('du-aksi').innerHTML = b.join('');

    // Bot
    const bot = d.bots || [];
    document.getElementById('du-bot').innerHTML = bot.length ? bot.map((x) =>
      '<tr><td><a href="/bot/' + esc(x.id) + '" style="color:inherit;text-decoration:none"><b>' + esc(x.bot_name) + '</b></a>' +
        (x.bot_number ? '<br><small style="color:var(--mute)">' + esc(x.bot_number) + '</small>' : '') + '</td>' +
      '<td>' + esc(x.platform || '-') + '</td>' +
      '<td>' + (Number(x.is_running) ? '<span class="dot on"></span> ' : '<span class="dot off"></span> ') + esc(x.status || '-') + '</td>' +
      '<td>' + Number(x.received_count || 0) + ' / ' + Number(x.receive_limit || 0) + '</td>' +
      '<td>' + tgl(x.created_at) + '</td></tr>'
    ).join('') : '<tr><td colspan="5" class="kosong">Belum punya bot.</td></tr>';

    // Pesanan
    const ord = d.orders || [];
    document.getElementById('du-order').innerHTML = ord.length ? ord.map((o) =>
      '<tr><td><small>' + esc(o.order_id) + '</small></td>' +
      '<td>' + esc(o.plan || '-') + '</td>' +
      '<td>' + rp(o.amount) + '</td>' +
      '<td>' + esc(o.method || '-') + '</td>' +
      '<td>' + esc(o.status || '-') + '</td>' +
      '<td>' + tgl(o.created_at) + '</td></tr>'
    ).join('') : '<tr><td colspan="6" class="kosong">Belum ada pesanan.</td></tr>';

    // Jurnal saldo
    const led = d.ledger || [];
    document.getElementById('du-ledger').innerHTML = led.length ? led.map((l) =>
      '<tr><td>' + esc(l.tipe || '-') + '</td>' +
      '<td style="color:' + (Number(l.jumlah) < 0 ? '#dc2626' : '#059669') + '">' + rp(l.jumlah) + '</td>' +
      '<td>' + rp(l.saldo_sesudah) + '</td>' +
      '<td><small>' + esc(l.alasan || '-') + '</small></td>' +
      '<td>' + tgl(l.created_at) + '</td></tr>'
    ).join('') : '<tr><td colspan="5" class="kosong">Belum ada mutasi saldo.</td></tr>';
  }

  async function muat() {
    const d = await api('/api/admin/users/' + id + '/detail');
    if (!d?.ok) {
      document.getElementById('du-nama').textContent = 'Gagal memuat';
      document.getElementById('du-sub').textContent = d?.message || 'Coba muat ulang halaman.';
      return;
    }
    data = d;
    render(d);
  }

  document.getElementById('du-aksi').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-aksi]');
    if (!btn || !data) return;
    const u = data.user;
    const aksi = btn.dataset.aksi;
    btn.disabled = true;

    try {
      if (aksi === 'perpanjang') {
        const ok = await konfirmasi({ title: 'Perpanjang paket', message: 'Tambah 30 hari untuk ' + u.username + ' (' + (u.plan_name || u.plan || '-') + ')?', okText: 'Perpanjang' });
        if (!ok) return;
        const d = await api('/api/admin/users/' + id + '/perpanjang', { method: 'POST', body: JSON.stringify({ hari: 30 }) });
        showToast(d?.message || (d?.ok ? 'Paket diperpanjang' : 'Gagal memperpanjang'), d?.ok ? 'success' : 'error');
        if (d?.ok) await muat();
      } else if (aksi === 'toggle') {
        const mati = !!u.is_active;
        const ok = await konfirmasi({ title: (mati ? 'Nonaktifkan akun' : 'Aktifkan akun'), message: (mati ? 'Nonaktifkan' : 'Aktifkan') + ' akun ' + u.username + '?', okText: (mati ? 'Nonaktifkan' : 'Aktifkan'), danger: mati });
        if (!ok) return;
        const d = await api('/api/admin/users/' + id, { method: 'PATCH', body: JSON.stringify({ is_active: !mati }) });
        showToast(d?.message || (d?.ok ? 'Status akun diperbarui' : 'Gagal ubah status'), d?.ok ? 'success' : 'error');
        if (d?.ok) await muat();
      } else if (aksi === 'verifikasi') {
        const ok = await konfirmasi({ title: 'Verifikasi akun', message: 'Tandai email ' + u.username + ' sebagai terverifikasi?', okText: 'Verifikasi' });
        if (!ok) return;
        const d = await api('/api/admin/users/aksi-massal', { method: 'POST', body: JSON.stringify({ aksi: 'verifikasi', ids: [Number(id)] }) });
        showToast(d?.message || (d?.ok ? 'Akun diverifikasi' : 'Gagal verifikasi'), d?.ok ? 'success' : 'error');
        if (d?.ok) await muat();
      }
    } finally {
      btn.disabled = false;
    }
  });

  muat();
})();
