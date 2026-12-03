import { readLegacyReminderReceipts, releaseLegacyReminderReceipt } from '../../../platform/storage/legacy-calendar-reminder-receipts';
import { useCallback, useLayoutEffect, useEffect, useMemo, useRef, useState } from 'react';
import type { CalendarCategory } from '../../../domain/calendar/events';
import { UNCATEGORIZED_CALENDAR_CATEGORY } from '../../calendar/events.ts';
import type { CalendarEditorDraft, CalendarFutureSave } from '../../../platform/storage/calendar-events';
import { newCalendarSubmissionId, saveCalendarCategory, saveCalendarEvent, saveCalendarFutureEvent, deleteCalendarEvent, restoreCalendarOccurrence } from '../../../platform/storage/calendar-events';
import type { LocalCalendarBinding } from '../../calendar/use-local-calendar';
import { calendarReminderScope } from '../../../platform/storage/calendar-reminders';
import { projectSharedCalendarRecords } from '../../calendar/shared-events';
import type { SharedCalendarRecord } from '../v2/calendar-state';
import type { V2GroupController, V2GroupScreenModel } from '../v2/controller';
import type { V2MutationOutcome } from './mutation-outcome';
import { v2CalendarCommandDigest } from '../v2/calendar-actions';
import { calendarFutureUndoCommand } from '../v2/calendar-future-actions';
import { sharedCalendarPayload } from '../v2/calendar-state';
import { captureV2Input } from '../v2/input-capture';
import { useCalendarDraftAccess } from '../../calendar/use-calendar-draft-access';
import { applySharedCalendarReminderReceipt, calendarReminderUndoProof } from '../../calendar/shared-recovery';

import { readWithDisplayRetry } from '../../../platform/storage/planner-read-retry';

const applyingReminders = new Map<string, Promise<void | CalendarFutureSave>>();
const noCategories: CalendarCategory[] = [];
const proof = (record: SharedCalendarRecord) => JSON.stringify({ series: record.heads.map(op => op.operationId).sort(),
  exceptions: Object.fromEntries(record.exceptions.map(row => [row.anchorDate, row.heads.map(op => op.operationId).sort()])) });

