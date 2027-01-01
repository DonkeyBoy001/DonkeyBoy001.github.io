import { createHash } from 'node:crypto';

// 每篇笔记只生成一次，按正文内容记住；笔记改过以后会自动重新生成。同样占用全站的次数
export function createSummaryHandler({ origin, take, findNote, load, save, generate }) {
  const ready = new Map();
  const working = new Map();

  async function make(note, key) {
    const saved = await load(key);
    if (saved) return saved;
    const quota = await take('summary');
    if (!quota.ok) return { error: '现在生成总结的次数用完了，请明天再来。' };
    const result = await generate(note);
    const points = (result?.points || []).map(point => String(point).trim()).filter(Boolean).slice(0, 5);
    const summary = String(result?.summary || '').trim();
    if (!summary || !points.length) throw new Error('empty summary');
    await save(key, { summary, points });
    return { summary, points };
  }

  return async request => {
    const headers = { 'Access-Control-Allow-Origin': origin, 'Cache-Control': 'no-store' };
    const reply = (status, body, extra) => Response.json(body, { status, headers: { ...headers, ...extra } });
    try {
      const note = await findNote(new URL(request.url).searchParams.get('page') || '');
      if (!note) return reply(404, { error: '没有找到这篇笔记，刚发布的话请过几分钟再试。' });
      const key = createHash('sha256').update(`${note.slug}\n${note.text}`).digest('hex').slice(0, 32);
      let result = ready.get(key);
      if (!result) {
        // 同时点开的人共用一次生成
        if (!working.has(key)) working.set(key, make(note, key).finally(() => working.delete(key)));
        result = await working.get(key);
        if (result.error) return reply(429, result);
        ready.set(key, result);
      }
      return reply(200, result, { 'Cache-Control': 'public, max-age=0, s-maxage=3600' });
    } catch (error) {
      console.error('summary: failed', error);
      return reply(503, { error: '总结没有生成成功，请稍后再点一次。' });
    }
  };
}
