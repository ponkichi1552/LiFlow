import { StyleSheet, Text } from 'react-native';
import { palette } from '../../components/planner-ui';
import { ForecastIcon } from '../weather/home-forecast-row';
import type { HomeForecastDay } from '../weather/home-forecast';

export function calendarWeatherLabel(day?: HomeForecastDay) {
  if (day?.condition) return `、天気 ${day.condition}`;
  return day?.noonTemperature === undefined ? '' : `、正午の予報気温 ${day.noonTemperature}度`;
}

export function CalendarWeatherMark({ day, size = 14 }: { day?: HomeForecastDay; size?: number }) {
  if (day?.condition) return <ForecastIcon condition={day.condition} size={size} />;
  if (day?.noonTemperature === undefined) return null;
  return <Text aria-hidden numberOfLines={1} style={styles.temperature}>{Math.round(day.noonTemperature)}°</Text>;
}

const styles = StyleSheet.create({
  temperature: { color: palette.muted, fontSize: 11, fontWeight: '500', fontVariant: ['tabular-nums'] },
});
