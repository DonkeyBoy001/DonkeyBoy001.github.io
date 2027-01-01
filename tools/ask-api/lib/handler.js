import { createHmac } from 'node:crypto';

const MAX_QUESTION = 500;
const MAX_TURNS = 3;
const MAX_ANSWER = 4000;
const MAX_BODY = 40000;

const json = (status, body, headers) => Response.json(body, { status, headers });

// IPv6 用户常常拿到一整段地址，按前 64 位算同一个人
export function network(ip) {
  if (!ip.includes(':')) return ip;
  const mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (mapped) return mapped[1];
  const [head, tail] = ip.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const full = tail === undefined ? left : [...left, ...Array(8 - left.length - right.length).fill('0'), ...right];
  return full.slice(0, 4).map(part => parseInt(part, 16).toString(16)).join(':');
}

function parse(body) {
  const question = typeof body?.question === 'string' ? body.question.trim() : '';
  if (!question) return { error: '请先写下问题。' };
  if (question.length > MAX_QUESTION) return { error: `问题太长了，最多 ${MAX_QUESTION} 字。` };
  const history = [];
  for (const turn of Array.isArray(body.history) ? body.history.slice(-MAX_TURNS) : []) {
    if (typeof turn?.question !== 'string' || typeof turn?.answer !== 'string') continue;
    const asked = turn.question.trim().slice(0, MAX_QUESTION);
    const answer = turn.answer.trim().slice(0, MAX_ANSWER);
    if (asked && answer) history.push({ question: asked, answer });
  }
  return { question, history, page: String(body.page || '') };
}

export function createHandler({ origins, secret, take, findNote, answer }) {
  return async request => {
    const origin = request.headers.get('origin');
    if (!origins.includes(origin)) return json(403, { error: '只能在读书笔记网站里提问。' });
    const cors = {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Expose-Headers': 'X-Questions-Left',
      'Cache-Control': 'no-store',
      Vary: 'Origin'
    };
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: { ...cors, 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400' }
      });
    }
    if (request.method !== 'POST') return json(405, { error: '只支持提问。' }, cors);

    let input;
    try {
      const raw = await request.text();
      if (raw.length > MAX_BODY) return json(413, { error: '内容太长了。' }, cors);
      input = parse(JSON.parse(raw));
    } catch {
      return json(400, { error: '请求格式不对。' }, cors);
    }
    if (input.error) return json(400, { error: input.error }, cors);

    // 先确认是网站里的笔记，再计次数，最后才调用 AI。计数出错时不放行
    let quota;
    let note;
    try {
      note = await findNote(input.page);
      if (!note) return json(404, { error: '没有找到这篇笔记。' }, cors);
      const ip = request.headers.get('x-real-ip');
      if (!secret || !ip) throw new Error('missing secret or visitor address');
      // 只保存加密后的编号，不保存访客的 IP
      quota = await take(createHmac('sha256', secret).update(network(ip)).digest('hex').slice(0, 20));
    } catch (error) {
      console.error('ask: not ready', error);
      return json(503, { error: '提问功能暂时不可用，请稍后再试。' }, cors);
    }
    if (!quota.ok) return json(429, { error: quota.reason }, cors);

    // 每行一个 JSON：{text} 是一段回答，{done} 表示说完，{error} 表示出错
    const abort = new AbortController();
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        const send = line => { if (!abort.signal.aborted) controller.enqueue(encoder.encode(`${JSON.stringify(line)}\n`)); };
        try {
          const end = await answer({ note, question: input.question, history: input.history, signal: abort.signal, onText: text => send({ text }) });
          send(end === 'content-filter' ? { error: '这个问题 AI 不能回答，换个问法试试。' } : { done: true, cut: end === 'length' });
        } catch (error) {
          if (!abort.signal.aborted) console.error('ask: model failed', error?.status, error?.message);
          send({ error: 'AI 暂时不可用，请稍后再试。' });
        }
        if (!abort.signal.aborted) controller.close();
      },
      cancel() { abort.abort(); }
    });
    return new Response(stream, {
      headers: { ...cors, 'Content-Type': 'application/x-ndjson; charset=utf-8', 'X-Questions-Left': String(quota.left) }
    });
  };
}
