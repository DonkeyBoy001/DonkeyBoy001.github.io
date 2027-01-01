/* /write/ 页面：登录、写日志、发表 */
import { OWNER, PRIVATE_REPO, PUBLIC_REPO, PUBLIC_BRANCH } from './config.js';
import { Store, ConflictError } from './github.js';
import { render, byDate } from './markdown.js';
import { readMarkdown } from './import.js';
import { hasVault, clearVault, lock, unlock } from './vault.js';

const AUTOSAVE_DELAY = 5000;
const $ = id => document.getElementById(id);
const pad = n => String(n).padStart(2, '0');
const localTime = (d = new Date()) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
const newId = (d = new Date()) => `${localTime(d).replace(/\D/g, '')}${pad(d.getSeconds())}`;

let stores; // { private, public }
let entries = [];
let current; // { id, isPublic, updated }，updated 为空表示还没存过
let saved = ''; // 上次存好时的内容，用来判断有没有改动
let busy = false;
let conflict = false;
let timer;

/* ---------- 登录 ---------- */

function view(name) {
  for (const id of ['setup', 'login', 'app']) $(id).hidden = id !== name;
}

function explain(e) {
  if (e.status === 401) return 'GitHub 令牌已失效或过期，请重新登录，并点“换一个令牌”。';
  if (e.status === 403) return 'GitHub 拒绝了这次操作，可能是令牌权限不够或操作太频繁。';
  return e.message;
}

// 提交表单时锁住按钮，出错就显示在表单里
function onSubmit(form, action) {
  const button = form.querySelector('[type=submit]');
  const error = form.querySelector('.error');
  form.addEventListener('submit', async e => {
    e.preventDefault();
    error.textContent = '';
    button.disabled = true;
    try {
      await action();
      form.reset();
    } catch (err) {
      error.textContent = explain(err);
    }
    button.disabled = false;
  });
}

async function enter(token) {
  const next = {
    private: new Store(token, OWNER, PRIVATE_REPO, 'main'),
    public: new Store(token, OWNER, PUBLIC_REPO, PUBLIC_BRANCH)
  };
  const [mine, published] = await Promise.all([next.private.load(), next.public.load()]);
  stores = next;
  const publicIds = new Set(published.entries.map(e => e.id));
  // 发表到一半断网时两边都会有同一篇，以公开的为准
  entries = [
    ...published.entries.map(e => ({ ...e, isPublic: true })),
    ...mine.entries.filter(e => !publicIds.has(e.id)).map(e => ({ ...e, isPublic: false }))
  ];
  view('app');
  renderList();
  closeEditor();
}

onSubmit($('setup'), async () => {
  const token = $('setup-token').value.trim();
  for (const repo of [PRIVATE_REPO, PUBLIC_REPO]) {
    try {
      await new Store(token, OWNER, repo).checkWrite();
    } catch (e) {
      if (e.status === 401) throw new Error('GitHub 不认这个令牌，请检查有没有复制完整。');
      if (e.status === 403 || e.status === 404) throw new Error(`这个令牌不能写入 ${repo}。请在 GitHub 上确认选中了这个仓库，并且 Contents 权限是 Read and write。`);
      throw e;
    }
  }
  await lock(token, $('setup-password').value);
  await enter(token);
});

onSubmit($('login'), async () => {
  const token = await unlock($('login-password').value);
  if (!token) throw new Error('密码不对，请再试一次。');
  await enter(token);
});

$('forget').addEventListener('click', () => {
  if (!confirm('要在这台设备上换一个令牌并重新设置密码吗？日志不会受影响。')) return;
  clearVault();
  view('setup');
});

$('logout').addEventListener('click', () => {
  if (!leaveOk()) return;
  location.reload();
});

/* ---------- 列表 ---------- */

function renderList() {
  entries.sort(byDate);
  $('empty').hidden = entries.length > 0;
  $('entries').replaceChildren(...entries.map(entry => {
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('aria-current', String(entry.id === current?.id));
    const title = document.createElement('strong');
    title.textContent = entry.title;
    const meta = document.createElement('span');
    meta.textContent = `${entry.date.slice(0, 10)} · ${entry.isPublic ? '已发表' : '私密'}`;
    button.append(title, meta);
    button.addEventListener('click', () => open(entry));
    const item = document.createElement('li');
    item.append(button);
    return item;
  }));
}

/* ---------- 编辑 ---------- */

const content = () => JSON.stringify([$('title').value, $('date').value, $('body').value]);
const isDirty = () => Boolean(current) && content() !== saved;

function leaveOk() {
  if (busy) {
    status('正在保存，请稍等。');
    return false;
  }
  return !isDirty() || confirm('这篇还有没保存的改动，要放弃吗？');
}

function status(text, link) {
  $('status').textContent = text;
  $('view').hidden = !link;
  if (link) $('view').href = link;
}

