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
  // Meta の AI エージェント。ログイン画面は muse.ai の中(api.muse.ai は配下なので含まれる)。
  // 最初に Meta のアカウント確認(/aymh/redirect-cycle)で facebook → instagram → auth.meta.com を順に経由するので、その3ホストだけ足す。
  // facebook と instagram は、その確認のパス(/aymh/)だけを開ける(本体のサイトは見られない)
  { id: 'muse', name: 'Muse', home: 'https://muse.ai/', hosts: ['muse.ai', 'www.facebook.com', 'www.instagram.com', 'auth.meta.com'],
    paths: { 'www.facebook.com': ['/aymh/'], 'www.instagram.com': ['/aymh/'] } },
];
const LEGACY_SEEN = ['x', 'dmmfx']; // seeded を持たない古い設定ファイルが、最初から知っていた既定サイト

// 後から増えた既定サイトを、既存の設定ファイルに一度だけ足す。利用者が消したサイトは(seeded に残るので)戻さない
function mergeDefaults(raw) {
  const seeded = Array.isArray(raw.seeded) ? raw.seeded.filter(okId) : LEGACY_SEEN.slice();
  const sites = raw.sites.slice(); let changed = !Array.isArray(raw.seeded);
  for (const d of DEFAULT_SITES) {
    if (seeded.includes(d.id)) continue;
    seeded.push(d.id); changed = true;
    if (!sites.some(s => s && s.id === d.id)) sites.push({ ...d, hosts: d.hosts.slice() });
  }
  // 既定のままのサイト(ホストが同じ)に paths が無ければ足す。許可を狭めるだけで、広げはしない
  for (let i = 0; i < sites.length; i++) {
    const s = sites[i], d = s && DEFAULT_SITES.find(x => x.id === s.id);
    if (!d || !d.paths || s.paths || !Array.isArray(s.hosts) || s.hosts.join('|') !== d.hosts.join('|')) continue;
    sites[i] = { ...s, paths: JSON.parse(JSON.stringify(d.paths)) }; changed = true;
  }
  return { raw: { ...raw, sites, seeded }, changed };
}

const okId = s => typeof s === 'string' && /^[a-z0-9_-]{1,24}$/.test(s);
const okHost = h => typeof h === 'string' && /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/.test(h) && h.includes('.');

// 一時ファイルに書き終えてから置き換える(途中で失敗しても元の設定は残る)
function writeCfg(obj) {
  const tmp = CFG_F + '.tmp';
  try { fs.writeFileSync(tmp, JSON.stringify(obj, null, 1)); fs.renameSync(tmp, CFG_F); return true; } catch { try { fs.unlinkSync(tmp); } catch {} return false; }
}
function loadSites() {
  let raw = null;
  try { raw = JSON.parse(fs.readFileSync(CFG_F, 'utf8')); } catch {}
  if (!raw || !Array.isArray(raw.sites)) {
    if (!fs.existsSync(CFG_F)) { try { fs.mkdirSync(DATA, { recursive: true }); } catch {} writeCfg({ sites: DEFAULT_SITES, seeded: DEFAULT_SITES.map(d => d.id) }); } // 壊れたファイルは上書きしない(直せるように残す)
    return DEFAULT_SITES.map(x => ({ ...x }));
  }
  const m = mergeDefaults(raw);
  if (m.changed) { raw = m.raw; writeCfg(raw); } // 書けなくても、今回は足した一覧で動く(元のファイルは壊さない)
  const out = [];
  for (const s of raw.sites) {
    if (!s || !okId(s.id) || !Array.isArray(s.hosts)) continue;
    const hosts = s.hosts.map(h => String(h).toLowerCase()).filter(okHost);
    if (!hosts.length || out.some(o => o.id === s.id)) continue;
    let home = ''; try { const u = new URL(String(s.home || '')); if (u.protocol === 'https:' && hostAllowed(u.hostname, hosts)) home = u.href; } catch {}
    const paths = cleanPaths(s.paths, hosts);
    if (home && !urlAllowed(home, hosts, paths)) home = '';
    out.push({ id: s.id, name: String(s.name || s.id).slice(0, 40), home: home || 'https://' + hosts[0] + '/', hosts, paths });
  }
  return out;
}

