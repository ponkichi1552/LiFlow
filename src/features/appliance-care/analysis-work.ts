import type { ApplianceCareApiRequest, ApplianceCareApiResponse } from './api-contracts';
import type { V2ApplianceReview } from '../sharing/v2/appliance-actions';
import type { Appliance } from './contracts';

export type AnalysisTarget = { groupId?: string; applianceId?: string };
export type SharedAnalysisBasis = Pick<V2ApplianceReview, 'selection' | 'resolveOperationIds' | 'restorePresence'>;
export type AnalysisWorkBasis = SharedAnalysisBasis & { personalUpdatedAt?: string };

export interface AnalysisWorkSummary extends AnalysisTarget {
  id: string;
  filename?: string;
  state: 'pending' | 'ready' | 'failed';
  pendingStatus?: 'network' | 'retry';
}

export interface AnalysisWork extends AnalysisWorkSummary {
  owner: string;
  request: Omit<ApplianceCareApiRequest, 'manual'>;
  baseUrl: string;
  manualDigest: string;
  basis?: AnalysisWorkBasis;
  result: ApplianceCareApiResponse | null;
  attempts: number;
  retryAt: number;
  createdAt: number;
  firstAttemptAt?: number;
}

export function analysisTargetKey(target: AnalysisTarget): string {
  return JSON.stringify([target.groupId ?? null, target.applianceId ?? null]);
}

export function applianceReanalysisOptions(appliance?: Appliance | null) {
  const request: Pick<ApplianceCareApiRequest, 'manufacturer' | 'productName' | 'modelNumber' | 'category' | 'forceReanalysis'> = {};
  if (!appliance) return { request };
  const { manufacturer, productName, modelNumber, category, analysis } = appliance;
  if (manufacturer && productName) return { request: { manufacturer, productName, modelNumber, category, forceReanalysis: true } };
  const requiredManualDigest = analysis.manualSource?.sha256;
  if (!requiredManualDigest) throw new Error('取扱説明書を新しい家電として登録してください。');
  return { request: { forceReanalysis: true }, requiredManualDigest };
}

export function analysisRetryAt(result: ApplianceCareApiResponse, attempts: number, now: number): number | null {
  if (result.status !== 'error' || !['TEMPORARY_NETWORK_ERROR', 'AUTHENTICATION_REQUIRED', 'DEVICE_VERIFICATION_TEMPORARY'].includes(result.code)) return null;
  const retryAt = result.code === 'DEVICE_VERIFICATION_TEMPORARY' ? Date.parse(result.retryAt ?? '') : NaN;
  return Math.max(now + Math.min(60_000, 5_000 * 2 ** Math.min(attempts, 4)), Number.isFinite(retryAt) ? retryAt : 0);
}
