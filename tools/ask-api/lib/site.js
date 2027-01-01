import { get, put, BlobPreconditionFailedError } from '@vercel/blob';

export const SITE = 'https://donkeyboy001.github.io';
// 经 Vercel AI Gateway 调用，部署后自动带身份，不需要密钥。换模型前先确认免费额度能用
export const MODEL = 'alibaba/qwen3.7-flash';
export const MAX_NOTE = 60000;

// 一个文件存一份状态，写入时带版本号，别人先写过就返回 null
const blobStore = file => ({
  async read() {
    const result = await get(file, { access: 'private', useCache: false });
    if (!result) return null;
    return { state: await new Response(result.stream).json(), version: result.blob.etag };
  },
  async write(state, version) {
    try {
      const options = version ? { ifMatch: version, allowOverwrite: true } : { allowOverwrite: false };
      const blob = await put(file, JSON.stringify(state), { access: 'private', contentType: 'application/json', ...options });
      return blob.etag;
    } catch (error) {
      if (error instanceof BlobPreconditionFailedError) return null;
      // 第一次写入时别人抢先建好了文件
      if (!version && /already exists/i.test(error.message)) return null;
      throw error;
    }
  }
});
export const store = blobStore('usage.json');
// 预览部署用单独的文件，测试不会混进正式的评论
export const commentStore = blobStore(process.env.VERCEL_ENV === 'production' ? 'comments.json' : 'comments-preview.json');

// 笔记正文来自网站自己的搜索索引，访客不能自己传正文进来
const MINUTE = 60 * 1000;
let notes = { at: 0, list: [] };
async function refresh(maxAge) {
  if (Date.now() - notes.at > maxAge) {
    try {
      const response = await fetch(`${SITE}/search.json`, { signal: AbortSignal.timeout(8000) });
      if (!response.ok) throw new Error(`search.json ${response.status}`);
      notes = { at: Date.now(), list: await response.json() };
    } catch (error) {
      if (!notes.list.length) throw error;
      console.warn('ask: using old notes', error.message);
    }
  }
}

export const clean = url => decodeURI(url).replace(/index\.html$/, '');
export async function findNote(page) {
  let path;
  try { path = clean(page); } catch { return undefined; }
  const find = () => notes.list.find(note => note.text && clean(note.url) === path);
  await refresh(10 * MINUTE);
  if (!find()) await refresh(MINUTE); // 可能是刚发布的新笔记
  return find();
}
