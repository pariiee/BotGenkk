'use strict';

/**
 * plugins/01-info.js
 * Commands: !ping, !menu, !info, !owner, !uptime, !profil, !carifitur, !totalfitur
 */

const { rapikanError } = require('../../engine/pesanError');
const { ownerUtama } = require('../../engine/owner');
const mess = require('../../config/mess');
const os = require('os');
const { proto } = require('zapo-js');
const { genThumbnail } = require('../../engine/thumbnail');

const START_TIME = Date.now();

// Umur BOT (bukan umur proses Node). Ini yang dibaca .uptime/.info:
// command .restart cuma mutus koneksi satu bot, jadi process.uptime() dan
// START_TIME (nempel di proses) nggak pernah kek-reset — semua bot dalam satu
// proses bakal nunjukin angka yang sama.
// `.runtime` SENGAJA nggak pakai ini — dia baca umur PROSES (process.uptime()).
// fallback ke START_TIME kalau bot belum pernah connect (mis. lagi
// pairing) — angkanya memang umur proses, tapi itu yang paling dekat.
function botUptimeMs(ctx) {
  try {
    const at = require('../../engine/whatsappEngine').getBotConnectedAt(ctx?.botData?.id);
    return at ? Date.now() - at : Date.now() - START_TIME;
  } catch { return Date.now() - START_TIME; }
}

// ── Helper: nama + versi engine WhatsApp yang BENERAN dipakai ────────────────
// Versinya dibaca dari package.json paket yang terpasang — bukan string
// hardcode — biar ikut sendiri kalau di-upgrade.
function infoEngine() {
  for (const [paket, label] of [['zapo-js', 'zapo-js']]) {
    try { return `${label} v${require(paket + '/package.json').version}`; } catch { /* coba berikutnya */ }
  }
  return 'tidak terinstall';
}

// ── Helper: baca banner (dipakai kalau MENU_BANNER diaktifkan) ───────────────
// Percobaan 7dbcd27 (header.imageMessage + jpegThumbnail) upload-nya SUKSES di
// VPS tapi HP tetap tampil polos; kemungkinan besar sisi WA/akun yang tidak
// merender media di header interactiveMessage. Jalur banner dimatikan biar tiap
// .menu tidak buang upload + 56 KB buffer. Kalau mau coba lagi: MENU_BANNER=1.
// cache in-memory 1 entri; banner jarang ganti.
let _bannerCache = null; // { src, buf } | null

async function _readBanner(src) {
  if (_bannerCache?.src === src) return _bannerCache.buf;
  let buf;
  if (/^https?:\/\//i.test(src)) {
    // tanpa proxy — kalau nanti ada bot di belakang proxy, pindah ke axios
    // (axios sudah terpasang). fetch bawaan dipakai supaya tidak tambah dependensi.
    const res = await fetch(src, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`banner HTTP ${res.status}`);
    buf = Buffer.from(await res.arrayBuffer());
  } else {
    buf = require('fs').readFileSync(require('path').resolve(src));
  }
  _bannerCache = { src, buf };
  return buf;
}

// Bubble .menu = GAMBAR banner dengan caption = isi menu (`MENU_BANNER=1`).
// Header `interactiveMessage` tidak dirender WA di klien user (diuji 2026-09-13:
// upload sukses, header berisi imageMessage 56668 B + thumb 1254 B, bubble tetap
// polos) — jadi medianya dipindah ke caption.
async function _menuBannerHeader(botData) {
  const src = String(botData.banner_url || process.env.BANNER_DEFAULT || '');
  if (!src) return null;
  return { src, buf: await _readBanner(src) };
}

