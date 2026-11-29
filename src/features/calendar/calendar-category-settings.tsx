import { useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import type { SQLiteDatabase } from 'expo-sqlite';
import { Text, View, useColorScheme } from 'react-native';
import { plannerColorsForScheme } from '@/components/planner-theme';
import { typography } from '@/components/planner-typography';
import { SettingsAction } from '@/components/settings-controls';
import { CalendarCategoryForm, type CalendarCategoryInput } from '@/features/calendar/calendar-category-form';
import type { CalendarCategory } from '@/features/calendar/events';
import { SettingsList, SettingsRow } from '@/features/settings/settings-navigation';
import { readPersonalCalendarCategories, saveCalendarCategory, subscribeLocalCalendar } from '@/platform/storage/calendar-events';

export function CalendarCategorySettings({ database }: { database: SQLiteDatabase }) {
  const colors = plannerColorsForScheme(useColorScheme());
  const [expanded, setExpanded] = useState(false);
  const [categories, setCategories] = useState<CalendarCategory[]>();
  const [selected, setSelected] = useState<CalendarCategory>();
  const [loadError, setLoadError] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false); const pending = useRef(false);

  useFocusEffect(useCallback(() => {
    if (!expanded) return;
    if (attempt > 0) setLoadError(false);
    let live = true; let version = 0;
    const refresh = async () => {
      const ticket = ++version;
      try {
        const rows = await readPersonalCalendarCategories(database);
        if (live && ticket === version) { setCategories(rows); setLoadError(false); }
      } catch {
        if (live && ticket === version) setLoadError(true);
      }
    };
    const unsubscribe = subscribeLocalCalendar(database, change => { if (change === 'categories') void refresh(); });
    void refresh();
    return () => { live = false; unsubscribe(); };
  }, [database, attempt, expanded]));

  const closeEdit = () => { if (!pending.current) { setSaveError(null); setSelected(undefined); } };
  const save = async (input: CalendarCategoryInput) => {
    if (!selected || pending.current) return;
    pending.current = true; setSaving(true); setSaveError(null);
    try {
      await saveCalendarCategory(database, { id: selected.id, expectedRevision: selected.revision, name: input.name, color: input.color });
      setCategories(previous => previous?.map(row => row.id === selected.id && row.revision <= selected.revision
        ? { ...row, name: input.name.trim(), color: input.color.toUpperCase(), revision: selected.revision + 1 } : row));
      setSelected(undefined);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : '分類を保存できませんでした。');
    } finally { pending.current = false; setSaving(false); }
  };

  return <View>
    <SettingsRow title="分類" expanded={expanded} disabled={saving} onPress={() => { closeEdit(); setExpanded(!expanded); }} />
    {expanded ? <View style={{ paddingLeft: 12, gap: 8 }}>
      {categories ? <SettingsList>{categories.map(category => <View key={category.id}>
        <SettingsRow title={category.name} expanded={selected?.id === category.id} disabled={saving}
          leading={<View aria-hidden style={{ width: 14, height: 14, borderRadius: 7, backgroundColor: category.color }} />}
          onPress={() => { closeEdit(); if (selected?.id !== category.id) setSelected(category); }} />
        {selected?.id === category.id ? <>
          <CalendarCategoryForm initial={selected} busy={saving} onSave={input => void save(input)} />
          {saveError ? <Text accessibilityRole="alert" style={{ ...typography.caption, color: colors.warning }}>{saveError}</Text> : null}
        </> : null}
      </View>)}</SettingsList> : null}
      {loadError ? <><Text accessibilityRole="alert" style={{ ...typography.caption, color: colors.warning }}>分類を読み込めませんでした。</Text>
        <SettingsAction title="再読み込み" placement="page" onPress={() => setAttempt(value => value + 1)} /></> : null}
    </View> : null}
  </View>;
}
