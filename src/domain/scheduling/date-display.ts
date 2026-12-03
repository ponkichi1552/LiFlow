import type { LocalDate } from '../shared/types';

export function formatNumericDate(value: LocalDate, includeYear = false): string {
  return (includeYear ? value : value.slice(5)).split('-').map(Number).join('/');
}

export function homeCompletionLabel(day: LocalDate | undefined, today: LocalDate) {
  if (!day || day === today) return undefined;
  return `${formatNumericDate(day, day.slice(0, 4) !== today.slice(0, 4))}に完了`;
}
