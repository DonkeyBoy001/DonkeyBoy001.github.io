/* 访问统计：用 Vercel 自带的统计，结果只有登录 Vercel 的站长能看。不用 cookie，不保存访客 IP。
   Vercel 不接受别的网站直接发来的计数，所以在隐藏框架里打开 tools/stats-site/count.html，由它来发 */
(function() {
  'use strict';

  const COUNT = 'https://reading-notes-stats.vercel.app/count.html';
  if (location.hostname !== 'donkeyboy001.github.io') return; // 本地预览不计数
  // 设置过日志登录的设备是站长自己的，不计数，免得排行失真
  try { if (localStorage.getItem('journal-vault') !== null) return; } catch (e) { /* 隐私模式 */ }

  let frame;
  let counted;
  function count() {
    if (location.pathname === counted) return; // 点目录里的小标题不算新的访问
    counted = location.pathname;
    if (frame) frame.remove(); // 换新的框架，而不是改地址，免得多出浏览历史
    frame = document.createElement('iframe');
    frame.hidden = true;
    frame.title = '访问统计';
    frame.src = `${COUNT}?path=${encodeURIComponent(counted)}`;
    document.documentElement.append(frame);
  }
  count();
  document.addEventListener('pjax:success', count);
})();
