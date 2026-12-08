'use strict';
// E2E: Ctrl+K パレット・送った文の呼び戻し(↑)・Alt+↑↓ での会話移動
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const { startServer, launchBrowser, openPage, browserSkip } = require('./harness');

const skip = browserSkip();
let srv, br, page;
const ids = {};

test.before(async () => {
  if (skip) return;
  srv = await startServer();
  // 会話を3つ API で作る(AI は起動しない)
  for (const name of ['りんごの会話', 'みかんの会話', 'ぶどうの会話']) {
    const r = await (await fetch(srv.base + '/api/sessions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, cwd: os.tmpdir(), tool: 'claude' }) })).json();
    ids[name] = r.id || (r.summary && r.summary.id);
  }
  br = await launchBrowser();
  page = await openPage(br);
  await page.goto(srv.base + '/');
  await page.waitFor(`document.querySelectorAll('#list .item').length >= 3 && typeof openPalette === 'function'`);
});
test.after(async () => { try { page && page.close(); } catch {} if (br) await br.close(); if (srv) await srv.stop(); });

const palOpen = `document.getElementById('pal').open`;
const palTexts = `[...document.querySelectorAll('#pal .pi .pt')].map(e => e.textContent)`;

test('Ctrl+K でパレットが開き、名前で絞って Enter で会話が開く', { skip }, async () => {
  await page.evaluate(`document.body.focus()`);
  await page.key('k', { ctrl: true });
  await page.waitFor(palOpen);
  await page.fill('#pal input', 'みかん');
  const t = await page.waitFor(`(${palTexts}).length && ${palTexts}`);
  assert.ok(t[0].includes('みかんの会話'), JSON.stringify(t));
  await page.evaluate(`document.querySelector('#pal input').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))`);
  await page.waitFor(`!${palOpen} && document.getElementById('hn').textContent.includes('みかんの会話')`);
});

test('「>」で始めると操作だけが出て、実行できる(設定を開く)', { skip }, async () => {
  await page.key('k', { ctrl: true });
  await page.waitFor(palOpen);
  await page.fill('#pal input', '>設定を開く');
  const t = await page.waitFor(`(${palTexts}).length && ${palTexts}`);
  assert.ok(t.every(x => !x.includes('の会話')), '会話が混ざっている: ' + JSON.stringify(t));
  await page.evaluate(`document.querySelector('#pal input').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))`);
  await page.waitFor(`document.getElementById('sdlg').open`);
  await page.evaluate(`document.getElementById('sdlg').close()`);
});

test('よく開く会話がパレットの上に来る', { skip }, async () => {
  await page.evaluate(`localStorage.setItem('pal.freq', JSON.stringify({ ${JSON.stringify(ids['ぶどうの会話'])}: { n: 50, t: Date.now() } }))`);
  await page.evaluate(`openChat(${JSON.stringify(ids['りんごの会話'])})`);
  await page.waitFor(`document.getElementById('hn').textContent.includes('りんごの会話')`);
  await page.key('k', { ctrl: true });
  await page.waitFor(palOpen);
  const t = await page.waitFor(`(${palTexts}).length && ${palTexts}`);
  assert.ok(t[0].includes('ぶどうの会話'), JSON.stringify(t));
  await page.evaluate(`document.getElementById('pal').close()`);
});

test('入力欄が空のとき ↑ で前に送った文が戻り、↓ で空に戻る。書きかけの文は壊さない', { skip }, async () => {
  const sid = ids['りんごの会話'];
  await page.evaluate(`histPush(${JSON.stringify(sid)}, '一つ目の指示'); histPush(${JSON.stringify(sid)}, '二つ目の指示')`);
  const up = `document.getElementById('inp').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowUp',bubbles:true,cancelable:true}))`;
  const down = `document.getElementById('inp').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true}))`;
  const val = `document.getElementById('inp').value`;
  await page.evaluate(`document.getElementById('inp').focus(); document.getElementById('inp').value = ''`);
  await page.evaluate(up); assert.strictEqual(await page.evaluate(val), '二つ目の指示');
  await page.evaluate(up); assert.strictEqual(await page.evaluate(val), '一つ目の指示');
  await page.evaluate(`document.getElementById('inp').setSelectionRange(${'一つ目の指示'.length}, ${'一つ目の指示'.length})`);
  await page.evaluate(down); assert.strictEqual(await page.evaluate(val), '二つ目の指示');
  await page.evaluate(`document.getElementById('inp').setSelectionRange(99, 99)`);
  await page.evaluate(down); assert.strictEqual(await page.evaluate(val), '');
  await page.fill('#inp', '書きかけ');
  await page.evaluate(up); assert.strictEqual(await page.evaluate(val), '書きかけ');
  await page.fill('#inp', '');
});

test('Alt+↓ / Alt+↑ で一覧の隣の会話へ移る', { skip }, async () => {
  const order = await page.evaluate(`[...document.querySelectorAll('#list .item[data-sid]')].map(e => e.dataset.sid)`);
  const now = await page.evaluate(`cur`);
  const i = order.indexOf(now);
  await page.evaluate(`document.body.focus()`);
  await page.key('ArrowDown', { alt: true });
  const next = order[(i + 1) % order.length];
  await page.waitFor(`cur === ${JSON.stringify(next)}`);
  await page.key('ArrowUp', { alt: true });
  await page.waitFor(`cur === ${JSON.stringify(now)}`);
  assert.deepStrictEqual(page.errors, []);
});