function formatUptime(ms) {
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${d}h ${h}j ${m}m ${sec}d`;
}

const ALL_COMMANDS = [...new Set([
  // Info
  'ping','menu','info','lang','bahasa','owner','uptime','profile','me','carifitur','totalfitur','limit','uptname','memory','runtime',
  // Grup
  'tagall','tagadmin','tagme','hidetag','h','kickall','promote','demote',
  'open','close','mute','unmute','listmute','setname','setdesc','link','swgc','upswgc',
  'grupopen','grupclose','gcopen','gcclose','linkgc','setnamegc',
  'groupinfo','infogc','leavegc','listadmin','getpp','pp','getppgc','ppgc','ppgroup','totag',
  'delete','cekasalmember','absen','mulaiabsen','cekabsen','hapusabsen',
  'afk','listafk','antidelete','topchat',
  // Sat-set — nama command aslinya tetap `.set*`, cuma kategorinya dikumpul
  'setwelcome','setleft','setbye','setopen','setclose','setname','setnamegc','setdesc',
  'setbio','setpp','setppgc','setqris','setsewa','setlimitgc','gcutama','setwarnlimit',
  'delwelcome','delbye',
  // Proteksi & Toggle
  'on','off','proteksi',
  'antibot','antilink','antilinkv2','antitoxic','antidelete',
  'antispam','antitagsw','autosticker','antisticker','viewonce',
  // autolevelup nggak didaftarin — fitur wajib, nggak bisa di-on/off-in, cuma
  // dikasih tau statusnya di `.on` (nggak ikut dihitung sebagai toggle).
  'detect','autoacc','document','nyimak','autoread','didyoumean','fakemsg',
  // Fun & Game
  'profile','me','jodoh','suitpvp','rpg','claim','store','beli','inventory','pakai','repair','topkoin',
  'unreg','kerja','transfer','tf','tflimit','tfl','bagilimit','coinflip','cf','tictactoe','ttt',
  'leaderboard','lb','bank','atm','money','mancing',
  'berburu','hunt','bertarung','fight','dungeon',
  'lamarkerja','job','gajian','gacha','slot',
  'hourly','weekly','dailymisi','adventure','koboy','airdrop','maling',
  // Tambang & craft & kejahatan
  'tambang','kebon','tebang','bahan','craft',
  'skill','penjara','bebaskan','copet','rampok',
  // Giveaway
  'hadiah','mulaigiveaway','ikut','rollgiveaway','cekgiveaway','cekmenang','hapusgiveaway',
  // Media & Tools
  'smeme','editimg','editimage','iqcchat','iqcsw','isw','sticker','s','wm','poll','readmore','encode','decode','kalkulator','pick','tourl','tourl2','upload2','upload','pay','tomp4','topng','tovn','2vo','todoc','artinama','attp','brat','bratvid','fakech','fakecall','fakecallip','fakedana','fakeovo','fakegcios','fakepptele','igqc','igstoryimg','iqc','ttqc','dafont','dafontdl','lirik','genius','gsmarena','spek','jarak','kbbi','kodepos',
  'bandinghp','comparehp','wilayah','cariwilayah','imei','cekimei','gempa',
  'cuaca','weather','accuweather','prakiraan',
  'market','saham','crypto','koin','forex','kurs','emas','gold','xau','silver',
  'checkwa','cekwa',
  'translate','terjemah','tr',
  'qrcode','qr','decodeqr','readqr',
  'ocr','upscale','hd','enhance','removebg','rbg',
  'ssweb','ss','screenshot',
  'fancytext','fancy',
  'nik','nikinfo',
  'iplookup','ipcek','reverseip','httpheaders','headers',
  'nationalday','hariini',
  'shalat','jadwalshalat','kalendershalat','kshalat','konversitanggal','tanggal',
  'bypass','bypasssfl','bpsfl',
  'duolingo','npm','resep','steam','play',
  'lk21','lk21trending','lk21search','filmsearch',
  'mcpedl','berita','pinterest','pin','tokopedia','toped',
  // Streak pasangan (plugins/0-streak.js)
  'streak',
  // Stalker
  'ml','stalkml','igstalk','stalkig','stalktiktok','stalktt','tiktokstalk',
  'roblox','stalkroblox','cekroblox',
  'minecraft','mc','stalkmc',
  'stalkgithub','ghstalk',
  'genshin','stalkgenshin',
  'freefire','ff','stalkff',
  'discord','stalkdiscord',
  'chess','stalkchess',
  'nimegami','nimegamis','animesearch','shinigami',
  'spotify','spotifylyrics','slyrics','tiktokphoto','ttkphoto','ttsearch','searchcode',
  'rvo','readviewonce','readvo','crm','crm2',
  // Downloader
  'aio',
  'mediafire','mfdl',
  'likee','likeedl',
  'moddroid','moddroiddl',
  'facebook','fbdl','fb',
  'tgsticker','telesticker','stele',
  'spotifydl',
  'soundcloud','scdl',
  'sfilemobi','sfile',
  'sfileco',
  'reddit','redditdl',
  'twitter','twit','xdl',
  'tiktok','tiktokdl','ttdl','tt',
  'pindl',
  'threads','threadsdl',
  'youtube','ytdl','yt','ytmp4','ytmp3',
  'gdrive','gdrivedl',
  'instagram','igdl','ig',
  'kuaishou','kwai','kuaishoudl',
  // Random
  'aceh','kataaceh',
  'batak','katabatak',
  'bijak',
  'china','katachina',
  'dare','tantangan',
  'fakta','faktaunik',
  'fiersa','fiersabesari',
  'jawa','pepatahjawa','katajawa',
  'katabucin','bucin',
  'katasore','sore',
  'minangkabau','minang','kataminang',
  'motivasi','katamotivasi',
  'ngeles','alasan',
  // Game Asah Otak
  'asahotak','clue','nyerah','math','morse','tebakmorse',
  // Petak umpet (plugin 00-game.js): `.petak` / `.umpet`
  'petak','umpet',
  // ── tebakbendera / tebakanime / tebakchara / tebakgambar — nggak didaftarin ──
  // Semua game populer itu LAMA: handler-nya `case 'tebakbendera'` di 00-game.js
  // udah ada dari awal, tapi namanya nggak pernah masuk ALL_COMMANDS/CATS → jadi
  // INVISIBLE (nggak ketemu `.carifitur`, nggak keluar di `.menu game`), padahal
  // command-nya jalan. Angka ini ditulis APA ADANYA dari `case` yang ada biar
  // nggak ada lagi yang kelewat; nambah game baru = nambah `case` + tambah di sini.
  'tebakbendera','tebakchara','tebakgambar','tebakanime','tebakartis','tebakfilm',
  // Game tebakan berbasis API (00-game.js): nama = endpoint /api/game/<nama>
  'tebak-tebakan','tebak-abc5dasar','tebak-nama-hewan','tebak-nama-buah',
  'tebak-profesi','susun-kata-profesi','tebak-lirik-lagu','tebakan-receh',
  // Owner
  'ban','unban','block','unblock','broadcast','bcgc','bcgcht','on','off',
  'backup','restore','clearsession','cleartmp','listblacklist','listblock',
  'addprem','delprem','listprem',
  'addsewa','delsewa','setsewa','ceksewa','listsewa','tambahsewa',
  'addxp','addmoney','addlimit','addhp','resetlimit','listuser','bansos',
  'addlevel','dellevel','delmoney','delxp','dellimit','tarikbank',
  'cekprofil','resetprofil','listrank',
  'leaveall','listgroup','listgc','setlimitgc','gcutama',
  'addpremgrup','delpremgrup',
  'add','addai','kick',
  'addrespon','uprespon','delrespon','listrespon',
  'addlist','updatelist',
  'reset','restart','setbio','setpp',
  // Warn
  'warn','unwarn','delwarn','resetwarn','setwarnlimit','listwarn',
  // Group admin
  'banmember','unbanmember','setppgc','sider','listtotalpesan',
  'setopen','setclose','catatan',
  // Menfes
  'menfess','mf','menfes','fess','balasmenfess','balesmenfess','setmenfesgc','unsetmenfesgc','listmenfes',
])];

// ── Menu kategori — menu <kategori> / menu all ──────────────────────────────
const RM = String.fromCharCode(8206).repeat(4001); // readmore: konten bawah terlipat "Read more"

const CATS = {
  info:   ['ping','menu','info','lang','bahasa','owner','uptime','profile','me','carifitur','totalfitur','limit','uptname','memory','runtime'],
  // Command admin grup (`.add`/`.kick`/`.banmember`/…) numpuk di sini biar cukup
  // satu menu buat urusan grup. MURNI TAMPILAN: gate `isAdmin()` di handler
  // 02-group.js nggak diubah — yang bukan admin tetap ditolak.
  // Kategori `admin` & `proteksi` DIHAPUS dari CATS; alias `.menu admin` /
  // `.menu proteksi` tetap diarahkan ke sini (lihat CAT_ALIAS).
  //
  // SEMUA saklar on/off (antibot, antilink, welcome, left, nyimak, …) NGGAK
  // didaftarin di sini — Pak: "di ringkas aja di `.on <option>`". Command-nya
  // tetap jalan (handler di 06-proteksi.js) dan tetap ketemu `.carifitur`,
  // cuma nggak dipajang di menu. Daftar lengkap + status: `.on` tanpa argumen.
  grup:   ['absen','add','addai','afk','banmember','catatan','cekabsen','cekasalmember','cekgiveaway','cekmenang','close','delbye','delete','delwelcome','demote','getpp','getppgc','groupinfo','infogc','gcclose','gcopen','grupclose','grupopen','hapusabsen','hapusgiveaway','hidetag','h','ikut','kick','kickall','leavegc','linkgc','link','listadmin','listafk','listmute','listtotalpesan','mulaiabsen','mulaigiveaway','mute','off <option>','on <option>','open','pp','ppgc','ppgroup','promote','proteksi','rollgiveaway','sider','swgc','tagadmin','tagall','tagme','topchat','totag','unbanmember','unmute','upswgc'],
  // Sat-set: SEMUA command `.set*` dikumpul di sini — satu tempat buat nyetel
  // teks welcome/left, nama & deskripsi grup, bio, pp, sewa, limit, warn limit, QRIS.
  // Murni pindah: `setwelcome`/`setleft`/`setbye` juga sudah TIDAK ada lagi di `grup`
  // — jangan diduplikat, nanti kelihatan dobel di `.menu all`.
  // (`.set*` nggak boleh ada di kategori lain; dites di test/menu-buttons.js.)
  satset: ['setbio','setbye','setclose','setdesc','setleft','setlimitgc','setmenfesgc','setname','setnamegc','setopen','setpp','setppgc','setqris','setsewa','setwarnlimit','setwelcome','unsetmenfesgc'],
  rpg:    ['streak','unreg','profile','me','claim','hourly','weekly','dailymisi','kerja','mancing','berburu','hunt','bertarung','fight','dungeon','adventure','koboy','airdrop','maling','lamarkerja','job','gajian','transfer','tf','tflimit','tfl','bagilimit','bank','atm','money','topkoin','lb','leaderboard','store','beli','buylimit','buyprem','inventory','pakai','repair','gacha','slot','hadiah','jodoh','suitpvp','coinflip','cf','tictactoe','ttt','tambang','kebon','tebang','bahan','craft','skill','penjara','bebaskan','copet','rampok','pet','sell','buy','klan'],
  maker:  ['smeme','editimg','editimage','iqcchat','iqcsw','isw','sticker','s','wm','brat','bratvid','attp','fakech','fakecall','fakecallip','fakedana','fakeovo','fakegcios','fakepptele','rvo','readviewonce','readvo'],
  tools:  ['poll','readmore','encode','decode','kalkulator','pick','tourl','tourl2','upload2','upload','pay','tomp4','topng','tovn','2vo','tomp3','todoc','artinama','igqc','igstoryimg','iqc','ttqc','dafont','dafontdl','lirik','genius','gsmarena','spek','jarak','kbbi','kodepos','bandinghp','comparehp','wilayah','cariwilayah','imei','cekimei','gempa','cuaca','weather','accuweather','prakiraan','market','saham','crypto','koin','forex','kurs','emas','gold','xau','silver','checkwa','cekwa','translate','terjemah','tr','qrcode','qr','decodeqr','readqr','ocr','upscale','hd','enhance','removebg','rbg','ssweb','ss','screenshot','fancytext','fancy','nik','nikinfo','iplookup','ipcek','reverseip','httpheaders','headers','nationalday','hariini','shalat','jadwalshalat','kalendershalat','kshalat','konversitanggal','tanggal','bypass','bypasssfl','bpsfl','duolingo','npm','resep','steam','play','lk21','lk21trending','lk21search','filmsearch','mcpedl','berita','pinterest','pin','tokopedia','toped','ml','stalkml','igstalk','stalkig','stalktiktok','stalktt','tiktokstalk','roblox','stalkroblox','cekroblox','minecraft','mc','stalkmc','stalkgithub','ghstalk','genshin','stalkgenshin','freefire','ff','stalkff','discord','stalkdiscord','chess','stalkchess','nimegami','nimegamis','animesearch','shinigami','spotify','spotifylyrics','slyrics','tiktokphoto','ttkphoto','ttsearch','searchcode'],
  downloader: ['aio','mediafire','mfdl','likee','likeedl','moddroid','moddroiddl','facebook','fbdl','fb','tgsticker','telesticker','stele','spotifydl','soundcloud','scdl','sfilemobi','sfile','sfileco','reddit','redditdl','twitter','twit','xdl','tiktok','tiktokdl','ttdl','tt','pindl','threads','threadsdl','youtube','ytdl','yt','ytmp4','ytmp3','gdrive','gdrivedl','instagram','igdl','ig','kuaishou','kwai','kuaishoudl'],
  random: ['aceh','kataaceh','batak','katabatak','bijak','china','katachina','dare','tantangan','fakta','faktaunik','fiersa','fiersabesari','jawa','pepatahjawa','katajawa','katabucin','bucin','katasore','sore','minangkabau','minang','kataminang','motivasi','katamotivasi','ngeles','alasan'],
  game:   ['asahotak','clue','nyerah','math','morse','tebakmorse','petak','umpet','tebakbendera','tebakchara','tebakgambar','tebakanime','tebakartis','tebakfilm','tebak-tebakan','tebak-abc5dasar','tebak-nama-hewan','tebak-nama-buah','tebak-profesi','susun-kata-profesi','tebak-lirik-lagu','tebakan-receh','antonim','uno','poker','truth','wyr','tod'],
  // SuperSus + toko karakter (plugin 18-supersus.js, command .sus / .karakter).
  supersus:['sus','supersus','karakter'],
  // Menfes: curhat anonim ke grup tujuan (plugin 16-menfess.js).
  // `.setmenfesgc`/`.unsetmenfesgc` numpuk di `satset` sesuai konvensi `.set*`.
  menfess:['menfess','mf','menfes','fess','balasmenfess','balesmenfess','listmenfes'],
  // Fitur global (per-bot, bukan per-grup): `nyimak`/`autoread`/`didyoumean`
  // saklarnya di config/globalSettings.js dan gate-nya OWNER BOT — jadi
  // nongkrongnya di sini, bukan di `grup`. `.on <nama>` tetap dijalanin dari
  // dalam grup, cuma izinnya owner.
  owner:  ['ban','unban','block','unblock','broadcast','bcgc','bcgcht','backup','restore','clearsession','cleartmp','listblacklist','listblock','addprem','delprem','listprem','addsewa','delsewa','ceksewa','listsewa','tambahsewa','bansos','addxp','addmoney','addlimit','addhp','resetlimit','listuser','addlevel','dellevel','delmoney','delxp','dellimit','tarikbank','cekprofil','resetprofil','listrank','leaveall','listgroup','listgc','crm','crm2','addpremgrup','delpremgrup','addrespon','uprespon','delrespon','listrespon','addlist','updatelist','reset','restart','warn','unwarn','delwarn','resetwarn','listwarn'],
};

// Label yang DITAMPILIN. Key kategori nggak boleh ada spasi (dipakai `.menu <key>`
// + id tombol), tapi Pak minta kategorinya bernama "sat set" → dipisah di sini.
const CAT_LABEL = { satset: 'SAT SET' };
const catLabel = (k) => CAT_LABEL[k] || String(k).toUpperCase();

// Urutan kategori a-z — dipakai teks `.menu`, sub-judul `.menu all`, dan dropdown.
// Pak: "category belum urut yah? dari a sampe z?"
const CAT_KEYS = Object.keys(CATS).sort();

const CAT_ALIAS = {
  all: 'all', semua: 'all',
  dl: 'downloader', download: 'downloader', downloader: 'downloader',
  maker: 'maker', membuat: 'maker',
  owner: 'owner', pemilik: 'owner',
  tools: 'tools', tool: 'tools', utilitas: 'tools',
  rpg: 'rpg', game: 'game', games: 'game', asahotak: 'game',
  random: 'random', kata: 'random',
  menfess: 'menfess', mf: 'menfess', fess: 'menfess', curhat: 'menfess',
  info: 'info', menu: 'info',
  // `admin` & `proteksi` nggak punya kategori sendiri lagi — dua-duanya
  // diarahkan ke `grup` biar `.menu admin` / `.menu proteksi` lama tetap jalan.
  grup: 'grup', group: 'grup', admin: 'grup', groupadmin: 'grup',
  proteksi: 'grup', protek: 'grup', toggle: 'grup',
  satset: 'satset', set: 'satset', 'sat-set': 'satset', setelan: 'satset', setting: 'satset',
};

// Balik: command → kategori. Dipakai `.carifitur` biar kelihatan "gitunya"
// (Pak: "output carifitur tuh lebih detail di category apa").
const CMD_CATS = (() => {
  const m = {};
  for (const cat of Object.keys(CATS)) for (const c of CATS[cat]) (m[c] = m[c] || []).push(cat);
  return m;
})();

module.exports = async function infoHandler(ctx) {
  if (!ctx.isCmd) return false;
  const { command, args, reply, react, botData, client, sock, jid, sender, isGroup, msg } = ctx;
  const p = botData.prefix;
  // Bahasa user: ctx.t sudah terikat ke bahasa user (id/en). Fallback aman kalau
  // plugin dipanggil dari jalur lama yang belum punya ctx.t.
  const T = typeof ctx.t === 'function' ? ctx.t : (k) => k;
  const EN = ctx.lang === 'en';
  const catLabelT = (k) => T(`menu.cat.${k}`);

  switch (command) {
    // ── memory — RAM usage bot ──────────────────────────────────────────────
    case 'memory': {
      const mem   = process.memoryUsage();
      const used  = Math.round(mem.heapUsed / 1024 / 1024);
      const total = Math.round(mem.heapTotal / 1024 / 1024);
      const rss   = Math.round(mem.rss / 1024 / 1024);
      await reply(T('menu.memori', { used, total, rss }));
      return true;
    }

    // ── runtime — umur PROSES Node (semua bot + web) ────────────────────────
    // Beda dari .uptime (umur KONEKSI bot ini, iterest saat .restart).
    // satu proses; kalau nanti ada worker terpisah, sumbernya harus
    // dipisah juga.
    case 'runtime': {
      await reply(T('menu.runtime', { up: formatUptime(process.uptime() * 1000) }));
      return true;
    }

    case 'ping': {
      const start = Date.now();
      await react('⏱️');
      const latency = Date.now() - start;
      await reply(T('menu.ping', { ms: latency }));
      return true;
    }

    case 'menu': {
      const role = mess.roleLabel[ctx.role] || mess.roleLabel.user;

      // Menu menampilkan SEMUA command, untuk paket apa pun. Paket tidak
      // membatasi fitur — yang dibatasi cuma kuota pesan, masa aktif, dan
      // jumlah owner number.
      const pakaiCat = (k) => [...(CATS[k] || [])];
      const catKeysTampil = CAT_KEYS;

      const catKey = (args.join(' ') || '').toLowerCase().trim();
      const showCat = CAT_ALIAS[catKey] || (pakaiCat(catKey).length ? catKey : null);

      // ── Menu per-kategori: .menu <kategori> / .menu all ──────────────────
      // Bentuknya = bentuk menu utama (header lokasi + banner + tombol),
      // bedanya cuma isi `body` dan tombol kategori yang aktif (penanda ◈).
      // `.menu <kategori>` = satu command per baris, urut a-z.
      // `.menu all` = semua kategori, tiap kategori dikasih sub-judul.
      // (Kolom `contentText` nggak dipotong WA kayak caption gambar — dump 408
      //  command ~5.700 char terkirim utuh, sudah kelihatan di HP Pak.)
      let subBody = null;   // null = menu utama
      const subHeader = (t) => `╭── *[ ${t} ]* ──`;
      const subLines = (k) => pakaiCat(k).sort().map(c => `│ ◦ ${p}${c}`);
      if (showCat === 'all') {
        subBody = subHeader(T('menu.all_judul')) + '\n' +
          catKeysTampil.map(k => [`│ 〔 ${catLabelT(k)} 〕`, ...subLines(k)].join('\n')).join('\n│\n') +
          '\n╰────────────────────────';
      } else if (showCat) {
        subBody = subHeader(T('menu.sub_judul', { label: catLabelT(showCat) })) + '\n' +
          subLines(showCat).join('\n') +
          '\n╰────────────────────────';
      }

      // ── Menu utama: sapaan + info user + kategori ────────────────────────
      // Nilai bawaan dulu (pushName + limit default) — dipakai kalau DB mati
      let namaUser = ctx.pushName || 'User';
      let limUser  = null;
      const maxLim = botData.daily_limit || parseInt(process.env.DEFAULT_LIMIT || '20', 10);
      try {
        const { db } = require('../../engine/store');
        const baris = await db.rpg.ringkas(botData.id, sender);
        if (baris) { namaUser = baris.name || namaUser; limUser = baris.lim; }
      } catch { /* DB opsional — menu tetap terkirim */ }
      // Owner sudah otomatis terdaftar di engine, tapi user biasa juga dibuat
      // saat kirim pesan — jadi limit hampir selalu ada. Fallback: tampilkan max.
      const limitTxt = `${limUser ?? maxLim}/${maxLim}`;

      // Waktu WIB (Asia/Jakarta) — jangan andalkan TZ server
      const wib = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Jakarta', hour12: false, weekday: 'long',
        day: '2-digit', month: '2-digit', year: 'numeric',
        hour: '2-digit', minute: '2-digit', second: '2-digit',
      }).formatToParts(new Date());
      const wp = (t) => wib.find(x => x.type === t)?.value || '';
      const HARI = { Sunday: 'Minggu', Monday: 'Senin', Tuesday: 'Selasa', Wednesday: 'Rabu',
                     Thursday: 'Kamis', Friday: 'Jumat', Saturday: 'Sabtu' };
      const jamWib = parseInt(wp('hour'), 10);
      const sapaan = jamWib < 4 ? T('menu.salam_malam')
        : jamWib < 11 ? T('menu.salam_pagi')
        : jamWib < 15 ? T('menu.salam_siang')
        : jamWib < 18 ? T('menu.salam_sore') : T('menu.salam_malam');
      // Nama hari: ikut bahasa user (en-GB sudah Inggris; map HARI untuk Indonesia).
      const namaHari = EN ? wp('weekday') : (HARI[wp('weekday')] || wp('weekday'));

      // Teks menu = gaya `.test3` (box `╭── *[ … ]* ──` + kategori per baris).
      // Satu builder di sini; `.test3` di 05-owner.js cuma alias ke case ini.
      const catList = catKeysTampil
        .map(k => T('menu.kategori_baris', { label: catLabelT(k), n: pakaiCat(k).length }))
        .join('\n');

      // Sapaan + info user/bot dipakai SEMUA teks menu (utama & sub-menu)
      // — Pak: "setiap teks menu tetep ada INFO USER DAN BOT".
      const headSapa =
        `╭── *[ 🧾 ${sapaan} ]* ──\n` +
        `│ 🗓️ ${T('menu.hari')} : ${namaHari}\n` +
        `│ 📅 ${T('menu.tanggal')} : ${wp('day')}/${wp('month')}/${wp('year')}\n` +
        `│ ⏰ ${T('menu.waktu')} : ${wp('hour')}:${wp('minute')}:${wp('second')} WIB\n` +
        `╰────────────────────────\n\n` +
        T('menu.hai', { nama: namaUser }) + '\n' +
        `_"${botData.description || process.env.DESC_DEFAULT || `My name is ${botData.bot_name} and I'm here to help you. Feel free to choose a menu or type a command you need.`}"_\n\n`;

      const headInfo =
        `╭── *[ ${T('menu.info_judul')} ]* ──\n` +
        `│ 🤖 ${T('menu.info_bot')} : ${botData.bot_name}\n` +
        `│ 👤 ${T('menu.info_user')} : ${namaUser}\n` +
        `│ 👑 ${T('menu.info_role')} : ${role}\n` +
        `│ ⚡ ${T('menu.info_limit')} : ${limitTxt}\n` +
        `│ 📦 ${T('menu.info_total')} : ${ALL_COMMANDS.length}\n` +
        `│ 🔓 ${T('menu.info_mode')} : Public\n` +
        `╰────────────────────────\n`;

      const head = headSapa + headInfo;

      const tail =
        `╭── *[ ${T('menu.kategori_judul')} ]* ──\n` +
        `${catList}\n` +
        `╰────────────────────────\n\n` +
        `${T('menu.catatan')}\n` +
        `${T('menu.catatan_1')}\n` +
        `${T('menu.catatan_2', { p })}\n` +
        `${T('menu.catatan_3', { p })}`;

      // Pesan TEKS: filler readmore 4001 char (`RM`) — lipatan "Baca selengkapnya"
      // jatuh persis di bawah baris `Limit`; sisa menu ke bawah cuma kesembunyi.
      // cuma dipakai jalur gagal (`reply(caption)`) + audio caption.
      const caption = head + `${RM}\n` + tail;

      // Caption gambar dibatasi WA 1024 char → filler 4001 nggak muat. Sisa jatah
      // (1024 − head − tail) dipakai buat filler, jadi lipatannya jatuh di titik
      // yang sama: tepat di bawah baris `Limit`, bukan di baris kategori.
      const captionImg = head +
        '\u200e'.repeat(Math.max(0, 1024 - head.length - tail.length - 1)) +
        '\n' + tail;

      // ── Kirim menu dalam SATU bubble `buttonsMessage` (pola `.test3`) ────
      // Header lokasi (0,0) = wadah thumbnail banner, jadi gambar + teks +
      // tombol nempel di satu bubble tanpa upload media (thumbnail ikut inline
      // di proto). MENU = `nativeFlowInfo.single_select` 11 kategori, owner =
      // tombol biasa — WA render dua-duanya sebaris. Terbukti di HP Pak.
      // Tombol panah-lama (`07-button.js` id `menu_cat:<kategori>`) tetap ada
      // sebagai fallback kalau WA balikin id tombol, bukan row id.
      let thumb = null;
      try {
        const bannerPesan = await _menuBannerHeader(botData);
        if (bannerPesan) thumb = await genThumbnail(bannerPesan.buf, 'image/jpeg', 300);
      } catch (e) {
        // Jangan diam — tanpa banner menu tetap terkirim, cuma tanpa thumbnail.
        console.error('[menu] banner gagal:', e.message);
      }
      console.log(`[menu] banner_url=${botData.banner_url || '(kosong)'} → thumbnail=${thumb ? `${thumb.length}B` : '(tidak ada)'}`);

      // Dropdown kategori dipakai DUA-DUANYA (menu utama & sub-menu) — sub-menu
      // cuma nggak bawa tombol Owner (Pak: "buttom owner hanya di .menu aja").
      const btnMenu = {
        buttonId: 'btn_cat',
        buttonText: { displayText: T('menu.btn_menu') },
        type: 1,
        nativeFlowInfo: {
          name: 'single_select',
          paramsJson: JSON.stringify({
            title: T('menu.pilih_judul'),
            sections: [{
              title: T('menu.pilih_seksi'),
              highlight_label: 'recommended',
              rows: [
                { header: '', title: 'ALL', description: T('menu.pilih_all_desc', { n: ALL_COMMANDS.length }), id: '.menu all' },
                ...CAT_KEYS.map(k => ({
                  header: '',
                  title: catLabelT(k),
                  description: T('menu.pilih_desc', { key: k }),
                  id: `.menu ${k}`,
                })),
              ],
            }],
          }),
        },
      };
      const btnOwner = { buttonId: 'btn_owner', buttonText: { displayText: T('menu.btn_owner') }, type: 1 };

      try {
        await client.message.send(jid, {
          buttonsMessage: {
            headerType: 6,
            locationMessage: {
              degreesLatitude: 0,
              degreesLongitude: 0,
              name: botData.bot_name || 'BotGenk',
              // Alamat di header lokasi = link API + jadibot (samain pola .env).
              // literal, nggak ada config per-bot buat ini — angkat ke env kalau Pak mau tiap bot beda.
              address: 'Jadibot? botgenk.biz.id',
              ...(thumb ? { jpegThumbnail: thumb } : {}),
            },
            // Semua teks menu = sapaan+deskripsi (sub-menu aja) + INFO USER & BOT + isi.
            contentText: subBody ? headInfo + subBody : captionImg,
            // Footer SELALU ikut — Pak: "tetep ada footer yah setiap menunya atau pesan".
            footerText: botData.footer_text || 'Powered by BotGenk',   // footer SELALU ikut (Pak)
            buttons: subBody ? [btnMenu] : [btnMenu, btnOwner],
          },
        });
      } catch (e) {
        console.error('[menu] gagal kirim:', e.message);
        await reply(caption); // jangan hilang menunya
      }

      // ── Audio default (opsional) — voice note bareng menu ────────────────
      // Terima apa saja: .mp3/.m4a/.wav/.ogg atau URL. Yang bukan ogg/opus
      // dikonversi otomatis ke ogg opus (format voice note WA), lalu di-cache.
      const audioSrc = process.env.AUDIO_DEFAULT;
      if (audioSrc) {
        try {
          const fs   = require('fs');
          const path = require('path');
          const tmp  = require('os').tmpdir();
          const audioBuf = /^https?:\/\//i.test(audioSrc)
            ? Buffer.from((await require('axios').get(audioSrc, { responseType: 'arraybuffer', timeout: 30000 })).data)
            : fs.readFileSync(path.resolve(audioSrc));

          let voiceBuf = audioBuf;
          if (!/\.(ogg|opus)$/i.test(audioSrc)) {
            const crypto = require('crypto');
            const hash   = crypto.createHash('md5').update(audioSrc + ':' + audioBuf.length).digest('hex').slice(0, 12);
            const cached = path.join(__dirname, '..', 'data', `audio-cache-${hash}.ogg`);
            if (fs.existsSync(cached)) {
              voiceBuf = fs.readFileSync(cached);
            } else {
              const inPath  = path.join(tmp, `menu-src-${Date.now()}`);
              const outPath = path.join(tmp, `menu-vn-${Date.now()}.ogg`);
              fs.writeFileSync(inPath, audioBuf);
              await new Promise((resolve, reject) => {
                const ff = require('child_process').spawn('ffmpeg', [
                  '-y', '-i', inPath,
                  '-vn', '-c:a', 'libopus', '-b:a', '64k',
                  '-ar', '48000', '-ac', '1', '-application', 'voip',
                  outPath,
                ]);
                ff.on('error', reject); // ffmpeg tidak ada → pakai aslinya, jangan crash
                ff.on('close', code => code === 0 ? resolve() : reject(new Error(`ffmpeg exit ${code}`)));
              });
              voiceBuf = fs.readFileSync(outPath);
              try { fs.mkdirSync(path.dirname(cached), { recursive: true }); fs.writeFileSync(cached, voiceBuf); } catch { /* cache opsional */ }
              fs.unlinkSync(inPath); fs.unlinkSync(outPath);
            }
          }

          await client.message.send(jid, {
            type:     'audio',
            media:    voiceBuf,
            mimetype: 'audio/ogg; codecs=opus',
            ptt:      true, // ponytail: selalu ogg opus di sini — input non-ogg sudah dikonversi di atas
          });
        } catch { /* audio opsional — gagal pun menu tetap terkirim */ }
      }
      return true;
    }

    case 'info': {
      const mem  = process.memoryUsage();
      const used = Math.round(mem.heapUsed / 1024 / 1024);
      const total= Math.round(mem.heapTotal / 1024 / 1024);
      await reply(
        `${T('menu.info_bot_judul')}\n` +
        `${T('menu.in_nama', { v: botData.bot_name })}\n` +
        `${T('menu.in_prefix', { v: p })}\n` +
        `${T('menu.in_uptime', { v: formatUptime(botUptimeMs(ctx)) })}\n` +
        `${T('menu.in_runtime', { v: formatUptime(process.uptime() * 1000) })}\n` +
        `${T('menu.in_ram', { v: `${used}/${total} MB` })}\n` +
        `${T('menu.in_node', { v: process.version })}\n` +
        `${T('menu.in_os', { v: `${os.type()} ${os.release()}` })}\n` +
        `${T('menu.in_engine', { v: infoEngine() })}\n` +
        `╰━━━━━━━━━━━━━━━━━╯`
      );
      return true;
    }

    case 'owner': {
      const num = ownerUtama(botData);
      if (!num) {
        await reply(T('menu.owner_kosong'));
        return true;
      }
      const name = botData.owner_name?.trim() || `Owner ${botData.bot_name}`;
      const vcard = [
        'BEGIN:VCARD',
        'VERSION:3.0',
        `FN:${name}`,
        `TEL;type=CELL;type=VOICE;waid=${num}:+${num}`,
        'END:VCARD'
      ].join('\n');
      await client.message.send(jid, {
        contactMessage: {
          displayName: name,
          vcard
        }
      });
      return true;
    }

    case 'uptime': {
      await reply(T('menu.uptime', { v: formatUptime(botUptimeMs(ctx)) }));
      return true;
    }

    case 'carifitur': {
      const q = args.join(' ').toLowerCase().replace(/^[.\/#!$]/, '').trim();
      if (!q) { await reply(T('menu.cari_usage', { p })); return true; }
      const pool = [...new Set([...ALL_COMMANDS, ...Object.keys(CMD_CATS)])];
      const found = [...new Set(pool.filter(c => c.includes(q)))].sort();
      if (found.length === 0) {
        await reply(T('menu.cari_kosong', { q }));
        return true;
      }
      // Dikelompokkan per kategori (urut a-z) biar kelihatan fiturnya masuk "gitunya" mana.
      const byCat = {};
      for (const c of found) for (const cat of (CMD_CATS[c] || ['lainnya'])) (byCat[cat] = byCat[cat] || []).push(c);
      let text = T('menu.cari_judul', { q }) + '\n' +
        T('menu.cari_ringkas', { n: found.length, c: Object.keys(byCat).length }) + '\n';
      for (const cat of Object.keys(byCat).sort()) {
        text += '\n' + T('menu.cari_kat', { cat: T(`menu.cat.${cat}`), n: byCat[cat].length }) + '\n';
        text += byCat[cat].sort().map(c => `▢ ${p}${c}`).join('\n') + '\n';
      }
      await reply(text.trimEnd());
      return true;
    }

    case 'totalfitur': {
      await reply(T('menu.total', { n: ALL_COMMANDS.length }));
      return true;
    }

    case 'limit': {
        const { db } = require('../../engine/store');
        try {
        const rows = [await db.rpg.profil(botData.id, sender)];
        if (!rows[0]) { await reply(T('menu.limit_noprofil', { p })); return true; }
        const { name, lim } = rows[0];
        const defLimit = parseInt(process.env.DEFAULT_LIMIT || '20', 10);

        // Status ikut urutan role engine (dev > owner > premium > user),
        // BUKAN cuma kolom `premium` di DB — dulu makanya owner+dev pun
        // kelihatan 'User biasa'.
        const label    = mess.roleLabel[ctx.role] || mess.roleLabel.user;
        const skipLim  = ctx.role !== 'user';   // dev/owner/premium/admin: limit nggak kepotong
        const txt =
          `${T('menu.limit_judul')}\n\n` +
          `${T('menu.limit_nama', { v: name || sender.split('@')[0] })}\n` +
          `${T('menu.limit_limit', { v: skipLim ? '♾️' : T('menu.limit_tersisa', { n: lim }) })}\n` +
          `${T('menu.limit_status', { v: skipLim ? `*${label}*` : label })}\n` +
          `${T('menu.limit_reset', { n: defLimit })}`;

        await reply(txt);
      } catch (e) {
        await reply(T('menu.limit_gagal', { e: rapikanError(e) }));
      }
      return true;
    }

    default:
      return false;
  }
};

// Command yang kena limit untuk user biasa.
// CATATAN: 'limit' SENGAJA nggak ada di sini — cek limit itu perintah info,
// kalau ikut kepotong user bisa kehabisan limit cuma gara-gara ngecek sisa.
module.exports.limitedCmds = new Set([
  // KOSONG atas permintaan Pak: `.react` dicabut, dan perintah info
  // (`limit`, `uptime`, ...) emang nggak boleh kena potong. Isi lagi
  // kalau ada fitur berat yang mau dibatasi harian.
]);

// Dipakai self-check (tanpa ini helper-nya cuma bisa dites lewat handler penuh).
module.exports._menuBannerHeader = _menuBannerHeader;
module.exports.ALL_COMMANDS      = ALL_COMMANDS;
module.exports.CATS              = CATS;
module.exports.CMD_CATS          = CMD_CATS;
module.exports.catLabel          = catLabel;
module.exports.CAT_LABEL         = CAT_LABEL;
module.exports.CAT_KEYS          = CAT_KEYS;
module.exports.CAT_ALIAS         = CAT_ALIAS;
