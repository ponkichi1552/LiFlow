import type { ComponentProps, PropsWithChildren, ReactNode } from 'react';
import { useContext, useLayoutEffect } from 'react';
import { router } from 'expo-router';
import { Pressable, ScrollView, StyleSheet, Text, View, useColorScheme } from 'react-native';
import type { StyleProp, TextStyle, ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { SafeAreaView } from '@/components/screen-safe-area';
import { typography } from './planner-typography';
import { WorkspaceContext } from '../contexts/workspace-context';
import { PlannerIssuesContext } from '../contexts/planner-issues-context';

import { palette } from './planner-colors';
import { Chevron } from './chevron';
import { finishStartupDisplay } from '../platform/diagnostics/startup-splash';
import { plannerColorsForScheme, plannerPressColorsForScheme } from './planner-theme';
import { NavigationSwipeExclusion, NavigationSwipeSurface } from './navigation-swipe-surface';

export { typography } from './planner-typography';
export { palette } from './planner-colors';
export const navigationHeaderMetrics = { paddingHorizontal: 18, paddingVertical: 6, minHeight: 60 } as const;
export const navigationActionText = { ...typography.subheading, fontWeight: '700' as const };

export function NavigationHeader({ children, style }: PropsWithChildren<{ style?: StyleProp<ViewStyle> }>) {
  return <View style={[styles.navigationHeader, style]}>{children}</View>;
}

export function PageNotices() {
  const workspace = useContext(WorkspaceContext);
  const issues = useContext(PlannerIssuesContext);
  const issueCount = workspace?.active?.groupId === issues?.groupId ? issues?.issueCount ?? 0 : 0;
  return <>
    {workspace?.error ? <Text accessibilityRole="alert" style={styles.workspaceError}>{workspace.error}</Text> : null}
    {issueCount > 0 ? <Pressable accessibilityRole="button" accessibilityLabel="共有データを確認する"
      onPress={() => router.push('/sharing')} style={styles.planningNotice}>
      <Text style={styles.planningNoticeText}>共有データに確認が必要な項目があります（{issueCount}件）。</Text>
      <ActionLabel label="内容を確認" style={styles.planningNoticeLink} color={palette.gold} />
    </Pressable> : null}
  </>;
}

export function Page({ children, contentStyle, keyboardAware = false, footer, header, headerStyle, footerHasTabBar = false, floatingFooter = false, startupReady = true, onEdgeBack, scrollProps }: PropsWithChildren<{ contentStyle?: object; keyboardAware?: boolean; footer?: ReactNode; header?: ReactNode; headerStyle?: StyleProp<ViewStyle>; footerHasTabBar?: boolean; floatingFooter?: boolean; startupReady?: boolean; onEdgeBack?: () => void; scrollProps?: Pick<ComponentProps<typeof ScrollView>, 'ref' | 'onScroll' | 'onScrollBeginDrag' | 'scrollEventThrottle' | 'bounces'> }>) {
  const insets = useSafeAreaInsets();
  useLayoutEffect(() => { if (startupReady) finishStartupDisplay(); }, [startupReady]);
  const page = (
    <SafeAreaView style={styles.safeArea} edges={['top']} onLayout={startupReady ? finishStartupDisplay : undefined}>
      {header ? <NavigationHeader style={headerStyle}>{header}</NavigationHeader> : null}
      <ScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets={keyboardAware}
        keyboardDismissMode={keyboardAware ? 'on-drag' : 'none'} contentContainerStyle={[styles.page, contentStyle]} {...scrollProps}>
        <PageNotices />
        {children}
      </ScrollView>
      {footer ? <View pointerEvents="box-none" style={floatingFooter ? { position: 'absolute', left: 0, right: 0, bottom: footerHasTabBar ? 0 : insets.bottom } : [styles.footer, { paddingBottom: footerHasTabBar ? 8 : Math.max(insets.bottom, 8) }]}>{footer}</View> : null}
    </SafeAreaView>
  );
  return onEdgeBack ? <NavigationSwipeExclusion style={styles.safeArea}>
    <NavigationSwipeSurface onPrevious={onEdgeBack}>{page}</NavigationSwipeSurface>
  </NavigationSwipeExclusion> : page;
}

export function ScreenHeading({ eyebrow, title, description }: { eyebrow?: string; title: string; description?: string }) {
  return (
    <View style={styles.heading}>
      {eyebrow ? <Text style={styles.eyebrow}>{eyebrow}</Text> : null}
      <Text accessibilityRole="header" style={styles.title}>{title}</Text>
      {description ? <Text style={styles.description}>{description}</Text> : null}
    </View>
  );
}

export function Card({ children, style }: PropsWithChildren<{ style?: object }>) {
  const colors = plannerColorsForScheme(useColorScheme());
  return <View style={[styles.card, { borderColor: colors.border, backgroundColor: colors.surface }, style]}>{children}</View>;
}

export function SectionHeading({ title, trailing, level = 'section' }: { title: string; trailing?: ReactNode; level?: 'section' | 'subsection' }) {
  return (
    <View style={styles.sectionHeading}>
      <Text accessibilityRole="header" style={[styles.sectionTitle, level === 'subsection' && styles.subsectionTitle]}>{title}</Text>
      {trailing}
    </View>
  );
}

export function BackButton({
  onPress,
  accessibilityLabel = '前の画面に戻る',
  disabled = false,
}: {
  onPress: () => void;
  accessibilityLabel?: string;
  disabled?: boolean;
}) {
  const colors = plannerColorsForScheme(useColorScheme());
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.backButton, pressed && !disabled && { backgroundColor: colors.accentSoft }]}>
      <Chevron direction="left" color={disabled ? colors.disabled : undefined} />
      <Text style={[styles.backText, { color: disabled ? colors.disabled : colors.accent }]}>戻る</Text>
    </Pressable>
  );
}

