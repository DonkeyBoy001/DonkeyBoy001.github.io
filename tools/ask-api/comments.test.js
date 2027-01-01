import test from 'node:test';
import assert from 'node:assert/strict';
import { createCommentsHandler, COMMENT_LIMITS } from './lib/comments.js';

const SITE = 'https://site.test';
const PASSWORD = '一个足够长的管理密码 123';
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
function setup(extra = {}) {
  const store = extra.store || memoryStore();
  const checked = [];
  const handle = createCommentsHandler({
    origin: SITE, secret: 's', password: PASSWORD, store,
    clean: url => decodeURI(url).replace(/index\.html$/, ''),
    findNote: async page => (/^\/(a|%E4%B9%A6)\//.test(page) ? { title: 'A', url: page } : undefined),
    check: async input => { checked.push(input.text); return input.text.includes('广告'); },
    ...extra
  });
  const call = (method, query = '', body, headers) => handle(new Request(`https://api.test/api/comments${query}`, {
    method, body: body && (typeof body === 'string' ? body : JSON.stringify(body)), headers: { origin: SITE, 'x-real-ip': '1.2.3.4', ...headers }
  }));
  const post = (text, more, headers) => call('POST', '', { page: '/a/', text, ...more }, headers);
  const list = async (page = '/a/') => (await (await call('GET', `?page=${encodeURIComponent(page)}`)).json()).comments;
  const remove = (id, password = PASSWORD) => call('DELETE', id ? `?id=${id}` : '', undefined, { authorization: `Bearer ${encodeURIComponent(password)}` });
  return { store, checked, call, post, list, remove };
}
const quiet = async fn => { const log = console.error; console.error = () => {}; try { return await fn(); } finally { console.error = log; } };

test('发表后能读到，不泄露访客编号，中文地址也对得上', async () => {
  const { post, list, call, store } = setup();
  assert.equal((await post(' 写得好\u202e ', { name: '小明' })).status, 201);
  const [comment] = await list();
  assert.deepEqual(Object.keys(comment), ['id', 'name', 'text', 'at']);
  assert.equal(comment.text, '写得好');
  await call('POST', '', { page: '/%E4%B9%A6/', text: '书' });
  assert.equal((await list('/书/')).length, 1);
  assert.deepEqual(await list('__proto__'), []);
  assert.ok(!JSON.stringify(store.saved).includes('1.2.3.4'));
});

test('不合规的评论不写存储，也不调用 AI', async () => {
  const { post, call, store, checked } = setup();
  assert.equal((await post('')).status, 400);
  assert.equal((await post('长'.repeat(501))).status, 400);
  assert.equal((await post('好', { name: '名'.repeat(21) })).status, 400);
  assert.equal((await post('看 https://x.test')).status, 400);
  assert.equal((await post('好', { page: '/b/' })).status, 404);
  assert.equal((await post('好', {}, { origin: 'https://evil.test' })).status, 403);
  assert.equal((await call('POST', '', '{')).status, 400);
  assert.equal((await call('POST', '', 'null')).status, 400);
  assert.equal((await post('好', { website: 'x' })).status, 201);
  assert.equal(store.writes, 0);
  assert.equal(checked.length, 0);
});

test('恶意内容被拦下但计次数；检查出错时照常发表', async () => {
  const { post, list, store } = setup();
  assert.equal((await post('广告')).status, 422);
  assert.deepEqual(await list(), []);
  assert.equal(store.saved.usage.site.day, 1);
  const broken = setup({ check: async () => { throw new Error('down'); } });
  assert.equal((await quiet(() => broken.post('好'))).status, 201);
  assert.equal((await broken.list()).length, 1);
});

test('同时发很多条也不超过限制，超限后不写存储、不调用 AI', async () => {
  const { post, store, checked } = setup();
  const all = await Promise.all(Array.from({ length: 12 }, (_, i) => post(`第 ${i} 条`)));
  assert.equal(all.filter(r => r.status === 201).length, COMMENT_LIMITS.visitor.day);
  assert.match((await (await post('再来')).json()).error, /你今天的评论次数/);
  for (let i = 0; i < 40; i++) await post('换地址', {}, { 'x-real-ip': `9.9.${i}.1` });
  assert.equal(store.saved.usage.site.day, COMMENT_LIMITS.site.day);
  assert.equal(store.writes, COMMENT_LIMITS.site.day);
  assert.equal(checked.length, COMMENT_LIMITS.site.day);
});

test('反复刷新页面只读一次存储', async () => {
  const { list, store } = setup();
  await Promise.all(Array.from({ length: 50 }, (_, i) => list(`/x${i}/`)));
  assert.equal(store.reads, 1);
});

test('两个实例同时写不会丢评论', async () => {
  const store = memoryStore();
  const one = setup({ store });
  const two = setup({ store });
  await one.list(); await two.list();
  await Promise.all([one.post('一'), two.post('二', {}, { 'x-real-ip': '5.5.5.5' })]);
  assert.deepEqual(store.saved.pages['/a/'].map(c => c.text).sort(), ['一', '二']);
});

test('只有密码正确才能删除，试错太多会锁住', async () => {
  const { post, list, remove, store } = setup();
  await post('留下'); await post('删掉', {}, { 'x-real-ip': '5.5.5.5' });
  const target = (await list())[1];
  assert.equal((await remove(target.id, '错的')).status, 401);
  assert.equal((await list()).length, 2);
  assert.equal((await remove()).status, 200);
  assert.equal((await remove(target.id)).status, 200);
  assert.deepEqual((await list()).map(c => c.text), ['留下']);
  const writes = store.writes;
  assert.equal((await remove('没有这条')).status, 200);
  assert.equal(store.writes, writes);
  for (let i = 0; i < 9; i++) await remove('', '错的');
  assert.equal((await remove()).status, 429);
  for (const password of [undefined, '', '太短']) assert.equal((await setup({ password }).remove()).status, 503);
});

test('存储出错时给出提示', async () => {
  const down = { read: async () => { throw new Error('down'); } };
  await quiet(async () => {
    assert.equal((await setup({ store: down }).post('好')).status, 503);
    assert.equal((await setup({ secret: '' }).post('好')).status, 503);
  });
});
