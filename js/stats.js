/* 访问统计：用 Vercel 自带的统计，结果只有登录 Vercel 的站长能看。不用 cookie，不保存访客 IP */
(function() {
  'use strict';

  const API = 'https://reading-notes-stats.vercel.app/_vercel/insights';
  if (location.hostname !== 'donkeyboy001.github.io') return; // 本地预览不计数
  // 设置过日志登录的设备是站长自己的，不计数，免得排行失真
  try { if (localStorage.getItem('journal-vault') !== null) return; } catch (e) { /* 隐私模式 */ }

  window.va = window.va || function() { (window.vaq = window.vaq || []).push(arguments); };
  const script = document.createElement('script');
  script.src = `${API}/script.js`;
  script.defer = true;
  script.dataset.endpoint = API;
  script.dataset.viewEndpoint = `${API}/view`;
  document.head.append(script);
})();
