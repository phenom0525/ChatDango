'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const mem = require('../lib/memory');

test('印を取り出し、印だけの行は画面の文から消す', () => {
  const r = mem.parse('できました。\n\n〔記憶+ 返答は日本語〕\n〔記憶- 古い方針〕\n〔日誌 ログイン画面を実装〕');
  assert.strictEqual(r.clean, 'できました。');
  assert.deepStrictEqual(r.ops, [{ op: 'add', v: '返答は日本語' }, { op: 'del', v: '古い方針' }, { op: 'log', v: 'ログイン画面を実装' }]);
});

test('文中の印も消え、印が無い文はそのまま', () => {
  assert.strictEqual(mem.parse('A〔記憶＋ X〕B').clean, 'AB');
  assert.strictEqual(mem.parse('〔注〕ふつうの文').clean, '〔注〕ふつうの文');
  assert.deepStrictEqual(mem.parse('〔注〕ふつうの文').ops, []);
  assert.strictEqual(mem.parse('〔記憶+ X〕').clean, '');
});

test('追加は新しい順で日付つき、同じ事実は重ねない、削除は一部一致', () => {
  let r = mem.apply('', [{ op: 'add', v: 'A方針' }, { op: 'add', v: 'B方針' }, { op: 'add', v: 'A方針' }], '2026-12-07');
  assert.strictEqual(r.mem, '- 2026-12-07 B方針\n- 2026-12-07 A方針');
  r = mem.apply(r.mem, [{ op: 'del', v: 'A方' }, { op: 'log', v: '作業1' }], '2026-12-08');
  assert.strictEqual(r.mem, '- 2026-12-07 B方針');
  assert.deepStrictEqual(r.logs, ['作業1']);
  assert.strictEqual(r.removed.length, 1);
});

test('上限を超えたら古い行から外す', () => {
  const ops = Array.from({ length: mem.MAX_LINES + 5 }, (_, i) => ({ op: 'add', v: '事実' + i }));
  const r = mem.apply('', ops, '2026-12-07');
  assert.strictEqual(mem.lines(r.mem).length, mem.MAX_LINES);
  assert.strictEqual(r.dropped.length, 5);
  assert.ok(r.mem.startsWith('- 2026-12-07 事実' + (mem.MAX_LINES + 4)));
});

test('秘密らしいものは保存しない', () => {
  const r = mem.apply('', [{ op: 'add', v: 'APIキーは sk-abcdefghijklmnopqrstuv' }, { op: 'add', v: 'パスワード: hunter22' }], '2026-12-07');
  assert.strictEqual(r.mem, '');
  assert.strictEqual(r.refused.length, 2);
});

test('渡す文に記憶・日誌・ルールが入る', () => {
  const b = mem.block('- 2026-12-07 X', '- 2026-12-07 作業A\n', 'C:\\data\\shares\\a.md');
  assert.match(b, /この会話の記憶/); assert.match(b, /- 2026-12-07 X/); assert.match(b, /作業A/); assert.match(b, /〔記憶\+ 内容〕/); assert.match(b, /a\.md/);
  assert.match(mem.block('', '', ''), /まだありません/);
});

test('一番軽いモデルを選ぶ', () => {
  assert.strictEqual(mem.pickLight([{ id: 'gpt-6.2-sol' }, { id: 'gpt-5.6-luna' }, { id: 'gpt-6-luna' }, { id: 'gpt-6-astra' }]), 'gpt-6-luna');
  assert.strictEqual(mem.pickLight([{ id: 'a-1' }, { id: 'b-2' }]), 'b-2');
  assert.strictEqual(mem.pickLight([]), '');
});

test('記録係に渡すやり取りは上限内で新しい方を残す', () => {
  const ms = [{ role: 'user', text: '古い' + 'x'.repeat(5000) }, { role: 'tool', text: 'Bash ls' }, { role: 'user', text: '新しい指示' }, { role: 'assistant', text: '了解' }];
  const ex = mem.exchanges(ms, 100);
  assert.strictEqual(ex, 'ユーザー: 新しい指示\n\nAI: 了解');
  assert.match(mem.writerPrompt('- 2026-12-07 X', '', ex), /【新しいやり取り】\nユーザー: 新しい指示/);
});

test('記憶を別のAIが書くときは短いルールを渡す', () => {
  const b = mem.block('- X', '', '', true);
  assert.match(b, /自動で書き足している/); assert.doesNotMatch(b, /〔記憶\+ 内容〕/);
});

test('保存・日誌・コピー・削除', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-'));
  mem.write(dir, 'abc', '- x'); mem.appendLog(dir, 'abc', ['作業'], '2026-12-07');
  assert.strictEqual(mem.read(dir, 'abc'), '- x\n');
  assert.strictEqual(mem.readLog(dir, 'abc'), '- 2026-12-07 作業\n');
  mem.copy(dir, 'abc', 'def'); assert.strictEqual(mem.read(dir, 'def'), '- x\n');
  mem.remove(dir, 'abc'); assert.strictEqual(mem.read(dir, 'abc'), '');
  assert.strictEqual(mem.read(dir, '../etc'), ''); // 変なIDは読まない
  mem.write(dir, 'def', ''); assert.ok(!fs.existsSync(path.join(dir, 'def.md')));
  fs.rmSync(dir, { recursive: true, force: true });
});
