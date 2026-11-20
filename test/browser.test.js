const test = require('node:test');
const assert = require('node:assert');
const { hostAllowed, urlAllowed } = require('../lib/browser');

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
