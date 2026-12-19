/* Canvas renderer for shareable book-review images. No third-party deps. */

export const REVIEW_BACKGROUNDS = [
  { id: 'cream', name: '米白', value: '#f4efe4' },
  { id: 'white', name: '纯白', value: '#ffffff' },
  { id: 'grey', name: '浅灰', value: '#ececec' },
  { id: 'sage', name: '豆绿', value: '#dde8df' },
  { id: 'pink', name: '淡粉', value: '#f3e1e3' },
  { id: 'lavender', name: '淡紫', value: '#e7e1f0' },
  { id: 'dark', name: '深色', value: '#1e2723' },
];

const SERIF = '"Songti SC", "Noto Serif CJK SC", "Source Han Serif SC", "SimSun", Georgia, serif';
const SANS = '"Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", "Segoe UI", sans-serif';
const MAX_WIDTH = 1080;
const PADDING = 64;
const MAX_HEIGHT = 20000;
const FOOTER_HEIGHT = 72;
const COVER_W = 240;
const COVER_H = 360;

const font = (weight, size, family = SERIF) => `${weight} ${size}px ${family}`;

const escapeHex = value => /^#[0-9a-f]{6}$/i.test(String(value || '')) ? String(value) : '';
const hexToRgb = hex => {
  const v = hex.replace('#', '');
  return [parseInt(v.slice(0, 2), 16), parseInt(v.slice(2, 4), 16), parseInt(v.slice(4, 6), 16)];
};
const luminance = hex => {
  const [r, g, b] = hexToRgb(hex).map(v => {
    const x = v / 255;
    return x <= .03928 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4;
  });
  return .2126 * r + .7152 * g + .0722 * b;
};

export function resolveReviewBackground(value) {
  const preset = REVIEW_BACKGROUNDS.find(item => item.id === value);
  const bg = preset?.value || escapeHex(value) || REVIEW_BACKGROUNDS[0].value;
  const light = luminance(bg) > .52;
  return {
    bg,
    isDark: !light,
    text: light ? '#1d2724' : '#f4ead8',
    muted: light ? 'rgba(29, 39, 36, .62)' : 'rgba(244, 234, 216, .62)',
    line: light ? 'rgba(29, 39, 36, .16)' : 'rgba(244, 234, 216, .2)',
    soft: light ? 'rgba(29, 39, 36, .045)' : 'rgba(255, 255, 255, .06)',
  };
}

