import { Pressable, StyleSheet, Text, View } from 'react-native';
import { GroupIcon, PersonIcon } from './group-icon';
import { palette, typography } from './planner-ui';

export type ChoreAudience = 'personal' | 'shared';

/** The same explicit, fixed-header control for explanations, settings and completion records. */
export function ChoreAudiencePicker({ value, purpose, onChange, disabled = false, unavailable = [] }: {
  value: ChoreAudience; purpose: 'guide' | 'settings' | 'record'; disabled?: boolean;
  onChange(audience: ChoreAudience): void | Promise<void>;
  unavailable?: readonly ChoreAudience[];
}) {
  const recording = purpose === 'record';
  const label = recording ? '記録先' : purpose === 'guide' ? '予定先' : '設定先';
  return <View style={styles.destination}><Text style={styles.label}>{label}</Text>
    <View style={styles.audiences} accessibilityRole="radiogroup" accessibilityLabel={label}>
      {(['personal', 'shared'] as const).map(audience => {
        const blocked = disabled || unavailable.includes(audience);
        const selected = value === audience;
        const name = audience === 'personal' ? '個人' : '共有';
        return <Pressable key={audience} accessibilityRole="radio"
        accessibilityLabel={recording ? `${name}に記録` : `${audience === 'personal' ? '個人用' : 'グループ用'}の家事${purpose === 'guide' ? '説明' : '設定'}`}
        accessibilityState={{ checked: selected, disabled: blocked }} disabled={blocked}
        onPress={() => { if (!blocked && !selected) return onChange(audience); }}
        style={[styles.audience, blocked && { opacity: .4 }]}>
        <View aria-hidden style={[styles.icon, selected && styles.selected]}>
          {audience === 'personal' ? <PersonIcon size={16} /> : <GroupIcon size={20} />}
        </View>
      </Pressable>; })}
    </View>
  </View>;
}
const styles = StyleSheet.create({
  destination: { alignItems: 'center', gap: 0 },
  label: { ...typography.small, color: palette.muted }, audiences: { flexDirection: 'row' },
  audience: { width: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 7 },
  icon: { width: 28, height: 28, borderRadius: 6, alignItems: 'center', justifyContent: 'center' },
  selected: { backgroundColor: palette.accentSoft },
});