// paths: { ホスト: ['/始まりのパス', …] }。書いたホスト(とその配下)は、そのパスで始まるURLだけ開ける
function cleanPaths(p, hosts) {
  const out = {};
  if (!p || typeof p !== 'object' || Array.isArray(p)) return out;
  for (const [h, list] of Object.entries(p)) {
    const host = String(h).toLowerCase();
    if (!okHost(host) || !hosts.includes(host) || !Array.isArray(list)) continue;
    const ok = list.map(String).filter(x => /^\/[\x21-\x7e]{0,200}$/.test(x));
    out[host] = ok.length ? ok : []; // 正しいパスが1つも無ければ、そのホストは開けない
  }
  return out;
}
// ホストが許可リストに合うか(完全一致か、その配下のサブドメイン)
function hostAllowed(host, hosts) {
  host = String(host || '').toLowerCase().replace(/\.$/, '');
  return hosts.some(h => host === h || host.endsWith('.' + h));
}
// 開いてよいURLか(https だけ。about:blank は初期画面なので許す)
function urlAllowed(url, hosts, paths) {
  if (url === 'about:blank') return true;
  let u; try { u = new URL(url); } catch { return false; }
  if (!(u.protocol === 'https:' && !u.username && !u.password && hostAllowed(u.hostname, hosts))) return false;
  if (!paths) return true;
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  for (const [h, list] of Object.entries(paths)) if (host === h || host.endsWith('.' + h)) return list.some(pre => u.pathname.startsWith(pre));
  return true;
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

const FPS_IDLE = 8, BOOST_MS = 2000; // 画面の流し方: ふだんは毎秒8枚まで。操作してから2秒は間引かない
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
const closing = new Map(); // サイトid -> 前のブラウザが終わるまでの Promise(同じプロファイルは同時に1つしか開けない)
// startUrl: 最初に開くページ(許可リストに合うときだけ。合わなければ最初のページ)
function open(siteId, startUrl) {
  if (opening.has(siteId)) return opening.get(siteId);
  const p = open1(siteId, startUrl).finally(() => opening.delete(siteId));
  opening.set(siteId, p); return p;
}
async function open1(siteId, startUrl) {
  const sites = loadSites(), site = sites.find(s => s.id === siteId);
  if (!site) throw new Error('そのサイトは許可リスト(data/browser.json)にありません');
  const have = inst.get(site.id); if (have && !have.cdp.closed) return have;
  if (have) { inst.delete(site.id); }
  const exe = chromePath(); if (!exe) throw new Error('Chrome(または Edge)が見つかりません');
  if (closing.has(site.id)) await Promise.race([closing.get(site.id).done, sleep(8000)]); // 閉じた直後に開き直すとき、前のが終わるのを待つ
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
    await setup(b, startUrl);
  } catch (e) { killTree(proc); try { b.cdp && b.cdp.close(); b.bcdp && b.bcdp.close(); } catch {} throw e; }
  b.cdp.onclose = () => { if (inst.get(site.id) === b) inst.delete(site.id); emit(b, 'exit', '1'); for (const r of b.subs) { try { r.end(); } catch {} } b.subs.clear(); killTree(proc); try { b.bcdp.close(); } catch {} };
  proc.on('exit', () => { try { b.cdp.close(); } catch {} });
  inst.set(site.id, b);
  armIdle(b);
  return b;
}

