'use strict';
// 内蔵ブラウザ(任意機能)。許可したサイトだけを、専用のプロファイルで開く。lib/browser.js と public/browser を消せば元へ戻る。
// 安全の考え方:
//  - 開けるのは data/browser.json の hosts に載っているサイトだけ(本体フレームの移動を、Chromeの手前で止める)
//  - サイトごとに別プロファイル(ログインを混ぜない)。ログインは人が画面で行い、入力はAIに渡さない
//  - AIはこのブラウザを操作できない。人が「AIに聞く」を押したときだけ、ページの内容を「信用できない文章」として渡す(server.js側)
const fs = require('fs');
const path = require('path');
const http = require('http');
const cp = require('child_process');

const DATA = path.join(__dirname, '..', 'data');
const CFG_F = path.join(DATA, 'browser.json');
const VIEW = { w: 1280, h: 800 };
const IDLE_MS = 10 * 60 * 1000; // 見ている人がいなくなって10分で閉じる(ログインはプロファイルに残る)

const DEFAULT_SITES = [
  { id: 'x', name: 'X', home: 'https://x.com/home', hosts: ['x.com', 'twitter.com'] },
  { id: 'dmmfx', name: 'DMM FX', home: 'https://fx.dmm.com/', hosts: ['fx.dmm.com', 'accounts.dmm.com'] },
];

const okId = s => typeof s === 'string' && /^[a-z0-9_-]{1,24}$/.test(s);
const okHost = h => typeof h === 'string' && /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/.test(h) && h.includes('.');

function loadSites() {
  let raw = null;
  try { raw = JSON.parse(fs.readFileSync(CFG_F, 'utf8')); } catch {}
  if (!raw || !Array.isArray(raw.sites)) {
    try { fs.mkdirSync(DATA, { recursive: true }); fs.writeFileSync(CFG_F, JSON.stringify({ sites: DEFAULT_SITES }, null, 1)); } catch {}
    return DEFAULT_SITES.map(x => ({ ...x }));
  }
  const out = [];
  for (const s of raw.sites) {
    if (!s || !okId(s.id) || !Array.isArray(s.hosts)) continue;
    const hosts = s.hosts.map(h => String(h).toLowerCase()).filter(okHost);
    if (!hosts.length || out.some(o => o.id === s.id)) continue;
    let home = ''; try { const u = new URL(String(s.home || '')); if (u.protocol === 'https:' && hostAllowed(u.hostname, hosts)) home = u.href; } catch {}
    out.push({ id: s.id, name: String(s.name || s.id).slice(0, 40), home: home || 'https://' + hosts[0] + '/', hosts });
  }
  return out;
}

// ホストが許可リストに合うか(完全一致か、その配下のサブドメイン)
function hostAllowed(host, hosts) {
  host = String(host || '').toLowerCase().replace(/\.$/, '');
  return hosts.some(h => host === h || host.endsWith('.' + h));
}
// 開いてよいURLか(https だけ。about:blank は初期画面なので許す)
function urlAllowed(url, hosts) {
  if (url === 'about:blank') return true;
  let u; try { u = new URL(url); } catch { return false; }
  return u.protocol === 'https:' && !u.username && !u.password && hostAllowed(u.hostname, hosts);
}

function chromePath() {
  const pf = process.env.ProgramFiles || 'C:\\Program Files', pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', la = process.env.LOCALAPPDATA || '';
  for (const p of [pf + '\\Google\\Chrome\\Application\\chrome.exe', pf86 + '\\Google\\Chrome\\Application\\chrome.exe', la + '\\Google\\Chrome\\Application\\chrome.exe', pf86 + '\\Microsoft\\Edge\\Application\\msedge.exe', pf + '\\Microsoft\\Edge\\Application\\msedge.exe']) {
    try { if (p && fs.statSync(p).isFile()) return p; } catch {}
  }
  return '';
}
const available = () => typeof WebSocket === 'function' && !!chromePath();

// ---- DevTools Protocol(WebSocketで話す。Node標準のWebSocketだけで足りる) ----
class Cdp {
  constructor(url) {
    this.id = 0; this.pending = new Map(); this.on = new Map(); this.closed = false;
    this.ready = new Promise((ok, ng) => {
      this.ws = new WebSocket(url);
      this.ws.onopen = () => ok();
      this.ws.onerror = () => ng(new Error('ブラウザに接続できませんでした'));
    });
    this.ws.onmessage = ev => {
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (m.id && this.pending.has(m.id)) { const p = this.pending.get(m.id); this.pending.delete(m.id); clearTimeout(p.t); m.error ? p.ng(new Error(m.error.message || 'CDP error')) : p.ok(m.result || {}); }
      else if (m.method) for (const f of this.on.get(m.method) || []) { try { f(m.params || {}); } catch {} }
    };
    this.ws.onclose = () => { this.closed = true; for (const p of this.pending.values()) { clearTimeout(p.t); p.ng(new Error('closed')); } this.pending.clear(); (this.onclose || (() => {}))(); };
  }
  send(method, params) {
    return new Promise((ok, ng) => {
      if (this.closed) return ng(new Error('closed'));
      const id = ++this.id, t = setTimeout(() => { this.pending.delete(id); ng(new Error('timeout ' + method)); }, 60000);
      this.pending.set(id, { ok, ng, t });
      try { this.ws.send(JSON.stringify({ id, method, params: params || {} })); } catch (e) { clearTimeout(t); this.pending.delete(id); ng(e); }
    });
  }
  sub(method, f) { (this.on.get(method) || this.on.set(method, []).get(method)).push(f); }
  close() { try { this.ws.close(); } catch {} }
}

