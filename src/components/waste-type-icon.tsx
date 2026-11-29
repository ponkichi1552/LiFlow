import { SymbolView } from 'expo-symbols';
import type { SymbolViewProps } from 'expo-symbols';
import type { ReactNode } from 'react';
import { StyleSheet, Text, View, useColorScheme } from 'react-native';
import type { ColorValue } from 'react-native';
import Svg, { Ellipse, G, Line, Path } from 'react-native-svg';
import { calendarWasteLabel, wasteTypeColor, wasteTypeIcon } from '../features/waste/type-appearance';
import type { WasteIconKind } from '../features/waste/type-appearance';
import { typography } from './planner-typography';

const symbols: Partial<Record<WasteIconKind, SymbolViewProps['name']>> = {
  fire: { ios: 'flame', android: 'local_fire_department' }, paper: { ios: 'doc.text', android: 'description' },
  box: { ios: 'shippingbox', android: 'inventory_2' }, recycle: { ios: 'arrow.3.trianglepath', android: 'recycling' },
  battery: { ios: 'battery.100', android: 'battery_full' }, appliance: { ios: 'powerplug', android: 'electrical_services' },
  bulky: { ios: 'sofa', android: 'chair' }, plant: { ios: 'leaf', android: 'eco' },
  food: { ios: 'carrot', android: 'nutrition' }, hazard: { ios: 'exclamationmark.triangle', android: 'warning' },
  oil: { ios: 'drop', android: 'water_drop' }, trash: { ios: 'trash', android: 'delete_outline' },
  clothing: { ios: 'tshirt', android: 'checkroom' },
};

function Bottle() {
  return <><Path d="M9 2h6v3h-1v3.2c0 1.4 4 2.4 4 5V20a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2v-6.8c0-2.6 4-3.6 4-5V5H9V2Z" /><Line x1="10" y1="16" x2="14" y2="16" /></>;
}
function Can() {
  return <><Ellipse cx="12" cy="4.5" rx="6" ry="2.5" /><Path d="M6 4.5v15c0 3.3 12 3.3 12 0v-15M6 18.5c0 3.3 12 3.3 12 0" /><Line x1="10" y1="4.5" x2="14" y2="4.5" /></>;
}
const drawings: Partial<Record<WasteIconKind, () => ReactNode>> = {
  bottle: Bottle,
  can: Can,
  bottleCan: () => <>
    <G transform="translate(-1 0) scale(.72 1)"><Bottle /></G>
    <G transform="translate(10 7) scale(.57 .66)"><Can /></G>
  </>,
  petBottle: () => <>
    <Path d="M9 2h6v3l-1 1v2c0 1 4 2 4 4v7c0 1.5-1 3-3 3h-1l-2-1-2 1H9c-2 0-3-1.5-3-3v-7c0-2 4-3 4-4V6L9 5V2Z" />
    <Path d="M8.5 12h7M8 15h8M8.5 18h7M10 5h4" />
  </>,
  ceramicGlass: () => <Path d="M2 12h13c-.5 4-2.8 6.5-6.5 6.5S2.5 16 2 12zm4.5 6.5v1.8h4v-1.8M17 4l-1 7.5 6 2.5-2.5-5 1-3z" />,
  metal: () => <Path d="M3.2 7.8a5.3 5.3 0 1 0 7.5 7.5 5.3 5.3 0 0 0-7.5-7.5zm7.6 0 9-4.2 1 2.2-8.7 5M4.3 12a3.1 3.1 0 0 0 2.9 2.7" />,
  tube: () => <Path d="M4 9.5h16v5H4zm0 1.5H2m2 2H2m18-2h2m-2 2h2M7 9.5v5m10-5v5" />,
  sprayCan: () => <Path d="M6 8.5h8a2 2 0 0 1 2 2V21H4V10.5a2 2 0 0 1 2-2zm1.5 0V4h5v4.5m0-3 4-.5m2-1 3-1.5m-3 3.5 3 .5" />,
  foamTray: () => <Path d="M4 5h16l2 9-2.5 4H4.5L2 14zm-2 9h20M6 8h12l.8 3H5.2z" />,
  carton: () => <Path d="M7 3h9v3l3 5v10H5V11l2-5zm0 3h9M5 11h14m-6-5 2 5v10M8 15h3" />,
};

/** Shape, label and color carry the same identity on both mobile platforms. */
export function WasteTypeIcon({ label, size = 20, color: supplied }: { label: string; size?: number; color?: ColorValue }) {
  const scheme = useColorScheme();
  const color = supplied ?? wasteTypeColor(label, scheme === 'dark' ? 'dark' : 'light');
  const kind = wasteTypeIcon(label);
  const Drawing = drawings[kind];
  if (!Drawing) return <SymbolView
    name={symbols[kind] ?? symbols.trash!} size={size} tintColor={color} weight="regular" aria-hidden style={{ width: size, height: size }} />;
  return <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={size <= 12 ? 2 : 1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <Drawing />
  </Svg>;
}

export function WasteTypeLabel({ label, compact = true, singleLine = false, size = singleLine ? 11 : 16 }: {
  label: string; compact?: boolean; singleLine?: boolean; size?: number;
}) {
  const scheme = useColorScheme();
  const color = wasteTypeColor(label, scheme === 'dark' ? 'dark' : 'light');
  return <View style={[styles.label, singleLine && styles.singleLine]}><WasteTypeIcon label={label} size={size} color={color} />
    <Text numberOfLines={singleLine ? 1 : compact ? 2 : undefined} adjustsFontSizeToFit={singleLine} minimumFontScale={singleLine ? .88 : undefined}
      accessibilityLabel={compact ? label : undefined} style={[styles.text, singleLine && styles.narrowText, { color }]}>
      {compact ? calendarWasteLabel(label, singleLine) : label}
    </Text>
  </View>;
}

export function CalendarCollectionLabels({ labels, narrow = false, compact = true }: {
  labels: readonly string[]; narrow?: boolean; compact?: boolean;
}) {
  if (!labels.length) return null;
  return <View style={[styles.calendarLabels, narrow && styles.columnLabels]}>{[...new Set(labels)].map(label =>
    <WasteTypeLabel key={label} label={label} compact={compact} singleLine={narrow} size={narrow ? undefined : 14} />)}
  </View>;
}

const styles = StyleSheet.create({
  label: { flexDirection: 'row', alignItems: 'center', gap: 3, maxWidth: '100%' },
  singleLine: { gap: 1, minWidth: 0 },
  text: { ...typography.calendarLabel, flexShrink: 1, fontWeight: '500' },
  calendarLabels: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', alignItems: 'center', columnGap: 4, rowGap: 1, maxWidth: '100%' },
  columnLabels: { alignSelf: 'stretch' },
  narrowText: { fontSize: 10, lineHeight: 14, minWidth: 0 },
});
