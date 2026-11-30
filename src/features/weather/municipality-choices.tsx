import { Pressable, StyleSheet, Text, View, useColorScheme } from 'react-native';
import { plannerColorsForScheme } from '../../components/planner-theme';
import { typography } from '../../components/planner-typography';
import { weatherRegionLabel, type WeatherRegionCandidate } from './municipality-search';

export function MunicipalityChoices({ candidates, disabled, selected, prefectureFirst = false, onSelect }: {
  candidates: readonly WeatherRegionCandidate[]; disabled?: boolean; selected?: string; prefectureFirst?: boolean;
  onSelect(candidate: WeatherRegionCandidate): void;
}) {
  const colors = plannerColorsForScheme(useColorScheme());
  if (!candidates.length) return null;
  return <View>{candidates.map((candidate, index) => {
    const prefecture = candidate.label.split(', ')[1];
    const checked = selected === candidate.id;
    const name = <Text key="city" style={[typography.label, styles.name, { color: colors.ink }]}>{candidate.name}</Text>;
    const qualifier = prefecture ? <Text key="prefecture" style={[typography.caption, { color: colors.muted }]}>{prefecture}</Text> : null;
    return <Pressable key={candidate.id} accessibilityRole="button" accessibilityLabel={prefectureFirst ? weatherRegionLabel(candidate.label) : candidate.label}
      accessibilityState={{ selected: checked, disabled }} disabled={disabled} onPress={() => onSelect(candidate)}
      style={({ pressed }) => [styles.row, index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
        (pressed || checked) && { backgroundColor: colors.accentSoft }]}>
      {prefectureFirst ? [qualifier, name] : [name, qualifier]}
    </Pressable>;
  })}</View>;
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', minHeight: 46, paddingHorizontal: 12, paddingVertical: 10, columnGap: 8 },
  name: { flexShrink: 1, fontWeight: '600' },
});
