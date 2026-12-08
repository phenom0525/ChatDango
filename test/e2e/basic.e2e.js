'use strict';
// E2E: 画面を開いて、会話の作成・検索・設定などの基本操作が動くかを本物のブラウザで確かめる
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const { startServer, launchBrowser, openPage, findBrowser, browserSkip } = require("./harness");

const skip = browserSkip(), noBrowser = !!skip;
let srv, br, page;

test.before(async () => {
  if (noBrowser) return;
  srv = await startServer();
  br = await launchBrowser();
  page = await openPage(br);
  await page.goto(srv.base + '/');
  await page.waitFor(`document.getElementById('list') && document.getElementById('new')`);
});
test.after(async () => { try { page && page.close(); } catch {} if (br) await br.close(); if (srv) await srv.stop(); });


test('画面が開き、スクリプトのエラーが出ない', { skip }, async () => {
  assert.strictEqual(await page.evaluate('document.title.length > 0'), true);
  assert.deepStrictEqual(page.errors, []);
});

test('API: モデル一覧が返る', { skip }, async () => {
  const m = await (await fetch(srv.base + '/api/models')).json();
  assert.ok(Array.isArray(m.claude) && m.claude.length > 0, JSON.stringify(m).slice(0, 200));
});

test('新しい会話をダイアログから作ると、一覧に出て開ける', { skip }, async () => {
  await page.click('#new');
  await page.waitFor(`document.getElementById('dlg').open`);
  await page.fill('#f-name', 'E2Eテスト会話');
  await page.fill('#f-cwd', os.tmpdir());
  await page.click('#dok');
  await page.waitFor(`[...document.querySelectorAll('#list *')].some(e => e.textContent.trim() === 'E2Eテスト会話')`);
  await page.waitFor(`document.getElementById('hn') && document.getElementById('hn').textContent.includes('E2Eテスト会話')`);
  assert.deepStrictEqual(page.errors, []);
});

test('一覧の検索で絞り込める', { skip }, async () => {
  await page.fill('#q', 'ぜったいに無い名前xyz');
  await page.waitFor(`![...document.querySelectorAll('#list *')].some(e => e.textContent.trim() === 'E2Eテスト会話')`);
  await page.fill('#q', 'E2E');
  await page.waitFor(`[...document.querySelectorAll('#list *')].some(e => e.textContent.trim() === 'E2Eテスト会話')`);
  await page.fill('#q', '');
});

test('設定ダイアログが開いて閉じられる', { skip }, async () => {
  await page.click('#setbtn');
  await page.waitFor(`document.getElementById('sdlg').open`);
  await page.evaluate(`document.getElementById('sdlg').close()`);
  assert.deepStrictEqual(page.errors, []);
});
