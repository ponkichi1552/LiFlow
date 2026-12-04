import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { BackHandler, Modal, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions, type PressableProps } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { SymbolView } from 'expo-symbols';

import { palette, typography } from '../../components/planner-ui';
import { usePlannerBorderStyles } from '../../components/use-planner-border-styles';
import { formatJapaneseDate } from '../../domain/scheduling/local-date';
import type { LocalDate } from '../../domain/shared/types';
import type { CalendarHelpHost, CalendarHelpRect } from './help-targets';

export interface MonthChoreAnchor {
  day: LocalDate;
  host?: CalendarHelpHost;
  touch?: { x: number; y: number };
}

export function MonthChoreCount({ day, label, active, children, onOpen, style }: {
  day: LocalDate; label: string; active: boolean; children: ReactNode; onOpen(anchor: MonthChoreAnchor): void; style?: PressableProps['style'];
}) {
  const host = useRef<ComponentRef<typeof View>>(null);
  return <Pressable ref={host} accessibilityRole="button" accessibilityLabel={`${formatJapaneseDate(day, { year: true })}の家事一覧`}
    accessibilityValue={{ text: label }} accessibilityState={{ expanded: active }} hitSlop={{ top: 2, bottom: 2 }}
    style={style ?? (({ pressed }) => [baseStyles.count, (active || pressed) && baseStyles.countActive])} onPress={event => {
      const touch = event?.nativeEvent;
      onOpen({ day, host: host.current ?? undefined, touch: touch && Number.isFinite(touch.pageX) && Number.isFinite(touch.pageY) ? { x: touch.pageX, y: touch.pageY } : undefined });
    }}>{children}</Pressable>;
}

export function monthChorePlacement(width: number, height: number, insets: { left: number; right: number; top: number; bottom: number },
  rect: CalendarHelpRect, rows: number, fontScale: number) {
  const margin = 8, gap = 7;
  const minX = insets.left + margin, right = width - insets.right - margin;
  const minY = insets.top + margin, bottom = height - insets.bottom - margin;
  const cardWidth = Math.max(0, Math.min(280 * Math.max(1, fontScale), right - minX));
  const targetX = rect.x + rect.width / 2;
  const left = Math.max(minX, Math.min(right - cardWidth, targetX - cardWidth / 2));
  const targetTop = Math.max(minY, Math.min(bottom, rect.y));
  const targetBottom = Math.max(minY, Math.min(bottom, rect.y + rect.height));
  const below = Math.max(0, bottom - targetBottom - gap), above = Math.max(0, targetTop - minY - gap);
  const preferred = Math.min(340 * fontScale, 54 * fontScale + Math.max(1, rows) * 40 * fontScale);
  const opensBelow = below >= preferred || below >= above;
  return { left, width: cardWidth, maxHeight: Math.min(340 * Math.max(1, fontScale), opensBelow ? below : above),
    ...(opensBelow ? { top: targetBottom + gap } : { bottom: height - targetTop + gap }),
    opensBelow, arrowX: Math.max(10, Math.min(cardWidth - 18, targetX - left - 4)) };
}

export function MonthChoreRows({ rows }: {
  rows: readonly { key: string; name: string; source?: 'personal' | 'shared'; completed?: boolean }[];
}) {
  const styles = usePlannerBorderStyles(baseStyles);
  const mixed = rows.some(row => row.source === 'personal') && rows.some(row => row.source === 'shared');
  return <>{rows.map((row, index) => {
    const source = mixed && row.source ? (row.source === 'shared' ? '共有' : '個人') : undefined;
    const status = row.completed === undefined ? undefined : (row.completed ? '完了' : '未完了');
    return <View key={row.key} accessible accessibilityLabel={[row.name, source, status].filter(Boolean).join('、')}
      style={[styles.row, index > 0 && styles.divider]}>
      <View style={styles.rowDescription}>
        <Text style={styles.name}>{row.name}</Text>
        {source ? <Text style={styles.source}>{source}</Text> : null}
      </View>
      {status ? <Text style={[styles.rowStatus, row.completed && styles.completedStatus]}>{status}</Text> : null}
    </View>;
  })}</>;
}

const containedInsets = { left: 0, right: 0, top: 0, bottom: 0 };

