import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { blocked, count, periods, roll } from './limits.js';
import { network } from './handler.js';

// 每条评论写一次存储。免费额度每月 2000 次写入，和 AI 提问共用，调高之前先算一下
export const COMMENT_LIMITS = {
  visitor: { day: 5, week: 15, month: 30 },
  site: { day: 30, week: 100, month: 300 }
};
const MAX_NAME = 20;
const MAX_TEXT = 500;
const MAX_BODY = 8000;
const MAX_AGE = 15 * 60 * 1000; // 内存里的评论最多用这么久，访客刷新页面不会反复读存储
const RETRIES = 5;
const MIN_PASSWORD = 12;
const MAX_FAILURES = 10;
const FAILURE_WINDOW = 15 * 60 * 1000;

// 去掉看不见的控制字符和会颠倒文字方向的字符
const tidy = value => (typeof value === 'string' ? value : '')
  .replace(/\r\n?/g, '\n')
  .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '')
  .replace(/\n{3,}/g, '\n\n')
  .trim();

function parse(body) {
  const text = tidy(body?.text);
  const name = tidy(body?.name).replace(/\s+/g, ' ');
  if (!text) return { error: '请先写下评论。' };
  if ([...text].length > MAX_TEXT) return { error: `评论太长了，最多 ${MAX_TEXT} 字。` };
  if ([...name].length > MAX_NAME) return { error: `名字太长了，最多 ${MAX_NAME} 字。` };
  if (/https?:|www\.|<a\s/i.test(`${name} ${text}`)) return { error: '匿名评论不能带网址。' };
  return { text, name, page: body.page, trap: Boolean(body.website) };
}

const shown = ({ id, name, text, at }) => ({ id, name, text, at });

export function createCommentsHandler({ origin, secret, password, store, findNote, clean, check, now = () => new Date() }) {
  let cached = null; // { state, version, at }
  let tail = Promise.resolve();
  let failures = [];

  // 同一个实例里排队，避免自己和自己冲突，也避免同时来的评论绕过次数限制
  const queue = job => {
    const result = tail.then(job);
    tail = result.catch(() => { cached = null; });
    return result;
  };
  async function load() {
    if (!cached || now() - cached.at > MAX_AGE) {
      const saved = await store.read();
      cached = { state: saved?.state || { pages: {}, usage: null }, version: saved?.version, at: now() };
    }
    return cached;
  }
  // edit(state) 直接修改一份拷贝；返回 { stop } 时不写入
  async function update(edit) {
    for (let i = 0; i < RETRIES; i++) {
      const { state: old, version } = await load();
      const state = structuredClone(old);
      const result = edit(state);
      if (result.stop) return result;
      const next = await store.write(state, version);
      if (next) {
        cached = { state, version: next, at: now() };
        return result;
      }
      cached = null;
      await new Promise(resolve => setTimeout(resolve, Math.random() * 50 * (i + 1)));
    }
    throw new Error('comment store is busy');
  }

  const digest = value => createHmac('sha256', secret).update(value).digest();
  function login(request) {
    if (!secret || !password || password.length < MIN_PASSWORD) return { status: 503, error: '还没有设置管理密码。' };
    failures = failures.filter(at => now() - at < FAILURE_WINDOW);
    if (failures.length >= MAX_FAILURES) return { status: 429, error: '密码错误次数太多，请 15 分钟后再试。' };
    const given = (request.headers.get('authorization') || '').replace(/^Bearer /, '');
    let text = '';
    try { text = decodeURIComponent(given); } catch { /* 当作密码错误 */ }
    if (timingSafeEqual(digest(text), digest(password))) return null;
    failures.push(now());
    return { status: 401, error: '密码不对。' };
  }

  async function post(request, reply) {
    let input;
    try {
      const raw = await request.text();
      if (raw.length > MAX_BODY) return reply(413, { error: '内容太长了。' });
      input = parse(JSON.parse(raw));
    } catch {
      return reply(400, { error: '请求格式不对。' });
    }
    if (input.error) return reply(400, { error: input.error });
    const comment = { id: randomUUID(), name: input.name, text: input.text, at: now().toISOString() };
    if (input.trap) return reply(201, { comment }); // 填了隐藏栏的是机器人，假装成功

    const note = await findNote(input.page);
    if (!note) return reply(404, { error: '没有找到这篇笔记。' });
    const ip = request.headers.get('x-real-ip');
    if (!secret || !ip) throw new Error('missing secret or visitor address');
    const visitor = digest(network(ip)).toString('hex').slice(0, 20); // 不保存访客的 IP
    const page = clean(note.url);

    return queue(async () => {
      const over = state => blocked(state.usage = roll(state.usage, periods(now())), visitor, COMMENT_LIMITS, '评论');
      const early = over(structuredClone((await load()).state));
      if (early) return reply(429, { error: early });
      // 检查服务出错时照常发表，站长还可以手动删除
      let bad = false;
      try { bad = await check({ note, ...comment }); } catch (error) { console.error('comments: check failed', error?.message); }
      const result = await update(state => {
        const reason = over(state);
        if (reason) return { stop: true, reason };
        count(state.usage, visitor); // 没通过检查的也计次数，防止反复试探
        if (!bad) (state.pages[page] ||= []).push(comment);
        return {};
      });
      if (result.reason) return reply(429, { error: result.reason });
      if (bad) return reply(422, { error: '这条评论看起来像广告或恶意内容，没有发表。如果是误判，请换个说法再试。' });
      return reply(201, { comment });
    });
  }

  async function remove(request, url, reply) {
    const denied = login(request);
    if (denied) return reply(denied.status, { error: denied.error });
    const id = url.searchParams.get('id');
    if (!id) return reply(200, { ok: true }); // 只验证密码
    return queue(async () => {
      cached = null; // 以存储里最新的为准
      await update(state => {
        const entry = Object.entries(state.pages).find(([, list]) => list.some(item => item.id === id));
        if (!entry) return { stop: true };
        state.pages[entry[0]] = entry[1].filter(item => item.id !== id);
        if (!state.pages[entry[0]].length) delete state.pages[entry[0]];
        return {};
      });
      return reply(200, { ok: true });
    });
  }

  return async request => {
    const url = new URL(request.url);
    const headers = { 'Access-Control-Allow-Origin': origin, 'Cache-Control': 'no-store' };
    const reply = (status, body) => Response.json(body, { status, headers });
    try {
      if (request.method === 'GET') {
        let page;
        try { page = clean(url.searchParams.get('page') || ''); } catch { return reply(400, { error: '请求格式不对。' }); }
        const { state } = await queue(load);
        const list = Object.hasOwn(state.pages, page) ? state.pages[page] : [];
        return reply(200, { comments: list.map(shown) });
      }
      if (request.headers.get('origin') !== origin) return Response.json({ error: '只能在读书笔记网站里评论。' }, { status: 403 });
      if (request.method === 'OPTIONS') {
        return new Response(null, {
          status: 204,
          headers: { ...headers, 'Access-Control-Allow-Methods': 'GET, POST, DELETE', 'Access-Control-Allow-Headers': 'Content-Type, Authorization', 'Access-Control-Max-Age': '86400' }
        });
      }
      if (request.method === 'POST') return await post(request, reply);
      if (request.method === 'DELETE') return await remove(request, url, reply);
      return reply(405, { error: '不支持这个操作。' });
    } catch (error) {
      console.error('comments: failed', error);
      return reply(503, { error: '评论功能暂时不可用，请稍后再试。' });
    }
  };
}