function refreshButtons() {
  const { isPublic, updated } = current;
  $('state').textContent = isPublic ? '已发表，所有人可见' : '私密，只有你能看到';
  $('save').textContent = isPublic ? '更新' : '保存';
  $('publish').textContent = isPublic ? '转为私密' : '发表';
  $('save').classList.toggle('primary', isPublic);
  $('publish').classList.toggle('primary', !isPublic);
  $('delete').hidden = !updated;
  for (const id of ['save', 'publish', 'delete']) $(id).disabled = busy;
  $('new').disabled = $('upload').disabled = busy;
}

function closeEditor() {
  clearTimeout(timer);
  current = null;
  $('editor').hidden = true;
  $('app').classList.remove('editing');
  renderList();
}

function edit(entry, body) {
  clearTimeout(timer);
  current = { id: entry.id, isPublic: entry.isPublic, updated: entry.updated };
  conflict = false;
  $('title').value = entry.title;
  $('date').value = entry.date.replace(' ', 'T');
  $('body').value = body;
  saved = content();
  showPreview(false);
  $('editor').hidden = false;
  $('app').classList.add('editing');
  status('', entry.isPublic && `/journal/#${entry.id}`);
  refreshButtons();
  renderList();
}

async function open(entry) {
  if (entry.id === current?.id || !leaveOk()) return;
  $('list-status').textContent = '正在打开…';
  try {
    edit(entry, await stores[entry.isPublic ? 'public' : 'private'].read(entry.id));
    $('list-status').textContent = '';
  } catch (e) {
    $('list-status').textContent = `打不开这篇日志：${explain(e)}`;
  }
}

$('new').addEventListener('click', () => {
  if (!leaveOk()) return;
  const now = new Date();
  edit({ id: newId(now), isPublic: false, title: '', date: localTime(now) }, '');
  $('title').focus();
});

/* ---------- 上传 Markdown ---------- */

async function upload(files) {
  if (!files.length || !leaveOk()) return;
  const say = text => { $('list-status').textContent = text; };
  const chosen = files.filter(f => /\.(md|markdown|txt)$/i.test(f.name));
  if (!chosen.length) return say('请选择 .md 文件。');
  closeEditor();
  busy = true;
  $('new').disabled = $('upload').disabled = true;
  say(`正在上传 ${chosen.length} 个文件…`);
  try {
    const stamp = newId() + String(Date.now() % 1000).padStart(3, '0'); // 连着上传也不会重号
    const updated = new Date().toISOString();
    const seen = new Set(entries.map(e => `${e.date} ${e.title}`));
    const items = [];
    const notes = [];
    for (const [i, file] of chosen.entries()) {
      const { title, date, body, localImages } = await readMarkdown(file);
      const entry = { id: `${stamp}-${i + 1}`, title, date: date || localTime(new Date(file.lastModified)), updated };
      const key = `${entry.date} ${title}`;
      if (!body.trim()) notes.push(`“${file.name}”是空的，已跳过。`);
      else if (seen.has(key)) notes.push(`“${title}”已经有了，已跳过。`);
      else {
        seen.add(key);
        items.push({ entry, body });
        if (localImages) notes.push(`“${title}”里有 ${localImages} 张图片存在你的电脑上，网页里显示不出来。`);
      }
    }
    if (files.length > chosen.length) notes.push(`${files.length - chosen.length} 个不是 Markdown 的文件已跳过。`);
    if (items.length) {
      await stores.private.add(items);
      entries.push(...items.map(({ entry }) => ({ ...entry, isPublic: false })));
    }
    say([items.length ? `已生成 ${items.length} 篇私密日志。` : '没有生成新日志。', ...notes].join('\n'));
    if (items.length === 1) edit(entries.find(e => e.id === items[0].entry.id), items[0].body);
  } catch (e) {
    say(`没有上传成功：${explain(e)}`);
  }
  busy = false;
  $('new').disabled = $('upload').disabled = false;
  if (current) refreshButtons();
  renderList();
}

$('upload').addEventListener('click', () => $('files').click());
$('files').addEventListener('change', () => {
  const files = [...$('files').files];
  $('files').value = ''; // 同一个文件改过后可以再选一次
  upload(files);
});

// 整个页面都能接住拖进来的文件，免得浏览器直接打开它而丢掉正在写的内容
const hasFiles = e => e.dataTransfer?.types.includes('Files');
document.addEventListener('dragover', e => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  $('app').classList.add('dropping');
});
document.addEventListener('dragleave', e => { if (!e.relatedTarget) $('app').classList.remove('dropping'); });
document.addEventListener('drop', e => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  $('app').classList.remove('dropping');
  if (stores) upload([...e.dataTransfer.files]);
});

