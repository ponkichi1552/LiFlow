import { useRef, useState, type ReactNode } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View, useColorScheme } from 'react-native';
import { Host, Picker } from '@expo/ui';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { palette, typography } from '../../components/planner-ui';
import { usePlannerBorderStyles } from '../../components/use-planner-border-styles';
import { plannerPressColorsForScheme } from '../../components/planner-theme';
import { CalendarTextAction } from './calendar-sheet-header';

/** Native wheel on iOS; a directly selectable list on Android. */
export function CalendarOptionPicker({ title, value, options, onSelect, onClose, onCustom, renderCustom, commitOnClose = false }: {
  title: string; value: string; options: readonly { value: string; label: string }[];
  onSelect: (value: string) => void; onClose: () => void; onCustom?: () => void; commitOnClose?: boolean;
  renderCustom?: (close: () => void) => ReactNode;
}) {
  const styles = usePlannerBorderStyles(baseStyles);
  const [selected, setSelected] = useState(value);
  const [initialValue] = useState(value);
  const scheme = useColorScheme();
  const insets = useSafeAreaInsets();
  const pressColors = plannerPressColorsForScheme(scheme);
  const latest = useRef(value); const closed = useRef(false);
  const [customOpen, setCustomOpen] = useState(false);
  const close = () => {
    if (closed.current) return false;
    closed.current = true;
    if (commitOnClose && latest.current !== initialValue && !(latest.current === 'custom' && (onCustom || renderCustom))) onSelect(latest.current);
    onClose(); return true;
  };
  const choose = (next: string) => {
    if (closed.current || !options.some(option => option.value === next)) return;
    latest.current = next; setSelected(next);
    if (next === 'custom' && onCustom) { if (close()) onCustom(); return; }
    if (next === 'custom' && renderCustom) { if (Platform.OS !== 'ios') setCustomOpen(true); return; }
    if (!commitOnClose) onSelect(next);
    if (Platform.OS !== 'ios') close();
  };
  const overlay = <>
    <Pressable accessibilityRole="button" accessibilityLabel={`${title}の選択を閉じる`} onPress={close} style={StyleSheet.absoluteFill} />
    <View style={[styles.panel, { paddingBottom: Math.max(12, insets.bottom) }]}>
      <View style={styles.header}><View style={styles.actionSlot} /><Text style={styles.title}>{title}</Text>
        {customOpen ? <View style={styles.actionSlot} /> : <CalendarTextAction title={selected === 'custom' && (onCustom || renderCustom) ? '次へ' : '完了'} label={`${title}の選択を完了`}
          onPress={() => {
            if (latest.current === 'custom' && renderCustom) {
            setCustomOpen(true);
            return;
          }
            if (close() && latest.current === 'custom') onCustom?.();
          }} />}</View>
      {customOpen && renderCustom ? renderCustom(onClose) : Platform.OS === 'ios' ? <Host colorScheme={scheme === 'dark' ? 'dark' : 'light'} seedColor={palette.accent} style={styles.wheel}>
        {/* Feeding intermediate JS events back into SwiftUI interrupts its wheel motion. */}
        <Picker testID="calendar-option-wheel" appearance="wheel" selectedValue={initialValue} onValueChange={choose}>{options.map(option => <Picker.Item key={option.value} value={option.value} label={option.label} />)}</Picker>
      </Host> : <ScrollView style={styles.list}>{options.map(option => <Pressable key={option.value} accessibilityRole="button" accessibilityLabel={option.label} accessibilityState={{ selected: selected === option.value }} onPress={() => choose(option.value)} style={({ pressed }) => [
        styles.option, selected === option.value && styles.selected, pressed && { backgroundColor: pressColors.tinted },
      ]}>
        <Text style={styles.optionText}>{option.label}</Text>{selected === option.value ? <Text style={styles.action}>✓</Text> : null}</Pressable>)}</ScrollView>}
    </View>
  </>;
  return <Modal transparent animationType="fade" onRequestClose={() => { close(); }}>
    {renderCustom ? <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.overlay}>{overlay}</KeyboardAvoidingView>
      : <View style={styles.overlay}>{overlay}</View>}
  </Modal>;
}
const baseStyles = StyleSheet.create({
  overlay: { flex: 1, justifyContent: 'flex-end', backgroundColor: palette.overlay }, panel: { backgroundColor: palette.elevated, borderTopLeftRadius: 20, borderTopRightRadius: 20, overflow: 'hidden', maxHeight: '75%' },
  header: { minHeight: 48, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', borderBottomWidth: StyleSheet.hairlineWidth, borderColor: palette.border }, title: { ...typography.body, color: palette.ink, fontWeight: '700', flex: 1, textAlign: 'center' },
  actionSlot: { width: 64 }, action: { ...typography.body, color: palette.accent }, wheel: { height: 216, width: '100%' }, list: { maxHeight: 380 },
  option: { minHeight: 48, paddingHorizontal: 18, paddingVertical: 10, flexDirection: 'row', alignItems: 'center', borderBottomWidth: StyleSheet.hairlineWidth, borderColor: palette.border }, optionText: { ...typography.body, color: palette.ink, flex: 1 }, selected: { backgroundColor: palette.accentSoft },
});
