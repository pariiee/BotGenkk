// public/js/cs.js — Halaman Customer Service
(function () {
  const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

  const KARTU = [
    {
      kunci: 'wa', judul: 'WhatsApp', warna: '#25D366',
      ikon: '<path d="M21 11.5a8.4 8.4 0 0 1-9 8.4 9 9 0 0 1-4-.9L3 21l1.9-4.9A8.4 8.4 0 0 1 12.5 3a8.4 8.4 0 0 1 8.5 8.5z"/>',
      baris: [
        { label: 'Nomor Admin', ambil: (c) => c.wa_admin, tautan: (v) => 'https://wa.me/' + encodeURIComponent(v) + '?text=' + encodeURIComponent('Halo admin BotGenk, saya butuh bantuan.'), teks: (v) => '+' + v },
        { label: 'Grup Komunitas', ambil: (c) => c.wa_grup, tautan: (v) => v, teks: () => 'Gabung Grup' },
      ],
    },
    {
      kunci: 'telegram', judul: 'Telegram', warna: '#229ED9',
      ikon: '<path d="M21.5 4.5 2.5 12l5 1.5m14-9-3 15-6.5-4.5m-4.5-1.5 4.5 1.5"/>',
      baris: [
        { label: 'Username Admin', ambil: (c) => c.telegram_admin, tautan: (v) => 'https://t.me/' + encodeURIComponent(v), teks: (v) => '@' + v },
        { label: 'Grup / Channel', ambil: (c) => c.telegram_grup, tautan: (v) => v, teks: () => 'Buka Telegram' },
      ],
    },
    {
      kunci: 'discord', judul: 'Discord', warna: '#5865F2',
      ikon: '<path d="M8.5 8.5h.01M15.5 8.5h.01M8 15c1.3 1 2.6 1.5 4 1.5s2.7-.5 4-1.5"/><path d="M7 5.5C9 4.5 15 4.5 17 5.5c2 3 2.5 7 2 10.5-1.5 1-3 1.5-4 1.5l-1-1.5-2 .5-2-.5L9 17c-1 0-2.5-.5-4-1.5-.5-3.5 0-7.5 2-10z"/>',
      baris: [
        { label: 'Username Admin', ambil: (c) => c.discord_admin, tautan: null, teks: (v) => v },
        { label: 'Server Komunitas', ambil: (c) => c.discord_server, tautan: (v) => v, teks: () => 'Gabung Server' },
      ],
    },
  ];

  async function muat() {
    let d = null;
    try {
      const res = await fetch('/api/cs', { credentials: 'include', headers: { Accept: 'application/json' } });
      if (res.status === 401) { location.href = '/login'; return; }
      d = await res.json();
    } catch { /* jaringan */ }

    const statusEl = document.getElementById('cs-status');
    const c = d && d.ok ? d.cs : null;
    if (!c) {
      if (statusEl) statusEl.textContent = 'Tidak tersedia';
      document.getElementById('cs-kosong').style.display = '';
      return;
    }
    if (statusEl) statusEl.textContent = 'Aktif';

    const grid = document.getElementById('cs-grid');
    grid.innerHTML = '';

    KARTU.forEach((k) => {
      const isi = k.baris.filter((b) => String(b.ambil(c) || '').trim());
      if (!isi.length) return;
      const div = document.createElement('div');
      div.className = 'card';
      div.style.cssText = 'margin:0;';
      let html =
        '<div style="display:flex;align-items:center;gap:10px;margin-bottom:14px;">' +
          '<span style="width:36px;height:36px;border-radius:10px;display:grid;place-items:center;background:' + k.warna + '1f;color:' + k.warna + ';">' +
            '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + k.ikon + '</svg>' +
          '</span>' +
          '<b style="font-size:15px;color:var(--ink);">' + esc(k.judul) + '</b>' +
        '</div>';
      isi.forEach((b) => {
        const v = String(b.ambil(c)).trim();
        const tampil = b.teks(v);
        const isiBaris = b.tautan
          ? '<a class="btn btn-outline btn-sm" href="' + esc(b.tautan(v)) + '" target="_blank" rel="noopener" style="height:34px;padding:0 14px;border-radius:9px;font-weight:600;font-size:12.5px;">' + esc(tampil) + '</a>'
          : '<span style="font-size:13px;font-weight:600;color:var(--ink);">' + esc(tampil) + '</span>';
        html +=
          '<div style="display:flex;justify-content:space-between;align-items:center;gap:10px;padding:9px 0;border-top:1px solid var(--edge);">' +
            '<span style="font-size:12.5px;color:var(--mute);">' + esc(b.label) + '</span>' + isiBaris +
          '</div>';
      });
      div.innerHTML = html;
      grid.appendChild(div);
    });

    document.getElementById('cs-isi').style.display = '';
    document.getElementById('cs-kosong').style.display = grid.children.length ? 'none' : '';
    if (!grid.children.length) document.getElementById('cs-kosong').style.display = '';

    if (c.catatan) {
      document.getElementById('cs-catatan').style.display = '';
      document.getElementById('cs-catatan-teks').textContent = c.catatan;
    }
  }

  muat();
})();
