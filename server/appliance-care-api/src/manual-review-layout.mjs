import { normalizeManualText } from './manual-interval-evidence.mjs';

export const MAX_REVIEW_PAGES = 18;
export const MAX_REVIEW_FRAMES = 24;
export const MAX_REVIEW_IMAGE_BYTES = 2_500_000;
export const MAX_ROW_REVIEW_IMAGE_BYTES = 4_000_000;
export const MAX_REREAD_IMAGE_BYTES = 6_000_000;
export const MAX_REVIEW_PREVIEW_BYTES = 1_250_000;

const headings = [
  /maintenance|cleaning|care and|replac|お手入れ|メンテナンス|交換|清[潔洁洗掃扫]|保養|обслуживани|очистк|замен[аы]|entretien|reinig|limpieza/iu,
  /troubleshoot|possible causes|fault|故障|対処|異常|錯誤|错误|排除|неисправност|устранени|dépannage|störung/iu,
  /\bwarning\b|\bcaution\b|safety|警告|安全|注意|禁止|предупреждени|безопасност|avertissement|warnung|advertencia/iu,
];
const constraints = /\b(?:never|do not|must not|only|disconnect|immediately|at least|before|after)\b|禁止|必ず|場合|直ちに|以上|以下|請勿|不得|嚴禁|必须|не допуска|необходимо/giu;
const figures = /\bfig(?:ure)?\.?\s*\d+|#\s?\d+|[図图圖]\s?\d+/giu;

/** Keep the PDF's writing order for excerpts, and bounds in viewport coordinates for rendering. */
export function manualTextRows(items, viewport, transform) {
  const rows = [];
  let row;
  let previous;
  for (const item of items) {
    if (!item.str?.trim()) {
      if (item.hasEOL) row = undefined;
      continue;
    }
    const [a, b, c, d, x, y] = transform(viewport.transform, item.transform);
    const height = Math.max(1, Math.hypot(c, d));
    const width = Math.max(1, Math.abs(item.width));
    const yTop = Math.max(0, Math.min(y, y + b) - height);
    const yBottom = Math.min(viewport.height, Math.max(y + Math.abs(b), yTop + height) + height * .3);
    const xLeft = Math.max(0, x + Math.min(0, a));
    const xRight = Math.min(viewport.width, Math.max(xLeft + 1, x + width));
    if (!row || Math.abs(previous.y - y) > Math.max(previous.height, height) * .6) {
      row = { text: item.str, x: xLeft, y: yTop, right: xRight, bottom: yBottom };
      rows.push(row);
    } else {
      row.text += ' ' + item.str;
      row.x = Math.min(row.x, xLeft);
      row.y = Math.min(row.y, yTop);
      row.right = Math.max(row.right, xRight);
      row.bottom = Math.max(row.bottom, yBottom);
    }
    previous = { y, height };
    if (item.hasEOL) row = undefined;
  }
  return rows;
}

export function summarizeManualPage(page, viewport, rows) {
  return { page, width: viewport.width, height: viewport.height, text: rows.map(row => row.text).join('\n').slice(0, 9_000) };
}

export function rankManualPages(layout, cited) {
  return layout.map(page => {
    const lines = page.text.split('\n').map(line => line.trim()).filter(Boolean);
    const title = lines.slice(0, 10).join(' ');
    const roles = headings.flatMap((pattern, index) => pattern.test(title) ? [index] : []);
    const wide = page.width / page.height >= 1.65;
    const signals = Math.min(16, [...page.text.matchAll(constraints)].length)
      + Math.min(8, [...page.text.matchAll(figures)].length) * 2;
    const citations = cited?.get(page.page) ?? 0;
    const score = (wide ? 36 : 0) + roles.length * 11 + signals + Math.min(9, citations * 2)
      + headings.filter(pattern => pattern.test(page.text)).length * 3;
    return { ...page, roles, wide, score, cited: citations };
  }).sort((a, b) => b.score - a.score || a.page - b.page);
}

/** Include line breaks and filter repeated PDF text through a fixed, document-wide character budget. */
export function manualPageExcerpts(ranked, budget, maximumPerPage) {
  const excerpts = new Map();
  for (const page of ranked) {
    if (!page.text || budget < 180) continue;
    const limit = Math.min(maximumPerPage, budget);
    const text = page.text.length <= limit ? page.text : excerptLines(page.text, limit);
    excerpts.set(page.page, text);
    budget -= text.length;
  }
  return excerpts;
}

function excerptLines(text, limit) {
  const lines = text.split('\n');
  const chosen = new Set([0, 1, 2, 3].filter(index => index < lines.length));
  for (const [index, line] of lines.entries()) {
    if (headings.some(pattern => pattern.test(line)) || [...line.matchAll(constraints)].length) {
      for (let nearby = Math.max(0, index - 1); nearby <= Math.min(lines.length - 1, index + 2); nearby++) chosen.add(nearby);
    }
  }
  const selected = [...chosen].sort((a, b) => a - b).map(index => lines[index]).join('\n');
  if (selected.length <= limit && selected.length * 2 > limit) return selected;
  if (selected.length > limit) return selected.slice(0, limit);
  return text.slice(0, limit);
}

/** A quoted row anchor is optional. Never guess crop coordinates for ambiguous or image-only labels. */
export function manualRegionCrops(viewport, rows, anchors = [], overview = false) {
  const { width, height } = viewport;
  const parts = Math.min(4, Math.ceil(width / (height * 1.28)));
  if (width / height >= 1.65) {
    const span = width / parts;
    const overlap = span * (overview ? .28 : .09);
    const details = Array.from({ length: parts }, (_, part) => ({ x: Math.max(0, part * span - overlap), y: 0,
      right: Math.min(width, (part + 1) * span + overlap), bottom: height }));
    return overview ? [{ x: 0, y: 0, right: width, bottom: height }, ...details] : details;
  }

  const rowsInFocus = anchors.flatMap(anchor => {
    const quote = normalizeManualText(anchor);
    if (quote.length < 4) return [];
    const hits = rows.filter(row => normalizeManualText(row.text).includes(quote));
    return hits.length === 1 ? hits : [];
  });
  if (anchors.length === 0 || rowsInFocus.length !== anchors.length) return [{ x: 0, y: 0, right: width, bottom: height }];
  // Keep the entire table width and neighboring rows or notes with the cited line.
  return [{ x: 0, y: Math.max(0, Math.min(...rowsInFocus.map(row => row.y)) - height * .16), right: width,
    bottom: Math.min(height, Math.max(...rowsInFocus.map(row => row.bottom)) + height * .24) }];
}
