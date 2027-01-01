/* 用 GitHub 仓库存日志：每篇一个 .md 文件，外加一个 index.json 目录，每次改动一起提交 */
import { toFile, fromFile } from './markdown.js';

const API = 'https://api.github.com';

export class GitHubError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
export class ConflictError extends Error {}

export async function request(token, path, { method = 'GET', body, raw } = {}) {
  let res;
  try {
    res = await fetch(API + path, {
      method,
      cache: 'no-store',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28'
      },
      body: body && JSON.stringify(body)
    });
  } catch (e) {
    throw new GitHubError(0, '连不上 GitHub，请检查网络。');
  }
  if (res.ok) return raw ? res.text() : res.json();
  const detail = await res.json().catch(() => ({}));
  throw new GitHubError(res.status, detail.message || `GitHub 返回 ${res.status}`);
}

const decodeBase64 = data => new TextDecoder().decode(Uint8Array.from(atob(data.replace(/\s/g, '')), c => c.charCodeAt(0)));

export class Store {
  constructor(token, owner, repo, branch) {
    this.token = token;
    this.path = `/repos/${owner}/${repo}`;
    this.branch = branch;
    // 公开仓库的提交记录谁都能看，不带上真实邮箱
    this.author = { name: owner, email: `${owner}@users.noreply.github.com` };
  }

  call(path, options) {
    return request(this.token, this.path + path, options);
  }

  // 令牌能不能写：建一个不属于任何提交的空文件对象，仓库内容不变
  checkWrite() {
    return this.call('/git/blobs', { method: 'POST', body: { content: '', encoding: 'utf-8' } });
  }

  async load() {
    let head;
    try {
      head = (await this.call(`/git/ref/heads/${this.branch}`)).object.sha;
    } catch (e) {
      if (e.status === 404) return { head: null, files: new Set(), entries: [] };
      throw e;
    }
    const root = (await this.call(`/git/commits/${head}`)).tree.sha;
    const { tree } = await this.call(`/git/trees/${root}`);
    const index = tree.find(f => f.path === 'index.json');
    const entries = index ? JSON.parse(decodeBase64((await this.call(`/git/blobs/${index.sha}`)).content)) : [];
    return { head, root, files: new Set(tree.map(f => f.path)), entries };
  }

  async read(id) {
    return fromFile(await this.call(`/contents/${id}.md?ref=${this.branch}`, { raw: true }));
  }

  // base 是打开这篇时的更新时间；对不上说明别的设备改过
  put(entry, body, base) {
    const { id, title, date, updated } = entry;
    return this.commit(`保存 ${title}`, state => {
      const old = state.entries.find(e => e.id === id);
      if (old && base && old.updated !== base) throw new ConflictError();
      return {
        files: [{ path: `${id}.md`, mode: '100644', type: 'blob', content: toFile({ title, date, body }) }],
        entries: [...state.entries.filter(e => e.id !== id), { id, title, date, updated }]
      };
    });
  }

  // 一次提交存入多篇新日志，items 是 [{ entry, body }]
  add(items) {
    return this.commit(`上传 ${items.length} 篇日志`, state => ({
      files: items.map(({ entry: { id, title, date }, body }) =>
        ({ path: `${id}.md`, mode: '100644', type: 'blob', content: toFile({ title, date, body }) })),
      entries: [...state.entries, ...items.map(({ entry: { id, title, date, updated } }) => ({ id, title, date, updated }))]
    }));
  }

  remove(id) {
    return this.commit(`删除 ${id}`, state => {
      const path = `${id}.md`;
      if (!state.files.has(path) && !state.entries.some(e => e.id === id)) return null;
      return {
        files: state.files.has(path) ? [{ path, mode: '100644', type: 'blob', sha: null }] : [],
        entries: state.entries.filter(e => e.id !== id)
      };
    });
  }

  async commit(message, change) {
    for (let attempt = 0; ; attempt++) {
      const state = await this.load();
      const next = change(state);
      if (!next) return;
      const index = { path: 'index.json', mode: '100644', type: 'blob', content: JSON.stringify(next.entries, null, 1) };
      const tree = await this.call('/git/trees', {
        method: 'POST',
        body: { ...(state.root && { base_tree: state.root }), tree: [...next.files, index] }
      });
      const commit = await this.call('/git/commits', {
        method: 'POST',
        body: { message, tree: tree.sha, parents: state.head ? [state.head] : [], author: this.author }
      });
      try {
        if (state.head) await this.call(`/git/refs/heads/${this.branch}`, { method: 'PATCH', body: { sha: commit.sha } });
        else await this.call('/git/refs', { method: 'POST', body: { ref: `refs/heads/${this.branch}`, sha: commit.sha } });
        return;
      } catch (e) {
        // 同时有别的提交先进去了：基于最新内容重来
        if (![409, 422].includes(e.status) || attempt >= 2) throw e;
      }
    }
  }
}
