/* /journal/ 页面：列出已发表的日志，地址带 #编号 时显示单篇 */
import { OWNER, PUBLIC_REPO, PUBLIC_BRANCH } from './config.js';
import { render, fromFile, byDate } from './markdown.js';

const BASE = `https://raw.githubusercontent.com/${OWNER}/${PUBLIC_REPO}/${PUBLIC_BRANCH}/`;
const PAGE_TITLE = document.title;

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
const message = text => el('p', { textContent: text });

async function get(file) {
  const res = await fetch(BASE + file);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(res.status);
  return res.text();
}

export function mount(root) {
  let latest = 0;

  async function show() {
    const turn = ++latest;
    const id = decodeURIComponent(location.hash.slice(1));
    let nodes;
    let title = PAGE_TITLE;
    try {
      const entries = JSON.parse(await get('index.json') || '[]').sort(byDate);
      const entry = entries.find(e => e.id === id);
      if (entry) {
        const text = await get(`${entry.id}.md`);
        if (text === null) throw new Error('404');
        title = `${entry.title} | Notes`;
        nodes = [
          el('p', {}, el('a', { href: '#', className: 'read-more', textContent: '全部日志' })),
          el('h2', { textContent: entry.title }),
          el('time', { dateTime: entry.date.replace(' ', 'T'), textContent: entry.date }),
          el('div', { className: 'post-body', innerHTML: render(fromFile(text)) })
        ];
      } else if (id) {
        nodes = [message('没有找到这篇日志，可能已经删除，或者刚发表还没更新。'), el('a', { href: '#', className: 'read-more', textContent: '全部日志' })];
      } else if (entries.length) {
        nodes = [el('ul', {}, ...entries.map(e => el('li', {},
          el('a', { href: `#${encodeURIComponent(e.id)}`, textContent: e.title }),
          el('time', { dateTime: e.date.slice(0, 10), textContent: e.date.slice(0, 10) }))))];
      } else {
        nodes = [message('还没有发表日志。')];
      }
    } catch (e) {
      nodes = [message('日志加载失败，请检查网络后刷新页面。')];
    }
    if (turn !== latest || !root.isConnected) return;
    root.replaceChildren(...nodes);
    document.title = title;
  }

  const onHash = () => {
    if (!root.isConnected) return window.removeEventListener('hashchange', onHash);
    show();
  };
  window.addEventListener('hashchange', onHash);
  show();
}
