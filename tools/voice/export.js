// 导出朗读稿：打开每篇笔记，用网页自己的规则取出要念的段落，供 speak.py 录音。
// 用法：node tools/voice/export.js 输出文件.json（需要 playwright）
const fs = require('fs');
const http = require('http');
const path = require('path');
const { chromium } = require('playwright');

const ROOT = path.join(__dirname, '../..');
const SKIP = ['终身学习', 'mask']; // 基本是整本书的原文，不公开录音

(async () => {
  const server = http.createServer((req, res) => {
    let file = path.join(ROOT, decodeURIComponent(req.url.split('?')[0]));
    if (file.endsWith('/')) file += 'index.html';
    fs.readFile(file, (error, data) => {
      const type = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' }[path.extname(file)];
      res.writeHead(error ? 404 : 200, type ? { 'Content-Type': type } : {});
      res.end(data);
    });
  }).listen(0);
  const base = `http://localhost:${server.address().port}`;
  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.route(url => !url.href.startsWith(base), route => route.abort());
  const notes = [];
  for (const dir of fs.globSync('20[0-9][0-9]/*/*/*/index.html', { cwd: ROOT }).sort()) {
    const slug = path.basename(path.dirname(dir));
    if (SKIP.includes(slug)) continue;
    await page.goto(`${base}/${path.dirname(dir).split('/').map(encodeURIComponent).join('/')}/`, { waitUntil: 'domcontentloaded' });
    const found = await page.evaluate(() => {
      const take = selector => {
        const el = document.querySelector(selector);
        if (!el || !document.querySelector('.note-assistant')) return null;
        const blocks = window.noteSpeech.blocksOf(el);
        const texts = blocks.map(b => b.text);
        return { hash: window.noteSpeech.fingerprint(texts), blocks: blocks.map(b => ({ text: b.text, heading: /^H\d$/.test(b.block.tagName) })) };
      };
      return { '': take('.post-body'), '.summary': take('#note-summary:not([data-remote]) .note-summary-text') };
    });
    for (const [suffix, note] of Object.entries(found)) {
      if (note && note.blocks.length) notes.push({ name: slug + suffix, ...note });
    }
  }
  await browser.close();
  server.close();
  fs.writeFileSync(process.argv[2], JSON.stringify(notes, null, 1));
  const size = notes.reduce((sum, note) => sum + note.blocks.reduce((n, b) => n + b.text.length, 0), 0);
  console.log(`导出 ${notes.length} 份朗读稿，共 ${size} 字`);
})();