const getJson = (port, p) => new Promise((ok, ng) => {
  const r = http.get({ host: '127.0.0.1', port, path: p, timeout: 15000 }, res => { let b = ''; res.on('data', d => b += d); res.on('end', () => { try { ok(JSON.parse(b)); } catch (e) { ng(e); } }); });
  r.on('error', ng); r.on('timeout', () => { r.destroy(); ng(new Error('timeout')); });
});
const sleep = ms => new Promise(r => setTimeout(r, ms));

const inst = new Map(); // サイトid -> { site, proc, cdp, bcdp, subs, frame, url, title, idle }

async function waitPort(dir, proc) {
  const f = path.join(dir, 'DevToolsActivePort');
  try { fs.unlinkSync(f); } catch {}
  for (let i = 0; i < 80; i++) {
    if (proc.exitCode !== null) throw new Error('ブラウザが起動しませんでした');
    try { const n = parseInt(fs.readFileSync(f, 'utf8').split(/\r?\n/)[0], 10); if (n > 0) return n; } catch {}
    await sleep(150);
  }
  throw new Error('ブラウザの起動がタイムアウトしました');
}

function killTree(proc) {
  if (!proc || proc.exitCode !== null) return;
  try { cp.execFile('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true }, () => {}); } catch { try { proc.kill(); } catch {} }
}

function emit(b, ev, data) {
  const m = (ev ? 'event: ' + ev + '\n' : '') + 'data: ' + data + '\n\n';
  for (const r of b.subs) { try { r.write(m); } catch {} }
}
const stateOf = b => JSON.stringify({ url: b.url || '', title: b.title || '', blocked: b.blocked || '' });

async function refreshState(b) {
  try {
    const r = await b.cdp.send('Runtime.evaluate', { expression: 'JSON.stringify({u:location.href,t:document.title})', returnByValue: true });
    const v = JSON.parse(r.result.value); b.url = v.u; b.title = v.t; emit(b, 'state', stateOf(b));
  } catch {}
}

const opening = new Map(); // 同じサイトを同時に二重で起動しない
function open(siteId) {
  if (opening.has(siteId)) return opening.get(siteId);
  const p = open1(siteId).finally(() => opening.delete(siteId));
  opening.set(siteId, p); return p;
}
async function open1(siteId) {
  const sites = loadSites(), site = sites.find(s => s.id === siteId);
  if (!site) throw new Error('そのサイトは許可リスト(data/browser.json)にありません');
  const have = inst.get(site.id); if (have && !have.cdp.closed) return have;
  if (have) { inst.delete(site.id); }
  const exe = chromePath(); if (!exe) throw new Error('Chrome(または Edge)が見つかりません');
  const dir = path.join(DATA, 'browser-profile', site.id);
  fs.mkdirSync(dir, { recursive: true });
  const proc = cp.spawn(exe, [
    '--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + dir,
    '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-sync', '--disable-component-update',
    '--disable-features=Translate,MediaRouter', '--window-size=' + VIEW.w + ',' + VIEW.h, 'about:blank',
  ], { windowsHide: true, stdio: 'ignore' });
  proc.on('error', () => {});
  const b = { site, proc, subs: new Set(), url: '', title: '', blocked: '', idle: null, frame: '' };
  try {
    const port = await waitPort(dir, proc);
    const ver = await getJson(port, '/json/version');
    let page = null;
    for (let i = 0; i < 20 && !page; i++) { page = (await getJson(port, '/json/list')).find(t => t.type === 'page'); if (!page) await sleep(150); }
    if (!page) throw new Error('ブラウザの画面が見つかりません');
    b.pageId = page.id;
    b.cdp = new Cdp(page.webSocketDebuggerUrl); await b.cdp.ready;
    b.bcdp = new Cdp(ver.webSocketDebuggerUrl); await b.bcdp.ready;
    await setup(b);
  } catch (e) { killTree(proc); try { b.cdp && b.cdp.close(); b.bcdp && b.bcdp.close(); } catch {} throw e; }
  b.cdp.onclose = () => { if (inst.get(site.id) === b) inst.delete(site.id); emit(b, 'exit', '1'); for (const r of b.subs) { try { r.end(); } catch {} } b.subs.clear(); killTree(proc); try { b.bcdp.close(); } catch {} };
  proc.on('exit', () => { try { b.cdp.close(); } catch {} });
  inst.set(site.id, b);
  armIdle(b);
  return b;
}

async function setup(b) {
  const hosts = b.site.hosts, c = b.cdp;
  // 1. 本体フレームの移動を、許可リストで止める(リダイレクト・JSの移動・フォーム送信も、ここを通る)
  let main = '';
  c.sub('Fetch.requestPaused', async p => {
    let ok = true;
    if (p.resourceType === 'Document' && (!p.frameId || !main || p.frameId === main)) ok = urlAllowed(p.request.url, hosts);
    else { try { const u = new URL(p.request.url); ok = u.protocol === 'https:' || u.protocol === 'http:' || u.protocol === 'data:' || u.protocol === 'blob:' || u.protocol === 'wss:' || u.protocol === 'ws:'; } catch { ok = false; } }
    try {
      if (ok) await c.send('Fetch.continueRequest', { requestId: p.requestId });
      else { b.blocked = p.request.url.slice(0, 300); emit(b, 'state', stateOf(b)); await c.send('Fetch.failRequest', { requestId: p.requestId, errorReason: 'BlockedByClient' }); }
    } catch {}
  });
  await c.send('Page.enable'); await c.send('Runtime.enable');
  try { main = (await c.send('Page.getFrameTree')).frameTree.frame.id; } catch {}
  await c.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
  await c.send('Emulation.setDeviceMetricsOverride', { width: VIEW.w, height: VIEW.h, deviceScaleFactor: 1, mobile: false });
  // 画面なしのChromeは名乗りに "Headless" が入り、サイトに断られることがある。人が普通のChromeで見るのと同じ名乗りにする
  try { const ua = (await b.bcdp.send('Browser.getVersion')).userAgent.replace('HeadlessChrome', 'Chrome'); await c.send('Emulation.setUserAgentOverride', { userAgent: ua }); } catch {}
  // 2. 別のタブ(ポップアップ)は開かせない。許可サイトなら、同じ画面で開く
  b.bcdp.sub('Target.targetCreated', async p => {
    const t = p.targetInfo; if (!t || t.type !== 'page' || t.targetId === b.pageId) return;
    try { await b.bcdp.send('Target.closeTarget', { targetId: t.targetId }); } catch {}
    if (t.url && urlAllowed(t.url, hosts) && t.url !== 'about:blank') c.send('Page.navigate', { url: t.url }).catch(() => {});
  });
  await b.bcdp.send('Target.setDiscoverTargets', { discover: true });
  // 3. ダウンロードは受け取らない
  try { await b.bcdp.send('Browser.setDownloadBehavior', { behavior: 'deny' }); } catch {}
  // 4. 画面を流す
  c.sub('Page.screencastFrame', p => { b.frame = p.data; emit(b, '', p.data); c.send('Page.screencastFrameAck', { sessionId: p.sessionId }).catch(() => {}); });
  c.sub('Page.frameNavigated', p => { if (!p.frame.parentId) { if (!/^chrome-error:/.test(p.frame.url)) b.blocked = ''; b.url = p.frame.url; emit(b, 'state', stateOf(b)); setTimeout(() => refreshState(b), 600); } });
  c.sub('Page.loadEventFired', () => refreshState(b));
  await c.send('Page.startScreencast', { format: 'jpeg', quality: 55, maxWidth: VIEW.w, maxHeight: VIEW.h, everyNthFrame: 3 });
  await fire(c, 'Page.navigate', { url: b.site.home });
}
// 画面の移動は、読み込みの完了までは待たない(サイトが遅くても操作を止めない)
const fire = (c, method, params) => Promise.race([c.send(method, params), sleep(4000).then(() => ({}))]).catch(() => ({}));

function armIdle(b) { clearTimeout(b.idle); if (b.subs.size === 0) b.idle = setTimeout(() => close(b.site.id), IDLE_MS); }

function attach(id, res) {
  const b = inst.get(id); if (!b) return false;
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  res.write('retry: 1500\n\n');
  res.write('event: state\ndata: ' + stateOf(b) + '\n\n');
  if (b.frame) res.write('data: ' + b.frame + '\n\n');
  b.subs.add(res); clearTimeout(b.idle);
  res.on('close', () => { b.subs.delete(res); armIdle(b); });
  return true;
}

const KEYS = { Enter: 13, Backspace: 8, Tab: 9, Escape: 27, Delete: 46, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Home: 36, End: 35, PageUp: 33, PageDown: 34 };
const num = (v, lo, hi) => Math.min(hi, Math.max(lo, Number(v) || 0));

// 人の操作(クリック・キー入力・貼り付け)だけを受け付ける。ここから入る内容はAIには渡さない(パスワード等が混ざるため、記録もしない)
async function input(id, e) {
  const b = inst.get(id); if (!b || !e || typeof e !== 'object') return false;
  const c = b.cdp, mod = (e.alt ? 1 : 0) | (e.ctrl ? 2 : 0) | (e.meta ? 4 : 0) | (e.shift ? 8 : 0);
  if (e.t === 'mouse') {
    const type = { move: 'mouseMoved', down: 'mousePressed', up: 'mouseReleased', wheel: 'mouseWheel' }[e.type]; if (!type) return false;
    const btn = e.button === 2 ? 'right' : e.button === 1 ? 'middle' : (type === 'mouseMoved' || type === 'mouseWheel' ? 'none' : 'left');
    await c.send('Input.dispatchMouseEvent', { type, x: num(e.x, 0, VIEW.w), y: num(e.y, 0, VIEW.h), button: btn, buttons: type === 'mousePressed' ? 1 : 0, clickCount: type === 'mouseMoved' || type === 'mouseWheel' ? 0 : 1, deltaX: num(e.dx, -2000, 2000), deltaY: num(e.dy, -2000, 2000), modifiers: mod });
    return true;
  }
  if (e.t === 'key') {
    const key = String(e.key || '').slice(0, 20); if (!key) return false;
    const vk = KEYS[key], printable = key.length === 1 && !e.ctrl && !e.meta;
    if (e.type === 'up') { await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: String(e.code || '').slice(0, 20), windowsVirtualKeyCode: vk || 0, modifiers: mod }); return true; }
    await c.send('Input.dispatchKeyEvent', { type: printable || key === 'Enter' ? 'keyDown' : 'rawKeyDown', key, code: String(e.code || '').slice(0, 20), windowsVirtualKeyCode: vk || (key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0), text: printable ? key : key === 'Enter' ? '\r' : undefined, modifiers: mod });
    return true;
  }
  if (e.t === 'text') { const t = String(e.text || '').slice(0, 5000); if (t) await c.send('Input.insertText', { text: t }); return true; }
  return false;
}