function parseBlocks(body) {
  const source = String(body || '').replace(/\r\n/g, '\n').trim();
  if (!source) return [];
  const blocks = [];
  let paragraph = [];
  const flush = () => {
    if (!paragraph.length) return;
    blocks.push({ type: 'paragraph', text: paragraph.join('\n') });
    paragraph = [];
  };
  for (const rawLine of source.split('\n')) {
    const line = rawLine.trimEnd();
    if (!line.trim()) {
      flush();
      continue;
    }
    const heading = line.match(/^(#{2,3})\s+(.+)$/);
    if (heading) {
      flush();
      blocks.push({ type: 'heading', level: heading[1].length, text: heading[2].trim() });
    } else {
      paragraph.push(line);
    }
  }
  flush();
  return blocks;
}

function tokenize(text) {
  const tokens = text.match(/[\u2e80-\u9fff\u3400-\u4dbf\uf900-\ufaff\uff00-\uffef]|[^\s\u2e80-\u9fff\u3400-\u4dbf\uf900-\ufaff\uff00-\uffef]+|\s+/g);
  return tokens || [text];
}

function wrapText(ctx, text, maxWidth) {
  const result = [];
  for (const rawLine of String(text).split('\n')) {
    if (!rawLine) {
      result.push('');
      continue;
    }
    let line = '';
    for (const token of tokenize(rawLine)) {
      if (token === ' ' && !line) continue;
      const next = line + token;
      if (ctx.measureText(next).width <= maxWidth || !line) {
        line = next;
        // A single very long token still has to break by character.
        while (ctx.measureText(line).width > maxWidth && line.length > 1) {
          let cut = line.length - 1;
          while (cut > 1 && ctx.measureText(line.slice(0, cut)).width > maxWidth) cut--;
          result.push(line.slice(0, cut));
          line = line.slice(cut);
        }
        continue;
      }
      result.push(line.trimEnd());
      line = token === ' ' ? '' : token.trimStart();
    }
    result.push(line.trimEnd());
  }
  return result;
}

function loadImage(src) {
  if (!src) return Promise.resolve(null);
  return new Promise(resolve => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    image.src = String(src);
  });
}

function drawCover(ctx, image, book, colors) {
  const x = PADDING;
  const y = PADDING;
  ctx.save();
  ctx.fillStyle = colors.soft;
  ctx.fillRect(x, y, COVER_W, COVER_H);
  if (image) {
    const scale = Math.min(COVER_W / image.naturalWidth, COVER_H / image.naturalHeight);
    const w = image.naturalWidth * scale;
    const h = image.naturalHeight * scale;
    ctx.drawImage(image, x + (COVER_W - w) / 2, y + (COVER_H - h) / 2, w, h);
  } else {
    const gradient = ctx.createLinearGradient(x, y, x + COVER_W, y + COVER_H);
    gradient.addColorStop(0, colors.isDark ? '#3c4b44' : '#405448');
    gradient.addColorStop(1, colors.isDark ? '#1e2a25' : '#1c2923');
    ctx.fillStyle = gradient;
    ctx.fillRect(x, y, COVER_W, COVER_H);
    ctx.fillStyle = '#f0e2cb';
    ctx.textAlign = 'center';
    ctx.font = font(600, 18, SANS);
    ctx.fillText(book.formatLabel || book.format || 'BOOK', x + COVER_W / 2, y + 34);
    ctx.font = font(600, 30, SERIF);
    const title = book.title || '未命名';
    const lines = wrapText(ctx, title, COVER_W - 40).slice(0, 5);
    const start = y + COVER_H / 2 - (lines.length - 1) * 21;
    lines.forEach((line, index) => ctx.fillText(line, x + COVER_W / 2, start + index * 42));
  }
  ctx.strokeStyle = colors.line;
  ctx.lineWidth = 1;
  ctx.strokeRect(x + .5, y + .5, COVER_W - 1, COVER_H - 1);
  ctx.restore();
}

function measureHeader(ctx, book, review, colors) {
  const infoX = PADDING + COVER_W + 34;
  const infoW = MAX_WIDTH - infoX - PADDING;
  let y = PADDING;
  ctx.textAlign = 'left';

  ctx.font = font(600, 34, SERIF);
  const bookTitleLines = wrapText(ctx, book.title || '未命名书籍', infoW).slice(0, 4);
  const bookTitleH = bookTitleLines.length * 44;
  ctx.font = font(400, 23, SANS);
  const authorLines = wrapText(ctx, book.author || '未知作者', infoW).slice(0, 2);
  const authorH = authorLines.length * 32;
  const metaH = 34;
  const titleTop = PADDING + bookTitleH + authorH + metaH + 28;
  ctx.font = font(700, 56, SERIF);
  const titleLines = wrapText(ctx, review.title || '无题书评', infoW);
  const titleH = titleLines.length * 68;
  const contentH = titleTop - PADDING + titleH;
  const headerH = Math.max(COVER_H + PADDING * 2, PADDING + contentH + 54);
  return { infoX, infoW, bookTitleLines, authorLines, titleLines, titleTop, headerH };
}

function buildLines(ctx, body) {
  const blocks = parseBlocks(body);
  const lines = [];
  for (const block of blocks) {
    if (block.type === 'heading') {
      const size = block.level === 2 ? 40 : 34;
      ctx.font = font(700, size, SERIF);
      const wrapped = wrapText(ctx, block.text, MAX_WIDTH - PADDING * 2);
      const height = Math.round(size * 1.55);
      wrapped.forEach((text, index) => lines.push({
        text, kind: 'heading', size, height,
        spaceBefore: index === 0 ? 30 : 0,
      }));
    } else {
      ctx.font = font(400, 30, SANS);
      const wrapped = wrapText(ctx, block.text, MAX_WIDTH - PADDING * 2);
      wrapped.forEach((text, index) => lines.push({
        text, kind: 'body', size: 30, height: 48,
        spaceBefore: index === 0 ? 18 : 0,
      }));
    }
  }
  return lines;
}

function paginate(lines, firstHeaderH, continuationHeaderH) {
  const pages = [];
  let page = [];
  let used = 0;
  let capacity = MAX_HEIGHT - firstHeaderH - FOOTER_HEIGHT;
  for (const line of lines) {
    const need = (line.spaceBefore || 0) + line.height;
    if (page.length && used + need > capacity) {
      pages.push({ lines: page, used, headerH: pages.length === 0 ? firstHeaderH : continuationHeaderH });
      page = [];
      used = 0;
      capacity = MAX_HEIGHT - continuationHeaderH - FOOTER_HEIGHT;
      line.spaceBefore = 0;
    }
    page.push(line);
    used += line.spaceBefore + line.height;
  }
  pages.push({ lines: page, used, headerH: pages.length === 0 ? firstHeaderH : continuationHeaderH });
  return pages;
}

function drawBrandFooter(ctx, colors, width, height, page, pages, date) {
  ctx.save();
  ctx.fillStyle = colors.muted;
  ctx.font = font(500, 20, SANS);
  ctx.textAlign = 'left';
  ctx.fillText(`墨阅 · ${date}`, PADDING, height - 32);
  if (pages > 1) {
    ctx.textAlign = 'right';
    ctx.fillText(`${page + 1} / ${pages}`, width - PADDING, height - 32);
  }
  ctx.strokeStyle = colors.line;
  ctx.beginPath();
  ctx.moveTo(PADDING, height - 56);
  ctx.lineTo(width - PADDING, height - 56);
  ctx.stroke();
  ctx.restore();
}

function drawContinuationHeader(ctx, book, review, colors, width, page) {
  ctx.save();
  ctx.textAlign = 'left';
  ctx.fillStyle = colors.text;
  ctx.font = font(600, 25, SERIF);
  ctx.fillText(book.title || '未命名书籍', PADDING, 56);
  ctx.fillStyle = colors.muted;
  ctx.font = font(400, 20, SANS);
  ctx.fillText(review.title || '无题书评', PADDING, 88);
  ctx.textAlign = 'right';
  ctx.fillText(`第 ${page + 1} 页`, width - PADDING, 56);
  ctx.strokeStyle = colors.line;
  ctx.beginPath();
  ctx.moveTo(PADDING, 112);
  ctx.lineTo(width - PADDING, 112);
  ctx.stroke();
  ctx.restore();
}

function drawHeader(ctx, book, review, colors, header) {
  drawCover(ctx, review._coverImage, book, colors);
  ctx.save();
  ctx.textAlign = 'left';
  ctx.fillStyle = colors.text;
  let y = PADDING + 30;
  ctx.font = font(600, 34, SERIF);
  for (const line of header.bookTitleLines) {
    ctx.fillText(line, header.infoX, y);
    y += 44;
  }
  ctx.fillStyle = colors.muted;
  ctx.font = font(400, 23, SANS);
  for (const line of header.authorLines) {
    ctx.fillText(line, header.infoX, y + 4);
    y += 32;
  }
  ctx.font = font(400, 21, SANS);
  const meta = [book.formatLabel || book.format, review._date].filter(Boolean).join(' · ');
  ctx.fillText(meta, header.infoX, y + 14);
  ctx.fillStyle = colors.text;
  ctx.font = font(700, 56, SERIF);
  y = header.titleTop + 52;
  for (const line of header.titleLines) {
    ctx.fillText(line, header.infoX, y);
    y += 68;
  }
  ctx.restore();
}

async function canvasToBlob(canvas) {
  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
  if (blob) return blob;
  const data = canvas.toDataURL('image/png');
  const bin = atob(data.split(',')[1]);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: 'image/png' });
}

