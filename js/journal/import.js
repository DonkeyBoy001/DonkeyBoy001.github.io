/* 把上传的 Markdown 文件读成日志：标题和日期取自 front matter，没有就用正文大标题、文件名 */
function decode(bytes) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (e) {
    return new TextDecoder('gb18030').decode(bytes); // 旧的中文文件
  }
}

function unquote(value) {
  if (/^".*"$/.test(value)) {
    try { return JSON.parse(value); } catch (e) { /* 不是标准转义，按普通引号处理 */ }
  }
  return value.replace(/^(["'])(.*)\1$/, '$2');
}

function toDate(value) {
  const m = value.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T ]+(\d{1,2}):(\d{2}))?/);
  if (!m) return '';
  const [year, month, day, hour = '0', minute = '00'] = m.slice(1);
  const two = n => n.padStart(2, '0');
  const date = `${year}-${two(month)}-${two(day)} ${two(hour)}:${minute}`;
  return Number.isNaN(Date.parse(date.replace(' ', 'T'))) ? '' : date;
}

// date 为空表示文件里没写日期
export function parseMarkdown(source, filename) {
  let text = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const meta = {};
  const front = text.match(/^---[ \t]*\n([\s\S]*?\n)?---[ \t]*(?:\n|$)/);
  if (front) {
    for (const line of (front[1] || '').split('\n')) {
      const pair = line.match(/^(title|date)\s*:\s*(.+?)\s*$/i);
      if (pair) meta[pair[1].toLowerCase()] = unquote(pair[2]);
    }
    text = text.slice(front[0].length);
  }
  let body = text.replace(/^(?:[ \t]*\n)+/, '');
  // 开头的大标题会和日志标题重复，只留一个
  const heading = body.match(/^#[ \t]+(.+?)[ \t]*#*[ \t]*(?:\n+|$)/);
  if (heading && (!meta.title || meta.title === heading[1])) {
    meta.title = heading[1].replace(/[*_`]/g, '');
    const rest = body.slice(heading[0].length);
    if (rest.trim()) body = rest;
  }
  const images = [...body.matchAll(/!\[[^\]]*\]\(\s*<?([^)\s>]+)|<img\b[^>]*?\bsrc=["']([^"']+)|!\[\[([^\]]+)\]\]/gi)];
  return {
    title: (meta.title || filename.replace(/\.[^.]+$/, '')).slice(0, 120),
    date: toDate(meta.date || ''),
    body,
    localImages: images.filter(m => !/^(?:https?:|data:|\/\/)/i.test(m[1] || m[2] || m[3])).length
  };
}

export const readMarkdown = async file => parseMarkdown(decode(await file.arrayBuffer()), file.name);
