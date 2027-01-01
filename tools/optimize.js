#!/usr/bin/env node
/*
 * 对 Hexo 生成的静态页面做后处理。可重复运行，结果不变。
 * 在 Hexo 源文件夹里由 scripts/optimize.js 于部署前自动调用，也可以手动运行：
 *   node tools/optimize.js [生成结果目录] [文章源目录]
 * 给出文章源目录时，会把文章引用、但网站里还没有的本地图片一并复制过来。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SITE_URL = 'https://donkeyboy001.github.io'; // 重新绑定自定义域名后改这里
const OLD_URL = 'https://www.zhoujoe.us';
const ROOT = path.resolve(process.argv[2] || process.cwd());
const POSTS = process.argv[3] && path.resolve(process.argv[3]);
const EXCERPT_LENGTH = 140;
const BODY_OPEN = '<div class="post-body" itemprop="articleBody">';

// 首页目录的分组，按顺序取第一个匹配的；slug 用来归类没写分类或分类不准的文章
const GROUPS = [
  { name: '读书与成长', id: 'reading', match: /^(Reading notes|English Learning)$/i, slugs: ['mask', 'gens', 'texpocker'] },
  { name: 'AI 与机器学习', id: 'ai', match: /^(LLM|Machine Learning)$/i, slugs: ['basic Model', 'sam-model', 'Poster', 'CUDA', 'howtousecursor'] },
  { name: '面试与求职', id: 'interview', match: /^(Interview|System Design)$/i, slugs: ['Raw Data Store', 'AmazonML', 'amazonInterview'] },
  { name: '编程与技术', id: 'tech', match: /^(Technical stack|Algorithm)$/i, slugs: ['Learn-LLVM', 'python', 'java-knowledge', 'linux'] },
  { name: '其他', id: 'other', match: /^/, slugs: [] }
];
const groupOf = post => GROUPS.find(g => g.slugs.includes(post.slug))
  || GROUPS.find(g => [...post.categories, ...post.tags, ''].some(name => g.match.test(name)));

// 在页面显示前定好背景，避免闪一下。没有手动选过就按时间：6 点树影，12 点海边，18 点星空（js/backdrop.js 里也有一份）
const themeScript = "try{var b=localStorage.getItem('background')}catch(e){}var h=new Date().getHours(),d=document.documentElement.dataset;d.scene=/^(leaves|sea|stars)$/.test(b)?b:h<6||h>17?'stars':h<12?'leaves':'sea';d.theme=d.scene=='stars'?'dark':'light'";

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
let sourceImages;
function findSourceImage(file) {
  if (!POSTS) return null;
  if (!sourceImages) {
    sourceImages = new Map();
    for (const e of fs.readdirSync(POSTS, { withFileTypes: true, recursive: true })) {
      if (e.isFile() && /\.(png|jpe?g|gif)$/i.test(e.name)) sourceImages.set(e.name, path.join(e.parentPath || e.path, e.name));
    }
  }
  return sourceImages.get(file);
}

function resolveImage(src, pageDir) {
  const file = decodeURIComponent(src).split('/').pop();
  const webp = 'images/notes/' + file.replace(/\.\w+$/, '.webp');
  if (fs.existsSync(at(webp))) return '/' + webp;
  if (fs.existsSync(path.join(pageDir, file))) {
    return '/' + path.relative(ROOT, path.join(pageDir, file)).split(path.sep).map(encodeURIComponent).join('/');
  }
  const copied = 'images/notes/' + file;
  if (!fs.existsSync(at(copied))) {
    const source = findSourceImage(file);
    if (!source) {
      console.warn(`找不到图片：${file}（${path.relative(ROOT, pageDir)}）`);
      return null;
    }
    fs.mkdirSync(at('images/notes'), { recursive: true });
    fs.copyFileSync(source, at(copied));
  }
  return '/' + copied.split('/').map(encodeURIComponent).join('/');
}

function fixImages(html, pageDir) {
  html = html.replace(/(https:\/\/[\w.]+)?(\/(?:Users|\.us)\/[^"\s<>]+?\.(?:png|jpe?g|gif))(?=")/g, (all, host, src) => {
    const found = resolveImage(src, pageDir);
    return found ? (host ? SITE_URL : '') + found : all;
  });
  // 图床上的图片已经搬到 images/notes/，按文件名对应
  html = html.replace(/https:\/\/(?:p\.ipic\.vip|f005\.backblazeb2\.com)\/[^"\s<>]+?\.(?:png|jpe?g|gif|webp)(?=")/gi, (src, pos) => {
    const name = `images/notes/${decodeURIComponent(src).split('/').pop()}`;
    const found = [name.replace(/\.\w+$/, '.webp'), name].find(file => fs.existsSync(at(file)));
    return found ? (html.slice(0, pos).endsWith('content="') ? SITE_URL : '') + '/' + found.split('/').map(encodeURIComponent).join('/') : src;
  });
  // 只存在于本机、网站里找不到的图片，页面上只会显示裂图
  html = html.replace(/<img [^>]*src="\/Users\/[^"]*"[^>]*>/g, '');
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

// 每篇只留一个大标题。文章自带的标题只是文件名式的一个英文词时，用正文的大标题；
// 否则保留文章标题，正文大标题里有不同的内容就放到下面作副标题
const TITLES = new Map(); // 文章地址 → 页面标题
function pickTitle(html, slug) {
  const start = html.indexOf(BODY_OPEN);
  const title = decode((html.match(/<meta property="og:title" content="([^"]*)"/) || [])[1] || '') || slug;
  const heading = toText((html.slice(start).match(/^<div[^>]*>\s*<h1\b[^>]*>([\s\S]*?)<\/h1>/) || [])[1] || '');
  if (!heading || /^[\x21-\x7e]*$/.test(title)) return { title: heading || title, subtitle: '' };
  const words = s => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  const extra = words(heading).filter(w => !words(title).includes(w));
  const repeated = !extra.length || words(title).every(w => words(heading).includes(w)) || (extra.length === 1 && words(heading).length > 2);
  return { title, subtitle: repeated ? '' : heading };
}

function singleTitle(html, slug) {
  const { title, subtitle } = pickTitle(html, slug);
  const safe = escape(title);
  const start = html.indexOf(BODY_OPEN) + BODY_OPEN.length;
  const body = html.slice(start).replace(/^\s*<h1\b[^>]*>[\s\S]*?<\/h1>\n?/, '');
  if (body.length === html.length - start) return html;
  return (html.slice(0, start) + body)
    .replace(/<title>[\s\S]*?<\/title>/, () => `<title>${safe} | Notes</title>`)
    .replace(/(<meta property="og:title" content=")[^"]*/, (_, open) => open + safe)
    .replace(/(<meta itemprop="name" content=")[^"]* \| Notes(?=")/, (_, open) => `${open}${safe} | Notes`)
    .replace(/(<h1 class="post-title"[^>]*>)[\s\S]*?<\/h1>/, (_, open) =>
      `${open}${safe}</h1>${subtitle ? `\n        <p class="post-subtitle">${escape(subtitle)}</p>` : ''}`)
    // 目录去掉大标题这一层，下面的各级往上提
    .replace(/<ol class="nav"><li class="nav-item nav-level-1"><a [\s\S]*?<\/a>(?:<ol class="nav-child">([\s\S]*)<\/ol>)?<\/li><\/ol>(?=<\/div>)/, (_, items) =>
      (items ? `<ol class="nav">${items
        .replace(/nav-level-(\d)/g, (_, n) => `nav-level-${n - 1}`)
        .replace(/(<span class="nav-number">)\d+\./g, '$1')}</ol>` : ''))
    .replace(/\s*<div class="post-toc animated"><\/div>/, '')
    .replace(/sidebar-nav-active sidebar-toc-active(?=[\s\S]*?<div class="post-toc-wrap sidebar-panel">\s*<\/div>)/, 'sidebar-overview-active');
}

// 列表页和上一篇/下一篇里的文章标题，与文章页保持一致
function linkTitles(html) {
  return html
    .replace(/(<a [^>]*?href="([^"]+)" class="post-title-link"[^>]*>|<a class="post-title-link" href="([^"]+)"[^>]*>\s*<span itemprop="name">)[^<]*/g,
      (all, open, a, b) => (TITLES.has(a || b) ? open + escape(TITLES.get(a || b)) : all))
    .replace(/<a href="([^"]+)" rel="(next|prev)" title="[^"]*">[\s\S]*?<\/a>/g, (all, href, rel) => {
      if (!TITLES.has(href)) return all;
      const title = escape(TITLES.get(href));
      const icon = `<i class="fa fa-angle-${rel === 'next' ? 'right' : 'left'}"></i>`;
      return `<a href="${href}" rel="${rel}" title="${title}">\n                  ${rel === 'next' ? `${title} ${icon}` : `${icon} ${title}`}\n                </a>`;
    });
}

