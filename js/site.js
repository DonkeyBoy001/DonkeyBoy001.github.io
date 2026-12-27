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
    const results = overlay.querySelector('.search-result-container');
    const input = document.createElement('input');
    input.type = 'search';
    input.className = 'search-input';
    input.placeholder = '搜索标题、标签或正文…';
    input.setAttribute('aria-label', '搜索');
    input.autocomplete = 'off';
    overlay.querySelector('.search-input-container').append(input);
    results.setAttribute('aria-live', 'polite');

    let posts;
    let opener;

    const message = text => {
      const p = document.createElement('p');
      p.className = 'search-message';
      p.textContent = text;
      results.replaceChildren(p);
    };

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

    const search = () => {
      const words = input.value.toLowerCase().split(/\s+/).filter(Boolean);
      if (!words.length) return message('可以搜书名、主题或正文里的一句话，多个词用空格隔开。');
      if (!posts) return message('正在加载…');

      const hits = [];
      for (const post of posts) {
        const title = post.title.toLowerCase();
        const tags = post.tags.join(' ').toLowerCase();
        const text = post.text.toLowerCase();
        let score = 0;
        const all = words.every(word => {
          const points = (title.includes(word) ? 10 : 0) + (tags.includes(word) ? 5 : 0) + (text.includes(word) ? 1 : 0);
          score += points;
          return points > 0;
        });
        if (!all) continue;
        const first = Math.min(...words.map(w => text.indexOf(w)).filter(n => n >= 0));
        const from = Number.isFinite(first) ? Math.max(0, first - 30) : 0;
        hits.push({ post, score, snippet: (from ? '…' : '') + post.text.slice(from, from + 130) + '…' });
      }
      if (!hits.length) return message(`没有找到“${input.value.trim()}”。`);
      hits.sort((a, b) => b.score - a.score);

      const stats = document.createElement('p');
      stats.className = 'search-message';
      stats.textContent = `找到 ${hits.length} 篇`;
      const list = document.createElement('ul');
      list.className = 'search-result-list';
      for (const { post, snippet } of hits) {
        const link = document.createElement('a');
        link.className = 'search-hit';
        link.href = post.url;
        const title = document.createElement('strong');
        highlight(title, post.title, words);
        const date = document.createElement('time');
        date.textContent = post.date;
        const text = document.createElement('span');
        highlight(text, snippet, words);
        link.append(title, date, text);
        const item = document.createElement('li');
        item.append(link);
        list.append(item);
      }
      results.replaceChildren(stats, list);
      results.scrollTop = 0;
    };

    let loading;
    const load = () => {
      if (loading) return;
      loading = fetch('/search.json')
        .then(res => (res.ok ? res.json() : Promise.reject(new Error(res.status))))
        .then(data => { posts = data; search(); })
        .catch(() => {
          loading = null;
          message('搜索内容加载失败，请检查网络后重新打开搜索。');
        });
    };

    const open = event => {
      opener = event && event.currentTarget;
      document.body.classList.add('search-active');
      search();
      load();
      // 弹层在动画开始后才能获得焦点
      setTimeout(() => input.focus(), 50);
    };
    const close = () => {
      if (!document.body.classList.contains('search-active')) return;
      document.body.classList.remove('search-active');
      if (opener) opener.focus();
    };

    input.addEventListener('input', search);
    document.querySelectorAll('.popup-trigger').forEach(el => {
      el.tabIndex = 0;
      el.addEventListener('click', open);
      el.addEventListener('keydown', e => {
        if (e.key === 'Enter') open(e);
      });
    });
    overlay.addEventListener('click', e => {
      if (e.target === overlay || e.target.closest('.popup-btn-close')) close();
    });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') close();
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable;
      if (e.key === '/' && !typing && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        open();
      }
    });
    document.addEventListener('pjax:success', close);
  }

  document.addEventListener('DOMContentLoaded', () => {
    setupTheme();
    setupSearch();
  });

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
