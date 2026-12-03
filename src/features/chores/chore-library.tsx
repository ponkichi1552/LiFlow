import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { BackHandler, FlatList, Keyboard, Platform, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import Animated, { Easing, ReduceMotion, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { SearchField } from '../../components/search-field';
import { Card, SectionHeading, palette, typography } from '../../components/planner-ui';
import { Chevron } from '../../components/chevron';
import { groupChores } from '../../domain/chores/chore-groups';
import type { ChoreDefinition } from '../../domain/chores/types';
import { finishStartupDisplay } from '../../platform/diagnostics/startup-splash';
import { hasChoreGuide } from './guide-content';
import { groupGuideEntries, guideDisplayName } from './grouped-guides';
import { guideSearchText, laundryLookupForSearch, normalizeGuideSearch, type LaundryLookup } from './guide-search';
import { usePlannerBorderStyles } from '../../components/use-planner-border-styles';
import { NavigationSwipeExclusion, NavigationSwipeSurface } from '../../components/navigation-swipe-surface';
import { normalizeSearchText, searchTerms } from '../../domain/search/normalized-search';

export const normalizeChoreName = normalizeSearchText;
type Row = { kind: 'category'; id: string; name: string; count: number; expanded: boolean } | { kind: 'chore'; id: string; name: string; chore: ChoreDefinition; frequent?: true }
  | { kind: 'frequent'; id: 'frequent' }
  | { kind: 'trivia'; id: string; count: number };
export function useChoreLibraryState(initialQuery = '', openedId?: string) {
  const [query, setQuery] = useState(initialQuery);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [lookup, setLookup] = useState<{ id: string; target: LaundryLookup }>();
  const reading = Boolean(openedId);
  const [wasReading, setWasReading] = useState(reading);
  if (wasReading !== reading) {
    setWasReading(reading);
    if (!reading) setLookup(undefined);
  }
  return { query, setQuery, expanded, setExpanded, lookup, setLookup };
}

/** Retain the native list after it has been opened. Deep links to a guide can skip mounting it. */
export function ChoreLibraryPane({ library, detail, onDetailBack }: { library: ReactNode; detail: ReactNode; onDetailBack?: () => void }) {
  const covered = detail != null;
  const [hasVisited, setHasVisited] = useState(!covered);
  const goBack = covered ? onDetailBack : undefined;
  const previouslyCovered = useRef(covered);
  const revealX = useSharedValue(0);
  const reveal = useAnimatedStyle(() => ({ transform: [{ translateX: revealX.get() }] }));
  useLayoutEffect(() => {
    if (previouslyCovered.current && !covered) {
      revealX.set(-16);
      revealX.set(withTiming(0, { duration: 155, easing: Easing.out(Easing.cubic), reduceMotion: ReduceMotion.System }));
    }
    previouslyCovered.current = covered;
  }, [covered, revealX]);
  useFocusEffect(useCallback(() => {
    if (Platform.OS !== 'android' || !goBack) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      goBack();
      return true;
    });
    return () => subscription.remove();
  }, [goBack]));
  if (!covered && !hasVisited) setHasVisited(true);
  return <View style={baseStyles.pane}>
    {hasVisited || !covered ? <Animated.View style={[baseStyles.pane, reveal, covered && baseStyles.covered]} pointerEvents={covered ? 'none' : 'auto'}
      accessibilityElementsHidden={covered} importantForAccessibility={covered ? 'no-hide-descendants' : 'auto'}>{library}</Animated.View> : null}
    {covered ? <View style={StyleSheet.absoluteFill}><NavigationSwipeExclusion style={baseStyles.pane}>
      <NavigationSwipeSurface onPrevious={goBack}>{detail}</NavigationSwipeSurface>
    </NavigationSwipeExclusion></View> : null}
  </View>;
}
/** Categories expand in place; the parent can retain search and expansion while reading a guide. */
export function ChoreLibrary({ chores, onOpen, header, footer, onTrivia, triviaCount = 0, disabled = false, state, recording, emptyMessage = '家事がまだ登録されていません。' }: {
  chores: readonly ChoreDefinition[]; onOpen?(id: string): void; header?: ReactNode; footer?: ReactNode;
  onTrivia?: () => void; triviaCount?: number; disabled?: boolean; state?: ReturnType<typeof useChoreLibraryState>;
  recording?: { dateControl: ReactNode; frequentIds?: readonly string[]; checked(id: string): boolean; locked(id: string): boolean; status?(id: string): string | undefined; toggle(chore: ChoreDefinition): void };
  emptyMessage?: string;
}) {
  const styles = usePlannerBorderStyles(baseStyles);
  const { width, fontScale } = useWindowDimensions();
  const oneLine = width / fontScale >= 320;
  const local = useChoreLibraryState();
  const { query, setQuery, expanded, setExpanded, setLookup } = state ?? local;
  const canRecord = Boolean(recording);
  const frequentIds = recording?.frequentIds;
  const groups = useMemo(() => {
    const visible = chores.filter(chore => !chore.archived && (canRecord || hasChoreGuide(chore)));
    return groupChores(canRecord ? visible : groupGuideEntries(visible)).map(([category, items]) => ({
      category, items: items.map(chore => ({ chore, name: canRecord ? chore.name : guideDisplayName(chore) })),
    }));
  }, [chores, canRecord]);
  const canSearch = groups.length > 0;
  const normalize = canRecord ? normalizeChoreName : normalizeGuideSearch;
  const search = canSearch ? normalize(query.trim()) : '';
  const searching = search.length > 0;
  const index = useMemo(() => searching ? groups.flatMap(group => group.items).map(({ chore, name }, index) => ({
    chore, index, name, normalizedName: normalize(name), guide: canRecord ? '' : guideSearchText(chore),
  })) : [], [searching, groups, canRecord, normalize]);
  const openFromList = (open: () => void) => {
    Keyboard.dismiss();
    open();
  };
  const rows = useMemo<Row[]>(() => {
    if (!search) {
      const featured = new Set<string>();
      const visible: Row[] = [];
      if (frequentIds?.length) {
        const byId = new Map(groups.flatMap(({ items }) => items.map(item => [item.chore.id, item] as const)));
        for (const id of frequentIds) {
          const item = byId.get(id);
          if (!item || featured.has(id)) continue;
          if (!visible.length) visible.push({ kind: 'frequent', id: 'frequent' });
          featured.add(id);
          visible.push({ kind: 'chore', id, ...item, frequent: true });
        }
      }
      for (const { category, items } of groups) {
        const remaining = featured.size ? items.filter(item => !featured.has(item.chore.id)) : items;
        if (!remaining.length) continue;
        const isExpanded = expanded.has(category);
        visible.push({ kind: 'category', id: category, name: category, count: remaining.length, expanded: isExpanded });
        if (isExpanded) for (const item of remaining) visible.push({ kind: 'chore', id: item.chore.id, ...item });
      }
      if (onTrivia) visible.push({ kind: 'trivia', id: 'trivia', count: triviaCount });
      return visible;
    }
    const terms = searchTerms(search);
    const matching = index.flatMap(row => {
      const nameMatches = terms.every(term => row.normalizedName.includes(term));
      if (nameMatches) return [{ ...row, rank: 0, position: row.normalizedName.indexOf(terms[0]) }];
      if (terms.every(term => row.normalizedName.includes(term) || row.guide.includes(term))) {
        return [{ ...row, rank: terms.some(term => row.normalizedName.includes(term)) ? 1 : 2, position: 0 }];
      }
      return [];
    }).sort((a, b) => a.rank - b.rank || a.position - b.position || a.index - b.index);
    return matching.map(({ chore, name }) => ({ kind: 'chore' as const, id: chore.id, chore, name }));
  }, [expanded, frequentIds, groups, index, onTrivia, search, triviaCount]);
  return <View style={styles.safe} onLayout={finishStartupDisplay}>
    <View style={styles.header}>{header}
      {canSearch || recording ? <View style={recording ? [styles.filters, oneLine && styles.horizontalFilters] : undefined}>
        {canSearch || recording ? <SearchField accessibilityLabel={canRecord ? "家事名を検索" : "家事、素材、困りごとを検索"} value={query} onChangeText={setQuery} placeholder={canRecord ? '家事名で検索' : '名前・素材・困りごとで検索'}
          style={recording && oneLine ? styles.recordSearch : undefined} /> : null}
        {recording ? <View style={oneLine ? styles.recordDate : undefined}>{recording.dateControl}</View> : null}
      </View> : null}
      {search && rows.length ? <SectionHeading title="検索結果" trailing={<Text style={styles.caption}>{rows.length}件</Text>} /> : null}
    </View>
    <FlatList key={search ? `search:${search}` : 'categories'} data={rows} keyExtractor={row => `${row.kind}:${row.id}`} initialNumToRender={10}
    keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" automaticallyAdjustKeyboardInsets={Platform.OS === 'ios'}
    contentContainerStyle={styles.content} ListEmptyComponent={search ? <Text style={styles.empty}>一致する家事はありません。</Text> : <Card><Text style={typography.body}>{emptyMessage}</Text></Card>}
    renderItem={({ item }) => {
      if (item.kind === 'chore' && recording) {
        const checked = recording.checked(item.id);
        const locked = recording.locked(item.id);
        const status = recording.status?.(item.id);
        const canUndo = checked && !locked;
        return <Pressable accessibilityRole="checkbox" accessibilityLabel={item.chore.name}
          accessibilityHint={[status, canUndo && '選んだ日の記録を取り消します'].filter(Boolean).join('。') || undefined}
          accessibilityState={{ checked, disabled: locked }} disabled={locked}
          onPress={() => openFromList(() => recording.toggle(item.chore))}
          style={({ pressed }) => [styles.row, !search && !item.frequent && styles.choreRow, pressed && styles.pressed]}>
          <View style={[styles.recordCheck, checked && styles.recordChecked, locked && !checked && styles.recordLocked]}>{checked ? <Text style={styles.recordCheckmark}>✓</Text> : null}</View>
          <View style={styles.recordLabel}>
            <Text style={[styles.name, styles.choreName, styles.recordName]}>{item.chore.name}</Text>
            {status ? <Text style={styles.caption}>{status}</Text> : null}
          </View>
          {canUndo ? <Text style={styles.recordUndo}>取り消す</Text> : null}
        </Pressable>;
      }
      return item.kind === 'frequent' ? <View style={styles.frequentHeading}><SectionHeading title="よく記録する家事" level="subsection" /></View> : item.kind === 'chore'
      ? <Pressable accessibilityRole="button" accessibilityLabel={`${item.name}の説明を開く`} accessibilityState={{ disabled }} disabled={disabled} onPress={() => openFromList(() => {
        const target = laundryLookupForSearch(query);
        setLookup(target ? { id: item.id, target } : undefined);
        onOpen?.(item.id);
      })} style={({ pressed }) => [styles.row, !search && styles.choreRow, disabled && styles.disabled, pressed && styles.pressed]}>
        <Text style={[styles.name, styles.choreName]}>{item.name}</Text><Chevron />
      </Pressable> : <Pressable accessibilityRole="button" accessibilityLabel={item.kind === 'trivia' ? `豆知識、${item.count}件の豆知識` : `${item.name}、${item.count}件`}
        accessibilityState={item.kind === 'category' ? { expanded: item.expanded } : undefined}
        onPress={() => item.kind === 'trivia' ? onTrivia && openFromList(onTrivia) : setExpanded(before => {
          const next = new Set(before);
          if (next.has(item.name)) next.delete(item.name); else next.add(item.name);
          return next;
        })} style={({ pressed }) => [styles.row, item.kind === 'category' && item.expanded && styles.openCategory, pressed && styles.pressed]}>
        <Text style={styles.name}>{item.kind === 'trivia' ? '豆知識' : item.name}</Text><Text style={styles.caption}>{item.count}件</Text><Chevron direction={item.kind === 'category' ? item.expanded ? 'up' : 'down' : 'right'} />
      </Pressable>;
    }} />{footer ? <View style={styles.footer}>{footer}</View> : null}</View>;
}
const baseStyles = StyleSheet.create({
  pane: { flex: 1 }, covered: { opacity: 0 },
  safe: { flex: 1, backgroundColor: palette.background }, content: { paddingHorizontal: 18, paddingBottom: 24 }, header: { gap: 12, paddingHorizontal: 18, paddingTop: 18, paddingBottom: 12 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 50, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: palette.border },
  choreRow: { paddingLeft: 16 }, choreName: { fontWeight: '400' }, openCategory: { backgroundColor: palette.elevated }, disabled: { opacity: .45 },
  pressed: { backgroundColor: palette.accentSoft }, name: { ...typography.control, fontWeight: '600', color: palette.ink, flex: 1 },
  caption: { ...typography.caption, color: palette.muted },
  empty: { ...typography.body, color: palette.muted, paddingVertical: 12 },
  footer: { padding: 12, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: palette.border },
  frequentHeading: { paddingTop: 8, paddingBottom: 2 },
  filters: { gap: 8 },
  horizontalFilters: { flexDirection: 'row', alignItems: 'center' },
  recordSearch: { flex: 1 },
  recordDate: { minWidth: 150 },
  recordLabel: { flex: 1 },
  recordName: { flex: 0 },
  recordCheck: { width: 23, height: 23, borderRadius: 6, borderWidth: 1.5, borderColor: palette.accentControl, alignItems: 'center', justifyContent: 'center' },
  recordChecked: { backgroundColor: palette.accentIndicator },
  recordLocked: { borderColor: palette.inputBorder, backgroundColor: palette.elevated },
  recordCheckmark: { ...typography.caption, color: palette.accentIndicatorInk, fontWeight: '700' },
  recordUndo: { ...typography.caption, color: palette.accent },
});
