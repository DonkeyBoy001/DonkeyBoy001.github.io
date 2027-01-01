/* 文章页的 AI 助手。总结大多已经写进页面，新笔记的总结和提问由 tools/ask-api 里的后台处理；朗读用浏览器自带的语音 */
(function() {
  'use strict';

  const synth = window.speechSynthesis;
  const RATES = [1, 1.25, 1.5, 2, 0.75];
  const SKIP = 'figure, pre, table, script, style, svg, .katex, mjx-container, .markdownIt-Anchor, .copy-btn';
  const BLOCKS = 'p, li, h1, h2, h3, h4, h5, h6, blockquote, dt, dd, div';
  const MAX = 120; // 一次念太长，Chrome 会中途停住

  let queue = []; // [{ text, block }]
  let index = 0;
  let playing = false;
  let run = 0; // 每次开始或停止都加一，用来忽略已经取消的回调
  let current; // 保留引用，否则 Chrome 可能提前回收，收不到结束事件
  let timer;
  let rate = 1;
  try { rate = RATES.find(r => r === +localStorage.getItem('read-rate')) || 1; } catch (e) { /* 隐私模式 */ }

  const button = (icon, label, onClick) => {
    const el = document.createElement('button');
    el.type = 'button';
    el.innerHTML = `<i class="fa ${icon} fa-fw"></i>`;
    el.title = label;
    el.setAttribute('aria-label', label);
    el.addEventListener('click', onClick);
    return el;
  };

  const player = document.createElement('div');
  player.className = 'note-player';
  player.hidden = true;
  player.setAttribute('role', 'group');
  player.setAttribute('aria-label', '朗读');
  const toggle = button('fa-pause', '暂停', () => (playing ? pause() : play()));
  const speed = button('fa-gauge', '语速', () => {
    rate = RATES[(RATES.indexOf(rate) + 1) % RATES.length];
    try { localStorage.setItem('read-rate', rate); } catch (e) { /* 隐私模式 */ }
    showRate();
    if (playing) play();
  });
  const status = document.createElement('span');
  status.className = 'note-player-status';
  const showRate = () => {
    speed.textContent = `${rate}×`;
    speed.setAttribute('aria-label', `语速 ${rate} 倍，点按切换`);
  };
  showRate();
  player.append(
    button('fa-backward-step', '上一段', () => move(-1)),
    toggle,
    button('fa-forward-step', '下一段', () => move(1)),
    speed,
    status,
    button('fa-xmark', '停止朗读', stop)
  );

  const isChinese = text => /[\u4e00-\u9fff]/.test(text);

  function split(text) {
    const parts = [];
    for (let sentence of text.match(/[^。！？；!?;]+[。！？；!?;”’」』）)]*|[。！？；!?;]+/g) || []) {
      while (sentence.length > MAX) {
        // 优先在英文句号处断开，其次是逗号或空格
        const stopAt = sentence.lastIndexOf('. ', MAX - 1);
        const at = stopAt > 20 ? stopAt : Math.max(...['，', '、', ',', ' ', '：'].map(c => sentence.lastIndexOf(c, MAX - 1)));
        const cut = at > 20 ? at + 1 : MAX;
        parts.push(sentence.slice(0, cut));
        sentence = sentence.slice(cut);
      }
      const last = parts.length - 1;
      if (last >= 0 && parts[last].length + sentence.length <= MAX) parts[last] += sentence;
      else parts.push(sentence);
    }
    return parts.filter(part => /[\p{L}\p{N}]/u.test(part));
  }

  // 按段落收集要念的文字，跳过代码、公式和表格，网址不逐字念
  function collect(rootElement) {
    const items = [];
    let block;
    let text = '';
    const flush = () => {
      const clean = text.replace(/https?:\/\/\S+/g, ' ').replace(/\s+/g, ' ').trim();
      for (const part of split(clean)) items.push({ text: part, block });
      text = '';
    };
    const walker = document.createTreeWalker(rootElement, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
      acceptNode: node => (node.nodeType === 1 && node.matches(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT)
    });
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (node.nodeType === 1) {
        if (node.tagName === 'BR') text += ' ';
        continue;
      }
      const owner = node.parentElement.closest(BLOCKS) || rootElement;
      if (owner !== block) {
        flush();
        block = owner;
      }
      text += node.data;
    }
    flush();
    return items;
  }

  function mark(block) {
    document.querySelectorAll('.note-reading').forEach(el => el.classList.remove('note-reading'));
    if (!block) return;
    block.classList.add('note-reading');
  }

  // 正在念的段落换了，而且不在屏幕里时才滚动
  function follow(block) {
    const box = block.getBoundingClientRect();
    if (box.top >= 0 && box.top < window.innerHeight - 120) return;
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    block.scrollIntoView({ block: 'center', behavior: calm ? 'auto' : 'smooth' });
  }

  function render(message) {
    const label = playing ? '暂停' : '继续';
    toggle.innerHTML = `<i class="fa ${playing ? 'fa-pause' : 'fa-play'} fa-fw"></i>`;
    toggle.title = label;
    toggle.setAttribute('aria-label', label);
    status.textContent = message || `${Math.round(index / queue.length * 100)}%`;
    status.setAttribute('role', message ? 'alert' : 'none');
  }

  function pickVoice(lang) {
    const voices = synth.getVoices().filter(v => v.lang.replace('_', '-').toLowerCase().startsWith(lang));
    return voices.find(v => /natural|premium|enhanced|siri/i.test(v.name)) || voices.find(v => v.default) || voices[0];
  }

  function fail(message) {
    run++;
    clearTimeout(timer);
    synth.cancel();
    playing = false;
    render(message);
  }

  function speak(id) {
    if (id !== run) return;
    if (index >= queue.length) return stop();
    const { text, block } = queue[index];
    const chinese = isChinese(text);
    const voice = pickVoice(chinese ? 'zh-cn' : 'en') || (chinese && pickVoice('zh'));
    // 有语音列表却没有对应语言时，浏览器会一声不响地跳过
    if (!voice && synth.getVoices().length) return fail(`没有${chinese ? '中文' : '英文'}语音`);
    current = new SpeechSynthesisUtterance(text);
    if (voice) current.voice = voice;
    current.lang = voice ? voice.lang : chinese ? 'zh-CN' : 'en-US';
    current.rate = rate;
    current.onstart = () => { if (id === run) clearTimeout(timer); };
    current.onend = () => {
      if (id !== run) return;
      index++;
      speak(id);
    };
    current.onerror = () => { if (id === run) fail('朗读出错'); };
    if (!block.classList.contains('note-reading')) {
      mark(block);
      follow(block);
    }
    render();
    clearTimeout(timer);
    timer = setTimeout(() => { if (id === run) fail('没有声音'); }, 8000);
    synth.speak(current);
  }

  function play() {
    const id = ++run;
    const busy = synth.speaking || synth.pending;
    playing = true;
    clearTimeout(timer);
    synth.cancel();
    render();
    // 取消后立刻再念，部分浏览器会漏掉；第一次念则必须留在点击事件里
    if (busy) setTimeout(() => speak(id), 80);
    else speak(id);
  }

  // 手机上的 speechSynthesis.pause() 不可靠，所以停下来，继续时从这一句重新念
  function pause() {
    run++;
    clearTimeout(timer);
    playing = false;
    synth.cancel();
    render();
  }

  function stop() {
    run++;
    clearTimeout(timer);
    playing = false;
    if (synth) synth.cancel();
    mark(null);
    player.hidden = true;
  }

  function move(step) {
    const { block } = queue[index];
    let to = index;
    while (queue[to] && queue[to].block === block) to += step;
    if (to >= queue.length) return stop();
    if (to < 0) to = 0;
    // 往回退时停在上一段的开头
    while (to > 0 && queue[to - 1].block === queue[to].block) to--;
    index = to;
    if (playing) return play();
    mark(queue[index].block);
    follow(queue[index].block);
    render();
  }

  function read(element) {
    if (!element) return;
    queue = collect(element);
    index = 0;
    if (!player.isConnected) document.body.append(player);
    player.hidden = false;
    if (!queue.length) {
      queue = [{ text: '', block: element }];
      return fail('没有可以朗读的文字');
    }
    play();
  }

  const API = 'https://reading-notes-ask.vercel.app/api';

  // 新笔记还没有写好的总结，第一次点开时让后台生成，之后后台会一直记住
  async function loadSummary(panel) {
    const box = panel.querySelector('.note-summary-text');
    const again = panel.querySelector('[data-action=read-summary]');
    if (!('remote' in panel.dataset) || panel.dataset.remote === 'loading') return;
    panel.dataset.remote = 'loading';
    again.disabled = true;
    const show = text => {
      const p = document.createElement('p');
      p.textContent = text;
      box.replaceChildren(p);
    };
    show('正在生成总结，大约需要几秒…');
    try {
      const response = await fetch(`${API}/summary?page=${encodeURIComponent(decodeURI(location.pathname))}`);
      const note = await response.json();
      if (!response.ok) throw new Error(note.error);
      show(note.summary);
      const list = document.createElement('ul');
      list.append(...note.points.map(point => Object.assign(document.createElement('li'), { textContent: point })));
      box.append(list);
      again.disabled = false;
      delete panel.dataset.remote;
    } catch (e) {
      show(/[\u4e00-\u9fff]/.test(e.message) ? e.message : '总结没有生成成功，请稍后再点一次。');
      panel.dataset.remote = '';
    }
  }

  let asking = null; // 正在进行的提问，换文章时取消

  function bubble(log, kind, text) {
    const el = document.createElement('p');
    el.className = `note-ask-${kind}`;
    el.textContent = text;
    log.append(el);
    return el;
  }

  // 后台每行返回一个 JSON：{text}、{done} 或 {error}
  async function readAnswer(response, onLine) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let rest = '';
    for (;;) {
      const { done, value } = await reader.read();
      rest += decoder.decode(value, { stream: !done });
      const lines = rest.split('\n');
      rest = lines.pop();
      lines.filter(Boolean).forEach(line => onLine(JSON.parse(line)));
      if (done) return;
    }
  }

  async function ask(form) {
    const question = form.question.value.trim();
    if (!question || asking) return;
    const log = form.parentElement.querySelector('.note-ask-log');
    const submit = form.querySelector('button');
    const history = form.askHistory ||= [];
    const control = asking = new AbortController();
    submit.disabled = true;
    bubble(log, 'question', question);
    const reply = bubble(log, 'answer', '正在想…');
    let answer = '';
    let problem = '';
    let finished = false;
    try {
      const response = await fetch(`${API}/ask`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ page: location.pathname, question, history: history.slice(-3) }),
        signal: control.signal
      });
      if (!response.ok) {
        problem = (await response.json().catch(() => ({}))).error || '提问功能暂时不可用，请稍后再试。';
      } else {
        form.question.value = '';
        await readAnswer(response, line => {
          if (line.text) reply.textContent = answer += line.text;
          if (line.error) problem = line.error;
          if (line.done) finished = true;
          if (line.cut) problem = '回答太长，后面的没有显示。';
        });
        if (!finished && !problem) problem = '回答中断了，请再试一次。';
        const left = Number(response.headers.get('X-Questions-Left'));
        if (finished && left <= 3) bubble(log, 'note', left ? `还可以问 ${left} 次。` : '这是目前最后一次提问，次数用完了。');
      }
    } catch (e) {
      if (control.signal.aborted) return;
      problem = answer ? '回答中断了，请再试一次。' : '连不上提问服务，请检查网络后再试。';
    } finally {
      if (asking === control) asking = null;
      submit.disabled = false;
    }
    if (!answer) reply.remove();
    if (problem) bubble(log, 'error', problem);
    if (finished && answer) history.push({ question, answer });
  }

  document.addEventListener('submit', e => {
    const form = e.target.closest('.note-ask form');
    if (!form) return;
    e.preventDefault();
    ask(form);
  });
  // 回车提交，Shift+回车换行；用输入法选字时的回车不算
  document.addEventListener('keydown', e => {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing || e.keyCode === 229 || !e.target.closest('.note-ask textarea')) return;
    e.preventDefault();
    ask(e.target.form);
  });
  document.addEventListener('pjax:send', () => { if (asking) asking.abort(); asking = null; });

  // 文章会无刷新切换，所以在 document 上统一监听
  document.addEventListener('click', e => {
    const action = e.target.closest('.note-assistant [data-action]');
    if (!action) return;
    const panel = document.getElementById('note-summary');
    if (action.dataset.action === 'summary') {
      panel.hidden = !panel.hidden;
      action.setAttribute('aria-expanded', String(!panel.hidden));
      if (!panel.hidden) loadSummary(panel);
    } else if (action.dataset.action === 'ask') {
      const box = document.getElementById('note-ask');
      box.hidden = !box.hidden;
      action.setAttribute('aria-expanded', String(!box.hidden));
      if (!box.hidden) box.querySelector('textarea').focus();
    } else {
      read(action.dataset.action === 'read' ? document.querySelector('.post-body') : panel.querySelector('.note-summary-text'));
    }
  });

  // 浏览器不支持朗读时不显示朗读按钮
  const setup = () => {
    if (!synth) document.querySelectorAll('.note-assistant [data-action^="read"]').forEach(el => { el.hidden = true; });
  };
  if (synth) synth.getVoices(); // 提前触发语音列表的加载
  document.addEventListener('DOMContentLoaded', setup);
  document.addEventListener('pjax:send', stop);
  document.addEventListener('pjax:success', setup);
  window.addEventListener('pagehide', stop);
})();