async function setup(b, startUrl) {
  const hosts = b.site.hosts, c = b.cdp;
  // 1. 本体フレームの移動を、許可リストで止める(リダイレクト・JSの移動・フォーム送信も、ここを通る)
  let main = '';
  c.sub('Fetch.requestPaused', async p => {
    let ok = true;
    if (p.resourceType === 'Document' && (!p.frameId || !main || p.frameId === main)) ok = urlAllowed(p.request.url, hosts, b.site.paths);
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
  // 画面なしのChromeは「窓が前に出ていない」扱いで、入力欄のカーソルが出ない・フォーカスの反応が鈍いことがある。常に前にある扱いにする
  try { await c.send('Emulation.setFocusEmulationEnabled', { enabled: true }); } catch {}
  // 画面なしのChromeは名乗りに "Headless" が入り、サイトに断られることがある。人が普通のChromeで見るのと同じ名乗りにする
  try { const ua = (await b.bcdp.send('Browser.getVersion')).userAgent.replace('HeadlessChrome', 'Chrome'); await c.send('Emulation.setUserAgentOverride', { userAgent: ua }); } catch {}
  // 2. 別のタブ(ポップアップ)は開かせない。許可サイトなら、同じ画面で開く
  b.bcdp.sub('Target.targetCreated', async p => {
    const t = p.targetInfo; if (!t || t.type !== 'page' || t.targetId === b.pageId) return;
    try { await b.bcdp.send('Target.closeTarget', { targetId: t.targetId }); } catch {}
    if (t.url && urlAllowed(t.url, hosts, b.site.paths) && t.url !== 'about:blank') c.send('Page.navigate', { url: t.url }).catch(() => {});
  });
  await b.bcdp.send('Target.setDiscoverTargets', { discover: true });
  // 3. ダウンロードは受け取らない
  try { await b.bcdp.send('Browser.setDownloadBehavior', { behavior: 'deny' }); } catch {}
  // 4. 画面を流す
  // 動き続けるページ(Muse など)は、毎秒20枚以上を流し続けて、見ている側のブラウザとこのChromeの両方で CPU を食う。
  // 次の1枚を受け取る合図(Ack)を遅らせて、ふだんは毎秒 FPS_IDLE 枚に抑える。人が操作した直後の少しの間だけは間引かない(打った文字がすぐ見える)
  c.sub('Page.screencastFrame', p => {
    b.frame = p.data; emit(b, '', p.data);
    const ack = () => { b.ackT = null; b.ackNow = null; c.send('Page.screencastFrameAck', { sessionId: p.sessionId }).catch(() => {}); };
    const gap = Date.now() - (b.lastInput || 0) < BOOST_MS ? 0 : b.subs.size ? 1000 / FPS_IDLE : 1000;
    if (!gap) return ack();
    b.ackNow = ack; b.ackT = setTimeout(ack, gap);
  });
  c.sub('Page.frameNavigated', p => { if (!p.frame.parentId) { if (!/^chrome-error:/.test(p.frame.url)) b.blocked = ''; b.url = p.frame.url; emit(b, 'state', stateOf(b)); setTimeout(() => refreshState(b), 600); } });
  // 画面の切り替えだけで中身を書き換えるサイト(Muse など)は、文書の移動が起きないので、こちらでURLを拾う
  c.sub('Page.navigatedWithinDocument', p => { if (!main || p.frameId === main) { b.url = p.url; emit(b, 'state', stateOf(b)); setTimeout(() => refreshState(b), 600); } });
  c.sub('Page.loadEventFired', () => refreshState(b));
  await c.send('Page.startScreencast', { format: 'jpeg', quality: 55, maxWidth: VIEW.w, maxHeight: VIEW.h, everyNthFrame: 1 }); // 打った文字がすぐ見えるよう、間引かない(変化が無いときは送られない)
  await fire(c, 'Page.navigate', { url: startUrl && urlAllowed(startUrl, hosts, b.site.paths) && startUrl !== 'about:blank' ? startUrl : b.site.home });
}
// 画面の移動は、読み込みの完了までは待たない(サイトが遅くても操作を止めない)
const fire = (c, method, params) => Promise.race([c.send(method, params), sleep(4000).then(() => ({}))]).catch(() => ({}));

// 人の操作の直後は、画面を間引かずに流す(待たせている1枚の合図もすぐ送る)
function boost(b) { b.lastInput = Date.now(); if (b.ackT) { clearTimeout(b.ackT); const f = b.ackNow; if (f) f(); } }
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
  boost(b);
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
  const c = b.cdp; boost(b);
  if (o && o.url) {
    let url = String(o.url).trim(); if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) url = 'https://' + url;
    if (!urlAllowed(url, b.site.hosts, b.site.paths)) throw new Error('許可リストにないサイトです(' + b.site.hosts.join(', ') + ' だけ開けます)');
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
  if (b.proc && b.proc.exitCode === null) {
    const done = new Promise(r => b.proc.once('exit', r)).then(() => sleep(300)).finally(() => { if (closing.get(id) && closing.get(id).done === done) closing.delete(id); });
    closing.set(id, { done, proc: b.proc });
  }
  // 普通に終了させる(Cookie などのログイン情報をディスクに書いてから終わる)。強制終了だと、直前のログインが消えることがある
  // 3秒で終わらなければ強制終了する
  const p = b.proc, hard = setTimeout(() => killTree(p), 3000);
  if (p) p.once('exit', () => clearTimeout(hard)); else clearTimeout(hard);
  // 見ている画面には終了を伝える(ここでは強制終了しない)
  b.cdp.onclose = () => { emit(b, 'exit', '1'); for (const r of b.subs) { try { r.end(); } catch {} } b.subs.clear(); };
  const done = () => { try { b.cdp.close(); } catch {} try { b.bcdp.close(); } catch {} };
  if (b.bcdp && !b.bcdp.closed) b.bcdp.send('Browser.close').catch(() => {}).finally(done); else { done(); killTree(p); }
  return true;
}
// サーバー終了時: 待てないので、終了の合図を送ってから強制終了する
// 再起動・Ctrl+C のとき: 全部を普通に閉じて、終わるまで(最大3.5秒)待つ
// 閉じている途中のもの(× を押した直後など)も待つ。待ちきれなければ強制終了
function closeAllGraceful() {
  for (const id of [...inst.keys()]) close(id);
  const left = [...closing.values()];
  return Promise.race([Promise.all(left.map(c => c.done)), sleep(3500)]).then(() => { for (const c of left) killTree(c.proc); });
}
const closeAll = () => {
  for (const [id, b] of [...inst]) { try { b.bcdp.ws.send(JSON.stringify({ id: 999999, method: 'Browser.close' })); } catch {} inst.delete(id); clearTimeout(b.idle); killTree(b.proc); }
  for (const c of closing.values()) killTree(c.proc);
};
const list = () => loadSites().map(s => ({ id: s.id, name: s.name, hosts: s.hosts, home: s.home, open: inst.has(s.id) }));

// まとめて届いた操作を順に流す(1文字ごとに往復しないため)。最大200件
async function inputMany(id, list) {
  if (!inst.get(id) || !Array.isArray(list)) return false;
  for (const e of list.slice(0, 200)) { try { await input(id, e); } catch {} }
  return true;
}

module.exports = { inputMany, cleanPaths, closeAllGraceful, mergeDefaults, DEFAULT_SITES, available, list, open, attach, input, nav, snapshot, close, closeAll, hostAllowed, urlAllowed, loadSites, _inst: inst };
