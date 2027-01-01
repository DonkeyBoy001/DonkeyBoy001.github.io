/* 背景：插入图层，并用右下角的按钮切换树影、海边和黑夜星空 */
(function() {
  'use strict';

  const root = document.documentElement;
  const SCENES = [['auto', '自动', '随时间变化'], ['leaves', '树影', '6 点起'], ['sea', '海边', '12 点起'], ['stars', '黑夜星空', '18 点起']];
  const save = (key, value) => { try { localStorage.setItem(key, value); } catch (e) { /* 隐私模式 */ } };
  let choice = 'auto';
  try { choice = localStorage.getItem('background') || 'auto'; } catch (e) { /* 隐私模式 */ }
  try { root.dataset.backdrop = localStorage.getItem('backdrop') || 'on'; } catch (e) { /* 隐私模式 */ }

  // 自动：早上树影，下午海边，晚上星空。页面打开前的判断在 tools/optimize.js 的 themeScript
  const sceneNow = () => {
    const hour = new Date().getHours();
    return hour < 6 || hour > 17 ? 'stars' : hour < 12 ? 'leaves' : 'sea';
  };
  const apply = () => {
    const scene = choice === 'auto' ? sceneNow() : choice;
    if (root.dataset.scene === scene) return;
    root.dataset.scene = scene;
    root.dataset.theme = scene === 'stars' ? 'dark' : 'light'; // 星空就是深色模式
  };

  const layer = document.createElement('div');
  layer.className = 'backdrop';
  layer.setAttribute('aria-hidden', 'true');
  layer.innerHTML = `<div class="scene-leaves"><i class="far"></i><i class="low"></i><i class="near"></i></div>
<div class="scene-sea"><i class="sand"></i><i class="far"></i><i class="mid"></i><i class="near"></i></div>
<div class="scene-stars"><i class="stars-a"></i><i class="stars-b"></i><i class="meteor"></i></div>`;
  document.body.prepend(layer);

  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'theme-toggle';
  toggle.title = '切换背景';
  toggle.setAttribute('aria-label', '切换背景');
  toggle.setAttribute('aria-haspopup', 'menu');
  toggle.innerHTML = '<i class="fa fa-palette fa-fw"></i>';

  const menu = document.createElement('div');
  menu.className = 'scene-menu';
  menu.hidden = true;
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', '切换背景');
  menu.innerHTML = SCENES.map(([id, name, hint]) =>
    `<button type="button" role="menuitemradio" data-scene-id="${id}"><span class="swatch ${id}"></span>${name}<small>${hint}</small></button>`).join('')
    + '<button type="button" role="menuitem" class="motion"></button>';
  const motion = menu.querySelector('.motion');
  const items = [...menu.children];

  const render = () => {
    for (const item of items) {
      if (item !== motion) item.setAttribute('aria-checked', item.dataset.sceneId === choice);
    }
    motion.textContent = root.dataset.backdrop === 'off' ? '让背景动起来' : '让背景静止';
    toggle.setAttribute('aria-expanded', !menu.hidden);
  };
  const open = show => {
    menu.hidden = !show;
    render();
    if (show) menu.querySelector('[aria-checked="true"]')?.focus({ focusVisible: false });
  };

  toggle.addEventListener('click', () => open(menu.hidden));
  menu.addEventListener('click', e => {
    const item = e.target.closest('button');
    if (!item) return;
    if (item === motion) {
      root.dataset.backdrop = root.dataset.backdrop === 'off' ? 'on' : 'off';
      save('backdrop', root.dataset.backdrop);
    } else {
      choice = item.dataset.sceneId;
      save('background', choice);
      apply();
    }
    render();
  });
  menu.addEventListener('keydown', e => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const shown = items.filter(item => item.offsetParent);
    shown[(shown.indexOf(document.activeElement) + step + shown.length) % shown.length].focus();
  });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || menu.hidden) return;
    open(false);
    toggle.focus();
  });
  document.addEventListener('click', e => {
    if (!menu.hidden && !menu.contains(e.target) && !toggle.contains(e.target)) open(false);
  });

  // 换页或切回这个标签页时再看一次时间，不在阅读途中突然换背景
  document.addEventListener('pjax:success', apply);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) apply(); });

  render();
  document.body.append(toggle, menu);
})();
