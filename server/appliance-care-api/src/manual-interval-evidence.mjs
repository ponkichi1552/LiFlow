export function normalizeManualText(text) {
  return text.normalize('NFKC')
    .replace(/([\p{L}\p{M}])[ \t]*[-\u2010][ \t]*\r?\n[ \t]*(?=[\p{L}\p{M}])/gu, '$1')
    .replace(/[\s\u00ad\u200b]+/gu, '').toLowerCase();
}

const units = { day: 1, days: 1, week: 7, weeks: 7, month: 30, months: 30, year: 365, years: 365,
  日: 1, 週間: 7, 週: 7, か月: 30, カ月: 30, ヶ月: 30, 箇月: 30, 月: 30, 年: 365,
  일: 1, 주: 7, 개월: 30, 년: 365, 天: 1, 個月: 30, 个月: 30 };
const numbers = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];

function statedIntervals(wording) {
  const intervals = new Set();
  const add = (amount, unit) => {
    const quantity = /^\d+$/u.test(amount) ? Number(amount) : numbers.indexOf(amount);
    if (quantity > 0 && Object.hasOwn(units, unit)) intervals.add(quantity * units[unit]);
  };
  const english = wording.toLowerCase();
  for (const match of english.matchAll(/\b(?:every|each) (?:([0-9]+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve) )?(days?|weeks?|months?|years?)\b/gu)) {
    add(match[1] ?? '1', match[2]);
  }
  for (const match of english.matchAll(/\b(?:once|one time) (?:a|per) (day|week|month|year)\b/gu)) add('1', match[1]);
  for (const match of english.matchAll(/\b(?:every other) (day|week|month|year)\b/gu)) add('2', match[1]);
  const named = { daily: 'day', weekly: 'week', monthly: 'month', yearly: 'year', annually: 'year' };
  for (const match of english.matchAll(/\b(daily|weekly|monthly|yearly|annually)\b/gu)) add('1', named[match[1]]);
  for (const match of wording.matchAll(/毎(日|週|月|年)|每(天|日|週|周|月|年)|매\s*(일|주|월|년)|(?<![\d.])(\d+)\s*(日|週間|週|か月|カ月|ヶ月|箇月|月|年)\s*(?:に\s*(?:1|一)\s*回|ごと|毎)|每\s*(\d+)\s*(天|日|週|周|個月|个月|年)|(\d+)\s*(일|주|개월|년)\s*(?:마다|에\s*(?:1|한)\s*번)/gu)) {
    const unit = match[1] ?? match[2] ?? match[3] ?? match[5] ?? match[7] ?? match[9];
    add(match[4] ?? match[6] ?? match[8] ?? '1', ({ 周: '週', 월: '月' })[unit] ?? unit);
  }
  return intervals;
}

export function confirmManualInterval(days, evidence, textByPage) {
  if (days == null) return days;
  if (!Number.isInteger(days) || days < 1 || days > 3650) return null;
  const { page, passage } = evidence ?? {};
  if (!Number.isInteger(page) || page < 1 || typeof passage !== 'string' || passage.length > 300) return null;
  const wording = passage.normalize('NFKC').trim().replace(/\s+/gu, ' ');
  // A cadence limited to a condition or a possible need cannot be the default cycle.
  if (/^(?:if|unless)\s/iu.test(wording)
    || /\b(?:as (?:often|frequently) as|(?:may|might) (?:need|have) to|on an as-needed basis|do not|never)\b|必要に応じて|必要(?:になる|となる)場合|필요에 따라|필요할 수|по мере необходимости/iu.test(wording)) return null;

  // A number next to a pictogram, a part number or a lone heading is not a written instruction.
  const words = passage.match(/(?<![\p{L}\p{N}])[\p{L}\p{M}]{3,}(?![\p{L}\p{N}])/gu) ?? [];
  const cjk = passage.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu) ?? [];
  if (words.length < 2 && cjk.length < 4) return null;
  const source = textByPage?.[page - 1];
  const phrase = normalizeManualText(passage);
  if (!phrase || typeof source !== 'string' || !source.includes(phrase)) return null;
  const intervals = statedIntervals(wording);
  return intervals.size === 1 && intervals.has(days) ? days : null;
}
