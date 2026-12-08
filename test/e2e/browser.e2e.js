'use strict';
// E2E: Muse の会話。内蔵ブラウザのボタンには出ないこと、パレットから Muse の会話を作れて muse.ai が出ること、閉じて開き直してもログイン(Cookie)が残ること
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const fs = require('fs');
const { startServer, launchBrowser, openPage, browserSkip, sleep } = require('./harness');

const skip = browserSkip();
let srv, br, page, net = false;

test.before(async () => {
  if (skip) return;
  try { net = (await fetch('https://muse.ai/', { signal: AbortSignal.timeout(8000) })).status < 500; } catch {}
  srv = await startServer();
  br = await launchBrowser();
  page = await openPage(br);
  await page.goto(srv.base + '/');
  await page.waitFor(`document.getElementById('bbtn') && typeof openPalette === 'function' && window.browserSites && window.museMount`, 10000);
});
test.after(async () => {
  try { if (srv) await fetch(srv.base + '/api/browser/muse/close', { method: 'POST', headers: { 'content-type': 'application/json', origin: srv.base }, body: '{}' }); } catch {}
  try { page && page.close(); } catch {} if (br) await br.close(); if (srv) await srv.stop();
});

// Chrome は動いている間 user-data-dir の lockfile を開いたままにする。消せたら(または無ければ)空いている
async function profileFree(dir, ms = 15000) {
  const f = path.join(dir, 'lockfile'), end = Date.now() + ms;
  while (Date.now() < end) { try { fs.rmSync(f); return; } catch (e) { if (e.code === 'ENOENT') return; } await sleep(200); }
  throw new Error('プロファイルが空きません: ' + dir);
}
const post = (p, b) => fetch(srv.base + p, { method: 'POST', headers: { 'content-type': 'application/json', origin: srv.base }, body: JSON.stringify(b || {}) }).then(r => r.json());

test('Muse は許可サイトにあるが、内蔵ブラウザのボタンには出さない(会話として開く)', { skip }, async () => {
  const st = await (await fetch(srv.base + '/api/browser/status')).json();
  assert.deepStrictEqual(st.sites.map(s => s.id), ['x', 'dmmfx', 'muse']);
  const m = st.sites.find(s => s.id === 'muse');
  assert.strictEqual(m.home, 'https://muse.ai/'); assert.deepStrictEqual(m.hosts, ['muse.ai', 'www.facebook.com', 'www.instagram.com', 'auth.meta.com']);
  assert.deepStrictEqual(await page.evaluate(`[...document.querySelectorAll('#bsites .bs')].map(b => b.textContent)`), ['X', 'DMM FX']);
  assert.deepStrictEqual(await page.evaluate(`window.browserSites.map(s => s.id)`), ['x', 'dmmfx']);
  assert.strictEqual(await page.evaluate(`window.museAvailable`), true);
});

test('Muse の会話: AIへの送信は画面から(直接の呼び出しは断る)。引き継ぎは使えない。道具の窓口は合言葉なしでは使えない。覚えるページは muse.ai の中だけ', { skip }, async () => {
  const s = await post('/api/sessions', { name: 'ムーズ試し', tool: 'muse' });
  assert.strictEqual(s.tool, 'muse'); assert.strictEqual(s.museUrl, ''); assert.strictEqual(s.museAuto, false);
  const r = await fetch(srv.base + '/api/sessions/' + s.id + '/send', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'hi' }) });
  assert.strictEqual(r.status, 403);
  assert.strictEqual((await fetch(srv.base + '/api/sessions/' + s.id + '/handoff', { method: 'POST', headers: { 'content-type': 'application/json', origin: srv.base }, body: '{}' })).status, 400);
  assert.strictEqual((await fetch(srv.base + '/api/sessions/' + s.id + '/museauto', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"on":true}' })).status, 403);
  for (const h of [{ 'x-cd-muse': 'a'.repeat(48) }, { 'x-cd-muse': 'a'.repeat(48), origin: srv.base }, {}]) assert.strictEqual((await fetch(srv.base + '/api/muse-ai/look', { method: 'POST', headers: { 'content-type': 'application/json', ...h }, body: '{}' })).status, 403);
  assert.deepStrictEqual(await (await fetch(srv.base + '/api/sessions/' + s.id + '/museask')).json(), { asks: [], auto: false });
  await post('/api/sessions/' + s.id + '/rename', { museUrl: 'https://example.com/x' });
  await post('/api/sessions/' + s.id + '/rename', { museUrl: 'https://www.facebook.com/aymh/x' });
  let g = await (await fetch(srv.base + '/api/sessions/' + s.id)).json();
  assert.strictEqual(g.museUrl, ''); assert.strictEqual(g.messages.length, 0); assert.strictEqual(g.running, false);
  await post('/api/sessions/' + s.id + '/rename', { museUrl: 'https://muse.ai/c/abc' });
  g = await (await fetch(srv.base + '/api/sessions/' + s.id)).json();
  assert.strictEqual(g.museUrl, 'https://muse.ai/c/abc');
  await fetch(srv.base + '/api/sessions/' + s.id, { method: 'DELETE', headers: { origin: srv.base } });
});

