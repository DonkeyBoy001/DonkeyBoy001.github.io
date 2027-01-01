/* 背景：插入图层，并用右下角的按钮切换树影、海边和黑夜星空 */
(function() {
  'use strict';

  const root = document.documentElement;
  const SCENES = [['leaves', '树影'], ['sea', '海边'], ['stars', '黑夜星空']];
  const save = (key, value) => { try { localStorage.setItem(key, value); } catch (e) { /* 隐私模式 */ } };
  try { root.dataset.backdrop = localStorage.getItem('backdrop') || 'on'; } catch (e) { /* 隐私模式 */ }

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
  menu.innerHTML = SCENES.map(([id, name]) =>
    `<button type="button" role="menuitemradio" data-scene-id="${id}"><span class="swatch ${id}"></span>${name}</button>`).join('')
    + '<button type="button" role="menuitem" class="motion"></button>';
  const motion = menu.querySelector('.motion');
  const items = [...menu.children];

  const render = () => {
    for (const item of items) {
      if (item !== motion) item.setAttribute('aria-checked', item.dataset.sceneId === root.dataset.scene);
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
      const scene = item.dataset.sceneId;
      root.dataset.scene = scene;
      root.dataset.theme = scene === 'stars' ? 'dark' : 'light'; // 星空就是深色模式
      save('theme', root.dataset.theme);
      if (scene !== 'stars') save('scene', scene);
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

  render();
  document.body.append(toggle, menu);
})();
