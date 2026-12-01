export function homeSummary(total: number, done: number) {
  return {
    showProgress: total > 0,
    percent: total > 0 ? done >= total ? 100 : Math.min(99, Math.max(0, Math.round(done / total * 100))) : 0,
  };
}
