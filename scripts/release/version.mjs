#!/usr/bin/env node
// 版本号计算与记账。
//
// 规则（见 docs/standards/local-cicd.md）：
//   - 大版本 MAJOR 只能由人决定，用 --major 显式指定。
//   - 以星期一 00:00（Asia/Shanghai）为界：每周第一次发版升中版本 MINOR，同周内每次升 PATCH。
//
// 用法：
//   node scripts/release/version.mjs next                  # 打印下一个版本号
//   node scripts/release/version.mjs next --major 2.0.0    # 指定大版本（忽略中/小版本自动计算）
//   node scripts/release/version.mjs record <版本> --commit <短提交>   # 记账（发版成功后调用）
//   node scripts/release/version.mjs current               # 打印当前记账版本
//
// 记账文件 release-config/version-ledger.json 提交进 git，换机器也一致。

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const ledgerPath = path.join(root, 'release-config/version-ledger.json');
const pkgPath = path.join(root, 'apps/desktop/package.json');

function readLedger() {
  if (!fs.existsSync(ledgerPath)) return null;
  return JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
}

function weekKeyShanghai(date = new Date()) {
  // 把时间换算到 Asia/Shanghai，取该周星期一的日期（YYYY-MM-DD）
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short',
  }).formatToParts(date);
  const get = (t) => parts.find((p) => p.type === t)?.value;
  const weekdayMap = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };
  const offset = weekdayMap[get('weekday')];
  const shDate = new Date(`${get('year')}-${get('month')}-${get('day')}T00:00:00+08:00`);
  shDate.setUTCDate(shDate.getUTCDate() - offset);
  return shDate.toISOString().slice(0, 10);
}

function parseVer(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v);
  if (!m) throw new Error(`版本号格式不对：${v}（要求 X.Y.Z）`);
  return { major: +m[1], minor: +m[2], patch: +m[3] };
}

function nextVersion(ledger, majorOverride) {
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  if (majorOverride) {
    parseVer(majorOverride);
    return majorOverride;
  }
  if (!ledger) {
    // 第一次记账：以 package.json 为准，下次在它基础上 +1
    return pkg.version;
  }
  const cur = parseVer(ledger.current);
  const wk = weekKeyShanghai();
  if (ledger.weekKey === wk) {
    return `${cur.major}.${cur.minor}.${cur.patch + 1}`;
  }
  return `${cur.major}.${cur.minor + 1}.0`;
}

const [, , cmd, ...rest] = process.argv;

if (cmd === 'current') {
  const l = readLedger();
  console.log(l ? l.current : '(无记账)');
} else if (cmd === 'next') {
  let major;
  const mi = rest.indexOf('--major');
  if (mi >= 0) major = rest[mi + 1];
  console.log(nextVersion(readLedger(), major));
} else if (cmd === 'record') {
  const version = rest[0];
  if (!version) throw new Error('record 需要版本号');
  parseVer(version);
  const ci = rest.indexOf('--commit');
  const commit = ci >= 0 ? rest[ci + 1] : (() => {
    try { return execFileSync('git', ['-C', root, 'rev-parse', '--short', 'HEAD']).toString().trim(); } catch { return ''; }
  })();
  fs.mkdirSync(path.dirname(ledgerPath), { recursive: true });
  const data = {
    current: version,
    weekKey: weekKeyShanghai(),
    releasedAt: new Date().toISOString(),
    gitCommit: commit,
  };
  fs.writeFileSync(ledgerPath, JSON.stringify(data, null, 2) + '\n');
  console.log(JSON.stringify(data));
} else {
  console.error('用法：next | current | record <版本>');
  process.exit(1);
}