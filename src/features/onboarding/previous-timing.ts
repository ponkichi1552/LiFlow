import { addDays } from '@/domain/scheduling/local-date';
import type { LocalDate } from '@/domain/shared/types';

export type PreviousTiming = { daysAgo: number; orEarlier?: true };
type PreviousTimingOption = { id: string; label: string; timing?: PreviousTiming };

const recentPresets = [
  { minimumCycle: 180, daysAgo: 90 },
  { minimumCycle: 60, daysAgo: 30 },
  { minimumCycle: 14, daysAgo: 7 },
  { minimumCycle: 7, daysAgo: 3 },
  { minimumCycle: 2, daysAgo: 1 },
];
const periods: Partial<Record<number, string>> = { 7: '1週間', 14: '2週間', 30: '1か月', 90: '3か月', 180: '半年', 365: '1年' };

function timingOption(timing: PreviousTiming): PreviousTimingOption {
  const { daysAgo, orEarlier } = timing;
  const period = periods[daysAgo] ?? `${daysAgo}日`;
  const label = daysAgo === 0 ? '今日' : daysAgo === 1 ? orEarlier ? '昨日以前' : '昨日' : `${period}${orEarlier ? '以上前' : '前'}`;
  return { id: `${daysAgo}${orEarlier ? '+' : ''}`, label, timing };
}

export function previousTimingOptions(cycle: number, timing?: PreviousTiming | null) {
  const today = timingOption({ daysAgo: 0 });
  const due = timingOption({ daysAgo: cycle, orEarlier: true });
  const unknown: PreviousTimingOption = { id: 'unknown', label: '不明' };
  const options = [today];
  const recent = recentPresets.find(preset => cycle >= preset.minimumCycle);
  if (recent) options.push(timingOption({ daysAgo: recent.daysAgo }));
  const selected = !timing ? unknown : timing.daysAgo >= cycle ? due : timingOption(timing);
  if (selected !== unknown && selected !== due && !options.some(option => option.id === selected.id)) {
    options.push(selected);
    options.sort((left, right) => left.timing!.daysAgo - right.timing!.daysAgo);
  }
  return { options: [...options, due, unknown], value: selected.id };
}

export function previousTimingForPlan(today: LocalDate, cycle: number, timing?: PreviousTiming | null) {
  if (!timing) return { unknownReason: 'unknown' as const };
  // Older answers put the first cycle's base on today. The estimate only anchors planning.
  return { date: addDays(today, -Math.min(timing.daysAgo, cycle)), estimated: timing.daysAgo > 0 };
}
