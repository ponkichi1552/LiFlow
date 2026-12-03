import { toByteArray } from 'base64-js';
import type { SQLiteDatabase } from 'expo-sqlite';
import type { ManualReadScope } from '../../platform/storage/appliance-access';

/** The scoped store verifies the digest and canonical encoding before releasing the original. */
export async function openSavedManual(input: {
  database: SQLiteDatabase; scope: ManualReadScope; digest: string; isCurrent(): boolean;
  present(bytes: Uint8Array, digest: string, isCurrent: () => boolean): Promise<void>;
}): Promise<void> {
  if (!/^[a-f0-9]{64}$/u.test(input.digest)) throw new Error('説明書の保存先を確認できません。');
  const { readScopedApplianceManual } = await import('../../platform/storage/appliance-manuals.ts');
  const content = await readScopedApplianceManual(input.database, input.digest, input.scope, input.isCurrent);
  if (!input.isCurrent()) return;
  if (!content) throw new Error('この端末に説明書PDFが保存されていません。');
  await input.present(toByteArray(content), input.digest, input.isCurrent);
}
