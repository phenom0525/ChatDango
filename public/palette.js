'use strict';
// キーボード操作のまとめ(T3 Code にあって ChatDango に無かったもの)
//  - Ctrl+K: コマンドパレット。会話名・本文・操作を 1 か所から探して実行する(よく開く会話ほど上)。「>」で始めると操作だけ
//  - 入力欄が空のときの ↑ / ↓: その会話で前に送った文を呼び戻す
//  - Alt+↑ / Alt+↓: 一覧の上下の会話へ移る
// index.html の大域の値(sessions, cur, openChat, jumpToMsg, api, $)を使う。HTML は組み立てず textContent で作る。
(() => {
  const css = document.createElement('style');
  css.textContent = `
#pal{width:min(640px,94vw);max-height:70vh;padding:0;border:1px solid var(--line);border-radius:14px;background:var(--bg,#1b1b1f);color:var(--txt);box-shadow:0 20px 60px rgba(0,0,0,.45);margin-top:12vh}
#pal::backdrop{background:rgba(0,0,0,.35)}
#pal input{width:100%;box-sizing:border-box;font:inherit;font-size:15px;padding:14px 16px;border:0;border-bottom:1px solid var(--line);background:transparent;color:var(--txt);outline:0}
#pal .pl{max-height:calc(70vh - 90px);overflow:auto;padding:6px}
#pal .pi{display:flex;gap:10px;align-items:baseline;padding:8px 10px;border-radius:8px;cursor:pointer}
#pal .pi.sel{background:rgba(6,199,85,.18)}
#pal .pk{flex:none;font-size:11px;color:var(--sub);min-width:3.5em}
#pal .pt{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#pal .ps{flex:none;max-width:40%;font-size:11px;color:var(--sub);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#pal .ph{padding:8px 10px 4px;font-size:11px;color:var(--sub)}
#pal .pf{padding:6px 12px;border-top:1px solid var(--line);font-size:11px;color:var(--sub)}`;
  document.head.appendChild(css);

  // ---- よく開く会話の記録(回数と最後に開いた時刻) ----
  const FREQ = 'pal.freq';
  const freq = () => { try { return JSON.parse(localStorage.getItem(FREQ) || '{}'); } catch { return {}; } };
  const bump = id => { const f = freq(); const x = f[id] || { n: 0, t: 0 }; f[id] = { n: Math.min(x.n + 1, 1000), t: Date.now() }; const ks = Object.keys(f); if (ks.length > 300) ks.sort((a, b) => f[a].t - f[b].t).slice(0, ks.length - 300).forEach(k => delete f[k]); localStorage.setItem(FREQ, JSON.stringify(f)); };
  // 開いた回数(対数)と新しさで並べる。開いたことが無い会話は更新の新しさだけ
  const rank = (s, f) => { const x = f[s.id]; const age = h => Math.max(0, 1 - (Date.now() - h) / (14 * 864e5)); return (x ? Math.log2(1 + x.n) * 2 + age(x.t) * 3 : 0) + age(s.updatedAt || 0) + (s.pinned ? 0.5 : 0); };
  let lastCur = null;
  setInterval(() => { if (typeof cur !== 'undefined' && cur && cur !== lastCur) { lastCur = cur; bump(cur); } }, 500);

  // ---- 操作の一覧(押せるボタンがあるものだけ出す) ----
  const vis = el => !!el && !el.hidden && el.offsetParent !== null;
  const btn = id => () => $(id);
  const COMMANDS = [
    { t: '新しい会話を作る', k: 'Ctrl+K → 新規', el: btn('new') },
    { t: '既存のセッションを取り込む', el: btn('imp') },
    { t: 'アプリの設定を開く', el: btn('setbtn') },
    { t: 'この会話の設定', el: btn('edit') },
    { t: 'この会話のフォルダ(作業パネル)', el: btn('fo') },
    { t: 'この会話の Git', el: btn('gt') },
    { t: 'この会話のメモ帳', el: btn('memob') },
    { t: '日付を選んでジャンプ', el: btn('cal') },
    { t: 'この会話を別ウィンドウに切り離す', el: btn('popb') },
    { t: 'この会話をコピー/共有', el: btn('cp') },
    { t: '返答を停止する', el: btn('stop') },
    { t: 'ターミナルを開く', el: () => document.querySelector('button[title*="ターミナル"]') },
    { t: '会話の一覧へ戻る', el: btn('back') },
    { t: 'この会話の中を検索', run: () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true, cancelable: true })), when: () => typeof cur !== 'undefined' && !!cur },
    // last30days(Claude Code のプラグイン)で直近30日の話題を調べる。入力欄に「/last30days 」を入れるだけで、送るのは人
    { t: 'last30days で直近30日の話題を調べる', run: () => putInput('/last30days '), when: () => isClaudeChat() && vis($('inp')) },
    // Muse の会話(muse.ai の画面を開く会話)を新しく作る。新規の画面で「Muse」を選んだ状態にするだけ
    { t: 'Muse の新しい会話を作る', run: () => { window.dlg(); $('f-model').value = 'muse::'; window.syncAi(); window.prevIcon(); }, when: () => !!window.museAvailable },
  ];
  const isClaudeChat = () => { if (typeof cur === 'undefined' || !cur || typeof sessions === 'undefined') return false; const s = sessions.find(x => x.id === cur); return !!s && (s.tool || 'claude') === 'claude'; };
  const putInput = text => { const i = $('inp'); if (!i.value.startsWith(text)) i.value = text + i.value; i.focus(); i.setSelectionRange(i.value.length, i.value.length); i.dispatchEvent(new Event('input', { bubbles: true })); };
  // 内蔵ブラウザの許可サイト(X・DMM FX など。Muse は会話として開くので除く)は、browser.js が window.browserSites に置く
  const siteCmds = () => (window.browserSites || []).map(s => ({ kind: 'ブラウザ', title: 'ブラウザで ' + s.name + ' を開く', run: () => window.openBrowserSite(s.id) }));
  const commands = () => COMMANDS.filter(c => c.run ? (!c.when || c.when()) : vis(c.el())).map(c => ({ kind: '操作', title: c.t, run: c.run || (() => c.el().click()) })).concat(siteCmds());

  // ---- 画面 ----
  const dlg = document.createElement('dialog'); dlg.id = 'pal';
  const inp = document.createElement('input'); inp.placeholder = '会話・本文・操作を探す(「>」で操作だけ)'; inp.setAttribute('aria-label', 'コマンドパレット');
  const list = document.createElement('div'); list.className = 'pl'; list.setAttribute('role', 'listbox');
  const foot = document.createElement('div'); foot.className = 'pf'; foot.textContent = '↑↓ で選ぶ ・ Enter で開く ・ Esc で閉じる ・ Alt+↑↓ で会話を移動 ・ 入力欄が空なら ↑ で前に送った文';
  dlg.append(inp, list, foot); document.body.appendChild(dlg);
  dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });

  let items = [], sel = 0, seq = 0, timer = 0, hits = [];
  const norm = s => String(s || '').toLowerCase();
  function build(keep) {
    const was = keep && items[sel] ? items[sel].key : null; // 検索結果が後から届いても、選んでいる行はそのまま
    const raw = inp.value, onlyCmd = raw.startsWith('>'), q = norm(onlyCmd ? raw.slice(1) : raw).trim(), ts = q.split(/[\s　]+/).filter(Boolean);
    const ok = text => ts.every(t => norm(text).includes(t));
    const out = [];
    if (!onlyCmd) {
      const f = freq();
      const chats = (typeof sessions !== 'undefined' ? sessions : []).filter(s => s.id !== cur && ok(s.name + ' ' + (s.cwd || '') + ' ' + (s.group || '')))
        .sort((a, b) => rank(b, f) - rank(a, f)).slice(0, q ? 30 : 12);
      if (chats.length) out.push({ head: q ? '会話' : 'よく開く会話' });
      for (const s of chats) out.push({ key: 'c:' + s.id, kind: s.tool === 'codex' ? 'Codex' : s.tool === 'ext' ? 'AI接続' : 'Claude', title: (s.pinned ? '📌 ' : '') + s.name + (s.running ? ' ●' : ''), sub: s.cwd || '', run: () => openChat(s.id) });
    }
    const cmds = commands().filter(c => ok(c.title));
    if (cmds.length && (onlyCmd || q)) { out.push({ head: '操作' }); out.push(...cmds.map(c => ({ key: 'k:' + c.title, ...c }))); }
    if (!onlyCmd && hits.length) {
      out.push({ head: '本文の一致' });
      for (const h of hits) out.push({ key: 'h:' + h.sid + ':' + h.mid, kind: h.who, title: h.snip, sub: h.name, run: async () => { await openChat(h.sid); jumpToMsg(h.mid); } });
    }
    if (!out.some(x => !x.head)) out.push({ head: q ? '見つかりません' : '' });
    items = out;
    const k = was != null ? items.findIndex(x => x.key === was) : -1;
    sel = k >= 0 ? k : Math.max(0, items.findIndex(x => !x.head)); draw();
  }
  function draw() {
    list.textContent = '';
    items.forEach((it, i) => {
      const d = document.createElement('div');
      if (it.head != null) { d.className = 'ph'; d.textContent = it.head; list.append(d); return; }
      d.className = 'pi' + (i === sel ? ' sel' : ''); d.setAttribute('role', 'option');
      const k = document.createElement('span'); k.className = 'pk'; k.textContent = it.kind;
      const t = document.createElement('span'); t.className = 'pt'; t.textContent = it.title;
      d.append(k, t);
      if (it.sub) { const s = document.createElement('span'); s.className = 'ps'; s.textContent = it.sub; d.append(s); }
      d.onmousemove = () => { if (sel !== i) { sel = i; draw(); } };
      d.onclick = () => pick(i);
      list.append(d);
    });
    const e = list.querySelector('.sel'); if (e) e.scrollIntoView({ block: 'nearest' });
  }
  function pick(i) { const it = items[i]; if (!it || it.head != null) return; dlg.close(); Promise.resolve().then(it.run).catch(err => alert(err.message)); }
  function move(d) { const idx = items.map((x, i) => x.head == null ? i : -1).filter(i => i >= 0); if (!idx.length) return; const p = idx.indexOf(sel); sel = idx[(p + d + idx.length) % idx.length]; draw(); }
  inp.addEventListener('input', () => {
    hits = []; build(); clearTimeout(timer);
    const q = inp.value.trim(), my = ++seq;
    if (!q || q.startsWith('>') || q.length < 2) return;
    timer = setTimeout(async () => { try { const r = await api('GET', '/api/search?q=' + encodeURIComponent(q)); if (my === seq && dlg.open) { hits = (r.hits || []).slice(0, 20); build(true); } } catch {} }, 250);
  });
  inp.addEventListener('keydown', e => {
    if (e.isComposing) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
    else if (e.key === 'Enter') { e.preventDefault(); pick(sel); }
  });
  dlg.addEventListener('close', () => { ++seq; clearTimeout(timer); }); // 閉じたら、待っている検索の結果は捨てる
  const openPal = (prefix = '') => { if (dlg.open) { inp.select(); return; } document.querySelectorAll('dialog[open]').forEach(d => d !== dlg && d.close()); ++seq; clearTimeout(timer); inp.value = prefix; hits = []; build(); dlg.showModal(); inp.focus(); };
  window.openPalette = openPal;

  // ---- 会話の上下移動(一覧に見えている順) ----
  function stepChat(d) {
    const rows = [...document.querySelectorAll('#list .item[data-sid]')]; if (!rows.length) return;
    const i = rows.findIndex(r => r.dataset.sid === cur);
    const n = rows[i < 0 ? (d > 0 ? 0 : rows.length - 1) : (i + d + rows.length) % rows.length];
    if (n) { openChat(n.dataset.sid); n.scrollIntoView({ block: 'nearest' }); }
  }

  document.addEventListener('keydown', e => {
    if (e.isComposing) return;
    const k = e.key.toLowerCase(), ctl = e.ctrlKey || e.metaKey;
    if (ctl && !e.shiftKey && !e.altKey && k === 'k') { e.preventDefault(); e.stopPropagation(); openPal(); return; }
    if (e.altKey && !ctl && !e.shiftKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && !document.querySelector('dialog[open]')) { e.preventDefault(); stepChat(e.key === 'ArrowDown' ? 1 : -1); }
  }, true);

  // ---- 送った文の呼び戻し(会話ごとに最新 50 件。この端末の localStorage だけに置く) ----
  const HK = id => 'hist.' + id;
  const hist = id => { try { return JSON.parse(localStorage.getItem(HK(id)) || '[]'); } catch { return []; } };
  const HMAX = 100 * 1024; // 1つの会話で覚える量の上限(文字数)。localStorage を食いつぶさない
  let hPos = -1, hFor = null, hSaved = '';
  window.histPush = (id, text) => {
    hPos = -1; // 送ったら呼び戻しの位置は最初から
    try {
      text = String(text || '').trim(); if (!id || !text || text.length > 20000) return;
      let h = hist(id).filter(x => x !== text); h.push(text); h = h.slice(-50);
      let j = JSON.stringify(h); while (h.length > 1 && j.length > HMAX) { h.shift(); j = JSON.stringify(h); }
      localStorage.setItem(HK(id), j);
    } catch {} // 容量不足などで覚えられなくても、送信は止めない
  };
  const box = $('inp');
  box.addEventListener('input', () => { if (!box.dataset.hset) hPos = -1; delete box.dataset.hset; });
  box.addEventListener('keydown', e => {
    if (e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    if (hFor !== cur) { hFor = cur; hPos = -1; }
    const h = hist(cur); if (!h.length) return;
    if (hPos < 0) { // 呼び戻しは、入力欄が空で ↑ を押したときだけ始める(書きかけの文は壊さない)
      if (e.key !== 'ArrowUp' || box.value !== '') return;
      hSaved = ''; hPos = h.length;
    } else if (e.key === 'ArrowUp' ? box.selectionStart !== 0 : box.selectionEnd !== box.value.length) return; // 複数行の中の移動は普通に動かす
    e.preventDefault();
    hPos += e.key === 'ArrowUp' ? -1 : 1;
    if (hPos < 0) hPos = 0;
    const v = hPos >= h.length ? hSaved : h[hPos]; if (hPos >= h.length) hPos = -1;
    box.dataset.hset = '1'; box.value = v; box.dispatchEvent(new Event('input', { bubbles: true }));
    const at = e.key === 'ArrowUp' ? 0 : v.length; box.setSelectionRange(at, at);
  });
})();
