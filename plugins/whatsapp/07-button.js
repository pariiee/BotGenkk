'use strict';

/**
 * plugins/07-button.js
 * Command:  .button, .btn, .menu2, .list
 * Fitur:   Kirim interactive buttons / list menu via raw proto (relayMessage)
 *          + tangkap klik button/list response & proses sebagai command
 */

const { rapikanError } = require('../../engine/pesanError');
const { proto } = require('zapo-js');

// ── Handler ────────────────────────────────────────────────────────────────────

module.exports = async function buttonHandler(ctx) {
  const { client, command, args, jid, sender, isCmd, reply, react } = ctx;
  const message = ctx.msg?.message;
  const T = typeof ctx.t === 'function' ? ctx.t : (k, v) => k;

  // ═══════════════════════════════════════════════════════════════════════════════
  // 1. TANGKAP BUTTON RESPONSE (klik tombol user)
  // ═══════════════════════════════════════════════════════════════════════════════
  // Klik tombol balik dalam 2 bentuk: buttonsResponseMessage (biasa) atau
  // templateButtonReplyMessage — WA merender buttonsMessage legacy sebagai
  // template button, jadi kliknya masuk lewat selectedId, bukan selectedButtonId.
  const btnId =
    message?.buttonsResponseMessage?.selectedButtonId ||
    message?.templateButtonReplyMessage?.selectedId ||
    message?.templateButtonReplyMessage?.selectedButtonId ||
    '';

  if (btnId) {
    switch (btnId) {
      // ── Demo buttons ──────────────────────────────────────────────────────────
      case 'btn_ping':
        await reply(T('btn.pong_aktif'));
        return true;
      case 'btn_menu':
        // Reuse handler .menu — tampilan, kategori, dan audio ikut tersinkron
        return await require('./01-info')({ ...ctx, isCmd: true, command: 'menu', args: [] });
      case 'btn_all':
        // "All Menu" → daftar semua command (.menu all), bukan menu utama lagi
        return await require('./01-info')({ ...ctx, isCmd: true, command: 'menu', args: ['all'] });
      case 'btn_info':
        await reply(T('btn.info_bot'));
        return true;
      case 'btn_owner':
        // Reuse handler .owner — kirim kartu kontak, bukan teks doang
        return await require('./01-info')({ ...ctx, isCmd: true, command: 'owner', args: [] });

      // ── .test — echo id tombol apa adanya, buat mastiin klik-nya nyampe ────
      // (`btn_all` dari interactiveMessage masuk lewat salah satu dari dua
      //  bentuk respons, jadi di sini nggak perlu ditebak.)
      case 'btn_test':
        await reply(T('btn.klik_ok', { id: btnId }));
        return true;

      // ── Default — echo buttonId ───────────────────────────────────────────────
      default:
        // Button didyoumean (dym:*) bukan urusan plugin ini — biarkan plugin 08 handle
        if (btnId.startsWith('dym:')) return false;
        // Sisanya (btn_cat, btn_owner, .menu …) ditangani handleRowId — satu
        // tempat, jadi nggak ada switch kembar yang bisa lupa diubah.
        if (await handleRowId(btnId)) return true;
        await reply(T('btn.tombol_ditekan', { id: btnId }));
        return true;
    }
  }
  // ═══════════════════════════════════════════════════════════════════════════════
  // 2b. TANGKAP RESPON TOMBOL/LIST — satu handler untuk dua bentuk respons
  //     (interactiveResponseMessage native-flow & listResponseMessage lama).
  //     Tambah baris baru cukup di sini; dulu ada 2 switch kembar yang harus
  //     diubah dua kali, dan lupa satu bikin baris jatuh ke default.
  // ═══════════════════════════════════════════════════════════════════════════════
  // Function declaration (bukan `const` arrow) supaya bisa dipanggil dari switch
  // `btnId` di atas — arrow `const` kena TDZ kalau dipanggil sebelum barisnya.
  async function handleRowId(rowId) {
    if (!rowId) return false;
    // Baris dropdown `.menu` → re-dispatch `.menu <kategori>` (handler yang sama)
    const cat = /^menu_cat:(\w+)$/.exec(rowId);
    if (cat) return await require('./01-info')({ ...ctx, isCmd: true, command: 'menu', args: [cat[1]] });
    // Baris native-flow vellzy-style: id langsung ".menu <kategori>"
    const dotmenu = /^\.menu(?:\s+(\w+))?$/.exec(rowId);
    if (dotmenu) return await require('./01-info')({ ...ctx, isCmd: true, command: 'menu', args: dotmenu[1] ? [dotmenu[1]] : [] });
    // Umur bot (bukan umur proses) — sama kayak .uptime di plugins/01-info.js
    if (rowId === '.ping')  {
      const { getBotConnectedAt } = require('../../engine/whatsappEngine');
      const at = getBotConnectedAt(ctx?.botData?.id);
      const secs = Math.floor(((at ? Date.now() - at : 0) || process.uptime() * 1000) / 1000);
      await reply(T('btn.pong', { secs }));
      return true;
    }
    if (rowId === '.owner') { return await require('./01-info')({ ...ctx, isCmd: true, command: 'owner', args: [] }); }

    switch (rowId) {
      case 'lst_ping': await reply(T('btn.pong_singkat')); return true;
      case '.menu':    return await require('./01-info')({ ...ctx, isCmd: true, command: 'menu', args: [] });
      case 'lst_menu': await reply(T('btn.menu_hint')); return true;
      case 'lst_info':
        await reply(T('btn.info_singkat'));
        return true;
      case 'btn_menu':
        return await require('./01-info')({ ...ctx, isCmd: true, command: 'menu', args: [] });
      case 'btn_owner':
        return await require('./01-info')({ ...ctx, isCmd: true, command: 'owner', args: [] });
      case 'btn_cat':
        // Fallback id tombol 📂 kalau WA balikin id tombolnya, bukan row id.
        // Umumnya lewat atas: `nativeFlowInfo` → `interactiveResponseMessage` →
        // row id `.menu <cat>` (regex di `handleRowId`).
        return await require('./07-button-helpers').sendCategoryDropdown(ctx);
      case 'btn_test':
        await reply(T('btn.klik_ok', { id: rowId }));
        return true;
      default:
        await reply(T('btn.opsi_dipilih', { id: rowId }));
        return true;
    }
  }

  if (message?.interactiveResponseMessage) {
    let rowId = '';
    try {
      rowId = JSON.parse(message.interactiveResponseMessage.nativeFlowResponseMessage?.paramsJson || '{}').id || '';
    } catch { /* paramsJson bukan JSON valid */ }
    return await handleRowId(rowId);
  }

  if (message?.listResponseMessage) {
    return await handleRowId(message.listResponseMessage.singleSelectReply?.selectedRowId || '');
  }

  // ═══════════════════════════════════════════════════════════════════════════════
  // 3. COMMAND NORMAL — kirim buttons / list menu
  // ═══════════════════════════════════════════════════════════════════════════════
  if (!isCmd) return false;

  switch (command) {

    // ── .button / .btn — quick-reply buttons (maks 3) ───────────────────────────
    case 'button':
    case 'btn':
    case 'testbtn': {
      try {
        await client.message.send(jid, {
          buttonsMessage: {
            contentText:   T('btn.pilih_menu'),
            footerText:    ctx.botData?.footer_text || 'BotGenk',
            headerType:    proto.Message.ButtonsMessage.HeaderType.TEXT,      // 2
            text:          T('btn.menu_utama'),
            buttons: [
              {
                buttonId:   'btn_ping',
                buttonText: { displayText: T('btn.btn_ping') },
                type:       proto.Message.ButtonsMessage.Button.Type.RESPONSE, // 1
              },
              {
                buttonId:   'btn_menu',
                buttonText: { displayText: T('btn.btn_menu') },
                type:       proto.Message.ButtonsMessage.Button.Type.RESPONSE,
              },
              {
                buttonId:   'btn_info',
                buttonText: { displayText: T('btn.btn_info') },
                type:       proto.Message.ButtonsMessage.Button.Type.RESPONSE,
              },
            ],
          },
        });
      } catch (e) {
        await reply(`❌ Gagal kirim buttons: ${rapikanError(e)}`);
      }
      return true;
    }

    // ── .listbtn — dropdown native-flow (single_select) + CTA, buat test di grup ─
    case 'listbtn': {
      try {
        await client.message.send(jid, {
          interactiveMessage: {
            header: { title: T('btn.demo_judul'), hasMediaAttachment: false },
            body: {
              text: T('btn.demo_body'),
            },
            footer: { text: ctx.botData?.footer_text || 'BotGenk' },
            nativeFlowMessage: {
              buttons: [
                {
                  name: 'single_select',
                  buttonParamsJson: JSON.stringify({
                    title: T('btn.demo_pilih'),
                    sections: [
                      {
                        title: T('btn.demo_sek'),
                        rows: [
                          { title: T('btn.demo_row1'), description: T('btn.desc_ping'), id: 'lst_ping' },
                          { title: T('btn.demo_row2'), description: T('btn.desc_menu'), id: 'lst_menu' },
                          { title: T('btn.demo_row3'), description: T('btn.desc_info_owner'), id: 'lst_info' },
                        ],
                      },
                    ],
                  }),
                },
                {
                  name: 'cta_url',
                  buttonParamsJson: JSON.stringify({
                    display_text: T('btn.cta_web'),
                    url: 'https://botgenk.biz.id',
                    merchant_url: 'https://botgenk.biz.id',
                  }),
                },
              ],
            },
          },
        });
      } catch (e) {
        await reply(T('btn.gagal_interactive', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── .cekbisnis — cek apakah akun (bisa di-reply) WA Business ────────────────
    case 'cekbisnis':
    case 'checkbiz': {
      try {
        // Kalau command di-reply ke pesan orang → cek nomor pemilik pesan itu
        const qmsg = message?.extendedTextMessage?.contextInfo?.quotedMessage ||
                     (message?.contextInfo?.quotedMessage) || null;

        // Siapa yang mau dicek: reply → pemilik pesan di-reply; tanpa reply → nomor bot sendiri
        const creds = client.getCurrentCredentials?.() || client.getCredentials?.() || {};
        // Normalize: strip device suffix (:xx) + domain, bandingkan bare number-nya
        const bare = (j) => String(j || '').split(':')[0].split('@')[0];
        const meLid = bare(creds.meLid);
        const mePn  = bare(creds.meJid || sender);
        const mePnjid = creds.meJid || sender;
        const quotedSenderRaw = qmsg
          ? (message?.extendedTextMessage?.contextInfo?.participant ||
             (message?.contextInfo?.participant) || '')
          : '';
        const quotedSender = quotedSenderRaw.split(':')[0]; // keep domain buat query
        const quotedBare = bare(quotedSenderRaw);

        console.log('[cekbisnis] meLid=' + meLid + ' mePn=' + mePn + ' quoted=' + quotedSender);

        // Resolve LID → PN: kalau bare number sama dgn meLid → itu bot sendiri → pakai PN
        const isSelf = quotedBare && quotedBare === meLid;
        const target = quotedSender
          ? (isSelf ? mePnjid : quotedSender)
          : mePnjid;
        const who = quotedSender
          ? (isSelf ? T('btn.who_self_reply') : T('btn.who_reply'))
          : T('btn.who_self');

        await reply(T('btn.cek_status', { target, who }));
        let biz = null, vn = null;
        try {
          const prof = await client.business.getBusinessProfile([target]);
          biz = prof?.[0];
        } catch (e) { biz = { error: e.message }; }
        try {
          vn = await client.business.getVerifiedName(target);
        } catch (e) { vn = { error: e.message }; }

        const bizOk = !biz?.error && biz && (Object.keys(biz).length > 0);
        const vnName = vn && !vn.error ? vn.verifiedName || vn.verifiedNameCertificate?.details?.verifiedName : null;

        let out = T('btn.cek_judul');
        out += T('btn.cek_nomor', { target });
        out += T('btn.cek_objek', { who });
        out += bizOk
          ? T('btn.biz_ada', { dump: JSON.stringify(biz).slice(0, 200) })
          : T('btn.biz_tidak', { err: biz?.error || T('btn.kosong') });
        out += '\n';
        out += vnName
          ? T('btn.vn_ada', { name: vnName })
          : T('btn.vn_tidak');
        out += '\n\n';
        out += bizOk || vnName
          ? T('btn.akun_biz')
          : T('btn.akun_reguler');

        await reply(out);
      } catch (e) {
        await reply(T('btn.gagal_cek', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── .testlistself — kirim list ke nomor bot sendiri (test companion-block) ──
    case 'testlistself': {
      try {
        const creds = client.getCurrentCredentials?.() || client.getCredentials?.() || {};
        const mePnjid = creds.meJid || sender;
        await client.message.send(mePnjid, {
          listMessage: {
            title:       T('btn.self_judul'),
            description: T('btn.self_desc'),
            buttonText:  T('btn.lihat_menu'),
            footerText:  'self-test',
            listType:    proto.Message.ListMessage.ListType.SINGLE_SELECT,
            sections: [
              { title: T('btn.sek_info'), rows: [ { rowId: 'lst_ping', title: T('btn.ping_title'), description: T('btn.desc_ping') } ] },
            ],
          },
        });
        await reply(T('btn.self_terkirim'));
      } catch (e) {
        await reply(T('btn.self_gagal', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── .testlistdm — kirim list ke DM pengirim (test: grup vs 1:1) ─────────────
    case 'testlistdm': {
      try {
        const targetDm = sender; // di grup = PN pengirim; di 1:1 = jid chat
        await client.message.send(targetDm, {
          listMessage: {
            title:       T('btn.dm_judul'),
            description: T('btn.dm_desc'),
            buttonText:  T('btn.lihat_menu'),
            footerText:  'dm-test',
            listType:    proto.Message.ListMessage.ListType.SINGLE_SELECT,
            sections: [
              { title: T('btn.sek_info'), rows: [ { rowId: 'lst_ping', title: T('btn.ping_title'), description: T('btn.desc_ping') } ] },
            ],
          },
        });
        await reply(T('btn.dm_terkirim', { target: targetDm }));
      } catch (e) {
        await reply(T('btn.dm_gagal', { err: rapikanError(e) }));
      }
      return true;
    }

    // ── .menu2 / .list — list menu (dropdown, maks 10 baris per section) ────────
    case 'menu2':
    case 'list':
    case 'testlist': {
      // WhatsApp nolak listMessage di GROUP (479/respond sukses tapi di-drop).
      // Di DM, chat bisa ke-address pake LID → resolve ke PN dulu (list butuh PN).
      // Strategi: grup → buttons langsung; DM → list (setelah LID→PN).
      let sendTo = jid;
      const isGroupSend = String(jid).endsWith('@g.us');
      if (!isGroupSend && String(jid).endsWith('@lid') && client.stores?.contacts?.getByJid) {
        try {
          const rec = await client.stores.contacts.getByJid(jid);
          if (rec?.phoneNumber) sendTo = rec.phoneNumber;
        } catch { /* fallback ke jid */ }
      }
      const sendList = (to) => client.message.send(to, {
        listMessage: {
          title:       T('btn.menu_judul'),
          description: T('btn.pilih_opsi'),
          buttonText:  T('btn.lihat_menu'),
          footerText:  ctx.botData?.footer_text || 'BotGenk',
          listType:    proto.Message.ListMessage.ListType.SINGLE_SELECT,
          sections: [
            {
              title: T('btn.sek_info'),
              rows: [
                { rowId: 'lst_ping', title: T('btn.ping_title'), description: T('btn.desc_ping') },
                { rowId: 'lst_menu', title: T('btn.menu_utama_title'), description: T('btn.desc_menu') },
                { rowId: 'lst_info', title: T('btn.info_title'), description: T('btn.desc_info_dan_owner') },
              ],
            },
          ],
        },
      });

      if (isGroupSend) {
        // Grup: WhatsApp di-drop listMessage dari companion → langsung buttons
        await client.message.send(jid, {
          buttonsMessage: {
            contentText: T('btn.menu_utama_list'),
            footerText:  ctx.botData?.footer_text || 'BotGenk',
            headerType:  proto.Message.ButtonsMessage.HeaderType.TEXT,
            buttons: [
              { buttonId: 'btn_ping', buttonText: { displayText: T('btn.btn_ping') }, type: proto.Message.ButtonsMessage.Button.Type.RESPONSE },
              { buttonId: 'btn_menu', buttonText: { displayText: T('btn.btn_menu') }, type: proto.Message.ButtonsMessage.Button.Type.RESPONSE },
              { buttonId: 'btn_info', buttonText: { displayText: T('btn.btn_info') }, type: proto.Message.ButtonsMessage.Button.Type.RESPONSE },
            ],
          },
        });
      } else {
        try {
          await sendList(sendTo);
        } catch (e) {
          console.error('[list] error asli:', e.message, e.code || '');
          await reply(T('btn.gagal_list', { err: rapikanError(e) }));
        }
      }
      return true;
    }
  }

  return false;
};