import { collection, doc, documentId, getDocFromServer, getDocsFromServer, limit, orderBy, query, serverTimestamp, Timestamp, where, writeBatch } from 'firebase/firestore';
import type { DocumentData } from 'firebase/firestore';
import type { SharingCloudContext } from './firestore-context';
import { assertSharedIdentifier, canonicalJson } from '../../features/sharing/operations.ts';
import { SharingAccessError } from '../../features/sharing/cloud-contract.ts';
import { validateRawV2RecoveryEvent } from '../../features/sharing/v2/recovery-contract.ts';
import type { RawV2RecoveryEvent } from '../../features/sharing/v2/recovery-contract.ts';
import { recoveryLockFields, validateV2RecoveryLock } from '../../features/sharing/v2/recovery-lock.ts';
import type { SignedV2RecoveryLock } from '../../features/sharing/v2/recovery-lock.ts';
import { recoveryRecordMatchesLock, validateV2RecoveryCloudRecord, validateV2RecoveryQuarantine } from '../../features/sharing/v2/recovery-cloud-contract.ts';
import type { V2RecoveryCloudRecord, V2RecoveryQuarantineRecord } from '../../features/sharing/v2/recovery-cloud-contract.ts';

function withoutCommittedTime(data: DocumentData) {
  const { createdAt, ...value } = data;
  if (!(createdAt instanceof Timestamp)) throw new Error('Recovery evidence needs a committed server timestamp');
  return value;
}
export function parseFirestoreRecoveryRecord(data: DocumentData, groupId: string): V2RecoveryCloudRecord {
  return validateV2RecoveryCloudRecord(withoutCommittedTime(data) as V2RecoveryCloudRecord, groupId);
}
export function parseFirestoreRecoveryQuarantine(data: DocumentData, operationId: string): V2RecoveryQuarantineRecord {
  return validateV2RecoveryQuarantine({ ...withoutCommittedTime(data), operationId } as V2RecoveryQuarantineRecord);
}

export function rawV2RecoveryEvent(data: DocumentData, groupId: string, operationId: string): RawV2RecoveryEvent {
  if (Object.keys(data).sort().join(',') !== 'authorDeviceId,authorProofDigest,authorUserId,createdAt,envelopeJson,keyVersion,schemaVersion,uploadSequence'
    || !(data.createdAt instanceof Timestamp)) throw new Error('Recovery needs an immutable server event');
  return validateRawV2RecoveryEvent({ schemaVersion: data.schemaVersion, groupId, operationId, authorUserId: data.authorUserId,
    authorDeviceId: data.authorDeviceId, keyVersion: data.keyVersion, uploadSequence: data.uploadSequence,
    envelopeJson: data.envelopeJson, authorProofDigest: data.authorProofDigest, receivedAtMs: Math.floor(data.createdAt.toMillis()) }, groupId);
}
export function parseFirestoreRecoveryLock(data: DocumentData): SignedV2RecoveryLock {
  if (Object.keys(data).sort().join(',') !== 'createdAt,keyVersion,lockId,lockJson,ownerDeviceId,ownerUserId,reviewDigest,rosterDigest,schemaVersion,throughSequence,verified'
    || data.verified !== true || !(data.createdAt instanceof Timestamp) || typeof data.lockJson !== 'string' || data.lockJson.length > 12000) throw new Error('Invalid committed recovery lock');
  const lock = validateV2RecoveryLock(JSON.parse(data.lockJson));
  const { createdAt: _time, verified: _verified, ...fields } = data;
  if (canonicalJson(fields) !== canonicalJson(recoveryLockFields(lock))) throw new Error('Recovery lock metadata differs from its signed proof');
  return lock;
}

