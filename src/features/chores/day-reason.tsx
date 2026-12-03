import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Chevron } from '../../components/chevron';
import { palette, typography } from '../../components/planner-ui';

export function DayReason({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return <View>
    <Pressable accessibilityRole="button" accessibilityLabel="日程の理由" accessibilityState={{ expanded: open }}
      onPress={() => setOpen(value => !value)} style={({ pressed }) => [styles.reasonButton, pressed && styles.reasonPressed]}>
      <Text style={styles.text}>日程の理由</Text><Chevron color={palette.muted} direction={open ? 'up' : 'down'} />
    </Pressable>
    {open ? <Text style={styles.text}>{text}</Text> : null}
  </View>;
}

const styles = StyleSheet.create({
  reasonButton: { alignSelf: 'flex-start', minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 2, borderRadius: 6 },
  reasonPressed: { backgroundColor: palette.accentSoft },
  text: { ...typography.caption, color: palette.muted },
});
