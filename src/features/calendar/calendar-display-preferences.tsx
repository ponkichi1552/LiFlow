import { useState } from 'react';
import { Text, View, useColorScheme } from 'react-native';
import { SettingsCheckbox } from '../../components/settings-checkbox';
import { plannerColorsForScheme } from '../../components/planner-theme';
import { typography } from '../../components/planner-typography';
import { useCalendarTitleDisplay } from './use-title-display';
import { useHideDayChores } from './use-hide-day-chores';

export function CalendarTitlePreference({ binding }: { binding?: Parameters<typeof useCalendarTitleDisplay>[0] }) {
  return <PreferenceCheckbox {...useCalendarTitleDisplay(binding)} label="予定名の日時表現を省略"
    hint="今後Googleへ送信する予定名にも適用されます" />;
}

export function CalendarDayChorePreference() {
  return <PreferenceCheckbox {...useHideDayChores()} label="日表示で家事を隠す" description="1日・2日・3日・7日表示に適用" />;
}

function PreferenceCheckbox({ value, select, label, hint, description }: {
  value: boolean; select(next: boolean): void; label: string; hint?: string; description?: string;
}) {
  const colors = plannerColorsForScheme(useColorScheme());
  const [error, setError] = useState(false);
  return <View style={{ gap: 8 }}>
    <SettingsCheckbox label={label} accessibilityHint={hint} description={description}
      value={value} onValueChange={next => {
      try { select(next); setError(false); } catch { setError(true); }
    }} />
    {error ? <Text accessibilityRole="alert" style={{ ...typography.caption, color: colors.warning }}>表示設定を保存できませんでした。</Text> : null}
  </View>;
}
