import { marked } from '../vendor/marked.js';
import DOMPurify from '../vendor/purify.js';

export const render = text => DOMPurify.sanitize(marked.parse(text, { gfm: true, breaks: true }), {
  FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select'],
  FORBID_ATTR: ['style']
});

// 每篇日志是一个带 front matter 的 Markdown 文件，可以直接搬进 Hexo
export const toFile = ({ title, date, body }) =>
  `---\ntitle: ${JSON.stringify(title)}\ndate: ${date}:00\n---\n\n${body}`;
export const fromFile = text => text.replace(/^---\n[\s\S]*?\n---\n\n?/, '');

export const byDate = (a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id);
