/* 文章页的 AI 助手。总结大多已经写进页面，新笔记的总结和提问由 tools/ask-api 里的后台处理；朗读用浏览器自带的语音 */
(function() {
  'use strict';

  const synth = window.speechSynthesis;
  const RATES = [1, 1.25, 1.5, 2, 0.75, 0.9];
  const SKIP = 'figure, pre, table, script, style, svg, .katex, mjx-container, .markdownIt-Anchor, .copy-btn';
  const BLOCKS = 'p, li, h1, h2, h3, h4, h5, h6, blockquote, dt, dd, div';
  const MAX = 120; // 一次最多念这么长
  const GOOGLE_MAX = 45; // Chrome 的 Google 声音一次念超过 14 秒会中途停住，中文要切得更短
  const PAUSE = 300; // 换段时停顿一下，标题后面停久一点，毫秒
  const HEADING_PAUSE = 600;
  // 系统自带的机械音和搞怪音，只有没别的可选时才用
  const ROBOTIC = /^(eddy|flo|grandma|grandpa|jacques|reed|rocko|sandy|shelley|fred|junior|kathy|ralph|albert|bad news|bahh|bells|boing|bubbles|cellos|good news|jester|organ|superstar|trinoids|whisper|wobble|zarvox|奶奶|爷爷|祖母|祖父|espeak)/i;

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
  // 换声音：图标上盖一个透明的系统下拉框
  const voicePicker = document.createElement('label');
  voicePicker.className = 'note-player-voice';
  voicePicker.title = '换声音';
  voicePicker.hidden = true;
  voicePicker.innerHTML = '<i class="fa fa-microphone-lines fa-fw"></i><select aria-label="换声音"></select>';
  const voiceList = voicePicker.firstElementChild.nextElementSibling;
  voiceList.addEventListener('change', () => {
    chosen[voiceList.dataset.lang] = voiceList.value;
    broken.clear();
    try { localStorage.setItem(`read-voice-${voiceList.dataset.lang}`, voiceList.value); } catch (e) { /* 隐私模式 */ }
    if (playing) play();
  });
  player.append(
    button('fa-backward-step', '上一段', () => move(-1)),
    toggle,
    button('fa-forward-step', '下一段', () => move(1)),
    speed,
    voicePicker,
    status,
    button('fa-xmark', '停止朗读', stop)
  );

  const isChinese = text => /[\u4e00-\u9fff]/.test(text);
  let chineseNote = true; // 正在念的内容是不是以中文为主
  // 中文笔记里单独出现的日期、缩写和短词仍用中文声音，免得来回换人
  const langOf = text => (isChinese(text) || (chineseNote && (text.match(/[A-Za-z]{2,}/g) || []).length < 4) ? 'zh' : 'en');

  // 太长的句子在标点处断开，实在没有标点才硬断
  function cutAt(sentence, limit) {
    const marks = [...sentence.matchAll(/[，、：—,:]+|\. | /g)].map(m => m.index + m[0].length);
    const strong = marks.filter(at => sentence[at - 1] !== ' ' || /[.,:]/.test(sentence[at - 2]));
    for (const list of [strong, marks]) {
      const at = list.filter(x => x >= 8 && x <= limit).pop() || list.find(x => x > limit && x <= limit * 1.4);
      if (at) return at;
    }
    // 别把英文单词切成两半
    const word = sentence.slice(0, limit).match(/[A-Za-z0-9]+$/);
    return word && word.index >= 8 && /[A-Za-z0-9]/.test(sentence[limit]) ? word.index : limit;
  }

  // 按句子切开。中文里夹着的英文单词跟着中文一起念，五个词以上的整段英文单独切出来，用英文声音念
  const ENGLISH = /([A-Za-z][\w'’.-]*(?:[ ,:&/]+[\w'’.-]+){4,}[.,]?)/;

  function split(text, max = MAX) {
    const parts = [];
    const sentences = (text.match(/[^。！？；!?;]+[。！？；!?;”’」』）)]*|[。！？；!?;]+/g) || [])
      .flatMap(s => (isChinese(s) ? s.split(ENGLISH).filter(Boolean) : s));
    for (let sentence of sentences) {
      const chinese = langOf(sentence) === 'zh';
      const limit = chinese ? max : MAX;
      while (sentence.length > limit) {
        const at = cutAt(sentence, limit);
        parts.push(sentence.slice(0, at));
        sentence = sentence.slice(at);
      }
      const last = parts.length - 1;
      if (last >= 0 && !/[\p{L}\p{N}]/u.test(sentence)) { // 只剩标点，跟着前一句
        parts[last] += sentence;
        continue;
      }
      // 中英文分开念，各用各的声音
      if (last >= 0 && (langOf(parts[last]) === 'zh') === chinese && parts[last].length + sentence.length <= limit) parts[last] += sentence;
      else parts.push(sentence);
    }
    return parts.filter(part => /[\p{L}\p{N}]/u.test(part));
  }

  // 去掉念出来很怪的符号，没有标点的换行补一个停顿
  function tidy(text) {
    const comma = chineseNote ? '，' : ', ';
    return (chineseNote ? text.replace(/\b(\d{4})[./-](\d{1,2})[./-](\d{1,2})(?![\d./-])/g, (_, y, m, d) => `${y}年${+m}月${+d}日`) : text)
      .replace(/https?:\/\/\S+/g, ' ')
      .replace(/\s*(?:[→⇒➜]|[-=]+>)\s*/g, comma)
      .replace(/[*_`~|#<>{}[\]\\^•●■◆★☆]+|\p{Extended_Pictographic}/gu, ' ')
      .replace(/([\p{L}\p{N}”’」』）)])[^\S\n]*\n\s*/gu, `$1${comma}`)
      .replace(/\s+/g, ' ')
      .replace(/([\u4e00-\u9fff，。！？；：、]) (?=[\u4e00-\u9fff])/g, '$1')
      .trim()
      .replace(/[，,]$/, '');
  }

  // 按段落收集要念的文字，跳过代码、公式和表格，网址不逐字念
  function blocksOf(rootElement) {
    chineseNote = (rootElement.textContent.match(/[\u4e00-\u9fff]/g) || []).length > (rootElement.textContent.match(/[A-Za-z]{2,}/g) || []).length / 2;
    const items = [];
    let block;
    let text = '';
    const flush = () => {
      const clean = tidy(text);
      if (/[\p{L}\p{N}]/u.test(clean)) items.push({ text: clean, block });
      text = '';
    };
    const walker = document.createTreeWalker(rootElement, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
      acceptNode: node => (node.nodeType === 1 && node.matches(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT)
    });
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (node.nodeType === 1) {
        if (node.tagName === 'BR') text += '\n';
        continue;
      }
      const owner = node.parentElement.closest(BLOCKS) || rootElement;
      if (owner !== block) {
        flush();
        block = owner;
      }
      text += node.data.replace(/\s+/g, ' '); // 源码里的换行不算换行
    }
    flush();
    return items;
  }

  const toPieces = blocks => blocks.flatMap(({ text, block }) => split(text).map(piece => ({ text: piece, block })));

  // 提前录好的朗读，由 tools/voice 生成。文字对不上（笔记改过）就不用，改用浏览器的声音
  const recordings = new Map(); // 网址 → { file, hash, starts }
  const audio = new Audio();
  let recording = null; // 正在放的录音
  let seek = false; // 下次播放前要先跳到 queue[index]

  function fingerprint(texts) {
    let hash = 2166136261;
    for (const char of texts.join('\n')) hash = Math.imul(hash ^ char.codePointAt(0), 16777619) >>> 0;
    return hash.toString(36);
  }

  async function loadRecordings() {
    for (const el of document.querySelectorAll('.note-assistant [data-audio]')) {
      const url = el.dataset.audio;
      if (recordings.has(url)) continue;
      try {
        const response = await fetch(url);
        if (response.ok) recordings.set(url, await response.json());
      } catch (e) { /* 没有录音就用浏览器的声音 */ }
    }
  }

  function playRecording() {
    const id = ++run;
    playing = true;
    if (seek) audio.currentTime = queue[index].start;
    seek = false;
    audio.playbackRate = rate;
    showBlock();
    render();
    audio.play().catch(e => {
      if (id === run && e.name !== 'AbortError') useBrowserVoice();
    });
  }

  // 录音放不出来时，从这一段起换成浏览器的声音
  function useBrowserVoice() {
    if (!recording) return;
    const { block } = queue[index];
    audio.pause();
    recording = null;
    if (!synth) return fail('录音没有加载成功');
    queue = toPieces(queue);
    index = Math.max(0, queue.findIndex(item => item.block === block));
    play();
  }

  audio.addEventListener('timeupdate', () => {
    if (!recording || !playing) return;
    const next = queue.findIndex(item => item.start > audio.currentTime + 0.05);
    index = (next < 0 ? queue.length : next) - 1;
    if (index < 0) index = 0;
    showBlock();
    render();
  });
  audio.addEventListener('ended', () => { if (recording && playing) stop(); });
  audio.addEventListener('error', () => { if (recording && playing) useBrowserVoice(); });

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

  function showBlock() {
    const { block } = queue[index];
    if (block.classList.contains('note-reading')) return;
    mark(block);
    follow(block);
  }

  function render(message) {
    const label = playing ? '暂停' : '继续';
    toggle.innerHTML = `<i class="fa ${playing ? 'fa-pause' : 'fa-play'} fa-fw"></i>`;
    toggle.title = label;
    toggle.setAttribute('aria-label', label);
    const done = recording && audio.duration ? audio.currentTime / audio.duration : index / queue.length;
    status.textContent = message || `${Math.round(done * 100)}%`;
    status.setAttribute('role', message ? 'alert' : 'none');
  }

  // 声音的自然程度。Safari 把每个声音都标成默认，Mac 上排在前面的又是机械音，所以按名字判断
  function naturalness(voice) {
    const name = voice.name;
    if (ROBOTIC.test(name) || /eloquence/i.test(voice.voiceURI)) return 0;
    if (/natural/i.test(name)) return 5; // Edge 的在线声音
    if (/premium|高音质|高品质|siri/i.test(`${name} ${voice.voiceURI}`)) return 4;
    if (/enhanced|优化音质|增强/i.test(`${name} ${voice.voiceURI}`)) return 3.5;
    if (/^google/i.test(name) || /-network$/i.test(name)) return 3;
    return 1;
  }

  const chosen = {}; // 读者自己选过的声音
  for (const lang of ['zh', 'en']) {
    try { chosen[lang] = localStorage.getItem(`read-voice-${lang}`); } catch (e) { /* 隐私模式 */ }
  }
  const broken = new Set(); // 连不上的在线声音，这次不再用

  // 某种语言能用的声音，最自然的排在最前面
  function voicesFor(lang) {
    const home = lang === 'zh' ? /^(zh|cmn)-(hans-)?cn/ : /^en-us/;
    const all = synth.getVoices().map(voice => {
      const code = voice.lang.replace(/_/g, '-').toLowerCase();
      return { voice, code, score: naturalness(voice) + (home.test(code) ? 0.4 : 0) + (voice.default ? 0.1 : 0) };
    }).filter(({ voice, code }) => (lang === 'zh' ? /^(zh|cmn)\b/.test(code) && !/hk|yue/.test(code) : /^en\b/.test(code)) && !broken.has(voice.voiceURI));
    // 有普通话就不用台湾口音
    const local = lang === 'zh' ? all.filter(v => home.test(v.code)) : all;
    const usable = (local.length ? local : all).sort((a, b) => b.score - a.score);
    const good = usable.filter(v => v.score >= 1);
    return (good.length ? good : usable).map(v => v.voice);
  }

  function pickVoice(lang) {
    const voices = voicesFor(lang);
    return voices.find(v => v.voiceURI === chosen[lang]) || voices[0];
  }

  function showVoices(lang, voice) {
    const voices = voicesFor(lang);
    voicePicker.hidden = voices.length < 2;
    const names = [lang, voice && voice.voiceURI, ...voices.map(v => v.voiceURI)].join('|');
    if (voiceList.dataset.names === names) return; // 没有变化就不动，免得关掉正打开的列表
    voiceList.dataset.names = names;
    voiceList.dataset.lang = lang;
    voiceList.replaceChildren(...voices.map(v => new Option(v.name, v.voiceURI, false, v === voice)));
  }

  function fail(message) {
    run++;
    clearTimeout(timer);
    if (synth) synth.cancel();
    playing = false;
    render(message);
  }

  function speak(id) {
    if (id !== run) return;
    if (index >= queue.length) return stop();
    const { text, block, cut } = queue[index];
    const lang = langOf(text);
    const voice = pickVoice(lang);
    // 有语音列表却没有对应语言时，浏览器会一声不响地跳过
    if (!voice && synth.getVoices().length) return fail(`没有${lang === 'zh' ? '中文' : '英文'}语音`);
    if (voice && /^google/i.test(voice.name) && lang === 'zh' && !cut && text.length > GOOGLE_MAX) {
      const pieces = split(text, GOOGLE_MAX);
      if (pieces.length > 1) {
        queue.splice(index, 1, ...pieces.map(piece => ({ text: piece, block, cut: true })));
        return speak(id);
      }
    }
    const online = voice && voice.localService === false;
    // 在线声音连不上或中途卡住时，换下一个声音接着念
    const trouble = message => {
      if (id !== run) return;
      if (!online) return fail(message);
      broken.add(voice.voiceURI);
      play();
    };
    current = new SpeechSynthesisUtterance(text);
    if (voice) current.voice = voice;
    current.lang = voice ? voice.lang : lang === 'zh' ? 'zh-CN' : 'en-US';
    current.rate = rate;
    current.onstart = () => {
      if (id !== run) return;
      clearTimeout(timer);
      if (online) timer = setTimeout(trouble, 40000);
    };
    current.onend = () => {
      if (id !== run) return;
      clearTimeout(timer);
      index++;
      if (queue[index] && queue[index].block !== block) setTimeout(() => speak(id), /^H\d$/.test(block.tagName) ? HEADING_PAUSE : PAUSE);
      else speak(id);
    };
    current.onerror = () => trouble('朗读出错');
    showVoices(lang, voice);
    showBlock();
    render();
    clearTimeout(timer);
    timer = setTimeout(() => trouble('没有声音'), online ? 4000 : 8000);
    synth.speak(current);
  }

  function play() {
    if (recording) return playRecording();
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
    if (recording) audio.pause();
    else synth.cancel();
    render();
  }

  function stop() {
    run++;
    clearTimeout(timer);
    playing = false;
    if (synth) synth.cancel();
    audio.pause();
    recording = null;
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
    seek = true;
    if (playing) return play();
    mark(queue[index].block);
    follow(queue[index].block);
    render();
  }

  function read(element, button) {
    if (!element) return;
    stop();
    const blocks = blocksOf(element);
    const info = recordings.get(button.dataset.audio);
    if (info && info.hash === fingerprint(blocks.map(b => b.text))) {
      recording = info;
      queue = blocks.map((b, i) => ({ ...b, start: info.starts[i] }));
      audio.src = info.file;
      seek = false;
      voicePicker.hidden = true;
    } else {
      queue = toPieces(blocks);
      if (!synth && queue.length) queue = [];
    }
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
      read(action.dataset.action === 'read' ? document.querySelector('.post-body') : panel.querySelector('.note-summary-text'), action);
    }
  });

  window.noteSpeech = { blocksOf, fingerprint }; // 给 tools/voice/export.js 用

  // 浏览器不支持朗读时不显示朗读按钮
  const setup = () => {
    if (!synth) document.querySelectorAll('.note-assistant [data-action^="read"]:not([data-audio])').forEach(el => { el.hidden = true; });
    loadRecordings();
  };
  if (synth) synth.getVoices(); // 提前触发语音列表的加载
  document.addEventListener('DOMContentLoaded', setup);
  document.addEventListener('pjax:send', stop);
  document.addEventListener('pjax:success', setup);
  window.addEventListener('pagehide', stop);
})();
