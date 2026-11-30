import type { SQLiteDatabase } from 'expo-sqlite';
import { createV2ReminderStore } from '../storage/sharing-v2-reminders';
import { expoLocalNotificationGateway } from '../notifications/expo-local-notification-gateway';
import { createV2ReminderRuntime } from '../../features/sharing/v2/reminder-runtime';
import type { V2GroupController } from '../../features/sharing/v2/controller';
import { createV2ScreenSession } from '../../features/sharing/v2-ui/screen-session';
import { readV2LocalPlanning } from './v2-local-planning';
import { reconcileLocalNotifications } from '../../features/notifications/reconcile-local-notifications';
import { v2NativeWorkspaceNamespace, v2NotificationPrefix } from '../../features/sharing/v2/native-identity';
import type { createV2EventRepository } from '../storage/sharing-v2-events';
import { createNativeV2CompletionNotices } from './v2-completion-notices';
import { v2CompletionNoticePrefix } from '../../features/sharing/v2/completion-notices';
import { clearV2ImmediateNotices } from './v2-immediate-notices';
import { calendarReminderScope } from '../../features/calendar/reminder-preferences';

/** Local v2 projection only; never register a legacy planner adapter or acquire OAuth here. */
export function createNativeV2Reminders(input: { database: SQLiteDatabase; userId: string; groupId: string;
  repository: ReturnType<typeof createV2EventRepository>; controller: V2GroupController; assertAccess(): void | Promise<void> }) {
  const store = createV2ReminderStore(input.database, input);
  const notices = createNativeV2CompletionNotices(input);
  const readModel = async (now: Date) => {
        const local = await readV2LocalPlanning(input, now);
        try {
        const session = createV2ScreenSession({ controller: input.controller, userId: input.userId, groupId: input.groupId, now: () => now,
          readPreferences: () => local.preferences, privateTasks: local.privateTasks, calendar: local.calendar, localCalendar: local.localCalendar });
        const model = await session.readModel({ reminders: true });
        await input.assertAccess();
        return { ...model, assertPlanningCurrent: local.assertCurrent, dispose: local.dispose };
        } catch (error) { local.dispose(); throw error; }
    };
  return createV2ReminderRuntime({ ...input, store, gateway: expoLocalNotificationGateway, readModel,
    afterSynchronize: remaining => notices.synchronize(remaining) });
}

/** A previous account/removed group may cancel its own reminders without reading group data. */
export async function clearInactiveV2Reminders(allowed: readonly { userId: string; groupId: string }[], assertCurrent: () => void | Promise<void> = () => {}) {
  await assertCurrent();
  const keep = new Set(allowed.map(scope => v2NotificationPrefix(scope.userId, scope.groupId)));
  const scheduled = await expoLocalNotificationGateway.getScheduledRequests();
  await assertCurrent();
  const prefixes = new Set(scheduled.flatMap(request => {
    const match = /^liflow-v2-digest:[a-f0-9]{64}:/u.exec(request.key);
    return match && !keep.has(match[0]) ? [match[0]] : [];
  }));
  const failures: unknown[] = [];
  for (const prefix of prefixes) try { await reconcileLocalNotifications(expoLocalNotificationGateway, { prefix, enabled: false, desired: [], assertCurrent }); }
  catch (error) { failures.push(error); }
  try {
    await clearV2ImmediateNotices(inactiveSharedNotice(allowed), assertCurrent);
  } catch (error) { failures.push(error); }
  if (failures.length) throw failures[0];
}

export function dismissSubscriptionSharedNotices(assertCurrent: () => void) {
  return clearV2ImmediateNotices(inactiveSharedNotice([]), assertCurrent, { presentedOnly: true });
}

function inactiveSharedNotice(allowed: readonly { userId: string; groupId: string }[]) {
  const activeNamespaces = new Set(allowed.map(scope => v2NativeWorkspaceNamespace(scope.userId, scope.groupId)));
  const activeCalendars = new Set(allowed.map(scope => calendarReminderScope(scope.userId, scope.groupId)));
  return (id: string, data: unknown) => {
    const namespace = /^liflow-v2-(?:completed|load|digest):([a-f0-9]{64}):/u.exec(id)?.[1];
    if (namespace) return !activeNamespaces.has(namespace);
    const calendar = sharedCalendarNotificationScope(id, data);
    return calendar !== undefined && !activeCalendars.has(calendar);
  };
}
export async function clearV2RemindersForScope(userId: string, groupId: string) {
  const digest = v2NotificationPrefix(userId, groupId);
  const completion = v2CompletionNoticePrefix(userId, groupId);
  const load = `liflow-v2-load:${v2NativeWorkspaceNamespace(userId, groupId)}:`;
  const calendarScope = calendarReminderScope(userId, groupId);
  const results = await Promise.allSettled([
    reconcileLocalNotifications(expoLocalNotificationGateway, { prefix: digest, enabled: false, desired: [] }),
    clearV2ImmediateNotices((id, data) => id.startsWith(digest) || id.startsWith(completion) || id.startsWith(load)
      || sharedCalendarNotificationScope(id, data) === calendarScope, () => {}),
  ]);
  const failed = results.find(result => result.status === 'rejected');
  if (failed?.status === 'rejected') throw failed.reason;
}

function sharedCalendarNotificationScope(id: string, data: unknown) {
  if (!/^liflow-calendar:[a-f0-9]{64}$/u.test(id) || !data || typeof data !== 'object') return undefined;
  const { kind, scope } = data as { kind?: unknown; scope?: unknown };
  return kind === 'calendar-event' && typeof scope === 'string' && /^group:[a-f0-9]{64}$/u.test(scope) ? scope : undefined;
}
