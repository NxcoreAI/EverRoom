/*
 * 甘特图示例的公共数据和小工具。四个示例用同一套工作项和同一段日期，
 * 这样比较的只是交互和画法，不是数据。
 *
 * 数据照应用里“星析科技”的样子取：签约前三项已完成，正式启动以后逐项做完，
 * 三方尽调进行中且已超期 8 天，SPA/SHA 进行中，投资人打款未开始，PR 不适用，交割收款未开始。
 * 日期以“今天”为第 0 天，往前数 58 天开始。每次打开页面，今天都按当天算。
 */

const DAY = 86400000;

/** 今天零点的本地日期对象。 */
const TODAY = (() => {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
})();

/** 第 offset 天（负数表示往前）的 Date。 */
function dayDate(offset) {
  return new Date(TODAY.getTime() + offset * DAY);
}

/** YYYY-MM-DD。 */
function dayKey(offset) {
  const date = dayDate(offset);
  const pad = (value) => String(value).padStart(2, '0');
  return `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** 第 offset 天前后相隔几天。 */
function daysBetween(aKey, bKey) {
  const parse = (key) => {
    const [y, m, d] = key.split('-').map(Number);
    return Date.UTC(y, m - 1, d);
  };
  return Math.round((parse(bKey) - parse(aKey)) / DAY);
}

function shiftKey(key, count) {
  const [y, m, d] = key.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d + count));
  const pad = (value) => String(value).padStart(2, '0');
  return `${String(date.getUTCFullYear())}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

/** 月日：11-25。不是今年的带年份。 */
function shortDay(key) {
  if (!key) return '';
  return key.slice(0, 4) === dayKey(0).slice(0, 4) ? key.slice(5) : key;
}

function esc(text) {
  return String(text).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
}

/*
 * 状态：done 已完成、doing 进行中、redo 重做中、todo 未开始、na 不适用。
 * 和应用的 FA_ITEM_STATE_MARK 对得上：d / g / r / t / n。
 */
const STATES = {
  done: { mark: 'd', label: '已完成' },
  doing: { mark: 'g', label: '进行中' },
  redo: { mark: 'r', label: '重做中' },
  todo: { mark: 't', label: '未开始' },
  na: { mark: 'n', label: '不适用' },
};

const PRE_ITEMS = ['项目获取与登记', '初筛与创始人访谈', '评估与内部立项'];

/** 十六项工作，每项带起止日（第几天）、计划完成日、状态、备注。 */
const ITEMS = [
  { name: '正式启动', kind: 'exec', offset: 0, start: 52, end: 52, state: 'done' },
  { name: '行业研究', kind: 'exec', offset: 1, start: 52, end: 44, state: 'done' },
  { name: '管理层访谈', kind: 'exec', offset: 2, start: 50, end: 46, state: 'done' },
  { name: 'BP和Teaser', kind: 'exec', offset: 3, start: 46, end: 40, state: 'done' },
  { name: '数据包', kind: 'exec', offset: 4, start: 44, end: 38, state: 'done' },
  { name: '财务模型', kind: 'exec', offset: 5, start: 42, state: 'redo', plan: -4, note: '估值口径调整，重做一遍' },
  { name: '投资人清单梳理', kind: 'exec', offset: 6, start: 38, end: 30, state: 'done' },
  { name: '路演培训', kind: 'exec', offset: 7, start: 32, end: 31, state: 'done' },
  { name: '投资人预沟通', kind: 'exec', offset: 8, start: 30, end: 24, state: 'done' },
  { name: '正式路演', kind: 'exec', offset: 9, start: 24, end: 22, state: 'done' },
  { name: 'TS', kind: 'exec', offset: 10, start: 22, end: 20, state: 'done' },
  { name: '三方尽调', kind: 'exec', offset: 11, start: 20, state: 'doing', plan: 8, note: '基石资本、青楝资本' },
  { name: 'SPA/SHA', kind: 'exec', offset: 12, start: 18, state: 'doing', plan: -6 },
  { name: '投资人打款', kind: 'exec', offset: 13, state: 'todo', plan: -20 },
  { name: 'PR', kind: 'exec', offset: 14, state: 'na', note: '双方约定不做宣传' },
  { name: '交割收款', kind: 'exec', offset: 15, state: 'todo', plan: 30 },
];

/** 签约前三项。收起来时每一项也能看见，展开后逐个列出。 */
const PRE = [
  { name: '项目获取与登记', kind: 'pre', offset: 0, start: 58, end: 58, state: 'done' },
  { name: '初筛与创始人访谈', kind: 'pre', offset: 1, start: 56, end: 55, state: 'done' },
  { name: '评估与内部立项', kind: 'pre', offset: 2, start: 55, end: 52, state: 'done' },
];

const REVIEW = { name: '复盘', kind: 'review', offset: 0, state: 'todo' };

const ALL_ITEMS = [...PRE, ...ITEMS];

/*
 * 每项补上日期键，省得每个示例各算一遍。
 * 上面的 start / end / plan 是“离今天几天”，正数是过去，负数是未来；
 * dayKey 要的是“往后几天”，所以这里取相反数。
 */
for (const item of ALL_ITEMS) {
  item.startKey = item.start !== undefined ? dayKey(-item.start) : null;
  item.endKey = item.end !== undefined ? dayKey(-item.end) : null;
  item.planKey = item.plan !== undefined ? dayKey(-item.plan) : null;
}
REVIEW.startKey = null;
REVIEW.endKey = null;
REVIEW.planKey = null;

const TODAY_KEY = dayKey(0);

/** 进行中或重做中，过了计划完成日，超了几天。0 表示没过期。 */
function lateDays(item) {
  if (item.state !== 'doing' && item.state !== 'redo') return 0;
  if (!item.planKey) return 0;
  return Math.max(0, daysBetween(item.planKey, TODAY_KEY));
}

/** 合计：已完成几项、进行中几项…… */
function tally(items) {
  const order = ['done', 'doing', 'redo', 'todo', 'na'];
  return order
    .map((state) => ({ state, count: items.filter((item) => item.state === state).length }))
    .filter((entry) => entry.count > 0)
    .map((entry) => `${STATES[entry.state].label} ${String(entry.count)}`)
    .join(' · ');
}

/** 月份键转成“10月”。 */
function monthLabel(month) {
  return `${String(Number(month.slice(5)))}月`;
}

/** 行状态类：is-d、is-g…… */
function stateClass(state) {
  return `is-${STATES[state].mark}`;
}

/** 把示例的公共样式和脚本加到页面上。每个示例页面只写自己的部分。 */
function mountDemo(html) {
  document.getElementById('app').innerHTML = html;
}