export async function renderReviewImages(review, book, options = {}) {
  const colors = resolveReviewBackground(review.background || options.background);
  const image = await loadImage(book.cover);
  const probe = document.createElement('canvas');
  const ctx = probe.getContext('2d');
  review._coverImage = image;
  review._date = new Date(review.createdAt || Date.now()).toLocaleDateString('zh-CN');
  const header = measureHeader(ctx, book, review, colors);
  const lines = buildLines(ctx, review.body || '');
  const pages = paginate(lines, header.headerH, 132);
  const results = [];
  for (let pageIndex = 0; pageIndex < pages.length; pageIndex++) {
    const page = pages[pageIndex];
    const height = Math.ceil(page.headerH + page.used + FOOTER_HEIGHT + 6);
    const canvas = document.createElement('canvas');
    canvas.width = MAX_WIDTH;
    canvas.height = Math.max(480, height);
    const c = canvas.getContext('2d');
    c.fillStyle = colors.bg;
    c.fillRect(0, 0, canvas.width, canvas.height);
    if (pageIndex === 0) drawHeader(c, book, review, colors, header);
    else drawContinuationHeader(c, book, review, colors, MAX_WIDTH, pageIndex);
    let y = page.headerH + 14;
    c.textAlign = 'left';
    for (const line of page.lines) {
      y += line.spaceBefore || 0;
      c.fillStyle = line.kind === 'heading' ? colors.text : colors.text;
      c.font = font(line.kind === 'heading' ? 700 : 400, line.size, line.kind === 'heading' ? SERIF : SANS);
      c.fillText(line.text, PADDING, y);
      y += line.height;
    }
    drawBrandFooter(c, colors, MAX_WIDTH, canvas.height, pageIndex, pages.length, review._date);
    const blob = await canvasToBlob(canvas);
    results.push({ blob, dataUrl: canvas.toDataURL('image/png'), width: canvas.width, height: canvas.height });
  }
  delete review._coverImage;
  delete review._date;
  return results;
}
