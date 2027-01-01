/* 文章页的匿名评论：不用登录就能发表，站长输入密码后可以删除。后台在 tools/ask-api */
const API = 'https://reading-notes-ask.vercel.app/api/comments';
const dates = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
let password = ''; // 只留在内存里，刷新页面后要重新输入

async function request(method, query = '', { body, auth = password } = {}) {
  const headers = {};
  if (body) headers['Content-Type'] = 'application/json';
  if (method === 'DELETE') headers.Authorization = `Bearer ${encodeURIComponent(auth)}`;
  let response;
  try {
    response = await fetch(API + query, { method, headers, body: body && JSON.stringify(body), signal: AbortSignal.timeout(20000) });
  } catch (e) {
    throw new Error('连不上评论服务，请检查网络后再试。');
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || '评论功能暂时不可用，请稍后再试。');
  return data;
}

export function mount(box) {
  const page = location.pathname;
  box.innerHTML = `<form class="guestbook-form">
<input name="name" maxlength="20" autocomplete="nickname" aria-label="名字" placeholder="名字（可不填）">
<input name="website" class="guestbook-trap" tabindex="-1" autocomplete="off" aria-hidden="true">
<textarea name="text" rows="3" maxlength="500" required aria-label="评论" placeholder="写下你的想法，不用登录"></textarea>
<div class="guestbook-actions"><small>发表后所有人都能看到，AI 会先检查有没有恶意内容。</small><button type="submit">发表评论</button></div>
</form>
<p class="guestbook-status" role="status" hidden></p>
<ol class="guestbook-list"></ol>
<button type="button" class="guestbook-manage" aria-expanded="false">站长管理</button>
<form class="guestbook-login" hidden>
<input type="password" name="password" required autocomplete="current-password" aria-label="管理密码" placeholder="管理密码">
<button type="submit">进入管理</button>
</form>`;
  const [form, login] = box.querySelectorAll('form');
  const status = box.querySelector('.guestbook-status');
  const list = box.querySelector('.guestbook-list');
  const manage = box.querySelector('.guestbook-manage');
  let comments = [];

  const say = (text, bad) => {
    status.textContent = text;
    status.hidden = !text;
    status.classList.toggle('is-error', Boolean(bad));
  };

  function removeButton(comment) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = '删除';
    let armed = false;
    // 点两次才删，防止误点
    button.addEventListener('click', async () => {
      if (!armed) {
        armed = true;
        button.textContent = '确定删除？';
        setTimeout(() => { armed = false; if (!button.disabled) button.textContent = '删除'; }, 4000);
        return;
      }
      button.disabled = true;
      button.textContent = '正在删除…';
      try {
        await request('DELETE', `?id=${encodeURIComponent(comment.id)}`);
        comments = comments.filter(item => item !== comment);
        say('已删除。其他人的页面最多 15 分钟后更新。');
        render();
      } catch (e) {
        button.disabled = false;
        button.textContent = '删除';
        say(e.message, true);
      }
    });
    return button;
  }

  // 评论是访客写的，只能用 textContent 放进页面
  function render() {
    list.replaceChildren(...[...comments].reverse().map(comment => {
      const item = document.createElement('li');
      const head = document.createElement('div');
      const name = document.createElement('strong');
      const time = document.createElement('time');
      const text = document.createElement('p');
      name.textContent = comment.name || '匿名访客';
      time.dateTime = comment.at;
      time.textContent = dates.format(new Date(comment.at));
      text.textContent = comment.text;
      head.append(name, time);
      if (password) head.append(removeButton(comment));
      item.append(head, text);
      return item;
    }));
    manage.textContent = password ? '退出管理' : '站长管理';
  }

  form.addEventListener('submit', async e => {
    e.preventDefault();
    const submit = form.querySelector('button');
    if (submit.disabled) return;
    submit.disabled = true;
    say('正在发表…');
    try {
      const { comment } = await request('POST', '', {
        body: { page, name: form.elements.name.value, text: form.elements.text.value, website: form.elements.website.value }
      });
      comments.push(comment);
      form.elements.text.value = '';
      say('发表成功。');
      render();
    } catch (err) {
      say(err.message, true);
    } finally {
      submit.disabled = false;
    }
  });

  manage.addEventListener('click', () => {
    if (password) {
      password = '';
      say('');
      return render();
    }
    login.hidden = !login.hidden;
    manage.setAttribute('aria-expanded', String(!login.hidden));
    if (!login.hidden) login.elements.password.focus();
  });
  login.addEventListener('submit', async e => {
    e.preventDefault();
    const submit = login.querySelector('button');
    submit.disabled = true;
    try {
      const given = login.elements.password.value;
      await request('DELETE', '', { auth: given });
      password = given;
      login.reset();
      login.hidden = true;
      manage.setAttribute('aria-expanded', 'false');
      say('已进入管理，每条评论旁边会出现“删除”。');
      render();
    } catch (err) {
      say(err.message, true);
    } finally {
      submit.disabled = false;
    }
  });

  render();
  request('GET', `?page=${encodeURIComponent(page)}`).then(data => {
    const mine = comments; // 读取期间刚发表的
    comments = [...data.comments, ...mine.filter(item => !data.comments.some(old => old.id === item.id))];
    render();
  }).catch(e => say(e.message, true));
}
