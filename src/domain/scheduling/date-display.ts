import type { LocalDate } from '../shared/types';

export function formatNumericDate(value: LocalDate, includeYear = false): string {
  return (includeYear ? value : value.slice(5)).split('-').map(Number).join('/');
}