/** Link text uses the same arrow geometry as Back, disclosures and calendar navigation. */
export function ActionLabel({ label, style, color }: { label: string; style?: StyleProp<TextStyle>; color?: string }) {
  return <View style={styles.actionLabel}><Text style={[style, styles.actionLabelText, { color: color ?? palette.accent }]}>{label}</Text><Chevron color={color} /></View>;
}

export function AppButton({
  title,
  onPress,
  variant = 'primary',
  disabled = false,
  compact = false,
  accessibilityLabel,
  accessibilityState,
  style,
  fitTitle = false,
}: {
  title: string;
  onPress: () => void;
  variant?: 'primary' | 'secondary' | 'outline' | 'surface' | 'neutral' | 'quiet' | 'danger' | 'dangerText';
  disabled?: boolean;
  compact?: boolean;
  accessibilityLabel?: string;
  accessibilityState?: import('react-native').AccessibilityState;
  style?: StyleProp<ViewStyle>;
  fitTitle?: boolean;
}) {
  const scheme = useColorScheme();
  const colors = plannerColorsForScheme(scheme);
  const pressColors = plannerPressColorsForScheme(scheme);
  const textOnly = variant === 'quiet' || variant === 'dangerText';
  const destructive = variant === 'danger' || variant === 'dangerText';
  const textColor = disabled ? colors.disabled : destructive ? colors.warning
    : variant === 'primary' ? colors.accentInk : variant === 'neutral' ? colors.ink : colors.accent;
  const pressedBackground = variant === 'primary' ? pressColors.primary : variant === 'danger' ? pressColors.warning
    : destructive ? colors.warningSoft : textOnly || variant === 'neutral' ? colors.accentSoft : pressColors.tinted;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ ...accessibilityState, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        compact && styles.buttonCompact,
        styles[`button_${variant}`],
        style,
        (variant === 'secondary' || variant === 'outline' || variant === 'surface') && { borderColor: colors.accent, backgroundColor: colors.accentSoft },
        variant === 'neutral' && { borderColor: colors.inputBorder, backgroundColor: colors.surface },
        disabled && { backgroundColor: textOnly ? 'transparent' : colors.surface, borderColor: colors.border, ...(!textOnly ? { borderWidth: 1 } : {}) },
        pressed && !disabled && { backgroundColor: pressedBackground },
      ]}>
      {title === '‹' || title === '›' ? <Chevron direction={title === '‹' ? 'left' : 'right'} color={textColor} />
        : <Text numberOfLines={fitTitle ? 1 : undefined} adjustsFontSizeToFit={fitTitle}
          style={[styles.buttonText, compact && styles.buttonTextCompact, styles[`buttonText_${variant}`], { color: textColor }]}>{title}</Text>}
    </Pressable>
  );
}

export function ChoiceChip({
  label,
  selected,
  onPress,
  disabled = false,
  compact = false,
  tone = 'accent',
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
  disabled?: boolean;
  compact?: boolean;
  tone?: 'accent' | 'quiet';
}) {
  const scheme = useColorScheme();
  const colors = plannerColorsForScheme(scheme);
  const quiet = tone === 'quiet' && !selected;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.chip, compact && styles.chipCompact, { borderColor: disabled || quiet ? colors.inputBorder : colors.accent,
        backgroundColor: selected ? disabled ? colors.elevated : colors.accentSoft : colors.surface },
        pressed && !disabled && { backgroundColor: selected ? plannerPressColorsForScheme(scheme).tinted : colors.accentSoft }]}>
      <Text style={[styles.chipText, { color: disabled ? colors.disabled : quiet ? colors.ink : colors.accent }, selected && { fontWeight: '700' }]}>{label}</Text>
    </Pressable>
  );
}

