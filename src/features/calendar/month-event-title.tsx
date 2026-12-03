import { memo, useId, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { MONTH_EVENT_ROW_HEIGHT } from './month-density';
import { calendarMonthTitleText } from './month-title-text';

/** Keep native text proportions and fade only titles that extend past their cell. */
export const CalendarMonthEventTitle = memo(function CalendarMonthEventTitle({ title, color, backgroundColor, lines = 1, centerSingleLine = true, onOverflow }: {
  title: string; color: string; backgroundColor: string; lines?: 1 | 2; centerSingleLine?: boolean; onOverflow: (overflow: boolean) => void;
}) {
  return <CalendarEventPreviewTitle title={title} color={color} backgroundColor={backgroundColor} lines={lines}
    fontSize={10.5} lineHeight={MONTH_EVENT_ROW_HEIGHT} centerSingleLine={centerSingleLine} onOverflow={onOverflow} />;
});

export const CalendarEventPreviewTitle = memo(function CalendarEventPreviewTitle({ title, color, backgroundColor, lines, fontSize, lineHeight,
  centerSingleLine = false, centerVertically = false, fontScale, preScaled = false, crossedOut = false, onOverflow }: {
  title: string; color: string; backgroundColor: string; lines: number; fontSize: number; lineHeight: number;
  centerSingleLine?: boolean; centerVertically?: boolean; fontScale?: number; preScaled?: boolean; crossedOut?: boolean; onOverflow?: (overflow: boolean) => void;
}) {
  const gradient = `event-title-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const [measuredLines, setMeasuredLines] = useState(0);
  const scale = preScaled ? 1 : fontScale ?? 1;
  const textLayout = { fontSize: fontSize / scale, lineHeight: lineHeight / scale, includeFontPadding: fontScale === undefined };
  const wrappingText = calendarMonthTitleText(title, true);
  const fadeWidth = fontScale === undefined ? 12 : Math.min(12, fontSize);
  return <View style={[styles.clip, { height: lines * lineHeight }]}>
    {/* Measure overflow separately so ascenders from the extra line are never painted. */}
    <Text allowFontScaling={preScaled ? false : undefined} numberOfLines={lines + 1} ellipsizeMode="clip" textBreakStrategy="simple"
      aria-hidden importantForAccessibility="no-hide-descendants"
      onTextLayout={event => {
        setMeasuredLines(event.nativeEvent.lines.length);
        onOverflow?.(event.nativeEvent.lines.length > 1);
      }} style={[styles.text, textLayout, styles.visible, styles.measurement]}>
      {wrappingText}
    </Text>
    <Text allowFontScaling={preScaled ? false : undefined} numberOfLines={lines} ellipsizeMode="clip" textBreakStrategy="simple"
      accessibilityLabel={fontScale === undefined ? title : undefined} aria-hidden={fontScale !== undefined}
      style={[styles.text, textLayout, styles.visible, centerSingleLine && lines === 1 && measuredLines <= 1 && styles.center,
        centerVertically && measuredLines === 1 && { marginTop: (lines - 1) * lineHeight / 2 },
        crossedOut && styles.crossedOut, { color }]}>
      {wrappingText}
    </Text>
    {measuredLines > lines ? <View pointerEvents="none" accessible={false} style={[styles.fade, { top: (lines - 1) * lineHeight, width: fadeWidth, height: lineHeight }]}>
      <Svg width={fadeWidth} height={lineHeight} aria-hidden>
        <Defs><LinearGradient id={gradient} x1="0%" y1="0%" x2="100%" y2="0%">
          <Stop offset="0%" stopColor={backgroundColor} stopOpacity={0} />
          <Stop offset="100%" stopColor={backgroundColor} stopOpacity={1} />
        </LinearGradient></Defs>
        <Rect width={fadeWidth} height={lineHeight} fill={`url(#${gradient})`} />
      </Svg>
    </View> : null}
  </View>;
});

const styles = StyleSheet.create({
  clip: { flexShrink: 1, minWidth: 0, flexDirection: 'row', overflow: 'hidden', alignItems: 'flex-start' },
  text: { fontWeight: '600' },
  visible: { position: 'absolute', top: 0, left: 0, right: 0 },
  measurement: { opacity: 0 },
  crossedOut: { textDecorationLine: 'line-through' },
  center: { textAlign: 'center' },
  fade: { position: 'absolute', right: 0 },
});
