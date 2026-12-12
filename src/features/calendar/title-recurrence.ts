import type { LocalDate } from '../../domain/shared/types';
import { customRecurrenceDates, type CustomRecurrence } from './recurrence.ts';

type ByWeekday = Extract<CustomRecurrence, { on: 'weekday' }>;
const weekdayNames = '日月火水木金土';
const ordinalSource = '(?:第\\s*([1-5])|最終|最後)\\s*(?:の\\s*)?([日月火水木金土])曜日?';
export const relativeMonthWeekday = new RegExp('(今月|来月|再来月)\\s*(?:の\\s*)?' + ordinalSource, 'g');

export function monthlyWeekday(ordinal: string | undefined, day: string): ByWeekday {
  return { unit: 'month', interval: 1, on: 'weekday', ordinal: ordinal ? Number(ordinal) as ByWeekday['ordinal'] : -1, weekday: weekdayNames.indexOf(day) };
}

// Use the same projection as a saved event. A month with no fifth weekday is skipped
// for a series but cannot be substituted for an explicitly named month.
export function ordinalDate(rule: ByWeekday, from: LocalDate, futureMonths = 0) {
  const last = new Date(Date.UTC(Number(from.slice(0, 4)), Number(from.slice(5, 7)) + futureMonths, 0));
  const through = last.getUTCFullYear() > 9999 ? '9999-12-31' : last.toISOString().slice(0, 10) as LocalDate;
  return customRecurrenceDates(rule, from, from, through)[0] ?? null;
}

const separator = '(?:[、,・/&＆]|と|および|及び)';
// Bare 火 and 日 in 火の用心 and 日の出 are words, not weekday abbreviations.
const clockStart = 'の?(?:(?:午前|午後|朝|昼|夕方|夜|深夜)?\\s*\\d|正午)';
const dayToken = '([日月火水木金土]{1,7})(?:曜日?|(?=\\s|に|から|$|' + clockStart + '|' + separator + '))';
const dayTokens = new RegExp(dayToken, 'g');
const numberToken = '\\d{1,2}(?:日(?!間|以内|前(?!後)|後)|(?=\\s*' + separator + '))';
const list = (marker: string, token: string) => {
  const prefix = marker + '\\s*(?:の\\s*)?';
  return new RegExp(prefix + '(' + token + '(?:\\s*' + separator + '\\s*(?:' + prefix + ')?' + token + ')*)');
};
const weekly = list('毎週', dayToken);
const biweekly = list('隔週', dayToken);
const monthly = list('毎月', numberToken);
const ordinal = new RegExp('毎月\\s*(?:の\\s*)?' + ordinalSource);
const yearly = /毎年\s*(?:の\s*)?(\d{1,2})月(\d{1,2})日/;
const deduplicate = (days: number[]) => [...new Set(days)].sort((a, b) => a - b);

export function titleRecurrence(text: string) {
  const marker = /毎週|隔週|毎月|毎年/.exec(text)?.[0];
  if (marker === '毎週' || marker === '隔週') {
    const interval = marker === '毎週' ? 1 : 2;
    const match = (interval === 1 ? weekly : biweekly).exec(text);
    if (!match) {
      const anchored = /(?<=([日月火水木金土])曜日?\s*)から\s*(毎週|隔週)(?:で(?=[一-龯々ァ-ヶ]|\s|$))?/.exec(text);
      if (!anchored || anchored[2] !== marker) return;
      return { match: anchored, days: [weekdayNames.indexOf(anchored[1])], rule: undefined,
        unit: 'week', recurrence: interval === 1 ? 'weekly' : 'biweekly' } as const;
    }
    // Read the captures only, so the 日 in 曜日 never becomes a separate Sunday.
    const tokens = [...match[1].matchAll(dayTokens)];
    const days = deduplicate(tokens.flatMap(token => [...token[1]].map(day => weekdayNames.indexOf(day))));
    const rule: CustomRecurrence | undefined = days.length > 1 ? { unit: 'week', interval, weekdays: days } : undefined;
    return { match, days, rule, unit: 'week', recurrence: rule ? 'custom' : interval === 1 ? 'weekly' : 'biweekly' } as const;
  }
  if (marker === '毎月') {
    const byDay = ordinal.exec(text);
    if (byDay) return { match: byDay, days: [], rule: monthlyWeekday(byDay[1], byDay[2]), unit: 'month', recurrence: 'custom' } as const;
    const match = monthly.exec(text);
    if (!match) return;
    const days = deduplicate(match[1].match(/\d+/g)!.map(Number));
    const rule: CustomRecurrence | undefined = days.length > 1 ? { unit: 'month', interval: 1, on: 'dates', days } : undefined;
    return { match, days, rule, unit: 'month', recurrence: rule ? 'custom' : 'monthly' } as const;
  }
  if (marker === '毎年') {
    const match = yearly.exec(text);
    if (match) return { match, days: [], rule: undefined, unit: 'year', recurrence: 'yearly' } as const;
  }
}