export function MonthChorePopover({ anchor, count, status, children, onClose, inline = false }: {
  anchor: MonthChoreAnchor; count: number; status?: string; children: ReactNode; onClose(): void; inline?: boolean;
}) {
  const styles = usePlannerBorderStyles(baseStyles);
  const { width, height, fontScale } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const origin = useRef<ComponentRef<typeof View>>(null);
  const [rect, setRect] = useState<CalendarHelpRect | null>(null);
  const [size, setSize] = useState({ width, height });
  const measurement = useRef({ id: 0 });
  const measureAnchor = useCallback(() => {
    const request = ++measurement.current.id;
    const host = anchor.host;
    if (!host) return;
    origin.current?.measureInWindow((ox, oy) => {
      host.measureInWindow((x, y, width, height) => {
        if (measurement.current.id === request && width > 0 && height > 0)
          setRect({ x: x - ox, y: y - oy, width, height });
      });
    });
  }, [anchor]);
  useLayoutEffect(() => {
    const sequence = measurement.current;
    measureAnchor();
    return () => { sequence.id++; };
  }, [measureAnchor, width, height]);
  useEffect(() => {
    if (!inline) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => { onClose(); return true; });
    return () => subscription.remove();
  }, [inline, onClose]);
  const target = rect ?? { x: anchor.touch?.x ?? size.width / 2, y: anchor.touch?.y ?? size.height / 2, width: 0, height: 0 };
  const { arrowX, opensBelow, ...placement } = monthChorePlacement(size.width, size.height, inline ? containedInsets : insets, target, count, fontScale);
  const countBand = inline && rect ? { top: Math.max(0, rect.y), bottom: Math.min(size.height, rect.y + rect.height) } : null;
  const content = <View ref={origin} collapsable={false} pointerEvents="box-none" testID={inline ? 'calendar-week-chore-popover' : undefined}
    style={inline ? StyleSheet.absoluteFill : styles.overlay} onLayout={event => {
      measureAnchor();
      const { width, height } = event.nativeEvent.layout;
      setSize(current => current.width === width && current.height === height ? current : { width, height });
    }}>
      <Pressable accessible={false} importantForAccessibility="no" testID="month-chores-outside"
        style={[StyleSheet.absoluteFill, countBand && { bottom: undefined, height: countBand.top }]} onPress={onClose} />
      {countBand ? <Pressable accessible={false} importantForAccessibility="no" testID="calendar-week-chores-below"
        style={[StyleSheet.absoluteFill, { top: countBand.bottom }]} onPress={onClose} /> : null}
      <View style={[styles.position, placement]} accessibilityViewIsModal onAccessibilityEscape={onClose}>
        <View pointerEvents="none" style={[styles.arrow, { left: arrowX }, opensBelow ? styles.arrowUp : styles.arrowDown]} />
        <View style={styles.card}>
          <View style={styles.header}>
            <Text accessibilityRole="header" style={styles.title}>{formatJapaneseDate(anchor.day, { weekday: true })}の家事</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="家事一覧を閉じる" onPress={onClose} style={({ pressed }) => [styles.close, pressed && styles.pressed]}>
              <SymbolView name={{ ios: 'xmark', android: 'close' }} size={17} tintColor={palette.muted} />
            </Pressable>
          </View>
          <ScrollView testID="calendar-chore-popover-rows" bounces={false} overScrollMode="never" style={styles.scroll} contentContainerStyle={styles.content}>
            {children}
            {status ? <Text accessibilityLiveRegion="polite" style={styles.status}>{status}</Text> : null}
          </ScrollView>
        </View>
      </View>
    </View>;
  if (inline) return content;
  return <Modal transparent presentationStyle="overFullScreen" animationType="none" statusBarTranslucent navigationBarTranslucent onShow={measureAnchor} onRequestClose={onClose}>
    {content}
  </Modal>;
}
const baseStyles = StyleSheet.create({
  count: { marginTop: 'auto', alignItems: 'center', flexShrink: 0, backgroundColor: palette.accentSoft, borderRadius: 4 },
  countActive: { opacity: 0.75 }, overlay: { flex: 1 }, position: { position: 'absolute', boxShadow: '0 3px 12px #00000030' },
  arrow: { position: 'absolute', width: 10, height: 10, transform: [{ rotate: '45deg' }], borderColor: palette.border, backgroundColor: palette.surface },
  arrowUp: { top: -5, borderLeftWidth: 1, borderTopWidth: 1 }, arrowDown: { bottom: -5, borderBottomWidth: 1, borderRightWidth: 1 },
  card: { flexShrink: 1, backgroundColor: palette.surface, borderWidth: 1, borderColor: palette.border, borderRadius: 12, overflow: 'hidden' },
  header: { flexShrink: 0, flexDirection: 'row', alignItems: 'center', paddingLeft: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: palette.border },
  title: { ...typography.label, flex: 1, color: palette.ink, fontWeight: '600' },
  close: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }, pressed: { backgroundColor: palette.accentSoft },
  scroll: { flexShrink: 1 }, content: { paddingHorizontal: 12, paddingVertical: 2 },
  row: { minHeight: 36, paddingVertical: 7, alignItems: 'center', flexDirection: 'row', gap: 8 },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.border },
  rowDescription: { flex: 1, minWidth: 0, gap: 2 }, name: { ...typography.label, color: palette.ink },
  rowStatus: { ...typography.caption, color: palette.muted, flexShrink: 0 },
  completedStatus: { color: palette.accent, fontWeight: '600' },
  source: { ...typography.caption, color: palette.muted }, status: { ...typography.caption, color: palette.muted, paddingVertical: 8 },
});