test('Ctrl+K「Muse の新しい会話を作る」→ 一覧に MU の会話ができ、メイン画面に muse.ai が出る。普通の会話へ移ると消える', { skip }, async t => {
  if (!net) return t.skip('muse.ai につながらない');
  await page.evaluate(`document.body.focus()`);
  await page.key('k', { ctrl: true });
  await page.waitFor(`document.getElementById('pal').open`);
  await page.fill('#pal input', 'Muse の新しい会話');
  await page.waitFor(`[...document.querySelectorAll('#pal .pi.sel .pt')].some(e => e.textContent === 'Muse の新しい会話を作る')`);
  await page.evaluate(`document.querySelector('#pal input').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))`);
  await page.waitFor(`document.getElementById('dlg').open && document.getElementById('f-tool').value === 'muse'`);
  assert.strictEqual(await page.evaluate(`getComputedStyle(document.getElementById('f-cwd').parentNode).display`), 'none');
  await page.fill('#f-name', 'ゲーム調べ');
  await page.click('#dok');
  await page.waitFor(`document.getElementById('app').classList.contains('muse') && !document.getElementById('musebox').hidden && document.querySelector('#musebox #bpane.embed')`, 10000);
  await page.waitFor(`[...document.querySelectorAll('#list .av')].some(a => a.textContent === 'MU')`);
  // 画面(JPEG)が流れてくる。アドレス欄が muse.ai になり、チャット欄と入力欄は出ない
  await page.waitFor(`/^https:\\/\\/muse\\.ai\\//.test(document.getElementById('burl').value) && (document.getElementById('bimg').src || '').startsWith('data:image/jpeg')`, 60000);
  assert.strictEqual(await page.evaluate(`getComputedStyle(document.getElementById('bar')).display`), 'none');
  assert.strictEqual(await page.evaluate(`getComputedStyle(document.getElementById('msgs')).display`), 'none');
  // 右側に Opus のパネル(作業記録の表示と入力欄)。左に画面
  assert.strictEqual(await page.evaluate(`!document.getElementById('mchat').hidden && !!document.querySelector('#mchat .mc-log') && !!document.querySelector('#mchat textarea') && document.getElementById('bpane').parentNode.id`), 'musel');
  const lr = await page.evaluate(`[document.getElementById('musel').getBoundingClientRect().right, document.getElementById('mchat').getBoundingClientRect().left]`);
  assert.ok(Math.abs(lr[0] - lr[1]) < 2, 'パネルが画面の右にない: ' + lr);
  const st = await (await fetch(srv.base + '/api/browser/status')).json();
  assert.deepStrictEqual(st.sites.filter(s => s.open).map(s => s.id), ['muse']);
  // 文字を打てる状態は、緑の枠と札で分かる。操作はまとめて送れる
  await page.send('Emulation.setFocusEmulationEnabled', { enabled: true }); // 画面なしのテスト用ブラウザでも、フォーカスの出来事が起きるように
  await page.evaluate(`document.getElementById('bkey').focus()`);
  assert.strictEqual(await page.evaluate(`document.getElementById('bview').classList.contains('typing') && document.getElementById('bfocus').textContent`), '⌨ 文字を入力できます');
  assert.strictEqual((await post('/api/browser/muse/input', { events: [{ t: 'mouse', type: 'move', x: 5, y: 5 }, { t: 'key', type: 'down', key: 'Shift' }, { t: 'key', type: 'up', key: 'Shift' }] })).ok, true);
  // 開いていたページを、この会話に覚える(次に開いたときの続き)
  const mid = await page.evaluate(`cur`);
  let saved = ''; for (let i = 0; i < 40 && !saved; i++) { await sleep(250); saved = (await (await fetch(srv.base + '/api/sessions/' + mid)).json()).museUrl; }
  assert.match(saved, /^https:\/\/muse\.ai\//);
  // 普通の会話を開くと、Muse の画面は片付く(ブラウザ本体は少しの間残る)
  const n = await post('/api/sessions', { name: '普通', tool: 'claude' });
  await page.evaluate(`refresh().then(() => openChat(${JSON.stringify(n.id)}))`);
  await page.waitFor(`!document.getElementById('app').classList.contains('muse') && document.getElementById('musebox').hidden && document.getElementById('bpane').hidden && document.getElementById('bpane').parentNode === document.body && !document.querySelector('#mchatin')`);
  assert.strictEqual(await page.evaluate(`getComputedStyle(document.getElementById('bar')).display !== 'none'`), true);
  assert.deepStrictEqual(page.errors, []);
});

test('Muse のログイン(Cookie)は専用のプロファイルに残り、閉じて開き直しても消えない。X とは混ざらない', { skip }, async t => {
  if (!net) return t.skip('muse.ai につながらない');
  await post('/api/browser/muse/close');
  await profileFree(path.join(srv.dir, 'data', 'browser-profile', 'muse')); // サーバー側の Chrome がプロファイルを放すまで待つ
  // コピーしたアプリの lib/browser.js を直接使う(サーバーと同じ data/browser-profile/muse を見る)
  const lib = require(path.join(srv.dir, 'lib', 'browser.js'));
  const ev = async (b, expr) => (await b.cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result.value;
  const ready = async b => { for (let i = 0; i < 100; i++) { try { if (await ev(b, `location.hostname === 'muse.ai' && document.readyState !== 'loading'`)) return; } catch {} await sleep(200); } throw new Error('muse.ai が開きません'); };
  try {
    let b = await lib.open('muse'); await ready(b);
    await ev(b, `document.cookie = 'cd_e2e=keep; max-age=3600; path=/; secure'`);
    lib.close('muse');
    b = await lib.open('muse'); await ready(b);
    assert.match(await ev(b, 'document.cookie'), /cd_e2e=keep/);
    lib.close('muse'); await lib.closeAllGraceful();
    assert.ok(require('fs').existsSync(path.join(srv.dir, 'data', 'browser-profile', 'muse')));
    assert.ok(!require('fs').existsSync(path.join(srv.dir, 'data', 'browser-profile', 'x')), 'X のプロファイルが作られている');
  } finally { lib.closeAll(); }
});
