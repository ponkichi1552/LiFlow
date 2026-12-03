export const compactCalendarTitle = { fontSize: 13, lineHeight: 16 } as const;
export const weekCalendarTitle = { fontSize: 13, lineHeight: 14, minimum: 12 } as const;

/** Fit the opening seven characters where possible, then fade at the requested readable size. */
export function calendarPreviewTitleLayout(title: string, width: number, height: number, fontSize: number, lineHeight: number, minimumFontSize = 7, wholeWeekTitle = false, pixelRatio = 1) {
  const normalized = title.replace(/\s+/gu, ' ').trim();
  const opening = Array.from(normalized.slice(0, wholeWeekTitle ? 160 : 16)).slice(0, wholeWeekTitle ? 80 : 7);
  const weights = opening.map(character => /^[\x21-\x7e]$/u.test(character) ? 0.95 : character === ' ' ? 0.35 : 1);
  const ratio = lineHeight / fontSize;
  const minimum = Math.min(minimumFontSize, fontSize);
  // Android lays out line advances on whole physical pixels.
  const lineAdvance = (size: number) => Math.ceil(Math.ceil(size * ratio) * pixelRatio - 1e-6) / pixelRatio;
  const fallbackHeight = lineAdvance(minimum);
  const maxLines = wholeWeekTitle ? 6 : 3;
  // Minute-to-point conversion can put an exact number of text lines a fraction below an integer.
  const availableHeight = height + 1e-6;
  const fallbackLines = Math.max(1, Math.min(maxLines, Math.floor(availableHeight / fallbackHeight)));
  let best = { lines: fallbackLines, fontSize: minimum, lineHeight: fallbackHeight, fits: false };
  for (let lines = 1; lines <= maxLines; lines++) {
    const perLine = Math.max(1, Math.ceil(weights.length / lines));
    let widest = 1;
    for (let i = 0; i < weights.length; i += perLine) {
      widest = Math.max(widest, weights.slice(i, i + perLine).reduce((sum, weight) => sum + weight, 0));
    }
    const maxWidthSize = pixelRatio === 1 ? width / widest : Math.floor(width / widest * pixelRatio) / pixelRatio;
    const size = Math.floor(Math.min(fontSize, maxWidthSize, Math.floor(availableHeight / lines) / ratio) * 10) / 10;
    const advance = lineAdvance(size);
    if (size < minimum || advance * lines > availableHeight || (best.fits && best.fontSize >= size)) continue;
    best = { lines, fontSize: size, lineHeight: advance, fits: true };
    if (size >= fontSize) break;
  }
  if (wholeWeekTitle && normalized.length > opening.join('').length) best.fits = false;
  return best;
}

// Size ordinary text for roughly four to five Japanese characters across the usable card.
// Apply the user's text scale afterwards, even in narrow or overlapping cards.
export function calendarWeekTitleLayout(title: string, width: number, height: number, scale: number, pixelRatio: number,
  preferred = Math.max(10.5, Math.min(weekCalendarTitle.fontSize, width / 4.5))) {
  const minimum = Math.min(weekCalendarTitle.minimum, preferred - 0.5);
  const lineHeight = preferred * weekCalendarTitle.lineHeight / weekCalendarTitle.fontSize;
  const fit = (minimumSize: number) => calendarPreviewTitleLayout(title, width, height,
    preferred * scale, lineHeight * scale, minimumSize, true, pixelRatio);
  const scaled = fit(minimum * scale);
  if (scaled.fits || scale <= 1) return scaled;
  // Use a modest local adjustment only if it reveals the whole name. Larger accessibility sizes still grow.
  const complete = fit(minimum * Math.max(1, scale / 1.15));
  return complete.fits ? complete : scaled;
}
