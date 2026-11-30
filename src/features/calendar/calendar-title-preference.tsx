import { useState } from 'react';
import { Text, View, useColorScheme } from 'react-native';
import { SettingsCheckbox } from '../../components/settings-checkbox';
import { plannerColorsForScheme } from '../../components/planner-theme';
import { typography } from '../../components/planner-typography';
import { useCalendarTitleDisplay } from './use-title-display';

export function CalendarTitlePreference({ binding }: { binding?: Parameters<typeof useCalendarTitleDisplay>[0] }) {
  const { value, select } = useCalendarTitleDisplay(binding);
  const colors = plannerColorsForScheme(useColorScheme());
  const [error, setError] = useState(false);
  return <View style={{ gap: 8 }}>
    <SettingsCheckbox label="予定名の日時表現を省略" accessibilityHint="今後Googleへ送信する予定名にも適用されます"
      value={value} onValueChange={next => {
      try { select(next); setError(false); } catch { setError(true); }
    }} />
    {error ? <Text accessibilityRole="alert" style={{ ...typography.caption, color: colors.warning }}>表示設定を保存できませんでした。</Text> : null}
  </View>;
}
