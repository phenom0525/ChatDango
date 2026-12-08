'use strict';
// 大きい配列(会話一覧)を、細切れに JSON 化する。区切りごとに setImmediate で他の処理へ順番を譲るので、
// 数十MBの保存でもサーバーが一度に長く止まらない。結果は JSON.stringify(list) と同じ内容(読み戻すと同じ値)。
const crypto = require('crypto');
const yieldNow = () => new Promise(r => setImmediate(r));
const one = v => { const j = JSON.stringify(v); return j === undefined ? 'null' : j; };

// big: これ以上メッセージがある会話は分けて書く(1件が大きい会話もあるので小さめ) / step: 一度に書くメッセージ数 / budget: 書いた文字数がこれを超えたら順番を譲る
async function stringifyYielding(list, { big = 200, step = 200, budget = 512 * 1024, onYield } = {}) {
  if (!Array.isArray(list)) return one(list);
  const parts = [];
  let used = 0;
  const pause = async () => { used = 0; if (onYield) onYield(); await yieldNow(); };
  const add = async (len) => { used += len; if (used >= budget) await pause(); };
  for (const s of list) {
    const msgs = s && typeof s === 'object' ? s.messages : null;
    if (!Array.isArray(msgs) || msgs.length < big) { const j = one(s); parts.push(j); await add(j.length); continue; }
    const n = msgs.length; // ここまでを書く。書いている間に増えた分は、次の保存で書かれる
    // 本文と重ならない目印(毎回ランダム)を messages の位置に置いて、あとで中身と差し替える
    const MARK_JSON = JSON.stringify('chatdango-msgs:' + crypto.randomUUID());
    const shell = JSON.stringify({ ...s, messages: JSON.parse(MARK_JSON) });
    const at = shell.indexOf('"messages":' + MARK_JSON) + '"messages":'.length;
    const chunks = [];
    for (let i = 0; i < n; i += step) {
      const c = msgs.slice(i, Math.min(n, i + step)).map(one).join(',');
      chunks.push(c);
      await pause(); // 大きい会話は塊ごとに必ず譲る
    }
    parts.push(shell.slice(0, at) + '[' + chunks.join(',') + ']' + shell.slice(at + MARK_JSON.length));
  }
  return '[' + parts.join(',') + ']';
}

module.exports = { stringifyYielding };
