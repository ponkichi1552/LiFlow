import { useEffect, useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View, useColorScheme } from 'react-native';
import type { LayoutChangeEvent } from 'react-native';
import Animated, { ReduceMotion, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';

import { Chevron } from './chevron';
import { Card, palette, typography } from '@/components/planner-ui';
import { plannerColorsForScheme } from './planner-theme';

const DURATION = 140;

export function AccordionSection({ title, summary, summaryError = false, expanded, onToggle, children, plain = false, listRow = false, borderless = false, keepMounted = false }: {
  title: string;
  summary?: string;
  summaryError?: boolean;
  expanded: boolean;
  onToggle: () => void;
  children: ReactNode;
  plain?: boolean;
  listRow?: boolean;
  borderless?: boolean;
  keepMounted?: boolean;
}) {
  const height = useSharedValue(0);
  const colors = plannerColorsForScheme(useColorScheme());
  const [retainContent, setRetainContent] = useState(expanded);
  if (expanded && !retainContent) setRetainContent(true);
  const bodyStyle = useAnimatedStyle(() => ({
    height: withTiming(expanded ? height.value : 0, { duration: DURATION, reduceMotion: ReduceMotion.System }),
  }), [expanded]);
  const measureContent = (event: LayoutChangeEvent) => {
    height.value = event.nativeEvent.layout.height;
  };

  useEffect(() => {
    if (expanded || !retainContent || keepMounted) return;
    // Keep the body during collapse, then remove its controls from keyboard navigation too.
    const timeout = setTimeout(() => setRetainContent(false), DURATION);
    return () => clearTimeout(timeout);
  }, [expanded, keepMounted, retainContent]);

  return (
    <Card style={[styles.card, (plain || listRow || borderless) && styles.plain, listRow && [styles.listRow, { borderBottomColor: colors.border }], borderless && styles.borderless]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${title}を${expanded ? '閉じる' : '開く'}`}
        accessibilityValue={summary ? { text: summary } : undefined}
        accessibilityState={{ expanded }}
        onPress={onToggle}
        style={({ pressed }) => [styles.header, plain && !listRow && !borderless && { borderBottomWidth: 1, borderBottomColor: colors.border }, listRow && styles.listHeader, pressed && styles.pressed]}
      >
        <Text style={[styles.title, plain && styles.plainTitle, listRow && styles.listTitle, borderless && styles.borderlessTitle, summary && styles.titleWithSummary]}>{title}</Text>
        {summary ? <Text numberOfLines={1} ellipsizeMode="tail" style={[styles.summary, summaryError && styles.summaryError]}>{summary}</Text> : null}
        <Chevron direction={expanded ? 'up' : 'down'} />
      </Pressable>
      <Animated.View
        style={[styles.clip, bodyStyle]}
        pointerEvents={expanded ? 'auto' : 'none'}
        accessibilityElementsHidden={!expanded}
        importantForAccessibility={expanded ? 'auto' : 'no-hide-descendants'}
      >
        {expanded || retainContent || keepMounted ? (
          <View style={[styles.content, listRow && styles.listContent]} onLayout={measureContent}>
            {children}
          </View>
        ) : null}
      </Animated.View>
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { gap: 0, paddingVertical: 4, overflow: 'hidden' },
  plain: { borderWidth: 0, borderRadius: 0, paddingHorizontal: 0, backgroundColor: 'transparent' }, plainTitle: { ...typography.label, fontWeight: '600' },
  borderless: { paddingVertical: 0 },
  borderlessTitle: { ...typography.control, color: palette.accent, fontWeight: '600' },
  listRow: { paddingVertical: 0, borderBottomWidth: StyleSheet.hairlineWidth },
  listHeader: { minHeight: 54, paddingHorizontal: 15, paddingVertical: 11 },
  listTitle: { ...typography.body, fontWeight: '400' }, listContent: { paddingHorizontal: 15 },
  header: { minHeight: 46, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  pressed: { backgroundColor: palette.accentSoft, borderRadius: 8 },
  title: { ...typography.section, flex: 1, color: palette.ink, fontWeight: '700' },
  titleWithSummary: { flex: 0, maxWidth: '75%' },
  summary: { ...typography.caption, color: palette.muted, flex: 1, minWidth: 0, textAlign: 'right' },
  summaryError: { color: palette.warning },
  clip: { overflow: 'hidden', position: 'relative' },
  // Explicitly anchor the body. Yoga's automatic absolute position can move as the parent height changes.
  content: { position: 'absolute', top: 0, left: 0, right: 0, gap: 12, paddingTop: 8, paddingBottom: 10 },
});