/** A group event is never persisted by the personal event writer, or vice versa. */
export function useGroupCalendar(local: LocalCalendarBinding | undefined, model: V2GroupScreenModel, actions: V2GroupController['actions'],
  perform: ((work: () => Promise<unknown>) => Promise<V2MutationOutcome>) | undefined, groupName: string): LocalCalendarBinding | undefined {
  const groupId = model.plan.groupId;
  const ownerScope = useMemo(() => calendarReminderScope(model.viewerUserId, groupId), [model.viewerUserId, groupId]);
  const assertScope = useCalendarDraftAccess(groupId, ownerScope);
  const submissions = useRef(new WeakMap<CalendarEditorDraft, { id: string; digest: string }>());
  const [temporary, setTemporary] = useState<{ ownerScope: string; rows: CalendarCategory[] }>({ ownerScope, rows: [] });
  const accountMatches = local?.draftOwnerScope === undefined || local.draftOwnerScope === ownerScope;
  const database = local?.database;
  const recoveryScope = useMemo(() => ({ database, ownerScope, accountMatches }), [database, ownerScope, accountMatches]);
  const active = useRef<typeof recoveryScope | null>(recoveryScope);
  useLayoutEffect(() => { active.current = recoveryScope; return () => { active.current = null; }; }, [recoveryScope]);
  const [reminderError, setReminderError] = useState<typeof recoveryScope | null>(null);
  const recoverReminders = useCallback(async () => {
    if (!database || !accountMatches) return;
    const assertCurrent = () => { if (active.current !== recoveryScope) throw new Error('通知の保存先が変わりました。'); };
    for (const legacy of await readLegacyReminderReceipts(database, ownerScope, groupId)) {
      assertCurrent();
      const receipt = await actions.legacyCalendarReminder(legacy);
      assertCurrent();
      const release = () => releaseLegacyReminderReceipt(database, legacy);
      if (receipt) await applySharedCalendarReminderReceipt(database, ownerScope, groupId, receipt, actions, assertCurrent, release);
      else await release();
    }
    const rows = await actions.pendingCalendarReminders();
    for (const row of rows) {
      assertCurrent();
      const submission = applyingReminders.get(`${ownerScope}:${row.intentId}`);
      let receipt = row;
      if (submission) {
        // The foreground writer owns delivery until it settles. A lost reply leaves the signed receipt to this visit.
        await submission.catch(() => {});
        assertCurrent();
        const [pending] = await actions.pendingCalendarReminders(row.intentId);
        if (!pending) continue;
        receipt = pending;
      }
      await applySharedCalendarReminderReceipt(database, ownerScope, groupId, receipt, actions, assertCurrent);
    }
  }, [actions, accountMatches, database, groupId, ownerScope, recoveryScope]);
  useEffect(() => {
    if (!database || !accountMatches || !actions.pendingCalendarReminders) return;
    return readWithDisplayRetry(recoverReminders, () => setReminderError(null), () => setReminderError(recoveryScope));
  }, [database, accountMatches, actions.pendingCalendarReminders, recoverReminders, recoveryScope]);
  const categories = accountMatches && temporary.ownerScope === ownerScope ? temporary.rows : noCategories;
  const projected = useMemo(() => projectSharedCalendarRecords(model.calendar ?? [], groupId), [model.calendar, groupId]);
  const personalSnapshot = local?.snapshot;
  const events = useMemo(() => [...(personalSnapshot?.events ?? []), ...projected.events], [personalSnapshot?.events, projected.events]);
  const exceptions = useMemo(() => [...(personalSnapshot?.exceptions ?? []), ...projected.exceptions], [personalSnapshot?.exceptions, projected.exceptions]);
  const snapshot = useMemo(() => {
    if (!personalSnapshot) return undefined;
    const allCategories = [...new Map([...personalSnapshot.categories, ...projected.groupCategories.values(), ...categories, UNCATEGORIZED_CALENDAR_CATEGORY].map(category => [category.id, category])).values()];
    return { ...personalSnapshot, events, exceptions, categories: allCategories };
  }, [personalSnapshot, projected, categories, events, exceptions]);
  if (!local || !snapshot) return undefined;
  const { recordsById, groupCategories, rawCategories } = projected;
  const allCategories = snapshot.categories;
  const canEdit: NonNullable<LocalCalendarBinding['canEditEvent']> = (id, anchorDate) => {
    const record = recordsById.get(id);
    return record ? record.creatorUserId === model.viewerUserId || model.viewerUserId === model.adminUserId : local.canEditEvent?.(id, anchorDate) !== false;
  };
  const mutate = async (work: () => Promise<unknown>) => {
    if (perform) {
      const result = await perform(work);
      if (!result.committed) throw result.error ?? new Error('共有予定を保存できませんでした。');
    }
    else await work();
  };
  const assertDraftAccess = (draft: CalendarEditorDraft) => {
    assertScope(draft); local.assertDraftAccess?.(draft);
  };
  const assertGroup = (draft: CalendarEditorDraft) => {
    assertDraftAccess(draft);
    if (!local.database || draft.groupId !== groupId || !model.calendarSupported) throw new Error('グループの管理者が互換更新を行ってから共有予定を追加してください。');
    if (draft.eventId && !canEdit(draft.eventId)) throw new Error('共有予定の作成者または管理者だけが変更できます。');
  };
  const saveGroup = async (draft: CalendarEditorDraft, remove = false, resetExceptions = false) => {
    assertGroup(draft); const record = draft.eventId ? recordsById.get(draft.eventId) : undefined;
    if (draft.eventId && !record) throw new Error('共有予定を読み直してください。');
    if (remove && draft.scope === 'future') throw new Error('削除する範囲を選び直してください。');
    const captured = draft.basisRevision ? JSON.parse(draft.basisRevision) : { series: [], exceptions: {} };
    const category = rawCategories.get(draft.value.categoryId) ?? allCategories.find(row => row.id === draft.value.categoryId) ?? draft.editorCategory;
    if (!remove && !category) throw new Error('共有する分類を選んでください。');
    const command = captureV2Input({ eventId: record?.id, basisRevision: record ? JSON.stringify([captured.series, draft.scope !== 'one' ? captured.series : captured.exceptions[draft.anchorDate!] ?? []]) : undefined,
        scope: draft.scope, anchorDate: draft.scope === 'series' ? null : draft.anchorDate, value: remove ? null : { ...draft.value, categoryId: category!.id }, category: remove ? null : category!, resetExceptions,
        expectedExceptionIds: Object.values(captured.exceptions as Record<string, string[]>).flat() });
    const digest = v2CalendarCommandDigest(command, { groupId, userId: model.viewerUserId });
    const previous = submissions.current.get(draft);
    const submission = previous?.digest === digest ? previous : { id: newCalendarSubmissionId(), digest };
    submissions.current.set(draft, submission);
    const prior = record?.heads.find(head => head.operationId === captured.series[0]);
    const moveRules = !remove && record && (draft.scope === 'future' || draft.scope === 'series' && !resetExceptions
      && captured.series.length === 1 && (!prior || sharedCalendarPayload(prior).value?.startDate !== command.value?.startDate));
    const deviceReminder = !remove && (moveRules || draft.reminderMinutes !== undefined) ? {
      scope: draft.scope, anchorDate: command.anchorDate, minutes: draft.reminderMinutes,
      ...(moveRules ? { sourceId: record.id, sourceHead: captured.series[0] as string } : {}),
    } : undefined;
    const submit = async () => {
      let undoCommand: ReturnType<typeof calendarFutureUndoCommand> = null;
      await mutate(async () => {
        assertGroup(draft);
        const operations = await actions.saveCalendarEvent({ ...command, intentId: submission.id, deviceReminder });
        if (draft.scope === 'future' && record) undoCommand = calendarFutureUndoCommand(record, operations, newCalendarSubmissionId());
      });
      if (!deviceReminder) return;
      const [receipt] = await actions.pendingCalendarReminders(submission.id);
      if (!receipt) return;
      const notification = await applySharedCalendarReminderReceipt(local.database!, ownerScope, groupId, receipt, actions, () => assertDraftAccess(draft));
      const capturedUndo = undoCommand;
      if (capturedUndo && notification) {
        let undone = false;
        return { async undoFuture() {
          if (undone) return;
          assertGroup(draft);
          await mutate(() => notification.undo(() => {
            assertGroup(draft);
            return actions.undoCalendarFutureEvent(capturedUndo);
          }, calendarReminderUndoProof(capturedUndo, draft.eventId!)));
          undone = true;
          await local.refresh();
        } };
      }
    };
    if (!deviceReminder) return submit();
    const key = `${ownerScope}:${submission.id}`;
    const previousDelivery = applyingReminders.get(key);
    if (previousDelivery) return previousDelivery;
    const delivery = submit();
    applyingReminders.set(key, delivery);
    try { return await delivery; } finally { applyingReminders.delete(key); }
  };
  return { ...local, shared: { groupId, name: groupName, notificationScope: ownerScope, enabled: accountMatches && model.calendarSupported === true },
    snapshot, assertDraftAccess, displayUpdateError: reminderError === recoveryScope ? '予定は保存済みです。通知を再読込してください。' : local.displayUpdateError,
    async refresh() {
      if (reminderError === recoveryScope) { await recoverReminders(); setReminderError(null); }
      await local.refresh();
    },
    categoriesFor: audience => audience === 'personal' ? personalSnapshot!.categories : allCategories,
    canEditEvent: canEdit,
    prepareDraft(draft) {
      if (draft.audience === 'group') { assertDraftAccess(draft); return draft; }
      if (!draft.eventId) return draft;
      const record = recordsById.get(draft.eventId);
      return record ? { ...draft, audience: 'group', groupId, ownerScope, basisRevision: proof(record) } : draft;
    },
    async saveEvent(draft, resetExceptions) {
      if (draft.audience === 'group') return saveGroup(draft, false, resetExceptions);
      if (!local.database || recordsById.has(draft.eventId ?? '')) throw new Error('個人予定の保存先を確認してください。');
      if (draft.scope === 'future') {
        const result = await saveCalendarFutureEvent(local.database, draft);
        void local.refresh();
        return result;
      }
      await saveCalendarEvent(local.database, { id: draft.eventId ?? undefined, expectedRevision: draft.revision, value: draft.value,
        scope: draft.scope, anchorDate: draft.anchorDate ?? undefined, expectedExceptionRevision: draft.exceptionRevision, resetExceptions, reminderMinutes: draft.reminderMinutes });
      void local.refresh();
    },
    async restoreOccurrence(draft) {
      if (draft.audience === 'group') {
        assertGroup(draft); const record = recordsById.get(draft.eventId ?? '');
        if (!record || !draft.anchorDate || !draft.basisRevision) throw new Error('共有予定を読み直してください。');
        const captured = JSON.parse(draft.basisRevision);
        await mutate(() => { assertGroup(draft);
            return actions.restoreCalendarOccurrence({ eventId: record.id, scope: 'one', anchorDate: draft.anchorDate,
          basisRevision: JSON.stringify([captured.series, captured.exceptions[draft.anchorDate!] ?? []]), value: null, category: null }); });
      } else {
        if (!local.database || recordsById.has(draft.eventId ?? '')) throw new Error('個人予定の保存先を確認してください。');
        await restoreCalendarOccurrence(local.database, draft);
      }
      await local.refresh();
    },
    async deleteEvent(draft) {
      if (draft.scope === 'future') throw new Error('削除する範囲を選び直してください。');
      if (draft.audience === 'group') { await saveGroup(draft, true); return; }
      if (!local.database || !draft.eventId || recordsById.has(draft.eventId)) throw new Error('個人予定の保存先を確認してください。');
      await deleteCalendarEvent(local.database, { id: draft.eventId, expectedRevision: draft.revision,
        anchorDate: draft.scope === 'one' ? draft.anchorDate ?? undefined : undefined, expectedExceptionRevision: draft.exceptionRevision });
      void local.refresh();
    },
    async saveCategory(value, audience = 'personal') {
      if (audience === 'personal') {
        if (!local.database || groupCategories.has(value.id ?? '')) throw new Error('個人の分類を選び直してください。');
        return saveCalendarCategory(local.database, value);
      }
      if (!value.name.trim() || value.name.length > 40 || !/^#[0-9a-f]{6}$/iu.test(value.color)) throw new Error('分類名と色を確認してください。');
      const id = `sharedcat.${Date.now().toString(36)}.${Math.random().toString(36).slice(2, 10)}`;
      setTemporary(before => ({ ownerScope, rows: [...(before.ownerScope === ownerScope ? before.rows : []), { id, revision: 1, name: value.name.trim(), color: value.color.toUpperCase() }] }));
      return id;
    },
  };
}
