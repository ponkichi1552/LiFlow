import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { router, useFocusEffect, useNavigation } from 'expo-router';
import { FlatList, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { SearchField } from '../../components/search-field';
import { SettingsSegments } from '../../components/settings-controls';
import { Chevron } from '../../components/chevron';
import { GroupIcon, PersonIcon } from '../../components/group-icon';
import { AppButton, ScreenHeading, palette, typography } from '../../components/planner-ui';
import { usePlannerBorderStyles } from '../../components/use-planner-border-styles';
import { applianceDisplayName, appliancePrimaryName, applianceSecondaryLabel } from './display-name';

export type ApplianceAudience = 'personal' | 'shared';
export interface ApplianceLibraryItem {
  id: string; source: ApplianceAudience; displayName: string; manufacturer: string | null; modelNumber: string | null;
  category?: string; productName?: string | null; analysis?: { tasks?: readonly { name?: unknown }[] };
  copyGroupId?: string;
}

const sourceOptions = [{ id: 'all', label: 'すべて' }, { id: 'personal', label: '個人' }, { id: 'shared', label: '共有' }] as const;
const normalizeSearch = (value: string) => value.normalize('NFKC').trim().toLowerCase();

function DeviceManualAction({ prominent = false }: { prominent?: boolean }) {
  const [status, setStatus] = useState<'idle' | 'opening' | 'failed'>('idle');
  const active = useRef<object | null>(null);
  useFocusEffect(useCallback(() => {
    setStatus('idle');
    return () => { active.current = null; };
  }, []));
  const open = async () => {
    if (active.current) return;
    const attempt = {};
    active.current = attempt;
    const isCurrent = () => active.current === attempt;
    setStatus('opening');
    try {
      const { openDeviceManual } = await import('../../platform/appliance-care/manual-viewer');
      await openDeviceManual(isCurrent);
      if (isCurrent()) setStatus('idle');
    } catch {
      if (isCurrent()) setStatus('failed');
    } finally {
      if (isCurrent()) active.current = null;
    }
  };
  return <>
    {status === 'failed' ? <Text accessibilityRole="alert" style={baseStyles.previewError}>PDFを開けませんでした。端末で読めるPDFと閲覧アプリを確認してください。</Text> : null}
    <AppButton variant={prominent ? 'primary' : 'quiet'} compact title={status === 'opening' ? 'PDFを開いています…' : '端末の説明書を開く'}
      disabled={status === 'opening'} onPress={open} />
  </>;
}

/** One add flow. A joined group receives the same saved appliance, not another paid analysis. */
export function ApplianceLibrary({ items, joined = false, personalReady = true, showPersonalUnavailable = true, sharedReady = true, busy = false, hasAnalysis = false, analysisPending = false, analysisAvailable = true, allowDeviceManual = false, header, footer, onOpen, onAdd }: {
  items: ApplianceLibraryItem[]; joined?: boolean; personalReady?: boolean; showPersonalUnavailable?: boolean; sharedReady?: boolean; busy?: boolean;
  hasAnalysis?: boolean; analysisPending?: boolean; analysisAvailable?: boolean; allowDeviceManual?: boolean; header?: ReactNode; footer?: ReactNode;
  onOpen: (source: ApplianceAudience, id: string) => void; onAdd: (source: ApplianceAudience) => void;
}) {
  const styles = usePlannerBorderStyles(baseStyles);
  const deviceCanPick = allowDeviceManual && (Platform.OS === 'ios' || Platform.OS === 'android');
  const empty = personalReady && sharedReady && !items.length && !hasAnalysis && !analysisPending;
  const manualNearTitle = deviceCanPick && !analysisAvailable;
  const hasBothSources = joined && items.some(item => item.source === 'shared') && items.some(item => item.source === 'personal');
  const [source, setSource] = useState<ApplianceAudience | 'all'>('all');
  const [query, setQuery] = useState('');
  const searchable = items.length > 1;
  const activeSource = hasBothSources ? source : 'all';
  const searchText = searchable ? normalizeSearch(query) : '';
  const searching = searchText.length > 0;
  const sourceItems = useMemo(() => activeSource === 'all' ? items : items.filter(item => item.source === activeSource),
    [activeSource, items]);
  const searchIndex = useMemo(() => searching ? sourceItems.map(item => normalizeSearch([
    item.displayName, appliancePrimaryName(item, item.displayName), item.productName, item.manufacturer, item.modelNumber,
  ].filter(Boolean).join(' '))) : undefined, [searching, sourceItems]);
  const visibleItems = useMemo(() => {
    if (!searchIndex) return sourceItems;
    const terms = searchText.split(/\s+/u);
    return sourceItems.filter((_, index) => terms.every(term => searchIndex[index].includes(term)));
  }, [searchIndex, searchText, sourceItems]);
  const continuing = useRef(false);
  const navigation = useNavigation();
  useEffect(() => navigation.addListener('focus', () => { continuing.current = false; }), [navigation]);
  const addButton = analysisAvailable ? <AppButton title={joined ? '共有家電を追加' : '家電を追加'} disabled={busy} onPress={() => {
    if (continuing.current || busy) return;
    continuing.current = true;
    try { onAdd(joined ? 'shared' : 'personal'); }
    catch (cause) { continuing.current = false; throw cause; }
  }} /> : null;
  return <View style={styles.root}>
    <FlatList data={visibleItems} keyboardShouldPersistTaps="handled" keyExtractor={item => `${item.source}:${item.id}`} initialNumToRender={10}
      contentContainerStyle={styles.list}
      ListHeaderComponent={<View style={styles.heading}>
        <View style={styles.titleRow}><ScreenHeading title="家電一覧" />
          {!analysisAvailable ? <AppButton title="家電の使い方" variant="quiet" compact
            onPress={() => router.push({ pathname: '/help', params: { section: '家電の登録とお手入れ' } })} /> : null}
        </View>
        {manualNearTitle ? <DeviceManualAction prominent={empty} /> : null}
        {empty ? addButton : null}
        {header}
        {!personalReady && showPersonalUnavailable ? <Text accessibilityLiveRegion="polite" style={styles.caption}>個人の家電は未取得です。</Text> : null}
        {!analysisAvailable && !empty && (items.length || hasAnalysis) ? <Text style={styles.caption}>{items.length ? 'PDFからの追加は利用できません。登録済みの家電は開けます。' : 'このアプリではPDFから家電を追加できません。'}</Text> : null}
        {hasBothSources ? <SettingsSegments<ApplianceAudience | 'all'> options={sourceOptions} value={activeSource} onValueChange={setSource} fullWidth /> : null}
        {searchable ? <SearchField value={query} onChangeText={setQuery} accessibilityLabel="家電を検索" placeholder="名前・置き場所・型番で検索" /> : null}
      </View>}
      ListEmptyComponent={empty ? <View style={styles.empty}>
        <Text style={manualNearTitle ? styles.caption : styles.body}>登録した家電はありません。</Text>
        {!analysisAvailable ? <Text style={styles.caption}>{manualNearTitle ? 'この環境ではPDFの閲覧のみ可能です。' : 'このアプリではPDFから家電を追加できません。'}</Text> : null}
      </View> : searchText ? <Text accessibilityLiveRegion="polite" style={styles.caption}>一致する家電はありません。</Text> : undefined}
      renderItem={({ item }) => {
        const primary = appliancePrimaryName(item, item.displayName);
        const savedLabel = applianceSecondaryLabel(primary, [item.displayName]);
        const secondary = savedLabel || applianceSecondaryLabel(primary,
          item.productName ? [applianceDisplayName({ ...item, productName: item.productName })] : [item.manufacturer, item.modelNumber]);
        return <Pressable accessibilityRole="button"
        accessibilityLabel={`${primary === item.displayName ? primary : `${primary}、${item.displayName}`}のお手入れを開く（${item.source === 'shared' ? 'グループ' : '個人'}）`}
        onPress={() => onOpen(item.source, item.id)} style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
        <View pointerEvents="none" style={styles.copy}>
          <Text style={styles.name}>{primary}</Text>
          {secondary ? <Text style={styles.caption}>{secondary}</Text> : null}</View>
        {hasBothSources ? item.source === 'personal' ? <PersonIcon size={16} /> : <GroupIcon size={18} /> : null}
        <Chevron />
      </Pressable>; }}
      ListFooterComponent={footer ? <>{footer}</> : undefined} />
    {(deviceCanPick && !manualNearTitle) || (analysisAvailable && !empty) ? <View style={styles.add}>
      {deviceCanPick && !manualNearTitle ? <DeviceManualAction /> : null}
      {!empty ? addButton : null}
    </View> : null}
  </View>;
}

const baseStyles = StyleSheet.create({
  root: { flex: 1, backgroundColor: palette.background }, list: { paddingHorizontal: 18, paddingBottom: 24 }, heading: { gap: 12, paddingTop: 18, paddingBottom: 12 },
  titleRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 6 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 50, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: palette.border },
  copy: { flex: 1, minWidth: 0, gap: 4 }, name: { ...typography.control, fontWeight: '600', color: palette.ink },
  body: { ...typography.body, color: palette.ink }, caption: { ...typography.caption, color: palette.muted, flexShrink: 1 }, pressed: { opacity: 0.75 },
  empty: { gap: 6, paddingVertical: 12 },
  add: { padding: 12, gap: 4, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: palette.border },
  previewError: { ...typography.caption, color: palette.warning },
});
