import type { OfficialSourceEvidence } from './contracts';
import { isUploadedManualReference } from './manual-source.ts';
import { physicalManualPageRanges } from '../../../server/appliance-care-api/src/manual-page-reference.mjs';

export function manualEvidencePages(evidence: readonly OfficialSourceEvidence[], digest: string): number[] {
  const reference = `liflow-manual://sha256/${digest}`;
  if (!isUploadedManualReference(reference)) return [];
  const pages = new Set<number>();
  for (const source of evidence) {
    if (source.url !== reference) continue;
    for (const [first, last] of physicalManualPageRanges(source.pageOrSection)) {
      if (first >= 1 && last >= first && last <= 100) pages.add(first);
    }
  }
  return [...pages].sort((a, b) => a - b);
}
