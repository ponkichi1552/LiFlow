import type { SQLiteDatabase } from 'expo-sqlite';
import type { LocalDate } from '../../domain/shared/types.ts';
import { sharedLocalDate } from '../../features/sharing/group-clock.ts';
import { adaptiveOwnerClock, adaptiveOwnerReaderIdentity, type AdaptiveOwnerReader } from './adaptive-owner-inputs.ts';

type PlanningClock = { today: LocalDate; timeZone: string };
let native: { ownerReader: AdaptiveOwnerReader; readTimeZone: () => Promise<string | undefined> } | undefined;

export function setNativeCalendarPlanningTimeZoneReader(ownerReader: AdaptiveOwnerReader, readTimeZone: () => Promise<string | undefined>) {
  native = { ownerReader, readTimeZone };
}

/** A Calendar refresh only needs the owner's clock, without rebuilding shared planning inputs. */
export async function adaptiveOwnerCalendarClock(database: SQLiteDatabase, now: Date, fallback: PlanningClock): Promise<PlanningClock> {
  if (!native || adaptiveOwnerReaderIdentity(database) !== native.ownerReader) {
    const { today, timeZone } = await adaptiveOwnerClock(database, now, fallback);
    return { today, timeZone };
  }
  const timeZone = await native.readTimeZone();
  return timeZone ? { today: sharedLocalDate(now, timeZone), timeZone } : fallback;
}