// AI 助手：标题下面的总结和朗读。总结写在 summaries.json 里，键是文章的 slug；
// 没写的由后台 tools/ask-api 在第一次点开时自动生成，太短的笔记只显示朗读
const SUMMARIES = JSON.parse(fs.readFileSync(path.join(__dirname, 'summaries.json'), 'utf8'));
const MIN_SUMMARY = 100;
const ASSISTANT = /<section class="note-assistant"[\s\S]*?<\/section>\n/;
function addAssistant(html, slug) {
  const start = html.indexOf(BODY_OPEN);
  const text = start < 0 ? '' : toText(html.slice(start, html.indexOf('<footer class="post-footer">', start)));
  if (!text) return html;
  const note = Object.hasOwn(SUMMARIES, slug) && SUMMARIES[slug];
  const summary = note || text.length >= MIN_SUMMARY;
  const button = (action, icon, label, extra = '') =>
    `<button type="button" data-action="${action}"${extra}><i class="fa ${icon}"></i>${label}</button>`;
  // tools/voice 录好的朗读，没有录音的用浏览器的声音念
  const recording = name => (fs.existsSync(at(`audio/${name}.json`)) ? ` data-audio="/audio/${encodeURIComponent(name)}.json"` : '');
  return html.slice(0, start) + `<section class="note-assistant" lang="zh-CN" aria-label="AI 助手">
<div class="note-assistant-actions">${summary ? button('summary', 'fa-wand-magic-sparkles', 'AI 总结', ' aria-expanded="false" aria-controls="note-summary"') : ''}${button('read', 'fa-volume-high', '朗读全文', recording(slug))}${button('ask', 'fa-comment-dots', '问 AI', ' aria-expanded="false" aria-controls="note-ask"')}</div>${summary ? `
<div class="note-summary" id="note-summary"${note ? '' : ' data-remote'} hidden>
<div class="note-summary-text" aria-live="polite">${note ? `<p>${escape(note.summary)}</p>
<ul>
${note.points.map(p => `<li>${escape(p)}</li>`).join('\n')}
</ul>` : ''}</div>
<div class="note-summary-foot"><small>由 AI 生成，可能有遗漏，以原文为准。</small>${button('read-summary', 'fa-volume-high', '朗读总结', recording(`${slug}.summary`))}</div>
</div>` : ''}
<div class="note-ask" id="note-ask" hidden>
<div class="note-ask-log" aria-live="polite"></div>
<form><textarea name="question" rows="2" maxlength="500" required aria-label="你的问题" placeholder="关于这篇笔记，想问什么？"></textarea><button type="submit">提问</button></form>
<small>问题会发给 AI 处理，请不要写隐私内容。回答可能有错，以原文为准。</small>
</div>
</section>
` + html.slice(start);
}