$('back').addEventListener('click', () => { if (leaveOk()) closeEditor(); });

function showPreview(on) {
  $('preview').hidden = !on;
  $('body').hidden = on;
  $('toggle-preview').textContent = on ? '继续写' : '预览';
  if (on) $('preview').innerHTML = render($('body').value);
}
$('toggle-preview').addEventListener('click', () => showPreview($('preview').hidden));

// 保存、发表、转为私密都走这里：先写到目标位置，再清掉另一边，中途断网也不会丢内容
async function save(toPublic, done) {
  clearTimeout(timer);
  const snapshot = content();
  const [title, date, body] = JSON.parse(snapshot);
  const moved = toPublic !== current.isPublic;
  const entry = {
    id: current.id,
    title: title.trim() || body.trim().split('\n')[0].replace(/^[#>\-*\s]+/, '').slice(0, 30) || '无标题',
    date: (date || localTime().replace(' ', 'T')).replace('T', ' '),
    updated: new Date().toISOString()
  };
  busy = true;
  refreshButtons();
  status('正在保存…');
  try {
    await stores[toPublic ? 'public' : 'private'].put(entry, body, moved ? undefined : current.updated);
    // 公开的那份撤下之前都算已发表；私密的那份没删掉则不影响，登录时会被忽略
    if (moved && !toPublic) await stores.public.remove(entry.id);
    current = { id: entry.id, isPublic: toPublic, updated: entry.updated };
    saved = snapshot;
    conflict = false;
    entries = [...entries.filter(e => e.id !== entry.id), { ...entry, isPublic: toPublic }];
    if (moved && toPublic) await stores.private.remove(entry.id).catch(() => {});
    status(done, toPublic && `/journal/#${entry.id}`);
  } catch (e) {
    if (e instanceof ConflictError) {
      // 记下对方的版本，再点一次就是有意覆盖
      const latest = await stores[current.isPublic ? 'public' : 'private'].load().catch(() => null);
      current.updated = latest?.entries.find(x => x.id === entry.id)?.updated || current.updated;
      conflict = true;
      status('没有保存：这篇在别的设备上改过。再点一次会用这里的内容覆盖它。');
    } else if (moved && !toPublic) {
      status(`没有转成功，这篇仍然是公开的：${explain(e)}`, `/journal/#${entry.id}`);
    } else {
      status(`没有保存：${explain(e)}`);
    }
  }
  busy = false;
  refreshButtons();
  renderList();
  scheduleAutosave();
}

function scheduleAutosave() {
  clearTimeout(timer);
  // 公开的日志不自动更新，改完由你点“更新”
  if (!current || current.isPublic || conflict || !isDirty() || !($('title').value + $('body').value).trim()) return;
  timer = setTimeout(() => { if (!busy) save(false, '已自动保存'); }, AUTOSAVE_DELAY);
}

$('editor').addEventListener('input', () => {
  if (!busy) status('有未保存的改动', current.isPublic && `/journal/#${current.id}`);
  scheduleAutosave();
});

const saveNow = () => save(current.isPublic, current.isPublic ? '已更新，网站上最多约 5 分钟后显示' : '已保存');
$('save').addEventListener('click', saveNow);

$('publish').addEventListener('click', () => {
  if (current.isPublic) {
    if (!confirm('转为私密后，网站上不再显示这篇。不过 GitHub 的历史记录里仍能查到发表过的内容。')) return;
    save(false, '已转为私密，网站上最多约 5 分钟后消失');
  } else {
    if (!($('title').value + $('body').value).trim()) return status('先写点内容再发表。');
    if (!confirm('发表后所有人都能看到。以后就算删除，GitHub 的历史记录里仍能查到。确定发表吗？')) return;
    save(true, '已发表，网站上最多约 5 分钟后显示');
  }
});

$('delete').addEventListener('click', async () => {
  if (!confirm('要删除这篇日志吗？')) return;
  clearTimeout(timer);
  busy = true;
  refreshButtons();
  status('正在删除…');
  try {
    // 两边都清，避免残留
    await stores.public.remove(current.id);
    await stores.private.remove(current.id);
    entries = entries.filter(e => e.id !== current.id);
    busy = false;
    $('new').disabled = $('upload').disabled = false;
    closeEditor();
  } catch (e) {
    busy = false;
    refreshButtons();
    status(`没有删除：${explain(e)}`);
  }
});

document.addEventListener('keydown', e => {
  if (e.key.toLowerCase() !== 's' || !(e.metaKey || e.ctrlKey) || !current) return;
  e.preventDefault();
  if (!busy) saveNow();
});
window.addEventListener('beforeunload', e => { if (isDirty() || busy) e.preventDefault(); });

view(hasVault() ? 'login' : 'setup');
$(hasVault() ? 'login-password' : 'setup-token').focus();
