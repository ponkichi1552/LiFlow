import { applianceManufacturerIdentity } from './official-url.ts';

const normalize = (value: string) => value.normalize('NFKC').trim().toLocaleLowerCase('en-US');

export function applianceProductIdentity(manufacturer: string, model: string): string {
  return JSON.stringify([applianceManufacturerIdentity(manufacturer) ?? normalize(manufacturer), normalize(model)]);
}

export function applianceManualIdentity(manufacturer: string | null, product: string | null, model: string | null, digest: string): string {
  return JSON.stringify([applianceManufacturerIdentity(manufacturer ?? '') ?? normalize(manufacturer ?? ''),
    normalize(model ?? ''), normalize(product ?? ''), digest]);
}
