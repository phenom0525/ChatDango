'use strict';
// Muse の会話の右側パネル: Opus と話しながら、左の Muse の画面を操作してもらう(吹き出しではなく、作業記録のような表示)
// AIの操作は1回ずつ「許可 / 断る」を押して進む。「任せる」をオンにした会話だけ確認を省く(パスワード欄やログイン画面には、どちらでも触らない: サーバー側で強制)
(() => {
  let box = null, sid = null, seq = 0, live = '', liveEl = null, running = false, auto = false;
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const post = (p, b) => fetch(p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b || {}) }).then(async r => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || ('失敗しました(' + r.status + ')')); return j; });
  const $q = s => box && box.querySelector(s);
  const TOOL = { look: '👁 画面を見る', click: '🖱 クリック', type: '⌨ 入力', key: '⌨ キー', scroll: '↕ スクロール', go: '↪ 移動' };
  const near = () => { const l = $q('.mc-log'); return !l || l.scrollHeight - l.scrollTop - l.clientHeight < 80; };
  const bottom = () => { const l = $q('.mc-log'); if (l) l.scrollTop = l.scrollHeight; };
  const tm = ts => { if (!ts) return ''; const d = new Date(ts); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };

  function line(m) {
    const r = m.role, t = String(m.text || '');
    if (r === 'user') { const e = el('div', 'mc-l mc-u'); e.append(el('span', 'mc-p', '›'), el('span', 'mc-x', t)); e.title = tm(m.ts); return e; }
    if (r === 'assistant') { const e = el('div', 'mc-l mc-a mc-md'); if (typeof window.md === 'function') { try { e.innerHTML = window.md(t); return e; } catch {} } e.textContent = t; e.classList.remove('mc-md'); return e; } // 本体と同じ Markdown 表示(HTMLは本体側で無害化済み)
    if (r === 'tool') {
      const mm = t.match(/^mcp__muse__(\w+)\s*(.*)$/s);
      if (mm) { const e = el('div', 'mc-l mc-t'); e.append(el('span', 'mc-k', TOOL[mm[1]] || mm[1]), el('span', 'mc-d', mm[2].replace(/^\{|\}$/g, '').slice(0, 160))); return e; }
      return el('div', 'mc-l mc-t', t.slice(0, 200));
    }
    return el('div', 'mc-l mc-s', t);
  }
  function add(m) { const stick = near() || m.role === 'user'; liveOff(); const h = $q('.mc-help'); if (h) h.remove(); $q('.mc-log').append(line(m)); if (stick) bottom(); }
  function liveOff() { live = ''; if (liveEl) { liveEl.remove(); liveEl = null; } }
  function setRun(on) {
    running = !!on; if (!box) return;
    box.classList.toggle('run', running);
    $q('.mc-st').textContent = running ? '● 作業中' : '';
    $q('.mc-stop').hidden = !running;
    if (!running) liveOff();
  }
  function setAuto(on) { auto = !!on; if (box) { $q('.mc-auto input').checked = auto; box.classList.toggle('auto', auto); } }

  function askCard(a) {
    if (!box || $q('[data-ask="' + a.id + '"]')) return;
    const c = el('div', 'mc-ask'); c.dataset.ask = a.id;
    c.append(el('div', 'mc-aq', 'Opus がこの操作をしようとしています'), el('div', 'mc-ad', a.desc || a.op));
    const row = el('div', 'mc-ab'), ok = el('button', 'mc-ok', '許可'), ng = el('button', 'mc-ng', '断る');
    const ans = v => { ok.disabled = ng.disabled = true; post('/api/sessions/' + sid + '/museask', { id: a.id, ok: v }).catch(e => { ok.disabled = ng.disabled = false; alert(e.message); }); };
    ok.onclick = () => ans(true); ng.onclick = () => ans(false);
    row.append(ok, ng); c.append(row);
    $q('.mc-asks').append(c); bottom();
    if (a.x != null && window.museMark) window.museMark(a.x, a.y);
    ok.focus();
  }
  function askGone(id, ok) {
    const c = $q('[data-ask="' + id + '"]'); if (c) c.remove();
    if (!$q('.mc-ask') && window.museMark) window.museMark(null);
    if (ok === false) add({ role: 'sys', text: '断りました' });
  }

  async function load(my) {
    const [s, q] = await Promise.all([fetch('/api/sessions/' + sid).then(r => r.json()), fetch('/api/sessions/' + sid + '/museask').then(r => r.json()).catch(() => ({ asks: [] }))]);
    if (my !== seq || !box) return;
    const log = $q('.mc-log'); log.innerHTML = '';
    const ms = (s.messages || []).slice(-300);
    if (!ms.length) log.append(el('div', 'mc-l mc-s mc-help', '左の Muse の画面について、Opus に頼めます。例:「いま開いているゲームのルールを読んで要約して」「検索欄に○○と入れて探して」\nOpus が操作するときは、ここに「許可 / 断る」が出ます。ログインやパスワードの入力は、自分で左の画面から行ってください。'));
    for (const m of ms) log.append(line(m));
    setRun(s.running); setAuto(q.auto);
    for (const a of q.asks || []) askCard(a);
    bottom();
  }

  function build() {
    const b = el('div', ''); b.id = 'mchatin';
    b.innerHTML = '<div class="mc-h"><b>Opus</b><span class="mc-st"></span><label class="mc-auto" title="オンにすると、Opus の操作を毎回確認せずに実行します(パスワード欄への入力やログイン画面の操作は、オンでもしません)"><input type="checkbox"> 任せる</label><button class="mc-stop" hidden>■ 停止</button></div>'
      + '<div class="mc-log"></div><div class="mc-asks"></div>'
      + '<div class="mc-in"><textarea rows="2" placeholder="Opus に頼む(Enterで送信 / Shift+Enterで改行)"></textarea><button class="mc-send">送信</button></div>';
    const ta = b.querySelector('textarea');
    const go = () => {
      const text = ta.value.trim(); if (!text || !sid) return;
      ta.value = ''; ta.disabled = true;
      post('/api/sessions/' + sid + '/send', { text }).catch(e => { ta.value = text; add({ role: 'sys', text: '送れませんでした: ' + e.message }); }).finally(() => { ta.disabled = false; ta.focus(); });
    };
    ta.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); go(); } });
    b.querySelector('.mc-send').onclick = go;
    b.querySelector('.mc-stop').onclick = () => sid && post('/api/sessions/' + sid + '/stop').catch(() => {});
    const cb = b.querySelector('.mc-auto input');
    cb.onchange = () => {
      if (cb.checked && !confirm('Opus の操作(クリック・入力・移動)を、確認なしで実行させますか?\n\nパスワード欄への入力と、ログイン画面の操作は、オンにしても行いません。\n途中でやめたいときは「■ 停止」を押してください。')) { cb.checked = false; return; }
      post('/api/sessions/' + sid + '/museauto', { on: cb.checked }).then(r => setAuto(r.auto)).catch(e => { cb.checked = auto; alert(e.message); });
    };
    return b;
  }

  window.museChatMount = (host, id) => {
    if (!host) return;
    if (sid === id && box && box.parentNode === host) return;
    if (!box) box = build();
    host.innerHTML = ''; host.append(box); host.hidden = false;
    sid = id; liveOff(); $q('.mc-asks').innerHTML = '';
    load(++seq).catch(() => {});
  };
  window.museChatUnmount = () => { seq++; sid = null; liveOff(); if (box) { $q('.mc-asks').innerHTML = ''; box.remove(); } if (window.museMark) window.museMark(null); };

  // 本体のイベント(/api/events)から、この会話の分だけ拾う
  let liveT = 0;
  window.museChatEv = ev => {
    if (!box || !sid || ev.sid !== sid) return;
    if (ev.type === 'delta') {
      live += ev.d;
      if (!liveT) liveT = requestAnimationFrame(() => { liveT = 0; if (!live) return; const stick = near(); if (!liveEl) { liveEl = el('div', 'mc-l mc-a mc-live'); $q('.mc-log').append(liveEl); } liveEl.textContent = live; if (stick) bottom(); });
      return;
    }
    if (ev.type === 'museask') { if (ev.ask) askCard(ev.ask); else if (ev.gone) askGone(ev.gone, ev.ok); return; }
    if (ev.type === 'museact') { if (ev.act && ev.act.x != null && window.museMark) window.museMark(ev.act.x, ev.act.y, 1500); return; }
    if (ev.type === 'msg' && ev.msg) add(ev.msg);
    if (ev.summary && ev.summary.id === sid) { setRun(ev.summary.running); if ('museAuto' in ev.summary) setAuto(ev.summary.museAuto); }
  };
})();
