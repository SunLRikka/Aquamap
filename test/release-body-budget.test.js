'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { parseSections, MARK_START, MARK_END } = require('../tools/release-notes');

const root = path.join(__dirname, '..');
const changelog = fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8');
const processDetail = /\bPhase\s*\d|本地候选|实机(?:反馈|样本|回放)|回归(?:过程|通过|统计)|核验[:：]|\bSHA-?256\b|^#{3,}\s*\d{4}-\d{2}-\d{2}/im;

function assertBrief(text, label, { maxBullets, maxChars }) {
  assert.doesNotMatch(text, processDetail, `${label} 的开发和验证记录应写入 docs/`);
  assert.ok(text.length <= maxChars, `${label} 正文超过 ${maxChars} 字符`);
  const count = (text.match(/^\s*[-*+]\s+/gm) || []).length;
  assert.ok(count <= maxBullets, `${label} 条目超过 ${maxBullets} 项`);
}

test('2.6.8 发布脚本只输出简短的用户说明', () => {
  const body = execFileSync(process.execPath, ['tools/release-notes.js', '--version', '2.6.8'], {
    cwd: root, encoding: 'utf8', windowsHide: true,
  });
  const lines = body.trim().split(/\r?\n/);
  assert.equal(lines[0], MARK_START);
  assert.equal(lines.at(-1), MARK_END);
  assert.match(lines[1], /^## 2\.6\.8\b/);
  const section = lines.slice(2, -1).join('\n').trim();
  assert.ok(section.includes('战局带出') && section.includes('F3'));
  assert.doesNotMatch(section, /^##\s/m);
  assertBrief(section, '2.6.8', { maxBullets: 7, maxChars: 450 });
});

test('未发布和 2.6.9 起的新版本遵守发布说明预算', () => {
  const unreleased = /^## \[未发布\]\r?\n([\s\S]*?)(?=^##\s|(?![\s\S]))/m.exec(changelog);
  assert.ok(unreleased, '缺少未发布小节');
  const budget = { maxBullets: 12, maxChars: 1000 };
  assertBrief(unreleased[1].trim(), '未发布', budget);
  for (const { version, text } of parseSections(changelog)) {
    const [major, minor, patch] = version.split('.').map(Number);
    if (major < 2 || (major === 2 && (minor < 6 || (minor === 6 && patch < 9)))) continue;
    assertBrief(text, version, budget);
  }
});