// 相关笔记：列在文章末尾。related.json 里有人工挑选的（键和值都是文章的 slug）；
// 没写进去的新笔记，按标题、标签、总结和正文的用词自动找最相近的
const RELATED = JSON.parse(fs.readFileSync(path.join(__dirname, 'related.json'), 'utf8'));
const RELATED_SECTION = /<section class="note-related[\s\S]*?<\/section>\n\s*/;
const RELATED_COUNT = 3;
const RELATED_MIN_TEXT = 250; // 几乎空白的笔记不自动推荐
const RELATED_MIN_SCORE = 0.05;

function similarPosts(posts) {
  const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
  const termsOf = posts.map(p => {
    const terms = new Map();
    const note = Object.hasOwn(SUMMARIES, p.slug) ? SUMMARIES[p.slug] : { summary: '', points: [] };
    for (const [text, weight] of [[[p.title, ...p.tags].join(' '), 3], [[note.summary, ...note.points].join(' '), 3], [p.text, 1]]) {
      const counts = new Map();
      for (const { segment, isWordLike } of segmenter.segment(text.toLowerCase())) {
        if (isWordLike && segment.length > 1 && !/^[\d.]+$/.test(segment)) counts.set(segment, (counts.get(segment) || 0) + 1);
      }
      for (const [term, n] of counts) terms.set(term, (terms.get(term) || 0) + weight * (1 + Math.log(n)));
    }
    return terms;
  });
  const seenIn = new Map();
  for (const terms of termsOf) for (const term of terms.keys()) seenIn.set(term, (seenIn.get(term) || 0) + 1);
  const vectors = termsOf.map(terms => {
    const weighted = [...terms].map(([term, w]) => [term, w * Math.log(posts.length / seenIn.get(term))]);
    const length = Math.hypot(...weighted.map(([, w]) => w)) || 1;
    return new Map(weighted.map(([term, w]) => [term, w / length]));
  });
  const score = (a, b) => [...vectors[a]].reduce((sum, [term, w]) => sum + w * (vectors[b].get(term) || 0), 0);
  // 很长的笔记和谁都有点像，减去它的平均相似度，免得到处都推荐它
  const average = new Map();
  const averageOf = i => {
    if (!average.has(i)) average.set(i, posts.reduce((sum, _, j) => sum + (j === i ? 0 : score(i, j)), 0) / Math.max(1, posts.length - 1));
    return average.get(i);
  };
  return post => {
    const i = posts.indexOf(post);
    return posts
      .map((p, j) => ({ p, score: j === i || p.text.length < RELATED_MIN_TEXT ? 0 : (score(i, j) - averageOf(j)) * (groupOf(p) === groupOf(post) ? 1.5 : 1) }))
      .filter(x => x.score >= RELATED_MIN_SCORE)
      .sort((a, b) => b.score - a.score)
      .slice(0, RELATED_COUNT)
      .map(x => x.p);
  };
}

