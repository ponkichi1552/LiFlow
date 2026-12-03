import type { LegacyCalendarReminder } from '../../platform/storage/legacy-calendar-reminder-receipts';
import { v2CalendarCommandDigest } from '../sharing/v2/calendar-actions.ts';
import { calendarReminderScope } from './reminder-preferences.ts';
import type { SQLiteDatabase } from 'expo-sqlite';
import type { SharedCalendarReminderReceipt } from '../../platform/storage/sharing-v2-calendar-reminder-receipts';
import { readCalendarReminderReceipts, releaseCalendarReminderReceipt } from '../../platform/storage/sharing-v2-calendar-reminder-receipts.ts';
import type { createV2EventRepository } from '../../platform/storage/sharing-v2-events';
import { sharedCalendarPayload } from '../sharing/v2/calendar-state.ts';
import type { CalendarFutureUndoCommand } from '../sharing/v2/calendar-future-actions';
import { sharedDocumentDigest } from '../sharing/crypto.ts';
import { sharedCalendarEventId } from './shared-events.ts';

export interface CalendarReminderUndoProof { intentId: string; digest: string; sourceId: string }
export function calendarReminderUndoProof(command: CalendarFutureUndoCommand, sourceId: string): CalendarReminderUndoProof {
  return { intentId: command.intentId, digest: sharedDocumentDigest({ kind: 'undo-calendar-future', ...command }), sourceId };
}

/** Read local recovery evidence without generating or modifying a shared operation. */
export function createSharedCalendarRecovery(repository: ReturnType<typeof createV2EventRepository>) {
  return {
    async legacyCalendarReminder(row: LegacyCalendarReminder): Promise<SharedCalendarReminderReceipt | null> {
      const { groupId, userId, deviceId } = repository.scope;
      if (row.group_id !== groupId || row.owner_scope !== calendarReminderScope(userId, groupId)) throw new Error('通知の保存先を確認してください。');
      const result = await repository.withPrivateStorage(tx => tx.getFirstAsync<{ event_id: string }>(`SELECT r.event_id FROM sharing_v2_calendar_intent_results r
        JOIN sharing_v2_mutation_intents i ON i.intent_id=r.intent_id WHERE i.intent_id=? AND i.target_digest=? AND i.user_id=? AND i.device_id=?`,
        row.intent_id, row.digest, userId, deviceId));
      if (!result) return null;
      return repository.readCurrent(async state => {
        const view = state.assessment.view;
        const basis: { series: string[]; exceptions: Record<string, string[]> } = row.basis_json ? JSON.parse(row.basis_json) : { series: [], exceptions: {} };
        const original = basis.series[0] && view.byId(basis.series[0]);
        const source = original && original.entityType === 'calendarEvent' ? sharedCalendarPayload(original) : undefined;
        if (row.projected_id && (!source || sharedCalendarEventId(groupId, source.eventId) !== row.projected_id)) throw new Error('確定した共有予定の通知を確認してください。');
        const base = { eventId: source?.eventId, scope: row.scope, anchorDate: row.scope === 'series' ? null : row.anchor_date,
          basisRevision: source ? JSON.stringify([basis.series, row.scope === 'one' ? basis.exceptions[row.anchor_date!] ?? [] : basis.series]) : undefined,
          expectedExceptionIds: Object.values(basis.exceptions).flat() };
        if (v2CalendarCommandDigest({ ...base, value: null, category: null }, repository.scope) === row.digest) return null;
        for (const op of view.ofType('calendarEvent')) {
          if (op.authorDeviceId !== deviceId || op.authorUserId !== userId) continue;
          const payload = sharedCalendarPayload(op);
          if (!payload.value || !payload.category || payload.scope !== (row.scope === 'future' ? 'series' : row.scope)) continue;
          if (payload.eventId !== result.event_id || row.scope === 'future' && payload.eventId === source?.eventId) continue;
          const command = { ...base, value: payload.value, category: { ...payload.category, revision: 1 } };
          const reset = v2CalendarCommandDigest(command, repository.scope) !== row.digest;
          if (reset && v2CalendarCommandDigest({ ...command, resetExceptions: true }, repository.scope) !== row.digest) continue;
          const move = source && (row.scope === 'future' || row.scope === 'series' && !reset && source.value?.startDate !== payload.value.startDate);
          const minutes: number | null | undefined = row.minutes_json === null ? undefined : JSON.parse(row.minutes_json);
          if (!move && minutes === undefined) return null;
          return { intentId: row.intent_id, eventId: payload.eventId, scope: row.scope, anchorDate: row.anchor_date, minutes,
            ...(move ? { sourceId: source.eventId, sourceHead: basis.series[0], targetHead: op.operationId } : {}) };
        }
        throw new Error('以前に確定した共有予定の通知を確認できませんでした。');
      });
    },
    pendingCalendarReminders(intentId?: string) {
      return repository.withPrivateStorage(tx => readCalendarReminderReceipts(tx, repository.scope.userId, repository.scope.deviceId, intentId));
    },
    finishCalendarReminder(intentId: string) {
      return repository.withPrivateStorage(tx => releaseCalendarReminderReceipt(tx, repository.scope.userId, repository.scope.deviceId, intentId));
    },
    appliedCalendarReminderUndo(proof: CalendarReminderUndoProof) {
      return repository.withPrivateStorage(async tx => {
        const row = await tx.getFirstAsync<{ event_id: string }>(`SELECT r.event_id FROM sharing_v2_calendar_intent_results r
          JOIN sharing_v2_mutation_intents i ON i.intent_id=r.intent_id WHERE i.intent_id=? AND i.target_digest=? AND i.user_id=? AND i.device_id=?`,
        proof.intentId, proof.digest, repository.scope.userId, repository.scope.deviceId);
        return Boolean(row && sharedCalendarEventId(repository.scope.groupId, row.event_id) === proof.sourceId);
      });
    },
    readCalendarFutureSource(eventId: string, operationId: string) {
      return repository.readCurrent(async state => {
        const head = state.assessment.view.byId(operationId);
        if (head?.entityType !== 'calendarEvent') return null;
        const payload = sharedCalendarPayload(head);
        return payload.eventId === eventId && payload.scope === 'series' ? payload.value : null;
      });
    },
  };
}

