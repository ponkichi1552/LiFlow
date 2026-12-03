import { applianceDisplayName } from './display-name.ts';
import type { Appliance } from './contracts';

type NameableAppliance = Pick<Appliance, 'manufacturer' | 'productName' | 'modelNumber'> & { category?: string | null };

export function applianceNickname(product: NameableAppliance, saved?: string): string {
  const name = applianceDisplayName(product, saved);
  return name === applianceDisplayName(product) ? '' : name;
}

export function applianceDisplayNameForNickname(product: NameableAppliance, nickname: string): string {
  const name = nickname.trim();
  if (name.length > 120) throw new Error('呼び名は120文字以内で入力してください。');
  return name || applianceDisplayName(product);
}
