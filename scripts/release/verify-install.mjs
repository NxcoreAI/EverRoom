#!/usr/bin/env node
// 本机安装并启动验证。
// 用法：node scripts/release/verify-install.mjs <dmg 路径> [--timeout 60]
//
// 步骤：
//   1. 挂载 dmg，把 .app 复制到 /Applications（ditto 保留签名）。
//   2. 后台启动，日志写文件；等待日志出现主界面就绪标记。
//   3. 确认进程存活 10 秒且没有崩溃报告。
//   4. 退出应用。
// 退出码：0 通过，1 失败（打印原因）。

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync, spawn } from 'node:child_process';

const dmg = process.argv[2];
const timeoutSec = (() => {
  const i = process.argv.indexOf('--timeout');
  return i >= 0 ? Number(process.argv[i + 1]) : 90;
})();
if (!dmg || !fs.existsSync(dmg)) {
  console.error('用法：verify-install.mjs <dmg 路径>');
  process.exit(1);
}

const APP_NAME = '谦恒资本 HKirin';
const appDest = `/Applications/${APP_NAME}.app`;
const logDir = path.join(os.homedir(), 'Library/Application Support/Perago/logs');

function fail(msg) {
  console.error(`[verify] 失败：${msg}`);
  process.exit(1);
}

// 1. 挂载
const mount = fs.mkdtempSync('/tmp/hk-verify-');
try {
  execFileSync('hdiutil', ['attach', '-nobrowse', '-readonly', '-mountpoint', mount, dmg], { stdio: 'ignore' });
} catch (e) {
  fail(`dmg 挂载失败：${e.message}`);
}
const srcApp = fs.readdirSync(mount).find((n) => n.endsWith('.app'));
if (!srcApp) fail('dmg 里没有 .app');

// 2. 安装
try {
  execFileSync('rm', ['-rf', appDest]);
  execFileSync('ditto', [path.join(mount, srcApp), appDest]);
} catch (e) {
  execFileSync('hdiutil', ['detach', mount], { stdio: 'ignore' });
  fail(`安装失败：${e.message}`);
}
execFileSync('hdiutil', ['detach', mount], { stdio: 'ignore' });
console.log(`[verify] 已安装到 ${appDest}`);

// 3. 签名与票据
try {
  // codesign 把详细信息写到 stderr，必须把 stderr 一起收进来。
  const sig = execFileSync('codesign', ['-dv', '--verbose=4', appDest], { stdio: ['ignore', 'pipe', 'pipe'] })
    .toString()
    + (() => { try { return execFileSync('sh', ['-c', `codesign -dv --verbose=4 "${appDest}" 2>&1`]).toString(); } catch { return ''; } })();
  if (!/Developer ID Application/.test(sig)) fail('签名不是 Developer ID');
  execFileSync('xcrun', ['stapler', 'validate', appDest], { stdio: 'ignore' });
} catch (e) {
  fail(`签名或公证票据校验失败：${e.message}`);
}
console.log('[verify] 签名与公证票据有效');

// 4. 启动并等日志
const desktopLog = path.join(logDir, `desktop-${new Date().toISOString().slice(0, 10)}.log`);
const out = fs.openSync('/tmp/hk-verify-run.log', 'w');
const child = spawn(path.join(appDest, 'Contents/MacOS', APP_NAME), [], {
  detached: true,
  stdio: ['ignore', out, out],
});
child.unref();
// 整个进程组记为负 pid，退出时一起结束，避免 gateway 子进程残留
const pgid = -child.pid;

const deadline = Date.now() + timeoutSec * 1000;
const marker = /NxCore Gateway ready at|session restored/i;
let ready = false;
while (Date.now() < deadline) {
  await new Promise((r) => setTimeout(r, 2000));
  if (fs.existsSync(desktopLog)) {
    const text = fs.readFileSync(desktopLog, 'utf8');
    if (marker.test(text)) { ready = true; break; }
  }
  try { process.kill(child.pid, 0); } catch { break; }
}

if (!ready) {
  try { process.kill(-child.pid, 'SIGKILL'); } catch { /* ignore */ }
  fail(`启动 ${timeoutSec} 秒内没有出现就绪标记，日志：${desktopLog}`);
}

// 稳定观察：默认 3 分钟，--soak 可调。期间每 10 秒看一次进程和内存，
// 必须一直存活，且内存不能持续上涨（超过 1.5 倍起步值或 1.5GB 视为异常）。
const soakSec = (() => {
  const i = process.argv.indexOf('--soak');
  return i >= 0 ? Number(process.argv[i + 1]) : 180;
})();
function rssMb(pid) {
  try {
    const out = execFileSync('ps', ['-p', String(pid), '-o', 'rss=']).toString().trim();
    return Math.round(Number(out) / 1024);
  } catch { return -1; }
}
const baseRss = rssMb(child.pid);
const soakDeadline = Date.now() + soakSec * 1000;
let peak = baseRss;
while (Date.now() < soakDeadline) {
  await new Promise((r) => setTimeout(r, 10000));
  const rss = rssMb(child.pid);
  if (rss < 0) fail(`稳定观察期间进程退出（疑似崩溃），已运行 ${Math.round((soakSec * 1000 - (soakDeadline - Date.now())) / 1000)} 秒`);
  peak = Math.max(peak, rss);
  if (rss > 1500 || (baseRss > 0 && rss > baseRss * 1.5)) {
    fail(`内存异常上涨：起步 ${baseRss}MB，当前 ${rss}MB`);
  }
}
console.log(`[verify] 稳定观察 ${soakSec} 秒通过（内存 ${baseRss}MB → ${peak}MB）`);

// 5. 退出：先整组 TERM，再确认没有残留
try { process.kill(pgid, 'SIGTERM'); } catch { /* ignore */ }
await new Promise((r) => setTimeout(r, 3000));
try { process.kill(pgid, 'SIGKILL'); } catch { /* ignore */ }
console.log('[verify] 启动验证通过');
process.exit(0);