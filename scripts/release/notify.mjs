#!/usr/bin/env node
// 飞书自定义机器人通知。
// 用法：
//   node scripts/release/notify.mjs start --version 1.0.1 --commit abc1234
//   node scripts/release/notify.mjs success --version 1.0.1 --log <日志路径> --page <下载页>
//   node scripts/release/notify.mjs failure --version 1.0.1 --step <失败步骤> --log <日志路径>
//
// Webhook 地址可以通过环境变量 FEISHU_WEBHOOK 覆盖；默认用仓库配置的地址。
// 发送失败只打日志，不影响发版本身的退出码。

import fs from 'node:fs';

const DEFAULT_WEBHOOK = 'https://open.feishu.cn/open-apis/bot/v2/hook/95bbedb1-891c-4280-ab76-3c73b6c1ea86';
const webhook = process.env.FEISHU_WEBHOOK || DEFAULT_WEBHOOK;

const [, , kind, ...rest] = process.argv;
const arg = (name) => {
  const i = rest.indexOf(name);
  return i >= 0 ? rest[i + 1] : undefined;
};
const version = arg('--version') || '(未知版本)';
const log = arg('--log');
const page = arg('--page');
const step = arg('--step');
const commit = arg('--commit');

const product = '谦恒资本 HKirin';

function logTail() {
  if (!log || !fs.existsSync(log)) return '';
  const text = fs.readFileSync(log, 'utf8');
  const lines = text.trimEnd().split('\n').slice(-12).join('\n');
  return lines.slice(-1500);
}

let title;
let color;
let body;
if (kind === 'start') {
  title = `🛠 ${product} ${version} 开始发版`;
  color = 'blue';
  body = `提交：${commit || '-'}\n开始时间：${new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}`;
} else if (kind === 'success') {
  title = `✅ ${product} ${version} 发版成功`;
  color = 'green';
  body = [
    `提交：${commit || '-'}`,
    page ? `下载页：${page}` : '下载页：已更新',
    // 没跑过本机安装验证的续跑（比如只补上传）不能报“通过”：用 --verify-note 写明实际情况。
    `本机安装并启动验证：${arg('--verify-note') || '通过'}`,
    `完成时间：${new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}`,
  ].join('\n');
} else if (kind === 'failure') {
  title = `❌ ${product} ${version} 发版失败`;
  color = 'red';
  body = [
    `失败步骤：${step || '未知'}`,
    log ? `日志：${log}` : '',
    log ? `\`\`\`\n${logTail()}\n\`\`\`` : '',
  ].filter(Boolean).join('\n');
} else {
  console.error('用法：start | success | failure');
  process.exit(1);
}

const payload = {
  msg_type: 'interactive',
  card: {
    header: { title: { tag: 'plain_text', content: title }, template: color },
    elements: [{ tag: 'div', text: { tag: 'plain_text', content: body } }],
  },
};

try {
  const res = await fetch(webhook, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const text = await res.text();
  console.log(`[notify] ${kind} -> ${res.status} ${text.slice(0, 200)}`);
} catch (err) {
  console.error(`[notify] 发送失败（不影响发版）：${err.message}`);
}