function addRelated(html, related) {
  const end = html.indexOf('<div class="post-nav">', html.indexOf('<footer class="post-footer">'));
  if (end < 0 || !related.length) return html;
  return html.slice(0, end) + `<section class="note-related home-group" lang="zh-CN" aria-labelledby="note-related">
<h2 id="note-related">相关笔记</h2>
<ul>
${related.map(p => `<li><a href="${escape(p.url)}">${escape(p.title)}</a><time datetime="${p.date}">${p.date}</time></li>`).join('\n')}
</ul>
</section>
          ` + html.slice(end);
}

function transform(html, file) {
  html = html.replace(ASSISTANT, '').replace(RELATED_SECTION, ''); // 先去掉上次生成的，最后再加回来，不影响下面的判断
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

  // 菜单里的日志入口
  if (!html.includes('menu-item-journal')) {
    html = html.replace(/<li class="menu-item menu-item-home">[\s\S]*?<\/li>/,
      '$&<li class="menu-item menu-item-journal"><a href="/journal/" rel="section"><i class="fa fa-pen-nib fa-fw"></i>日志</a></li>');
  }

  // 网址只改元信息，不动正文
  html = html.replace(/<(?:meta|link)\b[^>]*>|<script class="next-config"[\s\S]*?<\/script>/g,
    tag => tag.split(OLD_URL).join(SITE_URL).replace('"hostname":"www.zhoujoe.us"', `"hostname":"${new URL(SITE_URL).hostname}"`));

  html = fixImages(html, path.dirname(file));

  const post = postInfo(file);
  if (post) html = singleTitle(html, post.slug);
  html = linkTitles(html);

  // 标签页和分类页的标题写在源文件里，是英文
  const pageName = { tags: '标签', categories: '分类' }[path.relative(ROOT, path.dirname(file))];
  if (pageName) html = html.replace(/(<title>|<meta property="og:title" content="|<h1 class="post-title"[^>]*>\s*)(?:tags|categories)\b/g, `$1${pageName}`);

  // 列表页只留摘要
  if (/"isHome":true/.test(html)) {
    html = html.replace(/<article\b[\s\S]*?<\/article>/g, article => {
      const start = article.indexOf(BODY_OPEN);
      const end = article.lastIndexOf('<footer class="post-footer">');
      const href = (article.match(/<a href="([^"]+)" class="post-title-link"/) || [])[1];
      if (start < 0 || end < 0 || !href || article.includes('class="read-more"')) return article;
      const text = excerpt(article.slice(start + BODY_OPEN.length, end));
      return article.slice(0, start) + BODY_OPEN
        + (text ? `\n      <p class="post-excerpt">${escape(text)}</p>` : '')
        + `\n      <a class="read-more" href="${href}">阅读全文</a>\n    </div>\n    `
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
    html = html.replace('</head>', `<script>${themeScript}</script>
<link rel="stylesheet" href="/css/custom.css">
</head>`);
  }
  if (!html.includes('/css/assistant.css')) {
    html = html.replace('</head>', '<link rel="stylesheet" href="/css/assistant.css">\n</head>');
  }
  if (!html.includes('/js/site.js')) {
    html = html.replace('<script src="/js/comments.js">', '<script src="/js/site.js"></script><script src="/js/comments.js">');
  }
  if (!html.includes('/js/assistant.js')) {
    html = html.replace('<script src="/js/comments.js">', '<script src="/js/assistant.js"></script><script src="/js/comments.js">');
  }
  // 访问统计
  if (!html.includes('/js/stats.js')) {
    html = html.replace('<script src="/js/comments.js">', '<script src="/js/stats.js"></script><script src="/js/comments.js">');
  }
  // 网页字体和动态背景
  if (!html.includes('/css/backdrop.css')) {
    html = html.replace('<link rel="stylesheet" href="/css/custom.css">', `<link rel="preload" href="/css/fonts/text-1.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/css/custom.css">
<link rel="stylesheet" href="/css/backdrop.css">`);
  }
  if (!html.includes('/css/fonts.css')) {
    html = html.replace('<link rel="stylesheet" href="/css/backdrop.css">', '<link rel="stylesheet" href="/css/fonts.css">\n$&');
  }
  html = html.replace('/css/fonts/serif-titles.woff2', '/css/fonts/text-1.woff2')
    .replace(/<script>try\{var [tb]=localStorage\.getItem\('(?:theme|background)'\)[\s\S]*?<\/script>/, () => `<script>${themeScript}</script>`);
  if (!html.includes('/js/backdrop.js')) {
    html = html.replace('<script src="/js/site.js"></script>', '<script src="/js/site.js"></script><script src="/js/backdrop.js"></script>');
  }
  return post ? addAssistant(html, post.slug) : html;
}

// 文章页的地址形如 2024/07/06/linux/index.html
function postInfo(file) {
  const rel = path.relative(ROOT, file).split(path.sep).join('/');
  if (!/^\d{4}\/\d\d\/\d\d\//.test(rel)) return null;
  return {
    rel,
    slug: rel.split('/').slice(3, -1).join('/'),
    url: '/' + rel.replace(/index\.html$/, '').split('/').map(encodeURIComponent).join('/')
  };
}

const files = walk(ROOT);
for (const file of files) {
  const post = postInfo(file);
  if (post) TITLES.set(post.url, pickTitle(fs.readFileSync(file, 'utf8'), post.slug).title);
}
const posts = [];
for (const file of files) {
  const html = transform(fs.readFileSync(file, 'utf8'), file);
  const post = postInfo(file);
  if (!post) {
    writeIfChanged(file, html);
    continue;
  }
  const { rel, slug, url } = post;
  const start = html.indexOf(BODY_OPEN);
  const get = re => decode((html.match(re) || [])[1] || '');
  posts.push({
    file,
    html,
    slug,
    url,
    title: TITLES.get(url),
    categories: [...html.slice(0, start).matchAll(/rel="index"><span itemprop="name">([^<]*)</g)].map(m => decode(m[1])),
    date: rel.slice(0, 10).replace(/\//g, '-'),
    modified: get(/article:modified_time" content="([^"]*)"/).slice(0, 10),
    tags: [...html.matchAll(/<a href="[^"]*" rel="tag"># ([^<]*)</g)].map(m => decode(m[1])),
    hasMedia: /<(?:img|video|iframe)\b/.test(html.slice(start, html.indexOf('<footer class="post-footer">', start))),
    text: toText(html.slice(start, html.indexOf('<footer class="post-footer">', start)))
  });
}
posts.sort((a, b) => b.url.localeCompare(a.url));

const bySlug = new Map(posts.map(p => [p.slug, p]));
const similar = similarPosts(posts);
const autoRelated = [];
for (const post of posts) {
  const picked = Object.hasOwn(RELATED, post.slug) && RELATED[post.slug];
  const related = picked ? picked.map(slug => bySlug.get(slug)).filter(Boolean) : similar(post);
  if (!picked) autoRelated.push(`${post.slug} → ${related.map(p => p.slug).join('、') || '无'}`);
  writeIfChanged(post.file, addRelated(post.html, related));
}

writeIfChanged(at('search.json'), JSON.stringify(posts.map(({ title, slug, url, date, tags, text }) => ({ title, slug, url, date, tags, text }))));

// 首页：按主题分组的目录
// 没有图片、正文又不到 200 字的笔记收进页尾的折叠区，写满以后会自动回到目录
const isDraft = p => !p.hasMedia && p.text.replace(/\s/g, '').length < 200;
const drafts = posts.filter(isDraft);
const groups = GROUPS.map(g => ({ ...g, posts: posts.filter(p => !isDraft(p) && groupOf(p) === g) })).filter(g => g.posts.length);
const homeList = list => `    <ul>
${list.map(p => `      <li><a href="${escape(p.url)}">${escape(p.title)}</a><time datetime="${p.date}">${p.date}</time></li>`).join('\n')}
    </ul>`;
const home = fs.readFileSync(at('index.html'), 'utf8');
writeIfChanged(at('index.html'), (home.slice(0, home.indexOf('<div class="main-inner'))
  + `<div class="main-inner home">
  <button type="button" class="home-search popup-trigger"><i class="fa fa-search"></i><span>搜索 ${posts.length} 篇笔记</span><kbd>/</kbd></button>
  <nav class="home-nav" aria-label="目录分组">
${groups.map(g => `    <a href="#${g.id}">${g.name}<span>${g.posts.length}</span></a>`).join('\n')}
  </nav>
${groups.map(g => `  <section class="home-group" id="${g.id}">
    <h2>${g.name}</h2>
${homeList(g.posts)}
  </section>`).join('\n')}${drafts.length ? `
  <details class="home-group home-drafts">
    <summary>还没写完的笔记<span>${drafts.length}</span></summary>
${homeList(drafts)}
  </details>` : ''}
</div>
  ` + home.slice(home.lastIndexOf('</main>')))
  .replace(/<html lang="[^"]*">/, '<html lang="zh-CN">'));

fs.rmSync(at('search.xml'), { force: true }); // 旧搜索索引，已由 search.json 取代

const urls = [{ url: '/' }, { url: '/archives/' }, { url: '/categories/' }, { url: '/tags/' }, { url: '/journal/' }, ...posts];
writeIfChanged(at('sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map(p => `  <url><loc>${SITE_URL}${escape(p.url)}</loc>${p.modified ? `<lastmod>${p.modified}</lastmod>` : ''}</url>`).join('\n')}
</urlset>
`);
writeIfChanged(at('robots.txt'), `User-agent: *\nAllow: /\nSitemap: ${SITE_URL}/sitemap.xml\n`);

// 404 页和日志页沿用标签页的外壳
const shell = fs.readFileSync(at('tags/index.html'), 'utf8');
const fromShell = (title, main) => (shell.slice(0, shell.indexOf('<div class="main-inner')) + main + shell.slice(shell.lastIndexOf('</main>')))
  .replace(/<title>[\s\S]*?<\/title>/, `<title>${title} | Notes</title>`)
  .replace(/<html lang="[^"]*">/, '<html lang="zh-CN">')
  .replace(/\s*<meta property="(?:og|article):[^>]*>/g, '');

writeIfChanged(at('404.html'), fromShell('404', `<div class="main-inner page posts-expand">
  <div class="post-block not-found">
    <h2>没有找到这个页面</h2>
    <p>地址可能写错了，或者文章已经移动。</p>
    <p><a class="read-more" href="/">回到首页</a> <a class="read-more" href="/archives/">浏览全部文章</a></p>
  </div>
</div>
  `).replace(/\s*<link rel="canonical"[^>]*>/, '\n<meta name="robots" content="noindex">'));

// 日志页：内容由 js/journal/public.js 从仓库的 journal 分支读取
fs.mkdirSync(at('journal'), { recursive: true });
writeIfChanged(at('journal/index.html'), fromShell('日志', `<div class="main-inner page posts-expand">
  <div class="post-block">
    <header class="post-header"><h1 class="post-title">日志</h1></header>
    <div id="journal" class="home-group"><p>正在加载…</p></div>
    <p class="journal-login"><a class="read-more" href="/write/">登录写日志</a></p>
  </div>
</div>
  `).split(`${SITE_URL}/tags/`).join(`${SITE_URL}/journal/`)
  .replace(/"path":"tags\/index\.html","title":"tags"/, '"path":"journal/index.html","title":"日志"'));

// 写日志的页面单独成页，不带主题和第三方脚本，内容安全策略只放行本站脚本和 GitHub 接口
const themeHash = crypto.createHash('sha256').update(themeScript).digest('base64');
fs.mkdirSync(at('write'), { recursive: true });
writeIfChanged(at('write/index.html'), fs.readFileSync(path.join(__dirname, 'write.html'), 'utf8')
  .replace('{{themeHash}}', () => themeHash)
  .replace('{{themeScript}}', () => themeScript));

const missing = posts.filter(p => p.text && !Object.hasOwn(SUMMARIES, p.slug)).map(p => p.slug);
if (missing.length) console.log(`总结由后台自动生成：${missing.join('、')}`);
if (autoRelated.length) console.log(`自动挑选的相关笔记：\n${autoRelated.map(line => '  ' + line).join('\n')}`);
console.log(`处理了 ${files.length} 个页面，索引了 ${posts.length} 篇文章`);
