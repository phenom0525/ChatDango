'use strict';
// E2E用の部品: リポジトリを一時フォルダへ写してサーバーを別ポートで起動し、画面なしのChrome/EdgeをCDPで操作する。
// 本物の data/ には触らない(写した先で新しい data/ ができる)。依存パッケージなし(Node 22+ の WebSocket と fetch を使う)。
const fs = require('fs'), os = require('os'), path = require('path'), net = require('net');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const sleep = ms => new Promise(r => setTimeout(r, ms));

const BROWSERS = [
  process.env.CHATDANGO_E2E_BROWSER,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
].filter(Boolean);
const findBrowser = () => BROWSERS.find(f => fs.existsSync(f));

const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.unref(); s.on('error', rej); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });

// data・.git・作業用の一時ファイルを除いて写す
function copyApp() {
  const dst = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-e2e-'));
  const skip = new Set(['data', '.git', 'node_modules', '.claude', 'test', 'docs']);
  for (const name of fs.readdirSync(ROOT)) {
    if (skip.has(name) || name.startsWith('_')) continue;
    fs.cpSync(path.join(ROOT, name), path.join(dst, name), { recursive: true });
  }
  return dst;
}

async function startServer() {
  const dir = copyApp(), port = await freePort();
  const proc = spawn(process.execPath, ['server.js'], { cwd: dir, env: { ...process.env, CHATDANGO_PORT: String(port), CHATDANGO_E2E: '1' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let log = ''; proc.stdout.on('data', d => log += d); proc.stderr.on('data', d => log += d);
  const base = 'http://127.0.0.1:' + port;
  for (let i = 0; i < 100; i++) {
    try { const r = await fetch(base + '/'); if (r.ok) break; } catch {}
    if (proc.exitCode != null) throw new Error('サーバーが起動しませんでした:\n' + log);
    await sleep(100);
  }
  return { dir, port, base, proc, log: () => log, async stop() { proc.kill(); await sleep(200); try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); } catch {} } };
}

async function launchBrowser() {
  const exe = findBrowser();
  if (!exe) return null;
  const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-e2e-prof-'));
  const proc = spawn(exe, ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + prof, '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--window-size=1280,900', 'about:blank'], { stdio: 'ignore', windowsHide: true });
  let port;
  for (let i = 0; i < 150 && !port; i++) { await sleep(100); try { port = fs.readFileSync(path.join(prof, 'DevToolsActivePort'), 'utf8').split('\n')[0]; } catch {} }
  if (!port) { proc.kill(); throw new Error('ブラウザのデバッグ用ポートが開きませんでした: ' + exe); }
  return { port, proc, async close() { proc.kill(); await sleep(300); try { fs.rmSync(prof, { recursive: true, force: true, maxRetries: 5 }); } catch {} } };
}

// 1つのタブを操作する小さなCDPクライアント
async function openPage(browser) {
  const list = await (await fetch(`http://127.0.0.1:${browser.port}/json/list`, { signal: AbortSignal.timeout(10000) })).json();
  const t = list.find(x => x.type === 'page');
  let id = 0; const pend = new Map(), errors = [], handlers = [];
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await withTimeout(new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error('CDP に接続できません')); }), 10000, 'CDP 接続');
  ws.onclose = () => { for (const p of pend.values()) p.j(new Error('CDP の接続が切れました')); pend.clear(); };
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id && pend.has(m.id)) { const p = pend.get(m.id); pend.delete(m.id); m.error ? p.j(new Error(m.error.message)) : p.r(m.result); return; }
    if (m.method === 'Runtime.exceptionThrown') errors.push((m.params.exceptionDetails.exception || {}).description || m.params.exceptionDetails.text);
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map(a => a.value ?? a.description).join(' '));
    for (const h of handlers) h(m);
  };
  // 1つの命令は 15 秒で諦める(ブラウザが固まってもテストが止まり続けない)
  const send = (method, params = {}) => withTimeout(new Promise((r, j) => {
    if (ws.readyState !== 1) return j(new Error('CDP の接続が閉じています'));
    const i = ++id; pend.set(i, { r, j }); ws.send(JSON.stringify({ id: i, method, params }));
  }), 15000, method);
  await send('Runtime.enable'); await send('Page.enable');
  const evaluate = async expr => {
    const res = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (res.exceptionDetails) throw new Error('evaluate: ' + ((res.exceptionDetails.exception || {}).description || res.exceptionDetails.text));
    return res.result.value;
  };
  const page = {
    send, evaluate, errors,
    async goto(url) {
      const loaded = new Promise(r => handlers.push(function h(m) { if (m.method === 'Page.loadEventFired') { handlers.splice(handlers.indexOf(h), 1); r(); } }));
      await send('Page.navigate', { url }); await withTimeout(loaded, 15000, '読み込み ' + url);
    },
    // 条件式が真になるまで待つ(既定5秒)
    async waitFor(expr, ms = 5000) {
      const end = Date.now() + ms; let v;
      while (Date.now() < end) { try { v = await evaluate(expr); if (v) return v; } catch {} await sleep(50); }
      throw new Error('待ちきれませんでした: ' + expr);
    },
    click: sel => evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});if(!e)throw new Error('無い: ${sel.replace(/'/g, '')}');e.click();return true})()`),
    // input/textarea に値を入れて input イベントを出す
    fill: (sel, v) => evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});e.focus();e.value=${JSON.stringify(v)};e.dispatchEvent(new Event('input',{bubbles:true}));return true})()`),
    key: (key, mods = {}) => evaluate(`(()=>{const t=document.activeElement||document.body;t.dispatchEvent(new KeyboardEvent('keydown',{key:${JSON.stringify(key)},ctrlKey:${!!mods.ctrl},shiftKey:${!!mods.shift},altKey:${!!mods.alt},metaKey:${!!mods.meta},bubbles:true,cancelable:true}));return true})()`),
    close() { ws.close(); },
  };
  return page;
}

function withTimeout(p, ms, what) {
  let t; return Promise.race([p, new Promise((_, j) => { t = setTimeout(() => j(new Error('時間切れ: ' + what)), ms); })]).finally(() => clearTimeout(t));
}

// ブラウザが無ければテストを飛ばす。CHATDANGO_E2E_REQUIRE=1(CI)のときは飛ばさずに失敗させる
function browserSkip() {
  const exe = findBrowser();
  if (exe) { if (!browserSkip.logged) { browserSkip.logged = true; console.log('E2E ブラウザ: ' + exe); } return false; }
  if (process.env.CHATDANGO_E2E_REQUIRE === '1') throw new Error('E2E 用の Chrome/Edge が見つかりません(CHATDANGO_E2E_REQUIRE=1)');
  return 'Chrome/Edge が見つからない';
}

module.exports = { browserSkip, startServer, launchBrowser, openPage, findBrowser, sleep };
