import test from 'node:test';
import assert from 'node:assert/strict';
import { createLimiter, periods, LIMITS } from './lib/limits.js';
import { createHandler, network } from './lib/handler.js';
import { createSummaryHandler } from './lib/summary.js';

function memoryStore() {
  const store = { saved: null, version: 0, reads: 0, writes: 0 };
  store.read = async () => { store.reads++; return store.saved && { state: structuredClone(store.saved), version: store.version }; };
  store.write = async (state, version) => {
    store.writes++;
    await new Promise(resolve => setTimeout(resolve, 1));
    if ((version || 0) !== store.version) return null;
    store.saved = structuredClone(state);
    return ++store.version;
  };
  return store;
}
const day = text => new Date(`${text}T17:00:00Z`);
const times = async (n, fn) => { let last; for (let i = 0; i < n; i++) last = await fn(i); return last; };

test('按纽约时间换日，周一开始新的一周', () => {
  assert.deepEqual(periods(new Date('2027-01-04T04:30:00Z')), { day: '2027-01-03', week: '2026-12-28', month: '2027-01' });
  assert.deepEqual(periods(new Date('2027-01-04T05:30:00Z')), { day: '2027-01-04', week: '2027-01-04', month: '2027-01' });
});

test('访客的每日、每周、每月限制', async () => {
  const take = createLimiter(memoryStore());
  assert.equal((await times(10, () => take('a', day('2027-02-01')))).ok, true);
  assert.match((await take('a', day('2027-02-01'))).reason, /你今天/);
  assert.equal((await take('b', day('2027-02-01'))).ok, true);
  await times(10, () => take('a', day('2027-02-02')));
  await times(10, () => take('a', day('2027-02-03')));
  assert.match((await take('a', day('2027-02-04'))).reason, /你本周/);
  for (const date of ['2027-02-08', '2027-02-09', '2027-02-10']) await times(10, () => take('a', day(date)));
  assert.match((await take('a', day('2027-02-15'))).reason, /你本月/);
  assert.equal((await take('a', day('2027-03-01'))).ok, true);
});

test('换很多地址也过不了全站的每日、每周、每月限制', async () => {
  const store = memoryStore();
  const take = createLimiter(store);
  let accepted = 0;
  const spam = async date => { let reason; await times(70, async i => { const r = await take(`${date}-${i}`, day(date)); if (r.ok) accepted++; else reason = r.reason; }); return reason; };
  assert.match(await spam('2027-02-01'), /^今天全站/);
  assert.equal(accepted, LIMITS.site.day);
  for (const date of ['2027-02-02', '2027-02-03', '2027-02-04']) await spam(date);
  assert.match(await spam('2027-02-05'), /^本周全站/);
  assert.equal(accepted, LIMITS.site.week);
  for (const week of [8, 15]) for (let i = 0; i < 4; i++) await spam(`2027-02-${String(week + i).padStart(2, '0')}`);
  assert.match(await spam('2027-02-22'), /^本月全站/);
  assert.equal(accepted, LIMITS.site.month);
  assert.equal(store.writes, LIMITS.site.month, '被拒绝的提问不写存储');
  assert.equal(store.reads, 1, '被拒绝的提问不读存储');
});

test('多个实例同时计数不会超发', async () => {
  const store = memoryStore();
  const takes = [createLimiter(store), createLimiter(store), createLimiter(store)];
  const results = await Promise.allSettled(Array.from({ length: 40 }, (_, i) => takes[i % 3]('a', day('2027-02-01'))));
  const ok = results.filter(r => r.value?.ok).length;
  assert.equal(store.saved.site.day, ok);
  assert.ok(ok <= LIMITS.visitor.day);
});

test('IPv6 同一段算同一个人', () => {
  assert.equal(network('2001:db8:1:2:3:4:5:6'), network('2001:0db8:1:2::9'));
  assert.notEqual(network('2001:db8:1:2::1'), network('2001:db8:1:3::1'));
  assert.equal(network('::ffff:1.2.3.4'), '1.2.3.4');
});

const SITE = 'https://site.test';
function setup(extra = {}) {
  const calls = [];
  const handle = createHandler({
    origins: [SITE], secret: 's', take: createLimiter(memoryStore()),
    findNote: async page => (page === '/a/' ? { title: 'A', text: '正文' } : null),
    answer: async input => { calls.push(input); input.onText('你'); input.onText('好'); return 'stop'; },
    ...extra
  });
  const ask = (body, headers) => handle(new Request('https://api.test/api/ask', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), headers: { origin: SITE, 'x-real-ip': '1.2.3.4', ...headers } }));
  return { ask, calls, handle };
}
const lines = async response => (await response.text()).trim().split('\n').map(JSON.parse);