export async function applySharedCalendarReminderReceipt(database: SQLiteDatabase, ownerScope: string, groupId: string,
  receipt: SharedCalendarReminderReceipt, actions: ReturnType<typeof createSharedCalendarRecovery>, assertCurrent: () => void,
  acknowledge: () => Promise<void> = () => actions.finishCalendarReminder(receipt.intentId)) {
  const { forkCalendarReminders, rebaseSharedCalendarReminders, saveCalendarReminder } = await import('../../platform/storage/calendar-reminders.ts');
  const eventId = sharedCalendarEventId(groupId, receipt.eventId);
  let fork: Awaited<ReturnType<typeof forkCalendarReminders>> | undefined;
  if (receipt.sourceHead && receipt.sourceId && receipt.targetHead) {
    const source = await actions.readCalendarFutureSource(receipt.sourceId, receipt.sourceHead);
    const next = await actions.readCalendarFutureSource(receipt.eventId, receipt.targetHead);
    assertCurrent();
    if (!source || !next) throw new Error('確定した共有予定の通知を読み直してください。');
    const original = { ...source, id: sharedCalendarEventId(groupId, receipt.sourceId), revision: 1 };
    if (receipt.scope === 'future' && receipt.anchorDate) {
      fork = await forkCalendarReminders(database, { scope: ownerScope, sourceId: original.id, branchId: eventId,
        source: original, anchor: receipt.anchorDate, next, minutes: receipt.minutes, assertCurrent });
    } else {
      await rebaseSharedCalendarReminders(database, { scope: ownerScope, intentId: receipt.intentId, source: original,
        next: { ...next, id: eventId, revision: 2 }, assertCurrent });
    }
  }
  if (receipt.scope !== 'future' && receipt.minutes !== undefined) {
    assertCurrent();
    await saveCalendarReminder(database, { scope: ownerScope, eventId, anchorDate: receipt.scope === 'one' ? receipt.anchorDate : null,
      minutes: receipt.minutes }, { intentId: receipt.intentId, assertCurrent });
  }
  assertCurrent();
  await acknowledge();
  return fork;
}
