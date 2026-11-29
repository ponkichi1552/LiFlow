import type { Appliance, ApplianceCareAnalysisDraft } from './contracts';
import { applianceManufacturerIdentity } from './official-url.ts';

export type ApplianceIdentity = Pick<Appliance, 'manufacturer' | 'productName' | 'modelNumber'>;

export function normalizeApplianceIdentityText(value: string): string {
  return value.normalize('NFKC').trim().toLocaleLowerCase('en-US');
}

export function applianceManufacturerKey(value: string): string {
  return applianceManufacturerIdentity(value) ?? normalizeApplianceIdentityText(value);
}

/** A retained PDF identifies an appliance whose printed identity was incomplete. */
export function preserveApplianceIdentity<T extends ApplianceIdentity>(
  product: T,
  analysis: ApplianceCareAnalysisDraft,
  existing?: ApplianceIdentity & { manualDigest?: string | null },
): { product: T; analysis: ApplianceCareAnalysisDraft } {
  if (!existing || existing.manufacturer && existing.productName) return { product, analysis };
  if (!existing.manualDigest || existing.manualDigest !== analysis.manualSource?.sha256) {
    throw new Error('別の取扱説明書は、新しい家電として登録してください。');
  }
  const { manufacturer, productName, modelNumber } = existing;
  const { modelPages, ...care } = analysis;
  return {
    product: { ...product, manufacturer, productName, modelNumber },
    analysis: {
      ...care,
      manufacturer,
      model: modelNumber,
      ...(product.modelNumber === modelNumber && modelPages ? { modelPages } : {}),
    },
  };
}
