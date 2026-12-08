'use strict';
// 構文チェック: 自前の .js と、public/index.html の中の <script> を node --check に通す(第三者のファイルは見ない)
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const SKIP = new Set(['data', '.git', 'node_modules', 'vendor', '.claude', 'term']);
const files = [];
(function walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    if (SKIP.has(e.name) || e.name.startsWith('_')) continue;
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p); else if (e.name.endsWith('.js')) files.push(p);
  }
})(ROOT);
// index.html の素の <script>(type 指定なし)を一時ファイルに出して確かめる
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-check-'));
const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
let n = 0;
for (const m of html.matchAll(/<script(\s[^>]*)?>([\s\S]*?)<\/script>/g)) {
  if (m[1] && /\bsrc=|type=/.test(m[1])) continue;
  const f = path.join(tmp, `index-inline-${++n}.js`); fs.writeFileSync(f, m[2]); files.push(f);
}
let bad = 0;
for (const f of files) {
  try { execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' }); }
  catch (e) { bad++; console.error('構文エラー: ' + path.relative(ROOT, f) + '\n' + String(e.stderr)); }
}
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`構文チェック: ${files.length} 件中 ${bad} 件エラー`);
process.exit(bad ? 1 : 0);
