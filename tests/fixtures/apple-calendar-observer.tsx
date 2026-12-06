import { useAppleCalendarSync } from '../../src/features/calendar/use-apple-calendar-sync';
import type { SQLiteDatabase } from 'expo-sqlite';
import { Text } from 'react-native';
export default function Observer({ database, ready }: { database: SQLiteDatabase; ready: () => Promise<void> }) {
  useAppleCalendarSync(database, ready);
  return <Text>予定を操作できます</Text>;
}
