import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { BackHandler, FlatList, Keyboard, Platform, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import Animated, { Easing, ReduceMotion, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { SearchField } from '../../components/search-field';
import { Card, SectionHeading, palette, typography } from '../../components/planner-ui';
import { Chevron } from '../../components/chevron';
import { groupChores } from '../../domain/chores/chore-groups';
import type { ChoreDefinition } from '../../domain/chores/types';
import { finishStartupDisplay } from '../../platform/diagnostics/startup-splash';
import { hasChoreGuide } from './guide-content';
import { collectGuideEntries } from './grouped-guides';
import { choreSearchName, guideSearchText, laundryLookupForSearch, normalizeGuideSearch, type LaundryLookup } from './guide-search';
import { usePlannerBorderStyles } from '../../components/use-planner-border-styles';
import { NavigationSwipeExclusion, NavigationSwipeSurface } from '../../components/navigation-swipe-surface';
import { normalizeSearchText, searchTerms } from '../../domain/search/normalized-search';
import { mealDemoEnabled } from '../recipes/enabled';
import { openRecipes } from '../recipes/recipe-navigation';

export const normalizeChoreName = normalizeSearchText;
type Row = { kind: 'category'; id: string; name: string; count: number; expanded: boolean } | { kind: 'chore'; id: string; name: string; chore: ChoreDefinition; featured?: true }
  | { kind: 'section'; id: 'overdue' | 'frequent' };
// Build the full text only on first input. Clearing the query keeps the index
// for this catalog; an edit or a change of recording scope replaces it.
function choreLibraryData(chores: readonly ChoreDefinition[], canRecord: boolean) {
  const visible = chores.filter(chore => !chore.archived && (canRecord || hasChoreGuide(chore)));
  const guides = canRecord ? undefined : collectGuideEntries(visible);
  const groups = groupChores(guides?.entries ?? visible).map(([category, items]) => ({
    category, items: items.map(chore => ({ chore, name: guides?.labels.get(chore)?.title ?? chore.name })),
  }));
  const build = () => groups.flatMap(group => group.items).map(({ chore, name }, index) => {
    const members = guides?.labels.get(chore)?.members.map(member => ({ chore: member, text: choreSearchName(member.name) }));
    return { chore, index, name, members, normalizedName: choreSearchName(name),
      guide: canRecord ? '' : guideSearchText(chore) };
  });
  let index: ReturnType<typeof build> | undefined;
  return { groups, getIndex: () => index ??= build() };
}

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
export function ChoreLibrary({ chores, onOpen, header, footer, onTrivia, triviaCount = 0, disabled = false, state, recording, recipePreview = false, emptyMessage = '家事がまだ登録されていません。' }: {
  chores: readonly ChoreDefinition[]; onOpen?(id: string): void; header?: ReactNode; footer?: ReactNode;
  onTrivia?: () => void; triviaCount?: number; disabled?: boolean; state?: ReturnType<typeof useChoreLibraryState>;
  recording?: { dateControl: ReactNode; date?: string; overdueIds?: readonly string[]; frequentIds?: readonly string[]; pending?(id: string): boolean; checked(id: string): boolean; locked(id: string): boolean; status?(id: string): string | undefined; toggle(chore: ChoreDefinition): void };
  recipePreview?: boolean;
  emptyMessage?: string;
}) {
  const styles = usePlannerBorderStyles(baseStyles);
  const { width, fontScale } = useWindowDimensions();
  const oneLine = width / fontScale >= 320;
  const local = useChoreLibraryState();
  const { query, setQuery, expanded, setExpanded, setLookup } = state ?? local;
  const canRecord = Boolean(recording);
  const showRecipes = mealDemoEnabled && !canRecord;
  const showTrivia = onTrivia && triviaCount > 0;
  const frequentIds = recording?.frequentIds;
  const [touched, setTouched] = useState<{ date?: string; ids: string[] }>({ ids: [] });
  if (touched.date !== recording?.date) setTouched({ date: recording?.date, ids: [] });
  const overdue = useMemo(() => {
    const ids = new Set(recording?.overdueIds?.filter(id => !recording.locked(id)));
    if (recording && touched.date === recording.date) for (const id of touched.ids) {
      if (recording.pending?.(id) || recording.checked(id) && !recording.locked(id)) ids.add(id);
    }
    return ids;
  }, [recording, touched]);
  const { groups, getIndex } = useMemo(() => choreLibraryData(chores, canRecord), [chores, canRecord]);
  const canSearch = groups.length > 0;
  const search = canSearch ? normalizeGuideSearch(query.trim()) : '';
  const listRef = useRef<FlatList<Row>>(null);
  useLayoutEffect(() => {
    if (search) listRef.current?.scrollToOffset({ offset: 0, animated: false });
  }, [search]);
  const openFromList = (open: () => void) => {
    Keyboard.dismiss();
    open();
  };
  const rows = useMemo<Row[]>(() => {
    if (!search) {
      const featured = new Set<string>();
      const visible: Row[] = [];
      if (overdue.size || frequentIds?.length) {
        const byId = new Map(groups.flatMap(({ items }) => items.map(item => [item.chore.id, item] as const)));
        // Keep the same order when a saved row is retained for Undo.
        const overdueIds = [...byId.keys()].filter(id => overdue.has(id));
        for (const [section, ids] of [['overdue', overdueIds], ['frequent', frequentIds ?? []]] as const) {
          const items = ids.flatMap(id => {
            const item = byId.get(id);
            if (!item || featured.has(id)) return [];
            featured.add(id);
            return [{ kind: 'chore' as const, id, ...item, featured: true as const }];
          });
          if (items.length) visible.push({ kind: 'section', id: section }, ...items);
        }
      }
      for (const { category, items } of groups) {
        const remaining = featured.size ? items.filter(item => !featured.has(item.chore.id)) : items;
        if (!remaining.length) continue;
        const isExpanded = expanded.has(category);
        visible.push({ kind: 'category', id: category, name: category, count: remaining.length, expanded: isExpanded });
        if (isExpanded) for (const item of remaining) visible.push({ kind: 'chore', id: item.chore.id, ...item });
      }
      return visible;
    }
    const terms = searchTerms(search).flatMap(term => term.length > 2 && term.endsWith('清掃')
      ? [term.slice(0, -2), '清掃'] : [term]);
    const matching = getIndex().flatMap(row => {
      // A shared article still has one schedule toggle per original chore.
      const exact = row.members?.find(member => member.text.split('\n', 1)[0] === search);
      if (exact || row.normalizedName.split('\n', 1)[0] === search) {
        return [{ ...row, chore: exact?.chore ?? row.chore, rank: -1, position: 0 }];
      }
      const matches = row.members?.filter(member => terms.every(term => member.text.includes(term)));
      if (matches?.length) {
        const target = matches.length === 1 ? matches[0].chore : row.chore;
        return [{ ...row, chore: target, rank: 0, position: matches[0].text.indexOf(terms[0]) }];
      }
      const nameMatches = terms.every(term => row.normalizedName.includes(term));
      if (nameMatches) return [{ ...row, rank: 0, position: row.normalizedName.indexOf(terms[0]) }];
      if (terms.every(term => row.normalizedName.includes(term) || row.guide.includes(term))) {
        return [{ ...row, rank: terms.some(term => row.normalizedName.includes(term)) ? 1 : 2, position: 0 }];
      }
      return [];
    }).sort((a, b) => Number(overdue.has(b.chore.id)) - Number(overdue.has(a.chore.id)) || a.rank - b.rank || a.position - b.position || a.index - b.index);
    return matching.map(({ chore, name }) => ({ kind: 'chore' as const, id: chore.id, chore, name }));
  }, [expanded, frequentIds, groups, getIndex, overdue, search]);
  return <View style={styles.safe} onLayout={finishStartupDisplay}>
    <View style={styles.header}>{header}
      {canSearch || recording ? <View style={recording ? [styles.filters, oneLine && styles.horizontalFilters] : undefined}>
        {canSearch || recording ? <SearchField accessibilityLabel={canRecord ? "家事名を検索" : "家事、素材、困りごとを検索"} value={query} onChangeText={setQuery} placeholder={canRecord ? '家事名で検索' : '名前・素材・困りごとで検索'}
          style={recording && oneLine ? styles.recordSearch : undefined} /> : null}
        {recording ? <View style={oneLine ? styles.recordDate : undefined}>{recording.dateControl}</View> : null}
      </View> : null}
      {showTrivia || showRecipes ? <View>
        {showTrivia ? <Pressable accessibilityRole="button" accessibilityLabel={`豆知識、${triviaCount}件の豆知識`}
          onPress={() => openFromList(onTrivia)} style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
          <Text style={styles.name}>豆知識</Text><Text style={styles.caption}>{triviaCount}件</Text><Chevron />
        </Pressable> : null}
        {showRecipes ? <Pressable accessibilityRole="button" accessibilityLabel="料理を探す"
          onPress={() => openFromList(() => openRecipes(router, recipePreview))} style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
          <Text style={styles.name}>料理を探す</Text><Chevron />
        </Pressable> : null}
      </View> : null}
      {search && rows.length ? <SectionHeading title="検索結果" trailing={<Text style={styles.caption}>{rows.length}件</Text>} /> : null}
    </View>
    <FlatList ref={listRef} key={search ? 'search' : 'categories'} data={rows} keyExtractor={row => `${row.kind}:${row.id}`} initialNumToRender={10}
    keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" automaticallyAdjustKeyboardInsets={Platform.OS === 'ios'}
    contentContainerStyle={styles.content}
    ListEmptyComponent={search ? <Text style={styles.empty}>一致する家事はありません。</Text> : <Card><Text style={typography.body}>{emptyMessage}</Text></Card>}
    renderItem={({ item }) => {
      if (item.kind === 'chore' && recording) {
        const checked = recording.checked(item.id);
        const locked = recording.locked(item.id);
        const status = recording.status?.(item.id);
        const canUndo = checked && !locked;
        return <Pressable accessibilityRole="checkbox" accessibilityLabel={item.chore.name}
          accessibilityHint={[status, canUndo && '選んだ日の記録を取り消します'].filter(Boolean).join('。') || undefined}
          accessibilityState={{ checked, disabled: locked }} disabled={locked}
          onPress={() => openFromList(() => {
            if (!checked && overdue.has(item.id)) setTouched(previous => previous.ids.includes(item.id) ? previous
              : { date: recording.date, ids: [...previous.ids, item.id] });
            recording.toggle(item.chore);
          })}
          style={({ pressed }) => [styles.row, !search && !item.featured && styles.choreRow, pressed && styles.pressed]}>
          <View style={[styles.recordCheck, checked && styles.recordChecked]}>{checked ? <Text style={styles.recordCheckmark}>✓</Text> : null}</View>
          <View style={styles.recordLabel}>
            <Text style={[styles.name, styles.choreName, styles.recordName]}>{item.chore.name}</Text>
            {status ? <Text style={styles.caption}>{status}</Text> : null}
          </View>
          {canUndo ? <Text style={styles.recordUndo}>取り消す</Text> : null}
        </Pressable>;
      }
      return item.kind === 'section' ? <View style={styles.frequentHeading}><SectionHeading title={item.id === 'overdue' ? '期限を過ぎた家事' : 'よく記録する家事'} level="subsection" /></View> : item.kind === 'chore'
      ? <Pressable accessibilityRole="button" accessibilityLabel={`${item.name}の説明を開く`} accessibilityState={{ disabled }} disabled={disabled} onPress={() => openFromList(() => {
        const target = laundryLookupForSearch(query);
        setLookup(target ? { id: item.id, target } : undefined);
        onOpen?.(item.id);
      })} style={({ pressed }) => [styles.row, !search && styles.choreRow, disabled && styles.disabled, pressed && styles.pressed]}>
        <Text style={[styles.name, styles.choreName]}>{item.name}</Text><Chevron />
      </Pressable> : <Pressable accessibilityRole="button" accessibilityLabel={`${item.name}、${item.count}件`}
        accessibilityState={{ expanded: item.expanded }}
        onPress={() => setExpanded(before => {
          const next = new Set(before);
          if (next.has(item.name)) next.delete(item.name); else next.add(item.name);
          return next;
        })} style={({ pressed }) => [styles.row, item.expanded && styles.openCategory, pressed && styles.pressed]}>
        <Text style={styles.name}>{item.name}</Text><Text style={styles.caption}>{item.count}件</Text><Chevron direction={item.expanded ? 'up' : 'down'} />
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
  recordCheck: { width: 23, height: 23, borderRadius: 6, borderWidth: 1.5, borderColor: palette.muted, alignItems: 'center', justifyContent: 'center' },
  recordChecked: { backgroundColor: palette.accent, borderColor: palette.accent },
  recordCheckmark: { ...typography.caption, color: palette.accentInk, fontWeight: '700' },
  recordUndo: { ...typography.caption, color: palette.accent },
});
