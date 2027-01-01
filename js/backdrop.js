/* 动态背景：插入背景图层，并在页脚放一个开关 */
(function() {
  'use strict';

  const root = document.documentElement;
  const still = () => root.dataset.backdrop === 'off';
  try { root.dataset.backdrop = localStorage.getItem('backdrop') || 'on'; } catch (e) { /* 隐私模式 */ }

  const layer = document.createElement('div');
  layer.className = 'backdrop';
  layer.setAttribute('aria-hidden', 'true');
  layer.innerHTML = '<i class="far"></i><i class="low"></i><i class="near"></i><i class="stars-a"></i><i class="stars-b"></i>';
  document.body.prepend(layer);

  const footer = document.querySelector('.footer-inner');
  if (!footer) return;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'backdrop-toggle';
  const render = () => { button.textContent = still() ? '让背景动起来' : '让背景静止'; };
  button.addEventListener('click', () => {
    root.dataset.backdrop = still() ? 'on' : 'off';
    try { localStorage.setItem('backdrop', root.dataset.backdrop); } catch (e) { /* 隐私模式 */ }
    render();
  });
  render();
  footer.append(button);
})();