// 画面の移動(アドレス・戻る・進む・再読み込み)。許可リストにないURLは開かない
async function nav(id, o) {
  const b = inst.get(id); if (!b) throw new Error('ブラウザが開いていません');
  const c = b.cdp;
  if (o && o.url) {
    let url = String(o.url).trim(); if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) url = 'https://' + url;
    if (!urlAllowed(url, b.site.hosts)) throw new Error('許可リストにないサイトです(' + b.site.hosts.join(', ') + ' だけ開けます)');
    await fire(c, 'Page.navigate', { url }); return true;
  }
  if (o && o.action === 'reload') { await fire(c, 'Page.reload'); return true; }
  if (o && (o.action === 'back' || o.action === 'forward')) {
    const h = await c.send('Page.getNavigationHistory'), i = h.currentIndex + (o.action === 'back' ? -1 : 1), e = h.entries[i];
    if (e) await fire(c, 'Page.navigateToHistoryEntry', { entryId: e.id }); return true;
  }
  if (o && o.action === 'home') { await fire(c, 'Page.navigate', { url: b.site.home }); return true; }
  throw new Error('不明な操作です');
}

// AIに渡すための、いまのページの内容。人が「AIに聞く」を押したときだけ呼ばれる
async function snapshot(id, { shot = true, max = 20000 } = {}) {
  const b = inst.get(id); if (!b) throw new Error('ブラウザが開いていません');
  await refreshState(b);
  const r = await b.cdp.send('Runtime.evaluate', { expression: '(document.body&&document.body.innerText)||""', returnByValue: true });
  let text = String((r.result && r.result.value) || '').replace(/\n{3,}/g, '\n\n').trim();
  const cut = text.length > max; if (cut) text = text.slice(0, max);
  let jpeg = null;
  if (shot) { try { jpeg = Buffer.from((await b.cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 70 })).data, 'base64'); } catch {} }
  return { site: b.site.name, url: b.url, title: b.title, text, cut, jpeg };
}

function close(id) {
  const b = inst.get(id); if (!b) return false;
  clearTimeout(b.idle); inst.delete(id);
  try { b.cdp.close(); } catch {} try { b.bcdp.close(); } catch {} killTree(b.proc);
  return true;
}
const closeAll = () => { for (const id of [...inst.keys()]) close(id); };
const list = () => loadSites().map(s => ({ id: s.id, name: s.name, hosts: s.hosts, home: s.home, open: inst.has(s.id) }));

module.exports = { available, list, open, attach, input, nav, snapshot, close, closeAll, hostAllowed, urlAllowed, loadSites, _inst: inst };