export function StatusBadge({ status }: { status: string }) {
  const label = status === 'overdue'
    ? '超過'
    : status === 'inWindow'
      ? '実施期間中'
      : status === 'initialPending'
        ? '初回の予定'
        : 'これから';
  const isOverdue = status === 'overdue';
  return (
    <View style={[styles.badge, isOverdue && styles.badgeWarning]}>
      <Text style={[styles.badgeText, isOverdue && styles.badgeTextWarning]}>{label}</Text>
    </View>
  );
}

export function MutedText({ children }: PropsWithChildren) {
  return <Text style={styles.mutedText}>{children}</Text>;
}

const styles = StyleSheet.create({
  navigationHeader: { ...navigationHeaderMetrics, backgroundColor: palette.background },
  actionLabel: { flexDirection: 'row', alignItems: 'center', gap: 3, flexShrink: 1 },
  actionLabelText: { flexShrink: 1 },
  workspaceError: { ...typography.caption, color: palette.warning },
  planningNotice: { padding: 12, gap: 4, borderRadius: 12, backgroundColor: palette.goldSoft, minHeight: 48 },
  planningNoticeText: { ...typography.label, color: palette.ink },
  planningNoticeLink: { ...typography.label, color: palette.gold, fontWeight: '700' },
  safeArea: { flex: 1, backgroundColor: palette.background },
  footer: { paddingHorizontal: 20, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: palette.border, backgroundColor: palette.surface },
  page: { width: '100%', maxWidth: 820, alignSelf: 'center', paddingHorizontal: 20, paddingTop: 18, paddingBottom: 36, gap: 12 },
  heading: { gap: 5, marginBottom: 2 },
  eyebrow: { ...typography.caption, color: palette.accent, fontWeight: '700', letterSpacing: 1.4 },
  title: { ...typography.title, color: palette.ink, fontWeight: '700' },
  description: { ...typography.body, color: palette.muted },
  card: { backgroundColor: palette.surface, borderRadius: 16, borderWidth: 1, borderColor: palette.border, padding: 14, gap: 10 },
  sectionHeading: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', columnGap: 12, rowGap: 4, marginTop: 2 },
  sectionTitle: { ...typography.section, color: palette.ink, fontWeight: '700', flexShrink: 1 },
  subsectionTitle: { ...typography.control },
  backButton: { alignSelf: 'flex-start', minHeight: 48, flexDirection: 'row', alignItems: 'center', paddingRight: 20, gap: 2, borderRadius: 10 },
  backIcon: { width: 20, height: 24, alignItems: 'center', justifyContent: 'center' },
  backChevron: { width: 11, height: 11, borderLeftWidth: 2.5, borderBottomWidth: 2.5, borderColor: palette.accent, transform: [{ rotate: '45deg' }] },
  backText: { ...navigationActionText, color: palette.accent },
  button: { minHeight: 48, borderRadius: 14, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 18, paddingVertical: 10 },
  buttonCompact: { minHeight: 44, paddingHorizontal: 13, paddingVertical: 8, borderRadius: 12 },
  button_primary: { backgroundColor: palette.accent },
  button_secondary: { backgroundColor: palette.accentSoft },
  button_outline: { borderWidth: 1 },
  button_surface: {},
  button_neutral: { borderWidth: 1 },
  button_quiet: { backgroundColor: 'transparent' },
  button_danger: { backgroundColor: palette.warningSoft },
  button_dangerText: { backgroundColor: 'transparent' },
  buttonText: { ...typography.control, fontWeight: '700', textAlign: 'center' },
  buttonTextCompact: { ...typography.label },
  buttonText_primary: { color: palette.accentInk },
  buttonText_secondary: { color: palette.accent },
  buttonText_outline: { fontWeight: '500' },
  buttonText_surface: { fontWeight: '500' },
  buttonText_neutral: { fontWeight: '500' },
  buttonText_quiet: { color: palette.muted },
  buttonText_danger: { color: palette.warning },
  buttonText_dangerText: { color: palette.warning, fontWeight: '500' },
  chip: { minHeight: 44, borderRadius: 999, borderWidth: 1, borderColor: palette.border, backgroundColor: palette.surface, paddingHorizontal: 14, paddingVertical: 8, alignItems: 'center', justifyContent: 'center' },
  chipSelected: { borderColor: palette.accent, backgroundColor: palette.accentSoft },
  chipCompact: { minWidth: 44, paddingHorizontal: 9 },
  chipText: { ...typography.label, color: palette.muted, fontWeight: '600', textAlign: 'center' },
  chipTextSelected: { color: palette.accent, fontWeight: '700' },
  badge: { alignSelf: 'flex-start', borderRadius: 999, paddingHorizontal: 9, paddingVertical: 5, backgroundColor: palette.accentSoft },
  badgeWarning: { backgroundColor: palette.warningSoft },
  badgeText: { ...typography.caption, color: palette.accent, fontWeight: '700' },
  badgeTextWarning: { color: palette.warning },
  mutedText: { ...typography.caption, color: palette.muted },
});