/** Recovery queries expose raw ciphertext for review; normal pull remains strict and never skips it. */
export function createSharingRecovery({ firestore, userId, checkAccount: checkCurrentAccount, reference, readGroup, recoveryEnabled = false, writeRecoveryLock }: SharingCloudContext) {
  const checkAccount = () => {
    if (!recoveryEnabled) throw new Error('Owner recovery is not enabled for this deployment');
    checkCurrentAccount();
  };
  const lockRef = (groupId: string) => doc(reference(groupId), 'recoveryLocks', 'current');
  return {
    async readRawRecoveryPage(groupId: string, after: number, through: number, count = 20): Promise<RawV2RecoveryEvent[]> {
      if (![after, through, count].every(Number.isSafeInteger) || after < 0 || through < after || count < 1 || count > 100) throw new Error('Invalid recovery query window');
      checkAccount(); const { group } = await readGroup(groupId); checkAccount();
      if (group.schemaVersion !== 2 || group.ownerUserId !== userId) throw new SharingAccessError('復旧の検査は管理者の端末で行ってください。');
      const result = await getDocsFromServer(query(collection(reference(groupId), 'events'), where('uploadSequence', '>', after),
        where('uploadSequence', '<=', through), orderBy('uploadSequence'), limit(count)));
      checkAccount();
      return result.docs.map(item => rawV2RecoveryEvent(item.data(), groupId, item.id));
    },
    async readRecoveryOriginals(groupId: string, operationIds: readonly string[], options: { deadlineAtMs?: number } = {}): Promise<RawV2RecoveryEvent[]> {
      if (operationIds.length > 256 || new Set(operationIds).size !== operationIds.length) throw new Error('Invalid original recovery query');
      operationIds.forEach(assertSharedIdentifier);
      checkAccount();
      const result: RawV2RecoveryEvent[] = [];
      for (let offset = 0; offset < operationIds.length; offset += 30) {
        if (options.deadlineAtMs !== undefined && Date.now() >= options.deadlineAtMs) throw Object.assign(new Error('復旧証拠の取得は次の同期で続けます。'), { code: 'sharing/receipt-recovery-pending' });
        const page = await getDocsFromServer(query(collection(reference(groupId), 'events'), where(documentId(), 'in', operationIds.slice(offset, offset + 30))));
        checkAccount();
        result.push(...page.docs.map(item => rawV2RecoveryEvent(item.data(), groupId, item.id)));
      }
      return result;
    },
    async readRecoveryLock(groupId: string): Promise<SignedV2RecoveryLock | null> {
      checkAccount(); const result = await getDocFromServer(lockRef(groupId)); checkAccount();
      return result.exists() && result.data().verified === true ? parseFirestoreRecoveryLock(result.data()) : null;
    },
    async startRecoveryLock(input: SignedV2RecoveryLock): Promise<void> {
      checkAccount();
      if (!writeRecoveryLock) throw new Error('復旧サービスに接続できません。');
      await writeRecoveryLock('start', validateV2RecoveryLock(input), checkAccount);
      checkAccount();
    },
    async cancelRecoveryLock(input: SignedV2RecoveryLock): Promise<void> {
      checkAccount();
      if (!writeRecoveryLock) throw new Error('復旧サービスに接続できません。');
      await writeRecoveryLock('cancel', validateV2RecoveryLock(input), checkAccount);
      checkAccount();
    },
    async readRecoveryRecord(groupId: string, snapshotId: string): Promise<V2RecoveryCloudRecord | null> {
      assertSharedIdentifier(snapshotId); checkAccount();
      const result = await getDocFromServer(doc(reference(groupId), 'recoveries', snapshotId));
      checkAccount();
      if (!result.exists()) return null;
      const record = parseFirestoreRecoveryRecord(result.data(), groupId);
      if (record.snapshotId !== snapshotId) throw new Error('Recovery record path mismatch');
      return record;
    },
    async readRecoveryQuarantines(groupId: string, operationIds: readonly string[], options: { deadlineAtMs?: number } = {}): Promise<V2RecoveryQuarantineRecord[]> {
      if (operationIds.length > 256 || new Set(operationIds).size !== operationIds.length) throw new Error('Invalid quarantine evidence query');
      operationIds.forEach(assertSharedIdentifier);
      checkAccount();
      const result: V2RecoveryQuarantineRecord[] = [];
      for (let offset = 0; offset < operationIds.length; offset += 30) {
        if (options.deadlineAtMs !== undefined && Date.now() >= options.deadlineAtMs) throw Object.assign(new Error('復旧証拠の取得は次の同期で続けます。'), { code: 'sharing/receipt-recovery-pending' });
        const page = await getDocsFromServer(query(collection(reference(groupId), 'quarantines'), where(documentId(), 'in', operationIds.slice(offset, offset + 30))));
        checkAccount();
        result.push(...page.docs.map(item => parseFirestoreRecoveryQuarantine(item.data(), item.id)));
      }
      return result;
    },
    /** Immutable preparation is not authority. Only the membership + snapshot commit can advance a receiver. */
    async prepareRecovery(record: V2RecoveryCloudRecord, input: SignedV2RecoveryLock, entries: readonly V2RecoveryQuarantineRecord[]): Promise<void> {
      const lock = validateV2RecoveryLock(input); const { groupId } = lock.body;
      record = validateV2RecoveryCloudRecord(record, groupId);
      recoveryRecordMatchesLock(record, lock);
      if (entries.length < 1 || entries.length > 256 || new Set(entries.map(item => item.operationId)).size !== entries.length) throw new Error('Invalid recovery quarantine preparation');
      const captured = entries.map(validateV2RecoveryQuarantine);
      if (captured.some(entry => entry.recoveryId !== record.snapshotId || entry.keyVersion !== record.previousKeyVersion
        || entry.uploadSequence > record.throughSequence)) throw new Error('Quarantine preparation context differs');
      checkAccount(); const ref = doc(reference(groupId), 'recoveries', record.snapshotId);
      const old = await getDocFromServer(ref); checkAccount();
      if (old.exists()) {
        if (canonicalJson(parseFirestoreRecoveryRecord(old.data(), groupId)) !== canonicalJson(record)) throw new Error('Immutable recovery record collision');
      } else {
        const batch = writeBatch(firestore);
        batch.set(ref, { ...record, createdAt: serverTimestamp() });
        await batch.commit();
        checkAccount();
      }
      // Per-event Rules reads count toward Firestore's 20-access limit for a write batch.
      for (let offset = 0; offset < captured.length; offset += 10) {
        checkAccount(); const batch = writeBatch(firestore); let count = 0;
        for (const entry of captured.slice(offset, offset + 10)) {
          const target = doc(reference(groupId), 'quarantines', entry.operationId);
          const prior = await getDocFromServer(target);
          checkAccount();
          if (prior.exists()) {
            const known = parseFirestoreRecoveryQuarantine(prior.data(), entry.operationId);
            if (known.rawDigest !== entry.rawDigest || known.uploadSequence !== entry.uploadSequence || known.keyVersion !== entry.keyVersion) throw new Error('Original quarantine evidence changed');
          } else {
            const { operationId: _path, ...fields } = entry;
            batch.set(target, { ...fields, createdAt: serverTimestamp() });
            count++;
          }
        }
        if (count) await batch.commit(); checkAccount();
      }
    },
  };
}