test('正常回答', async () => {
  const { ask, calls } = setup();
  const response = await ask({ page: '/a/', question: ' 讲什么？ ', history: [{ question: '1', answer: '2' }, { bad: 1 }] });
  assert.equal(response.headers.get('x-questions-left'), '9');
  assert.deepEqual(await lines(response), [{ text: '你' }, { text: '好' }, { done: true, cut: false }]);
  assert.equal(calls[0].question, '讲什么？');
  assert.equal(calls[0].history.length, 1);
});

test('不合规的请求不计次数，也不调用 AI', async () => {
  let taken = 0;
  const { ask, calls, handle } = setup({ take: async () => { taken++; return { ok: true, left: 1 }; } });
  assert.equal((await ask({ page: '/a/', question: '问' }, { origin: 'https://evil.test' })).status, 403);
  assert.equal((await ask({ page: '/a/', question: '' })).status, 400);
  assert.equal((await ask({ page: '/a/', question: '长'.repeat(501) })).status, 400);
  assert.equal((await ask('{')).status, 400);
  assert.equal((await ask('x'.repeat(40001))).status, 413);
  assert.equal((await ask({ page: '/b/', question: '问' })).status, 404);
  assert.equal((await handle(new Request('https://api.test/', { method: 'OPTIONS', headers: { origin: SITE } }))).status, 204);
  assert.equal(taken, 0);
  assert.equal(calls.length, 0);
});

test('超限、计数出错、没有密钥时都不调用 AI', async () => {
  const over = setup();
  for (let i = 0; i < 10; i++) await (await over.ask({ page: '/a/', question: '问' })).text();
  assert.equal((await over.ask({ page: '/a/', question: '问' })).status, 429);
  assert.equal(over.calls.length, 10);
  const broken = setup({ take: async () => { throw new Error('down'); } });
  const open = setup({ secret: '' });
  const log = console.error; console.error = () => {};
  assert.equal((await broken.ask({ page: '/a/', question: '问' })).status, 503);
  assert.equal((await open.ask({ page: '/a/', question: '问' })).status, 503);
  console.error = log;
  assert.equal(broken.calls.length + open.calls.length, 0);
});

test('AI 出错或拒绝时给出提示', async () => {
  const log = console.error; console.error = () => {};
  const failed = await lines(await setup({ answer: async () => { throw new Error('x'); } }).ask({ page: '/a/', question: '问' }));
  console.error = log;
  assert.match(failed.at(-1).error, /暂时不可用/);
  const refused = await lines(await setup({ answer: async () => 'content-filter' }).ask({ page: '/a/', question: '问' }));
  assert.match(refused.at(-1).error, /不能回答/);
});

test('总结只生成一次，改过的笔记重新生成，出错不保存', async () => {
  const saved = new Map();
  const note = { slug: 'a', title: 'A', text: '正文' };
  let made = 0;
  const options = {
    origin: SITE, take: createLimiter(memoryStore()), findNote: async page => (page === '/a/' ? note : undefined),
    load: async key => saved.get(key), save: async (key, value) => saved.set(key, value),
    generate: async () => { made++; return { summary: ' 一句话 ', points: ['1', '', '2'] }; }
  };
  const get = (handle, page = '/a/') => handle(new Request(`https://api.test/api/summary?page=${encodeURIComponent(page)}`));
  const handle = createSummaryHandler(options);
  const [first] = await Promise.all([get(handle), get(handle), get(handle)]);
  assert.deepEqual(await first.json(), { summary: '一句话', points: ['1', '2'] });
  await get(createSummaryHandler(options));
  assert.equal(made, 1);
  note.text = '改过的正文';
  await get(handle);
  assert.equal(made, 2);
  assert.equal((await get(handle, '/b/')).status, 404);
  const log = console.error; console.error = () => {};
  note.text = '第三版';
  assert.equal((await get(createSummaryHandler({ ...options, generate: async () => ({}) }))).status, 503);
  console.error = log;
  assert.equal(saved.size, 2);
  assert.equal((await get(createSummaryHandler({ ...options, take: async () => ({ ok: false }) }))).status, 429);
});
