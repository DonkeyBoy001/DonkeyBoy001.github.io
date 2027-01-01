/* 站点自定义脚本：平滑滚动、站内搜索、深色模式切换 */
(function() {
  'use strict';

  const root = document.documentElement;
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  // 主题脚本只用 anime.js 做滚动，用浏览器自带的平滑滚动代替
  window.anime = ({ targets, scrollTop, complete }) => {
    if (targets && typeof scrollTop === 'number') {
      targets.scrollTo({ top: scrollTop, behavior: reduceMotion.matches ? 'auto' : 'smooth' });
    }
    if (complete) complete();
  };

  function setupTheme() {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'theme-toggle';
    const render = () => {
      const dark = root.dataset.theme === 'dark';
      button.innerHTML = `<i class="fa ${dark ? 'fa-sun' : 'fa-moon'} fa-fw"></i>`;
      button.setAttribute('aria-label', dark ? '切换到浅色模式' : '切换到深色模式');
      button.title = button.getAttribute('aria-label');
    };
    button.addEventListener('click', () => {
      root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
      try { localStorage.setItem('theme', root.dataset.theme); } catch (e) { /* 隐私模式 */ }
      render();
    });
    render();
    document.body.append(button);
  }

  function setupSearch() {
    const overlay = document.querySelector('.search-pop-overlay');
    if (!overlay) return;
    const popup = overlay.querySelector('.search-popup');
    const results = overlay.querySelector('.search-result-container');
    const closeButton = overlay.querySelector('.popup-btn-close');
    const input = document.createElement('input');
    input.type = 'search';
    input.className = 'search-input';
    input.placeholder = '搜索书名、主题或正文';
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.enterKeyHint = 'search';
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-label', '搜索笔记');
    input.setAttribute('aria-expanded', 'true');
    input.setAttribute('aria-controls', 'search-hits');
    overlay.querySelector('.search-input-container').append(input);
    popup.setAttribute('role', 'dialog');
    popup.setAttribute('aria-modal', 'true');
    popup.setAttribute('aria-label', '搜索笔记');
    closeButton.tabIndex = 0;
    closeButton.setAttribute('aria-label', '关闭搜索');

    const status = document.createElement('p');
    status.className = 'search-message';
    status.setAttribute('role', 'status');
    const list = document.createElement('ul');
    list.id = 'search-hits';
    list.className = 'search-result-list';
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', '搜索结果');
    results.append(status, list);
    const hint = document.createElement('p');
    hint.className = 'search-hint';
    hint.innerHTML = '<kbd>↑</kbd><kbd>↓</kbd> 选择　<kbd>Enter</kbd> 打开　<kbd>Esc</kbd> 关闭';
    popup.append(hint);

    let posts;
    let opener;
    let active = -1;

    const isOpen = () => document.body.classList.contains('search-active');
    const getWords = () => input.value.toLowerCase().split(/\s+/).filter(Boolean);
    const count = (text, word) => text.split(word).length - 1;

    // 把 text 里的关键词包上 <mark>，其余内容按纯文本处理
    const highlight = (parent, text, words) => {
      const lower = text.toLowerCase();
      let i = 0;
      while (i < text.length) {
        let next = -1;
        let length = 0;
        for (const word of words) {
          const found = lower.indexOf(word, i);
          if (found >= 0 && (next < 0 || found < next)) {
            next = found;
            length = word.length;
          }
        }
        if (next < 0) break;
        const mark = document.createElement('mark');
        mark.textContent = text.slice(next, next + length);
        parent.append(text.slice(i, next), mark);
        i = next + length;
      }
      parent.append(text.slice(i));
    };

    const select = index => {
      const links = [...list.querySelectorAll('.search-hit')];
      active = links.length && index !== null ? (index + links.length) % links.length : -1;
      links.forEach((link, i) => link.setAttribute('aria-selected', String(i === active)));
      if (active < 0) return input.removeAttribute('aria-activedescendant');
      input.setAttribute('aria-activedescendant', links[active].id);
      // 选中第一条时回到顶部，让结果数量也露出来
      if (active === 0) results.scrollTop = 0;
      else links[active].scrollIntoView({ block: 'nearest' });
    };

    const show = (message, hits, words) => {
      status.textContent = message;
      list.replaceChildren(...hits.map(({ post, snippet }, i) => {
        const link = document.createElement('a');
        link.className = 'search-hit';
        link.id = `search-hit-${i}`;
        link.href = post.url;
        link.setAttribute('role', 'option');
        const title = document.createElement('strong');
        highlight(title, post.title, words);
        const date = document.createElement('time');
        date.textContent = post.date;
        link.append(title, date);
        if (snippet) {
          const text = document.createElement('span');
          highlight(text, snippet, words);
          link.append(text);
        }
        const item = document.createElement('li');
        item.setAttribute('role', 'presentation');
        item.append(link);
        return item;
      }));
      results.scrollTop = 0;
      select(words.length ? 0 : null);
    };

    const search = () => {
      const words = getWords();
      if (!posts) return show('正在加载…', [], []);
      if (!words.length) return show('最近的笔记', posts.slice(0, 6).map(post => ({ post })), []);

      const hits = [];
      for (const post of posts) {
        let score = 0;
        const all = words.every(word => {
          const inText = count(post.lowerText, word);
          const points = (post.lowerTitle.includes(word) ? 100 : 0) + (post.lowerTags.includes(word) ? 30 : 0) + Math.min(inText, 20);
          score += points;
          return points > 0;
        });
        if (!all) continue;
        const first = Math.min(...words.map(w => post.lowerText.indexOf(w)).filter(n => n >= 0));
        const from = Number.isFinite(first) ? Math.max(0, first - 20) : 0;
        hits.push({ post, score, snippet: (from ? '…' : '') + post.text.slice(from, from + 120) });
      }
      hits.sort((a, b) => b.score - a.score);
      show(hits.length ? `找到 ${hits.length} 篇` : `没有找到“${input.value.trim()}”，换个词试试。`, hits, words);
    };

    let loading;
    const load = () => {
      if (loading) return;
      loading = fetch('/search.json')
        .then(res => (res.ok ? res.json() : Promise.reject(new Error(res.status))))
        .then(data => {
          posts = data.map(post => ({
            ...post,
            lowerTitle: post.title.toLowerCase(),
            lowerTags: [post.slug, ...post.tags].join(' ').toLowerCase(),
            lowerText: post.text.toLowerCase()
          }));
          search();
        })
        .catch(() => {
          loading = null;
          show('搜索内容加载失败，请检查网络后重新打开搜索。', [], []);
        });
    };

    const open = from => {
      if (isOpen()) return;
      opener = from;
      document.body.classList.add('search-active');
      search();
      load();
      // 弹层在动画开始后才能获得焦点
      setTimeout(() => { input.focus(); input.select(); }, 50);
    };
    const close = () => {
      if (!isOpen()) return;
      document.body.classList.remove('search-active');
      if (opener && opener.isConnected) opener.focus({ preventScroll: true });
    };

    // 从搜索结果进入文章后，滚动到第一处匹配的正文。换页可能是整页加载，所以记在 sessionStorage 里
    const TARGET = 'search-target';
    const reveal = () => {
      let words;
      try {
        const target = JSON.parse(sessionStorage.getItem(TARGET));
        sessionStorage.removeItem(TARGET);
        if (target && target.path === location.pathname) words = target.words;
      } catch (e) { /* 隐私模式 */ }
      const body = words && document.querySelector('.post-body');
      if (!body) return;
      const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode;
        const at = Math.min(...words.map(w => node.data.toLowerCase().indexOf(w)).filter(n => n >= 0));
        if (!Number.isFinite(at) || !node.parentElement.getClientRects().length || node.parentElement.closest('.katex')) continue;
        const word = words.find(w => node.data.toLowerCase().startsWith(w, at));
        const mark = document.createElement('mark');
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + word.length);
        range.surroundContents(mark);
        mark.scrollIntoView({ block: 'center' });
        return;
      }
    };

    // 拼音输入到一半时先不搜，选好字再搜
    input.addEventListener('input', e => { if (!e.isComposing) search(); });
    input.addEventListener('compositionend', search);
    input.addEventListener('keydown', e => {
      if (e.isComposing) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        select(e.key === 'ArrowDown' ? active + 1 : Math.max(active, 0) - 1);
      } else if (e.key === 'Enter') {
        const link = list.querySelector('[aria-selected="true"]');
        if (link) link.click();
      }
    });
    list.addEventListener('click', e => {
      const link = e.target.closest('.search-hit');
      const words = getWords();
      if (!link || !words.length || e.metaKey || e.ctrlKey || e.shiftKey) return;
      try {
        sessionStorage.setItem(TARGET, JSON.stringify({ path: link.pathname, words }));
      } catch (err) { /* 隐私模式 */ }
    });

    // 首页的搜索框会随无刷新换页重建，所以在 document 上统一监听
    document.querySelectorAll('.popup-trigger:not(button)').forEach(el => { el.tabIndex = 0; });
    document.addEventListener('click', e => {
      const trigger = e.target.closest('.popup-trigger');
      if (trigger) open(trigger);
      else if (e.target === overlay || e.target.closest('.popup-btn-close')) close();
    });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') return close();
      if (e.key === 'Enter' && e.target.closest('.popup-trigger:not(button), .popup-btn-close')) {
        e.preventDefault();
        return e.target.click();
      }
      if (e.key === 'Tab' && isOpen()) {
        // 焦点留在搜索窗口里
        const stops = [input, closeButton, ...list.querySelectorAll('a')];
        const edge = e.shiftKey ? stops[0] : stops[stops.length - 1];
        if (document.activeElement === edge) {
          e.preventDefault();
          (e.shiftKey ? stops[stops.length - 1] : stops[0]).focus();
        }
        return;
      }
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable;
      if ((e.key === '/' && !typing && !e.ctrlKey && !e.metaKey) || (e.key.toLowerCase() === 'k' && (e.metaKey || e.ctrlKey))) {
        e.preventDefault();
        open(document.activeElement);
      }
    });
    document.addEventListener('pjax:success', () => {
      close();
      // 等主题脚本把页面滚回顶部之后再定位
      setTimeout(reveal, 100);
    });
    window.addEventListener('load', () => setTimeout(reveal, 100));
  }

  // 日志页的内容在打开时读取
  function setupJournal() {
    const journal = document.getElementById('journal');
    if (!journal) return;
    // 写日志的页面不能无刷新打开，否则会带上本页的第三方脚本
    document.querySelector('.journal-login').addEventListener('click', e => e.stopPropagation(), true);
    import('/js/journal/public.js').then(({ mount }) => mount(journal));
  }

  // 文章页底部的评论区：上面是匿名评论（js/guestbook.js），下面是 giscus，评论存在仓库的 GitHub Discussions 里。
  // 没有引入 giscus 的脚本，只嵌入它的页面：第三方脚本能读到 /write/ 存在本机的登录信息。
  const GISCUS = 'https://giscus.app';
  const COMMENTS = {
    repo: 'DonkeyBoy001/DonkeyBoy001.github.io',
    repoId: 'R_kgDOImUtdQ',
    category: 'Announcements',
    categoryId: 'DIC_kwDOImUtdc4DO8Qe' // 留空时不显示评论区
  };
  const SESSION = 'giscus-session';
  let commentSession = '';
  let justSignedIn = false;
  const giscusTheme = () => (root.dataset.theme === 'dark' ? 'transparent_dark' : 'light');

  // 登录后 giscus 会带着 ?giscus=… 跳回来，存好后从地址栏去掉
  function restoreCommentSession() {
    const url = new URL(location.href);
    const fresh = url.searchParams.get('giscus');
    if (fresh) {
      commentSession = fresh;
      justSignedIn = true;
      url.searchParams.delete('giscus');
      url.hash = '';
      history.replaceState(history.state, '', url);
    }
    try {
      if (fresh) localStorage.setItem(SESSION, JSON.stringify(fresh));
      else commentSession = JSON.parse(localStorage.getItem(SESSION)) || '';
    } catch (e) { /* 隐私模式或内容损坏，当作没有登录 */ }
  }

  function commentsUrl() {
    const page = location.origin + location.pathname;
    return `${GISCUS}/zh-CN/widget?${new URLSearchParams({
      ...COMMENTS,
      origin: page,
      backLink: page,
      session: commentSession,
      // 用文章地址对应评论，改标题不会丢评论
      term: decodeURIComponent(location.pathname).replace(/^\/|(\/index\.html|\/)$/g, ''),
      strict: '1',
      reactionsEnabled: '1',
      emitMetadata: '0',
      inputPosition: 'top',
      theme: giscusTheme(),
      description: document.title
    })}`;
  }

  function setupComments() {
    const article = document.querySelector('.main-inner.post .post-block');
    if (!COMMENTS.categoryId || !article || document.getElementById('comments')) return;
    const section = document.createElement('section');
    section.id = 'comments';
    section.className = 'note-comments';
    section.lang = 'zh-CN';
    section.innerHTML = `<h2>评论</h2>
<div class="guestbook"></div>
<h3>用 GitHub 账号评论</h3>
<iframe title="评论区" loading="lazy" scrolling="no" allow="clipboard-write"></iframe>`;
    section.querySelector('iframe').src = commentsUrl();
    article.after(section);
    // 快滚动到评论区时才读取匿名评论
    const guestbook = section.querySelector('.guestbook');
    new IntersectionObserver((entries, observer) => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      import('/js/guestbook.js').then(({ mount }) => mount(guestbook));
    }, { rootMargin: '600px' }).observe(guestbook);
    if (justSignedIn) {
      justSignedIn = false;
      section.querySelector('h3').scrollIntoView();
    }
  }

  window.addEventListener('message', e => {
    const frame = document.querySelector('#comments iframe');
    if (e.origin !== GISCUS || !frame || e.source !== frame.contentWindow || !e.data?.giscus) return;
    const { resizeHeight, signOut, error = '' } = e.data.giscus;
    if (resizeHeight) frame.style.height = `${Number(resizeHeight)}px`;
    // 主动退出，或登录已失效：清掉登录信息，重新载入
    if (commentSession && (signOut || /Bad credentials|Invalid state value|State has expired/.test(error))) {
      commentSession = '';
      try { localStorage.removeItem(SESSION); } catch (err) { /* 隐私模式 */ }
      frame.src = commentsUrl();
    }
  });

  new MutationObserver(() => {
    const frame = document.querySelector('#comments iframe');
    if (frame) frame.contentWindow.postMessage({ giscus: { setConfig: { theme: giscusTheme() } } }, GISCUS);
  }).observe(root, { attributeFilter: ['data-theme'] });

  restoreCommentSession();

  document.addEventListener('DOMContentLoaded', () => {
    setupTheme();
    setupSearch();
    setupJournal();
    setupComments();
  });
  document.addEventListener('pjax:success', setupJournal);
  document.addEventListener('pjax:success', setupComments);

  // 无刷新换页不会更新 <head>，需要时在这里补上公式样式，并收起手机菜单
  document.addEventListener('pjax:success', () => {
    if (document.querySelector('.katex') && !document.querySelector('link[href^="/css/katex/"]')) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = '/css/katex/katex.min.css';
      document.head.append(link);
    }
    document.body.classList.remove('site-nav-on');
    document.querySelector('.site-nav-toggle .toggle')?.classList.remove('toggle-close');
  });
})();
