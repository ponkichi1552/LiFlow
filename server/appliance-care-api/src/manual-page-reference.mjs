/** Page references are physical PDF pages, starting at the cover. */
export function physicalManualPageRanges(label) {
  if (typeof label !== 'string') return [];
  const ranges = [];
  const add = (first, last = first) => { ranges.push([Number(first), Number(last)]); };
  const physical = label.normalize('NFKC').split(/(?:印刷|紙面|\bprinted\b)/iu)[0].trim();
  const singles = physical.replace(
    /(?:(?:^|[\s;、,:(／])((?:(?:PDF|物理)\s*){0,2}(?:ページ|頁|p(?:age)?\.?))\s*|(?<![\d.]))(\d{1,3})\s*[-–—~〜]\s*(?:p(?:age)?\.?\s*)?(\d{1,3})(?![\d.])\s*(ページ|頁)?/giu,
    (_match, prefix, first, last, suffix) => {
      if (prefix || suffix) add(first, last);
      return ' ';
    },
  );
  for (const match of singles.matchAll(/(?:^|[\s;、,:(／])(?:(?:PDF|物理)\s*){0,2}(?:ページ|頁|p(?:age)?\.?)\s*(\d{1,3})(?=$|[\s,、:;「(#])|(?<![\d.])(\d{1,3})\s*(?:ページ|頁)/giu)) {
    add(match[1] ?? match[2]);
  }
  const leading = /^(\d{1,3})(?=$|\s*[(「]|\s*[、,:–—]\s*[^\d\s])/u.exec(singles);
  if (leading) add(leading[1]);
  return ranges;
}
