import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Path, Rect, Text as SvgText } from 'react-native-svg';

import { AccordionSection } from '@/components/accordion-section';
import { palette, typography } from '@/components/planner-ui';

import { laundryMaterials as materials, laundrySymbols as symbols } from './laundry-care-reference-data';

import type { LaundryLookup } from './guide-search';

type SymbolKind = typeof symbols[number][0];

function CareSymbol({ kind }: { kind: SymbolKind }) {
  const stroke = palette.ink;
  const line = { stroke, strokeWidth: 1.5, fill: 'none', strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
  const tub = <Path d="M4 9l3 15h18l3-15M6 13q3-3 6 0t6 0t7 0" {...line} />;
  const cross = <Path d="M5 5l22 22M27 5L5 27" {...line} />;
  const square = <Rect x="6" y="6" width="20" height="20" {...line} />;
  const dryer = <>{square}<Circle cx="16" cy="16" r="8" {...line} /></>;
  const iron = <Path d="M4 22q3-8 12-9h11l2 9zM14 9h12l1 4" {...line} />;

  return <Svg width={32} height={32} viewBox="0 0 32 32" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
    {kind === 'wash' ? <>{tub}<SvgText x="16" y="21" fontSize="8" textAnchor="middle" fill={stroke}>40</SvgText><Path d="M8 28h16" {...line} /></> : null}
    {kind === 'hand' ? <>
      <Path d="M4 9l3 15h18l3-15M6 13q2-2 5-1m13 1 2-1M8 28h16" {...line} />
      <Path d="M17 3l6 5-2 3-1 7q-1 2-2 0l1-6-2 7q-1 2-2 0l1-7-2 6q-1 2-2 0l1-7-2 3q-2 1-2-1l3-5z" {...line} />
    </> : null}
    {kind === 'noWash' ? <>{tub}{cross}</> : null}
    {kind === 'bleach' ? <Path d="M16 5L28 26H4ZM10 23l9-12m-5 12 7-9" {...line} /> : null}
    {kind === 'dry' ? <>{dryer}<Circle cx="16" cy="16" r="1.5" fill={stroke} /></> : null}
    {kind === 'noDry' ? <>{dryer}{cross}</> : null}
    {kind === 'line' ? <>{square}<Path d="M16 7v18" {...line} /></> : null}
    {kind === 'flat' ? <>{square}<Path d="M7 12l5-5M7 16h18" {...line} /></> : null}
    {kind === 'iron' ? <>{iron}<Circle cx="16" cy="18" r="1" fill={stroke} /><Circle cx="20" cy="18" r="1" fill={stroke} /></> : null}
    {kind === 'noSteam' ? <>{iron}<Circle cx="18" cy="18" r="1" fill={stroke} /><Path d="M14 24l-1 5m5-5-1 5m5-5-1 5m-10-5 14 5m0-5-14 5" {...line} /></> : null}
    {kind === 'clean' ? <><Circle cx="16" cy="16" r="10" {...line} /><SvgText x="16" y="20" fontSize="11" textAnchor="middle" fill={stroke}>W</SvgText></> : null}
  </Svg>;
}

export function LaundryCareReference({ lookup }: { lookup?: LaundryLookup }) {
  const [symbolsOpen, setSymbolsOpen] = useState(lookup?.section === 'symbols');
  const [materialsOpen, setMaterialsOpen] = useState(lookup?.section === 'materials');
  const symbolOrder = lookup?.section === 'symbols' && lookup.title
    ? [...symbols].sort((a, b) => Number(b[1] === lookup.title) - Number(a[1] === lookup.title)) : symbols;
  const materialOrder = lookup?.section === 'materials' && lookup.title
    ? [...materials].sort((a, b) => Number(b[0] === lookup.title) - Number(a[0] === lookup.title)) : materials;
  return <>
    <AccordionSection title="洗濯表示の見方" borderless expanded={symbolsOpen} onToggle={() => setSymbolsOpen(open => !open)}>
      <Text style={styles.body}>記号は温度や強さの上限です。タグの「ネット使用」「当て布」などの付記も確認します。</Text>
      {symbolOrder.map(([kind, title, text]) => <View style={styles.symbolRow} key={kind}>
        <CareSymbol kind={kind} />
        <View style={styles.copy}><Text style={styles.label}>{title}</Text><Text style={styles.body}>{text}</Text></View>
      </View>)}
    </AccordionSection>
    <AccordionSection title="素材別の洗い方・しまい方" borderless expanded={materialsOpen} onToggle={() => setMaterialsOpen(open => !open)}>
      <Text style={styles.body}>素材は目安です。混紡、裏地、装飾、表面加工がある服は、その服のタグと付記を優先します。</Text>
      {materialOrder.map(([title, text]) => <View style={styles.copy} key={title}>
        <Text style={styles.label}>{title}</Text><Text style={styles.body}>{text}</Text>
      </View>)}
    </AccordionSection>
  </>;
}

const styles = StyleSheet.create({
  symbolRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  copy: { flex: 1, gap: 3 },
  label: { ...typography.label, color: palette.ink, fontWeight: '700' },
  body: { ...typography.body, color: palette.ink },
});
