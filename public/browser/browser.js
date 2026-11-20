// 内蔵ブラウザ(任意機能)。public/browser と lib/browser.js を消せば完全に元へ戻る。
// 開けるのは data/browser.json の許可サイトだけ。ログインはここで人が行う(入力はAIに渡さない)。
(async () => {
  let st;
  try { st = await (await fetch('/api/browser/status')).json(); } catch { return; }
  if (!st || !st.available || !st.local || !st.sites || !st.sites.length) return;
  const css = document.createElement('link'); css.rel = 'stylesheet'; css.href = 'browser/browser.css'; document.head.appendChild(css);

  const W = 1280, H = 800;
  const POP = window.BPOP || null; // ポップアウトした窓のとき
  const pane = document.createElement('div'); pane.id = 'bpane'; pane.hidden = !POP;
  if (POP) pane.classList.add('pop');
  pane.innerHTML = '<div id="bhead"><b>🌐</b><span id="bsites"></span><span style="flex:1"></span>' + (POP ? '' : '<button id="bpop" title="別窓に出す">⧉</button>') + '<button id="bx" title="閉じる(ブラウザも終了します)">×</button></div>'
    + '<div id="bbar"><button id="bback" title="戻る">←</button><button id="bfwd" title="進む">→</button><button id="breload" title="再読み込み">⟳</button><button id="bhome" title="最初のページ">⌂</button><input id="burl" spellcheck="false" placeholder="許可したサイトのURL"></div>'
    + '<div id="bview"><img id="bimg" alt="" draggable="false"><textarea id="bkey" aria-label="キー入力" autocomplete="off" autocapitalize="off" spellcheck="false"></textarea><div id="bmsg"></div></div>'
    + '<div id="bask"><input id="bq" placeholder="このページについてAIに聞く(例: これどう思う?)"><button id="bsend">AIに聞く</button></div>'
    + '<div id="bnote">ページの内容は「信用できない文章」としてAIに渡されます。ログインはこの画面で行ってください(入力はAIに渡りません)。</div>';
  document.body.appendChild(pane);
  const btn = document.createElement('button'); btn.id = 'bbtn'; btn.title = '内蔵ブラウザ(許可したサイトだけ)'; btn.textContent = '🌐';
  if (!POP) ($('tbtn') || $('gt')).after(btn);

  const q = s => pane.querySelector(s);
  const img = q('#bimg'), key = q('#bkey'), msg = q('#bmsg'), url = q('#burl');
  let site = null, es = null, chain = Promise.resolve();
  const post = (path, body) => fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) })
    .then(async r => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || '失敗しました'); return j; });
  const say = t => { msg.textContent = t || ''; msg.hidden = !t; };
  const say2 = e => { say(String(e.message || e)); setTimeout(() => say(''), 5000); };
  const send = ev => { chain = chain.then(() => post('/api/browser/' + site + '/input', ev)).catch(() => {}); };

  q('#bsites').innerHTML = st.sites.map(s => '<button class="bs" data-id="' + s.id + '" title="' + s.hosts.join(', ') + '">' + s.name.replace(/[<>&"]/g, '') + '</button>').join('');

  function stop() { if (es) { es.close(); es = null; } }
  async function pick(id) {
    stop(); site = id; img.removeAttribute('src'); url.value = ''; say('起動しています…');
    pane.querySelectorAll('.bs').forEach(b => b.classList.toggle('on', b.dataset.id === id));
    try { await post('/api/browser/open', { site: id }); } catch (e) { say2(e); return; }
    es = new EventSource('/api/browser/' + id + '/stream');
    es.onmessage = e => { img.src = 'data:image/jpeg;base64,' + e.data; if (msg.textContent === '起動しています…') say(''); };
    es.addEventListener('state', e => { try { const s = JSON.parse(e.data); if (document.activeElement !== url) url.value = s.url || ''; if (s.blocked) say2('許可リストにないサイトへの移動を止めました: ' + s.blocked.slice(0, 80)); } catch {} });
    es.addEventListener('exit', () => { stop(); say('ブラウザが終了しました'); });
  }
  pane.querySelectorAll('.bs').forEach(b => b.onclick = () => pick(b.dataset.id));

  const show = on => { pane.hidden = !on; btn.classList.toggle('on', on); if (on && !site) pick((POP && st.sites.some(s => s.id === POP.site) ? POP.site : st.sites[0].id)); else if (on) key.focus(); };
  btn.onclick = () => show(pane.hidden);
  q('#bx').onclick = async () => { stop(); if (site) { try { await post('/api/browser/' + site + '/close'); } catch {} site = null; } if (POP) window.close(); else show(false); };
  // 別窓へ: 開いているブラウザはそのまま、見る場所だけ移す(本体側の表示は止める)
  if (!POP) q('#bpop').onclick = () => {
    if (!site) { say2('先にサイトを選んでください'); return; }
    const w = window.open('/browser/pop.html?site=' + encodeURIComponent(site) + '&s=' + encodeURIComponent(typeof cur === 'undefined' ? '' : cur || ''), 'chatdango-browser', 'popup=yes,width=1180,height=900');
    if (!w) { say2('ポップアップがブロックされました。許可してください'); return; }
    stop(); show(false);
  };
  if (POP) { document.body.appendChild(pane); show(true); window.addEventListener('pagehide', stop); }
  const nav = o => { if (!site) return; post('/api/browser/' + site + '/nav', o).catch(say2); };
  q('#bback').onclick = () => nav({ action: 'back' }); q('#bfwd').onclick = () => nav({ action: 'forward' });
  q('#breload').onclick = () => nav({ action: 'reload' }); q('#bhome').onclick = () => nav({ action: 'home' });
  url.onkeydown = e => { if (e.key === 'Enter') { nav({ url: url.value }); key.focus(); } };

  // マウス: 画面の上の位置を、ブラウザ内の座標に直して送る
  // 画像は余白つきで収まる(contain)ので、実際に絵が出ている範囲を基準にする
  const pos = e => {
    const r = img.getBoundingClientRect(), k = Math.min(r.width / W, r.height / H);
    const ox = r.left + (r.width - W * k) / 2, oy = r.top + (r.height - H * k) / 2;
    return { x: Math.max(0, Math.min(W, Math.round((e.clientX - ox) / k))), y: Math.max(0, Math.min(H, Math.round((e.clientY - oy) / k))) };
  };
  let lastMove = 0;
  img.addEventListener('pointerdown', e => { e.preventDefault(); key.focus(); try { img.setPointerCapture(e.pointerId); } catch {} send({ t: 'mouse', type: 'down', button: e.button, ...pos(e) }); });
  img.addEventListener('pointerup', e => { e.preventDefault(); send({ t: 'mouse', type: 'up', button: e.button, ...pos(e) }); });
  img.addEventListener('pointermove', e => { const n = Date.now(); if (n - lastMove < 60) return; lastMove = n; send({ t: 'mouse', type: 'move', ...pos(e) }); });
  img.addEventListener('wheel', e => { e.preventDefault(); send({ t: 'mouse', type: 'wheel', dx: e.deltaX, dy: e.deltaY, ...pos(e) }); }, { passive: false });
  img.addEventListener('contextmenu', e => e.preventDefault());

  // キー: 文字・特殊キーは送る。日本語入力の確定と貼り付けは、文字としてまとめて送る
  key.addEventListener('keydown', e => {
    if (e.isComposing || e.key === 'Process') return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') return; // 貼り付けは paste で
    e.preventDefault();
    send({ t: 'key', type: 'down', key: e.key, code: e.code, ctrl: e.ctrlKey, alt: e.altKey, meta: e.metaKey, shift: e.shiftKey });
  });
  key.addEventListener('keyup', e => { if (e.isComposing || e.key === 'Process') return; e.preventDefault(); send({ t: 'key', type: 'up', key: e.key, code: e.code, ctrl: e.ctrlKey, alt: e.altKey, meta: e.metaKey, shift: e.shiftKey }); });
  key.addEventListener('compositionend', e => { if (e.data) send({ t: 'text', text: e.data }); key.value = ''; });
  key.addEventListener('paste', e => { e.preventDefault(); const t = (e.clipboardData || window.clipboardData).getData('text'); if (t) send({ t: 'text', text: t }); });

  // AIに聞く: 送るのは「いまのページの内容」。サーバーが、信用できない文章として囲んで渡す
  async function ask() {
    const text = q('#bq').value.trim();
    if (!site) return;
    if (typeof cur === 'undefined' || !cur) { say2('先に、AIとの会話を開いてください'); return; }
    q('#bsend').disabled = true;
    try { await post('/api/sessions/' + cur + '/send', { text, web: { site } }); q('#bq').value = ''; } catch (e) { say2(e); }
    q('#bsend').disabled = false;
  }
  q('#bsend').onclick = ask;
  q('#bq').onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) ask(); };
})();
