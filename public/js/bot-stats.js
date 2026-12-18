(function () {
  const botId = botIdDariPath(location.pathname);
  if (!botId) { location.href = '/dashboard'; return; }

  async function api(path) {
    try {
      const res = await fetch(path, { credentials: 'include' });
      if (res.status === 401) { location.href = '/'; return null; }
      return res.json();
    } catch { return null; }
  }

  const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const n = (v) => Number(v || 0).toLocaleString('id-ID');
  const tgl = (v) => {
    if (!v) return '—';
    const s = /Z|[+-]\d\d:?\d\d$/.test(v) ? v : String(v).replace(' ', 'T') + 'Z';
    const d = new Date(s);
    return isNaN(d) ? String(v) : d.toLocaleDateString('id-ID', { day: '2-digit', month: 'short' });
  };
  const jam = (v) => {
    if (!v) return '—';
    const s = /Z|[+-]\d\d:?\d\d$/.test(v) ? v : String(v).replace(' ', 'T') + 'Z';
    const d = new Date(s);
    return isNaN(d) ? String(v) : d.toLocaleString('id-ID', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
  };

  function isiTabel(tbody, baris, kolom, kosong) {
    if (!baris.length) {
      tbody.innerHTML = '<tr><td colspan="' + kolom + '" class="muted">' + kosong + '</td></tr>';
      return;
    }
    tbody.innerHTML = baris.join('');
  }

  const rupiah = (v) => 'Rp ' + Number(v || 0).toLocaleString('id-ID');
  const durasi = (detik) => {
    const s = Math.max(0, Math.floor(Number(detik) || 0));
    const j = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const k = s % 60;
    if (j) return j + 'j ' + m + 'm';
    if (m) return m + 'm ' + k + 's';
    return k + 's';
  };

  // Panel FLEET TELEMETRY — angka milik bot/akun ini saja (bukan data global server).
  var IKON_WA = '<svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor" aria-hidden="true"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347M12 21.785h-.004a9.87 9.87 0 0 1-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 0 1-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 0 1 2.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0 0 12.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 0 0 5.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 0 0-3.48-8.413Z"/></svg>';

  function renderFleet(f) {
    const panel = document.getElementById('fleet-panel');
    if (!panel || !f) return;
    const set = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.textContent = val;
    };
    const plat = String(f.platform || 'whatsapp');
    const nama = { whatsapp: 'WhatsApp', telegram: 'Telegram', discord: 'Discord' }[plat] || 'WhatsApp';
    const ikon = { whatsapp: IKON_WA, telegram: 'TG', discord: 'DC' }[plat] || IKON_WA;

    const markEl = document.getElementById('fl-mark');
    if (markEl) markEl.innerHTML = ikon;
    set('fl-engine', nama);
    set('fl-platform', nama);
    set('fl-bots', n(f.instances) + ' Bot');
    set('fl-groups', n(f.groups) + ' Grup');
    set('fl-users', n(f.users) + ' Kontak');
    set('fl-in', n(f.masuk));
    set('fl-out', n(f.keluar));

    const sy = f.slot_saya || {};
    set('fl-slot-saya', Number(sy.maks) >= 999 ? 'Tanpa batas' : (n(sy.sisa) + ' / ' + n(sy.maks)));
    set('fl-plan', f.paket || '—');
    const raw = String(f.terakhir || '');
    const tAkhir = raw ? new Date(raw.indexOf('T') > 0 ? raw : raw.replace(' ', 'T') + 'Z') : null;
    set('fl-uptime', tAkhir && !isNaN(tAkhir)
      ? tAkhir.toLocaleString(document.documentElement.lang === 'en' ? 'en-GB' : 'id-ID', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
      : '—');
    set('fl-status', f.status || '—');
    set('fl-inst', n(f.instances) + ' Bot aktif');

    panel.classList.toggle('is-off', String(f.status) !== 'OPERATIONAL');
  }

  async function load() {
    const d = await api('/api/bots/' + botId + '/stats');
    if (!d?.ok) return;

    renderFleet(d.fleet);

    const r = d.ringkas;
    document.getElementById('st-cmd').textContent = n(r.cmd_total);
    document.getElementById('st-usr').textContent = n(r.user_aktif);
    document.getElementById('st-err').textContent = n(r.err_total);
    document.getElementById('st-lim').textContent = n(r.limit_total);

    const stRes = document.getElementById('st-res');
    if (stRes && d.bot) {
      // Pakai angka dari engine (jatah paket + bonus top-up) kalau ada.
      const kq = d.bot.kuota || null;
      const terpakai = Number(kq ? kq.terpakai : (d.bot.receive_count || 0));
      const total = Number(kq ? kq.batas : (d.bot.receive_limit || 0));
      const tanpaBatas = kq ? !!kq.tanpaBatas : !(total > 0);
      const sisa = kq && kq.sisa !== null && kq.sisa !== undefined ? kq.sisa : Math.max(0, total - terpakai);
      stRes.textContent = tanpaBatas ? 'Tanpa batas' : (n(sisa) + ' sisa');
      const sub = document.getElementById('st-res-sub');
      if (sub && !tanpaBatas) {
        sub.textContent = 'dari total ' + n(total) + ' respon' +
          (kq && kq.bonus > 0 ? ' (bonus ' + n(kq.bonus) + ')' : '');
      }
    }

    // Render 5 Command Paling Sering (Horizontal Leaderboard Bar)
    const top5 = (d.cmd || []).slice(0, 5);
    const maxCmd = top5.length ? Math.max(...top5.map(c => Number(c.n || 0))) : 1;
    const board = document.getElementById('cmd-leaderboard');

    if (board) {
      if (!top5.length || maxCmd === 0) {
        board.innerHTML = '<span class="muted" style="font-size:13px">Belum ada command yang tercatat.</span>';
      } else {
        board.innerHTML = top5.map((c, idx) => {
          const hitung = Number(c.n || 0);
          const pct = Math.max(8, Math.round((hitung / maxCmd) * 100));
          return '<div class="cmd-bar-item">' +
            '<div class="cmd-bar-meta">' +
              '<div class="cmd-bar-left">' +
                '<span class="cmd-rank">#' + (idx + 1) + '</span>' +
                '<code class="cmd-badge">' + esc(c.cmd) + '</code>' +
              '</div>' +
              '<div class="cmd-bar-right">' +
                '<b>' + n(hitung) + '</b> <small>kali</small>' +
              '</div>' +
            '</div>' +
            '<div class="cmd-track">' +
              '<div class="cmd-fill" style="width:' + pct + '%"></div>' +
            '</div>' +
          '</div>';
        }).join('');
      }
    }

    const tblCmd = document.querySelector('#tbl-cmd tbody');
    if (tblCmd) {
      isiTabel(tblCmd, top5.map((c, i) => '<tr><td>' + (i + 1) + '</td><td>' + esc(c.cmd) + '</td><td>' + n(c.n) + '</td></tr>'), 3, '');
    }

    const isDiscord = (d.bot?.platform === 'discord');
    const thUser = document.getElementById('th-user-col');
    const thGroup = document.getElementById('th-group-col');
    if (thUser) thUser.textContent = isDiscord ? 'Member' : 'User';
    if (thGroup) thGroup.textContent = isDiscord ? 'Server' : 'Grup';

    const defaultDm = isDiscord ? 'Direct Message' : 'Private';
    const emptyMsg = 'Belum ada aktivitas ' + (isDiscord ? 'member.' : 'user.');

    isiTabel(document.querySelector('#tbl-usr tbody'),
      d.user.map((u, i) => '<tr><td class="muted">' + (i + 1) + '</td><td>' + esc(u.nama) +
        '</td><td class="muted">' + esc(u.grup || defaultDm) + '</td>' +
        '<td style="text-align:right"><b>' + n(u.n) + '</b><br><small class="muted">' + n(u.ncmd) + ' cmd</small></td>' +
        '<td style="text-align:right" class="muted">' + jam(u.terakhir) + '</td></tr>'),
      5, emptyMsg);

    // Batang harian: 7 hari penuh (isi 0 jika tidak ada aktivitas di hari tsb)
    const hariMap = new Map();
    (d.harian || []).forEach(h => {
      const k = String(h.tgl || '').slice(0, 10);
      hariMap.set(k, Number(h.n || 0));
    });

    const listHarian = [];
    const totalHari = Number(d.ringkas?.hari || 7);
    for (let i = totalHari - 1; i >= 0; i--) {
      const dt = new Date();
      dt.setDate(dt.getDate() - i);
      const y = dt.getFullYear();
      const m = String(dt.getMonth() + 1).padStart(2, '0');
      const day = String(dt.getDate()).padStart(2, '0');
      const k = `${y}-${m}-${day}`;
      listHarian.push({ tgl: k, n: hariMap.get(k) || 0 });
    }

    const chart = document.getElementById('chart');
    const totalCmdHarian = listHarian.reduce((acc, h) => acc + Number(h.n || 0), 0);
    const maks = Math.max(1, ...listHarian.map(h => Number(h.n || 0)));

    const sumEl = document.getElementById('chart-sum');
    if (sumEl) {
      sumEl.textContent = totalHari + ' Hari: ' + n(totalCmdHarian) + ' cmd • Puncak: ' + n(maks);
    }

    // ── Chart Aktivitas Harian ────────────────────────────────────────────────
    // viewBox WAJIB sama dengan ukuran kotaknya. Dulu viewBox dipaku 760x300
    // padahal kartunya ~1150px lebar, dan `preserveAspectRatio="none"` memaksa
    // SVG mengisi seluruh ruang itu — isinya jadi diregang 1.48x horizontal &
    // 0.93x vertikal, sehingga garis, titik, dan teks kelihatan gepeng.
    let timerChart = null;

    function gambarChart() {
      // 20 = padding .chart (10px kiri + 10px kanan), 20 = 14px atas + 6px bawah.
      const W = Math.max(320, Math.round(chart.clientWidth - 20));
      const H = Math.max(200, Math.round(chart.clientHeight - 20));
      const padL = 48, padR = 20, padT = 44, padB = 40;
      const cW = W - padL - padR;
      const cH = H - padT - padB;
      const bottomY = padT + cH;

      const pts = listHarian.map((h, i) => {
        const x = padL + (i / Math.max(1, listHarian.length - 1)) * cW;
        const r = maks > 0 ? Number(h.n || 0) / maks : 0;
        const y = padT + (1 - r) * cH;
        return { x, y, n: Number(h.n || 0), tgl: h.tgl };
      });

      // Smooth Line Chart + Area Fill: cubic bezier terkontrol tanpa overshoot
      function spline(p) {
        if (p.length < 2) return p.length === 1 ? 'M ' + p[0].x.toFixed(1) + ' ' + p[0].y.toFixed(1) : '';
        let s = 'M ' + p[0].x.toFixed(1) + ' ' + p[0].y.toFixed(1);
        for (let i = 0; i < p.length - 1; i++) {
          const p1 = p[i];
          const p2 = p[i + 1];
          const dx = (p2.x - p1.x) * 0.4;
          const cp1x = p1.x + dx;
          const cp1y = p1.y;
          const cp2x = p2.x - dx;
          const cp2y = p2.y;
          s += ' C ' + cp1x.toFixed(1) + ' ' + cp1y.toFixed(1) + ', ' + cp2x.toFixed(1) + ' ' + cp2y.toFixed(1) + ', ' + p2.x.toFixed(1) + ' ' + p2.y.toFixed(1);
        }
        return s;
      }

      const linePath = spline(pts);
      const areaPath = pts.length > 1
        ? `${linePath} L ${pts[pts.length - 1].x.toFixed(1)} ${bottomY} L ${pts[0].x.toFixed(1)} ${bottomY} Z`
        : '';

      let yGrid = '';
      [0, 0.5, 1].forEach(r => {
        const y = (padT + (1 - r) * cH).toFixed(1);
        const val = Math.round(r * maks);
        yGrid += `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="var(--line)" stroke-width="1" />` +
          `<text x="${padL - 10}" y="${y}" dy="4" text-anchor="end" fill="var(--mute)" font-size="10.5" font-weight="600">${n(val)}</text>`;
      });

      // Pilih maksimal 7 titik tanggal pada sumbu X agar teks tidak bertumpuk
      const maxTicks = 7;
      const tickIndices = new Set();
      if (pts.length <= maxTicks) {
        pts.forEach((_, i) => tickIndices.add(i));
      } else {
        const step = (pts.length - 1) / (maxTicks - 1);
        for (let i = 0; i < maxTicks; i++) tickIndices.add(Math.round(i * step));
      }

      // Sumbu X: cuma label tanggal (tanpa garis vertikal) — sama seperti referensi
      // `scales.x.grid.display = false`. Garis vertikal bikin area fill kelihatan penuh coretan.
      let xLabels = '';
      pts.forEach((p, idx) => {
        if (tickIndices.has(idx)) {
          xLabels += `<text x="${p.x.toFixed(1)}" y="${H - 12}" text-anchor="middle" fill="var(--mute)" font-size="11" font-weight="600">${esc(tgl(p.tgl))}</text>`;
        }
      });

      let nodes = '';
      pts.forEach(p => {
        nodes += `<g class="chart-point" tabindex="0">` +
          `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="5" fill="#3b82f6" stroke="#ffffff" stroke-width="2" />` +
          `<g class="chart-tip" transform="translate(${p.x.toFixed(1)}, ${(p.y - 14).toFixed(1)})">` +
          `<rect x="-34" y="-27" width="68" height="24" rx="8" fill="#1a1a19" />` +
          `<text x="0" y="-11" text-anchor="middle" fill="#e5e5e5" font-size="11" font-weight="600">${n(p.n)} cmd</text>` +
          `<polygon points="-4,-4 4,-4 0,0" fill="#1a1a19" />` +
          `</g>` +
          `</g>`;
      });

      chart.innerHTML = `
        <svg viewBox="0 0 ${W} ${H}" class="chart-svg">
          ${yGrid}
          ${xLabels}
          <path d="${areaPath}" fill="#3b82f6" fill-opacity=".12" />
          ${linePath ? `<path d="${linePath}" fill="none" stroke="#3b82f6" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" />` : ''}
          ${nodes}
        </svg>
      `;
    }

    gambarChart();
    window.addEventListener('resize', () => {
      clearTimeout(timerChart);
      timerChart = setTimeout(gambarChart, 150);
    });
  }

  (async () => {
    const d = await api('/api/bots/' + botId);
    if (!d?.ok) { alert('Bot tidak ditemukan'); location.href = '/dashboard'; return; }
    const b = d.bot;
    // Tombol beli kuota hanya untuk pemilik bot. Admin yang membuka bot member
    // tidak boleh melihatnya: pembelian memotong saldo pemilik bot, bukan saldo
    // orang yang sedang login. Elemennya DIBUANG, bukan disembunyikan — CSS panel
    // memaksa `display:inline-flex !important` untuk tombol ini.
    if (b.milik_sendiri === false) {
      document.getElementById('btn-tambah-respon')?.remove();
    }
    document.title = 'Statistik ' + b.bot_name + ' — BotGenk';
    document.getElementById('hdr-name').textContent = b.bot_name;
    document.getElementById('hdr-icon').innerHTML = platIcon(b.platform, 18);
    document.getElementById('btn-config').href = '/config/' + botHref(b);
    // Tombol Ruang: halaman ini memuat bot-stats.js, bukan bot-detail.js.
    const elRuang = document.getElementById('btn-grup');
    if (elRuang) elRuang.href = '/ruang/' + botHref(b);

    const st = b.is_running ? 'connected' : b.status;
    const map = { connected: ['on', 'Online'], connecting: ['wait', 'Connecting'], qr_pending: ['wait', 'QR Pending'] };
    const [c, l] = map[st] || ['', 'Offline'];
    document.getElementById('hdr-dot').className = 'dot ' + c;
    document.getElementById('hdr-status').textContent = l;

    load();

    let ws = null;
    function connectWS() {
      try { if (ws) ws.close(); } catch {}
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      ws = new WebSocket(proto + '://' + location.host);
      ws.onopen = () => {
        ws.send(JSON.stringify({ type: 'subscribe', botId: b.id || botId }));
      };
      ws.onmessage = (e) => {
        try {
          const msg = JSON.parse(e.data);
          if (msg.type === 'log' || msg.type === 'status') load();
        } catch {}
      };
      ws.onclose = () => setTimeout(connectWS, 4000);
    }
    connectWS();
  })();

  window.tambahRespon = async function () {
    if (!(await uiConfirm('Beli 1.000 kuota respon seharga Rp 500 dari saldo dompet?',
      { ok: 'Ya, beli' }))) return;
    const btn = document.getElementById('btn-tambah-respon');
    if (btn) btn.disabled = true;
    try {
      const res = await fetch('/api/bots/' + botId + '/tambah-respon', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
      });
      const d = await res.json();
      if (!d?.ok) {
        alert(d?.message || 'Gagal menambah kuota respon');
        return;
      }
      alert(d.message);
      load();
    } catch {
      alert('Terjadi kesalahan koneksi');
    } finally {
      if (btn) btn.disabled = false;
    }
  };
})();
