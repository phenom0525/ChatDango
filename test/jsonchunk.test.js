'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { stringifyYielding } = require('../lib/jsonchunk');

const msg = i => ({ id: 'm' + i, role: i % 2 ? 'user' : 'assistant', text: 'テキスト"' + i + '\n', ts: i, ...(i % 7 ? {} : { pin: true, images: ['a.png'] }) });
const sess = (id, n) => ({ id, name: '会話' + id, messages: Array.from({ length: n }, (_, i) => msg(i)), cwd: 'C:\\x', bgm: null, extra: undefined });

test('JSON.stringify と同じ値になる(小さい会話・大きい会話・特殊な値)', async () => {
  const list = [sess('a', 3), sess('b', 2500), { id: 'c', messages: [] }, { id: 'd' }, null, sess('e', 4001)];
  list[1].messages[5] = undefined; // 配列の中の undefined は null になる
  const got = await stringifyYielding(list, { big: 2000, step: 1000 });
  assert.strictEqual(got, JSON.stringify(list));
});

test('配列でない値もそのまま JSON 化する', async () => {
  assert.strictEqual(await stringifyYielding({ a: 1 }), '{"a":1}');
  assert.strictEqual(await stringifyYielding([]), '[]');
});

test('途中で他の処理へ順番を譲る(書いている間に増えたメッセージは今回は書かない)', async () => {
  const s = sess('x', 5000);
  let yields = 0, ran = 0;
  setImmediate(() => ran++); // 途中で譲れば、終わる前にこれが動く
  const p = stringifyYielding([s], { big: 100, step: 500, onYield: () => yields++ });
  s.messages.push(msg(99999)); // 書き始めた後に増えた分
  const out = JSON.parse(await p);
  assert.strictEqual(out[0].messages.length, 5000);
  assert.strictEqual(yields, 10);
  assert.strictEqual(ran, 1);
});

test('小さい会話がたくさんあっても、書いた量に応じて順番を譲る', async () => {
  const list = Array.from({ length: 300 }, (_, i) => sess('s' + i, 50));
  let yields = 0;
  const got = await stringifyYielding(list, { budget: 64 * 1024, onYield: () => yields++ });
  assert.strictEqual(got, JSON.stringify(list));
  assert.ok(yields >= 5, 'yields=' + yields);
});

test('本文に区切り用の文字列と同じ文字が入っていても壊れない', async () => {
  const s = sess('y', 3000); s.name = '\u0000CHATDANGO_MSGS\u0000'; s.messages[0].text = '\u0000CHATDANGO_MSGS\u0000';
  const got = await stringifyYielding([s], { big: 2000 });
  assert.deepStrictEqual(JSON.parse(got), JSON.parse(JSON.stringify([s])));
});
