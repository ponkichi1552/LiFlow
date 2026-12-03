import { useLocalCalendar } from '../../src/features/calendar/use-local-calendar';
import { useSQLiteContext } from 'expo-sqlite';
import { Text } from 'react-native';
export default function Readout() {
  const local = useLocalCalendar(useSQLiteContext());
  return <Text>{local.snapshot.events.map(row => row.title).join(',')}</Text>;
}
