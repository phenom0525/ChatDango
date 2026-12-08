const test = require('node:test');
const assert = require('node:assert');
const { hostAllowed, urlAllowed, mergeDefaults, cleanPaths, DEFAULT_SITES } = require('../lib/browser');

const hosts = ['x.com', 'twitter.com'];

test('許可リストは、完全一致とサブドメインだけを通す', () => {
  assert.ok(hostAllowed('x.com', hosts));
  assert.ok(hostAllowed('mobile.x.com', hosts));
  assert.ok(hostAllowed('X.COM.', hosts));
  assert.ok(!hostAllowed('evilx.com', hosts));
  assert.ok(!hostAllowed('x.com.evil.example', hosts));
  assert.ok(!hostAllowed('', hosts));
});

test('開けるのは https だけ。他の形式・ID入りURLは断る', () => {
  assert.ok(urlAllowed('https://x.com/home', hosts));
  assert.ok(urlAllowed('about:blank', hosts));
  assert.ok(!urlAllowed('http://x.com/', hosts));
  assert.ok(!urlAllowed('file:///C:/Windows/win.ini', hosts));
  assert.ok(!urlAllowed('javascript:alert(1)', hosts));
  assert.ok(!urlAllowed('https://x.com@evil.example/', hosts));
  assert.ok(!urlAllowed('https://evil.example/?u=x.com', hosts));
  assert.ok(!urlAllowed('not a url', hosts));
});

test('既定サイトの追加: 古い設定には Muse を一度だけ足し、利用者が消したサイトは戻さない', () => {
  const old = { sites: [{ id: 'x', name: 'X', hosts: ['x.com'] }] }; // DMM FX は利用者が消した
  const a = mergeDefaults(old);
  assert.ok(a.changed);
  assert.deepStrictEqual(a.raw.sites.map(s => s.id), ['x', 'muse']);
  assert.deepStrictEqual(a.raw.seeded.sort(), DEFAULT_SITES.map(d => d.id).sort());
  const b = mergeDefaults({ ...a.raw, sites: a.raw.sites.filter(s => s.id !== 'muse') }); // Muse も消した
  assert.strictEqual(b.changed, false);
  assert.deepStrictEqual(b.raw.sites.map(s => s.id), ['x']);
  const c = mergeDefaults({ sites: [{ id: 'muse', name: '自分で足した', hosts: ['muse.ai'] }] }); // 既にあれば重ねない
  assert.deepStrictEqual(c.raw.sites.map(s => s.name), ['自分で足した']);
});

test('Muse は muse.ai とその配下だけを開ける', () => {
  const m = DEFAULT_SITES.find(s => s.id === 'muse');
  assert.strictEqual(m.home, 'https://muse.ai/');
  assert.ok(urlAllowed('https://muse.ai/', m.hosts));
  assert.ok(urlAllowed('https://api.muse.ai/x', m.hosts));
  assert.ok(!urlAllowed('https://muse.ai.evil.com/', m.hosts));
  assert.ok(!urlAllowed('http://muse.ai/', m.hosts));
  assert.ok(urlAllowed('https://auth.meta.com/aymh/redirect-cycle/?t=6', m.hosts, m.paths)); // Meta のアカウント確認
  assert.ok(urlAllowed('https://www.facebook.com/aymh/redirect-cycle/?t=6', m.hosts, m.paths));
  assert.ok(!urlAllowed('https://www.facebook.com/', m.hosts, m.paths)); // facebook 本体は開けない(確認のパスだけ)
  assert.ok(!urlAllowed('https://www.instagram.com/someone/', m.hosts, m.paths));
  assert.ok(!urlAllowed('https://m.facebook.com/', m.hosts, m.paths));
  assert.ok(urlAllowed('https://muse.ai/chat/1', m.hosts, m.paths));
  assert.ok(!urlAllowed('https://x.com/', m.hosts));
});

test('paths の検査: 許可ホストに無いホスト・おかしなパスは捨てる。正しいパスが無いホストは開けない', () => {
  const hosts = ['a.com', 'b.com'];
  assert.deepStrictEqual(cleanPaths({ 'a.com': ['/ok/', 'bad', '/sp ace'], 'z.com': ['/'], 'b.com': ['nope'] }, hosts), { 'a.com': ['/ok/'], 'b.com': [] });
  assert.deepStrictEqual(cleanPaths(null, hosts), {});
  assert.deepStrictEqual(cleanPaths(['/x'], hosts), {});
  const p = cleanPaths({ 'b.com': ['nope'] }, hosts);
  assert.ok(!urlAllowed('https://b.com/', hosts, p));
  assert.ok(urlAllowed('https://a.com/anything', hosts, p)); // paths に書いていないホストは今までどおり
  assert.ok(urlAllowed('https://x.a.com./y', hosts, { 'a.com': ['/y'] })); // 末尾のドット・配下のサブドメインも同じ規則
  assert.ok(!urlAllowed('https://x.a.com./z', hosts, { 'a.com': ['/y'] }));
});

test('前の版で保存した Muse(paths なし)にも、facebook・instagram の制限が入る。自分で変えたホストなら触らない', () => {
  const d = DEFAULT_SITES.find(s => s.id === 'muse');
  const old = { seeded: ['x', 'dmmfx', 'muse'], sites: [{ id: 'muse', name: 'Muse', home: d.home, hosts: d.hosts.slice() }] };
  const a = mergeDefaults(old);
  assert.ok(a.changed);
  assert.deepStrictEqual(a.raw.sites[0].paths, d.paths);
  assert.strictEqual(mergeDefaults(a.raw).changed, false); // 2回目は何もしない
  const mine = { seeded: ['x', 'dmmfx', 'muse'], sites: [{ id: 'muse', name: 'Muse', hosts: ['muse.ai'] }] };
  assert.strictEqual(mergeDefaults(mine).changed, false);
});
