#!/usr/bin/env node
/*
 * 对 Hexo 生成的静态页面做后处理。可重复运行，结果不变。
 * 用法（在网站根目录，即 index.html 所在目录）：node tools/optimize.js
 *
 * 注意：`hexo deploy` 会用新生成的文件覆盖这个仓库，之后需要重新处理一次。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SITE_URL = 'https://donkeyboy001.github.io'; // 重新绑定自定义域名后改这里
const OLD_URL = 'https://www.zhoujoe.us';
const ROOT = path.resolve(process.argv[2] || process.cwd());
const EXCERPT_LENGTH = 140;
const BODY_OPEN = '<div class="post-body" itemprop="articleBody">';

const at = (...p) => path.join(ROOT, ...p);
const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
  if (e.name.startsWith('.') || e.name === 'node_modules' || e.name === 'tools') return [];
  const p = path.join(dir, e.name);
  return e.isDirectory() ? walk(p) : p.endsWith('.html') ? [p] : [];
});
const writeIfChanged = (file, data) => {
  if (!fs.existsSync(file) || !fs.readFileSync(file).equals(Buffer.from(data))) fs.writeFileSync(file, data);
};

const ENTITIES = { lt: '<', gt: '>', quot: '"', nbsp: ' ', amp: '&' };
const decode = s => s
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
  .replace(/&(lt|gt|quot|nbsp|amp);/g, (_, n) => ENTITIES[n]);
const escape = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const toText = html => decode(html
  .replace(/<td class="gutter">[\s\S]*?<\/td>/g, '')
  .replace(/<(script|style|svg|annotation)\b[\s\S]*?<\/\1>/g, '')
  .replace(/<\/?(p|div|li|br|h\d|tr|td|th|pre|blockquote)\b[^>]*>/g, ' ')
  .replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();

function excerpt(body) {
  const prose = toText(body
    .replace(/<!--noindex-->[\s\S]*?<!--\/noindex-->/g, '') // 主题自带的“阅读全文”按钮
    .replace(/<h[1-6][\s\S]*?<\/h[1-6]>/g, '')
    .replace(/<figure[\s\S]*?<\/figure>/g, '')
    .replace(/<pre[\s\S]*?<\/pre>/g, '')
    .replace(/<span class="katex[\s\S]*?<\/p>/g, '</p>')
    .replace(/<table[\s\S]*?<\/table>/g, ''));
  const chars = [...prose];
  return chars.length > EXCERPT_LENGTH ? chars.slice(0, EXCERPT_LENGTH).join('').trim() + '…' : prose;
}

// 图片：把指向本机路径的地址改到网站里的文件
function resolveImage(src, pageDir) {
  const file = decodeURIComponent(src).split('/').pop();
  const webp = 'images/notes/' + file.replace(/\.\w+$/, '.webp');
  if (fs.existsSync(at(webp))) return '/' + webp;
  if (fs.existsSync(path.join(pageDir, file))) {
    return '/' + path.relative(ROOT, path.join(pageDir, file)).split(path.sep).map(encodeURIComponent).join('/');
  }
  return null;
}

function fixImages(html, pageDir) {
  html = html.replace(/(https:\/\/[\w.]+)?(\/(?:Users|\.us)\/[^"\s<>]+?\.(?:png|jpe?g|gif))(?=")/g, (all, host, src) => {
    const found = resolveImage(src, pageDir);
    return found ? (host ? SITE_URL : '') + found : all;
  });
  // 内嵌的 base64 图片会拖慢整页，拆成独立文件
  html = html.replace(/src="data:image\/(png|jpeg|gif);base64,([^"]+)"/g, (_, type, data) => {
    const buf = Buffer.from(data, 'base64');
    const name = `images/notes/${crypto.createHash('sha1').update(buf).digest('hex').slice(0, 12)}.${type}`;
    fs.mkdirSync(at('images/notes'), { recursive: true });
    if (!fs.existsSync(at(name))) fs.writeFileSync(at(name), buf);
    return `src="/${name}"`;
  });
  const start = html.indexOf(BODY_OPEN);
  if (start < 0) return html;
  return html.slice(0, start) + html.slice(start).replace(/<img (?!loading=)/g, '<img loading="lazy" decoding="async" ');
}

function transform(html, file) {
  const dropScript = re => { html = html.replace(re, ''); };

  // 失效、重复或会挡住正文显示的第三方脚本
  dropScript(/\s*<link rel="stylesheet" href="[^"]*\/(?:animate\.css|pace)\/[^>]*>/g);
  dropScript(/\s*<script src="[^"]*\/(?:pace|animejs|algoliasearch|instantsearch\.js)\/[^>]*><\/script>/g);
  dropScript(/\s*<script src="\/js\/(?:third-party\/(?:pace|search\/algolia-search|statistics\/lean-analytics)|injector)\.js"><\/script>/g);
  dropScript(/\s*<script class="next-config" data-name="leancloud_visitors"[\s\S]*?<\/script>/g);
  dropScript(/\s*<script>\s*\(\(window\.gitter[\s\S]*?<\/script>/g);
  dropScript(/\s*<script src="https:\/\/sidecar\.gitter\.im[^>]*><\/script>/g);
  dropScript(/\s*<link rel="(?:stylesheet|preload)"[^>]*href="\/css\/injector\/[^>]*>/g);
  dropScript(/<div class="moon-menu">[\s\S]*?(?=<\/body>)/g);
  dropScript(/\s*<span id="[^"]*" class="post-meta-item leancloud_visitors"[\s\S]*?<span class="leancloud-visitors-count"><\/span>\s*<\/span>/g);
  dropScript(/\s*<div class="algolia-(?:stats|hits|pagination)">(?:<hr>)?<\/div>/g);

  html = html.replace(/("motion":\{"enable":)true/, '$1false')
    .replace(/("copycode":\{"enable":)false/, '$1true')
    .replace(' class="use-motion"', '');

  // 指向不存在页面的菜单
  html = html.replace(/<li class="menu-item menu-item-(?:about|sitemap|commonweal)">[\s\S]*?<\/li>/g, '');

  // 网址只改元信息，不动正文
  html = html.replace(/<(?:meta|link)\b[^>]*>|<script class="next-config"[\s\S]*?<\/script>/g,
    tag => tag.split(OLD_URL).join(SITE_URL).replace('"hostname":"www.zhoujoe.us"', `"hostname":"${new URL(SITE_URL).hostname}"`));

  html = fixImages(html, path.dirname(file));

  // 标签地址区分大小写，这个标签的实际目录是 Web-Development
  html = html.replace(/href="\/tags\/Web-development\/"/g, 'href="/tags/Web-Development/"');

  // 没写标题的文章用地址里的名字
  html = html.replace(/(<a [^>]*?href="([^"]+)"[^>]*>\s*(?:<span itemprop="name">)?)Untitled(?=<)/g,
    (_, open, href) => open + escape(decodeURIComponent(href).split('/').filter(Boolean).pop()));

  // 列表页只留摘要
  if (/"isHome":true/.test(html)) {
    html = html.replace(/<article\b[\s\S]*?<\/article>/g, article => {
      const start = article.indexOf(BODY_OPEN);
      const end = article.lastIndexOf('<footer class="post-footer">');
      const href = (article.match(/<a href="([^"]+)" class="post-title-link"/) || [])[1];
      if (start < 0 || end < 0 || !href || article.includes('post-excerpt')) return article;
      const text = excerpt(article.slice(start + BODY_OPEN.length, end));
      return article.slice(0, start) + BODY_OPEN
        + (text ? `\n      <p class="post-excerpt">${escape(text)}</p>` : '')
        + `\n      <a class="read-more" href="${href}">Read more</a>\n    </div>\n    `
        + article.slice(end);
    });
  }

  // 正文以中文为主的页面标成中文，便于换行、朗读和翻译
  const main = toText(html.slice(html.indexOf('<div class="main-inner'), html.lastIndexOf('<footer class="footer">')));
  const cjk = (main.match(/[\u4e00-\u9fff]/g) || []).length;
  const words = (main.match(/[A-Za-z]+/g) || []).length;
  html = html.replace(/<html lang="[^"]*">/, `<html lang="${cjk > words ? 'zh-CN' : 'en'}">`);

  // 公式缺少 KaTeX 样式时会重复显示成两份乱码
  if (html.includes('class="katex"') && !html.includes('/css/katex/')) {
    html = html.replace('</head>', '<link rel="stylesheet" href="/css/katex/katex.min.css">\n</head>');
  }

  if (!html.includes('/css/custom.css')) {
    html = html.replace('</head>', `<script>try{var t=localStorage.getItem('theme')}catch(e){}document.documentElement.dataset.theme=t||(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light')</script>
<link rel="stylesheet" href="/css/custom.css">
</head>`);
  }
  if (!html.includes('/js/site.js')) {
    html = html.replace('<script src="/js/comments.js">', '<script src="/js/site.js"></script><script src="/js/comments.js">');
  }
  return html;
}

const files = walk(ROOT);
const posts = [];
for (const file of files) {
  const rel = path.relative(ROOT, file).split(path.sep).join('/');
  const html = transform(fs.readFileSync(file, 'utf8'), file);
  writeIfChanged(file, html);
  if (!/^\d{4}\/\d\d\/\d\d\//.test(rel)) continue;
  const start = html.indexOf(BODY_OPEN);
  const get = re => decode((html.match(re) || [])[1] || '');
  const slug = rel.split('/').slice(3, -1).join('/');
  posts.push({
    title: get(/<meta property="og:title" content="([^"]*)"/) || slug,
    url: '/' + rel.replace(/index\.html$/, '').split('/').map(encodeURIComponent).join('/'),
    date: rel.slice(0, 10).replace(/\//g, '-'),
    modified: get(/article:modified_time" content="([^"]*)"/).slice(0, 10),
    tags: [...html.matchAll(/<a href="[^"]*" rel="tag"># ([^<]*)</g)].map(m => decode(m[1])),
    text: toText(html.slice(start, html.indexOf('<footer class="post-footer">', start)))
  });
}
posts.sort((a, b) => b.url.localeCompare(a.url));
writeIfChanged(at('search.json'), JSON.stringify(posts.map(({ modified, ...post }) => post)));

const urls = [{ url: '/' }, { url: '/archives/' }, { url: '/categories/' }, { url: '/tags/' }, ...posts];
writeIfChanged(at('sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map(p => `  <url><loc>${SITE_URL}${escape(p.url)}</loc>${p.modified ? `<lastmod>${p.modified}</lastmod>` : ''}</url>`).join('\n')}
</urlset>
`);
writeIfChanged(at('robots.txt'), `User-agent: *\nAllow: /\nSitemap: ${SITE_URL}/sitemap.xml\n`);

// 404 页沿用标签页的外壳
const shell = fs.readFileSync(at('tags/index.html'), 'utf8');
const mainStart = shell.indexOf('<div class="main-inner');
const mainEnd = shell.lastIndexOf('</main>');
writeIfChanged(at('404.html'), (shell.slice(0, mainStart)
  + `<div class="main-inner page posts-expand">
  <div class="post-block not-found">
    <h2>没有找到这个页面</h2>
    <p>地址可能写错了，或者文章已经移动。</p>
    <p><a class="read-more" href="/">回到首页</a> <a class="read-more" href="/archives/">浏览全部文章</a></p>
  </div>
</div>
  ` + shell.slice(mainEnd))
  .replace(/<title>[\s\S]*?<\/title>/, '<title>404 | Notes</title>')
  .replace(/<html lang="[^"]*">/, '<html lang="zh-CN">')
  .replace(/\s*<link rel="canonical"[^>]*>/, '\n<meta name="robots" content="noindex">')
  .replace(/\s*<meta property="og:[^>]*>/g, ''));

console.log(`处理了 ${files.length} 个页面，索引了 ${posts.length} 篇文章`);
