/** Keep up to seven opening characters readable in a narrow calendar preview. */
export function calendarPreviewTitleLayout(title: string, width: number, height: number, fontSize: number, lineHeight: number) {
  const opening = Array.from(title.replace(/\s+/gu, ' ').trim()).slice(0, 7);
  const weights = opening.map(character => /^[\x21-\x7e]$/u.test(character) ? 0.95 : character === ' ' ? 0.35 : 1);
  const ratio = lineHeight / fontSize;
  const minimum = Math.min(7, fontSize);
  const fallbackHeight = Math.ceil(minimum * ratio);
  const fallbackLines = height >= 3 * fallbackHeight ? 3 : height >= 2 * fallbackHeight ? 2 : 1;
  let best = { lines: fallbackLines as 1 | 2 | 3, fontSize: minimum, lineHeight: fallbackHeight, fits: false };
  for (const lines of [1, 2, 3] as const) {
    const perLine = Math.max(1, Math.ceil(weights.length / lines));
    let widest = 1;
    for (let i = 0; i < weights.length; i += perLine) {
      widest = Math.max(widest, weights.slice(i, i + perLine).reduce((sum, weight) => sum + weight, 0));
    }
    const size = Math.floor(Math.min(fontSize, width / widest, Math.floor(height / lines) / ratio) * 10) / 10;
    if (size < minimum || (best.fits && best.fontSize >= size)) continue;
    best = { lines, fontSize: size, lineHeight: Math.ceil(size * ratio), fits: true };
    if (size >= fontSize) break;
  }
  return best;
}
