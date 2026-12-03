import { useState } from 'react';
import { FlatList, Modal, Platform, Pressable, StyleSheet, Text, useColorScheme } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { Chevron } from './chevron';
import { AppButton, NavigationHeader, typography } from './planner-ui';
import { plannerColorsForScheme } from './planner-theme';
import { SafeAreaView } from './screen-safe-area';
import { SettingsHeader } from './settings-header';

type Chapter = { id: string; name: string };
type Category = { name: string; chores: readonly Chapter[] };

export function ChoreContents({ groups, category, selectedId, onSelect, itemLabel }: {
  groups: readonly Category[]; itemLabel: string; category: string; selectedId?: string; onSelect(id: string): void;
}) {
  const [open, setOpen] = useState(false);
  const colors = plannerColorsForScheme(useColorScheme());
  const close = () => setOpen(false);
  const byCategory = groups.length > 1;
  const destinations: readonly Chapter[] = !open ? [] : byCategory
    ? groups.flatMap(group => group.chores.length ? [{ id: group.chores[0].id, name: group.name }] : [])
    : groups[0]?.chores ?? [];

  return <>
    <AppButton title="目次" accessibilityLabel={`${itemLabel}の目次を開く`} compact variant="quiet" onPress={() => setOpen(true)} />
    {open ? <Modal visible presentationStyle={Platform.OS === 'ios' ? 'pageSheet' : 'fullScreen'} allowSwipeDismissal onRequestClose={close}>
      <SafeAreaProvider>
        <SafeAreaView style={[styles.sheet, { backgroundColor: colors.background }]} accessibilityViewIsModal>
          <NavigationHeader><SettingsHeader title="目次" wrapTitle hideBack action={{ title: '閉じる', accessibilityLabel: '目次を閉じる', onPress: close }} /></NavigationHeader>
          <FlatList data={destinations} keyExtractor={item => item.id} contentContainerStyle={styles.list}
            renderItem={({ item }) => {
              const selected = byCategory ? item.name === category : item.id === selectedId;
              return <Pressable accessibilityRole="button" accessibilityLabel={item.name} accessibilityState={{ selected }}
                onPress={() => { onSelect(item.id); close(); }}
                style={({ pressed }) => [styles.row, { borderBottomColor: colors.border, backgroundColor: pressed ? colors.accentSoft : colors.surface }]}>
                <Text style={[styles.name, { color: colors.ink }]}>{item.name}</Text>
                {selected ? <Text style={[typography.caption, { color: colors.muted }]}>表示中</Text> : null}
                <Chevron />
              </Pressable>;
            }} />
        </SafeAreaView>
      </SafeAreaProvider>
    </Modal> : null}
  </>;
}

const styles = StyleSheet.create({
  sheet: { flex: 1 },
  list: { alignSelf: 'center', width: '100%', maxWidth: 820, paddingHorizontal: 16, paddingBottom: 12 },
  row: { minHeight: 50, flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  name: { ...typography.body, flex: 1, minWidth: 0 },
});
