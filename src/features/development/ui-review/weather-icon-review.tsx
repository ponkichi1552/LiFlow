import { StyleSheet, Text, View } from 'react-native';
import { Page, palette, typography } from '@/components/planner-ui';
import { SettingsHeader } from '@/components/settings-header';
import { detailedForecastIconSize, ForecastIcon, forecastIconConditions, homeForecastIconSize } from '../../weather/home-forecast-row';

export function WeatherIconReview({ onExit }: { onExit: () => void }) {
  return (
    <Page contentStyle={styles.table} header={<SettingsHeader title="天気のアイコン" onBack={onExit} backAccessibilityLabel="UI確認用データ一覧へ戻る" />}>
      <View style={styles.row}>
        <Text style={styles.heading}>天気</Text>
        <View style={styles.column}>
          <Text style={styles.caption}>ホーム</Text>
          <Text style={styles.caption}>{homeForecastIconSize}pt</Text>
        </View>
        <View style={styles.column}>
          <Text style={styles.caption}>週間・時間別</Text>
          <Text style={styles.caption}>{detailedForecastIconSize}pt</Text>
        </View>
      </View>
      {[...forecastIconConditions, null].map(key => {
        const night = key?.endsWith('夜') ?? false;
        const condition = night ? key?.slice(0, -1) ?? null : key;
        return (
          <View key={key ?? 'unknown'} style={styles.item}>
            <Text style={styles.label}>{night ? `${condition}（夜）` : condition ?? 'データなし'}</Text>
            <View style={styles.column}><ForecastIcon condition={condition} night={night} size={homeForecastIconSize} /></View>
            <View style={styles.column}><ForecastIcon condition={condition} night={night} /></View>
          </View>
        );
      })}
    </Page>
  );
}

const styles = StyleSheet.create({
  table: { gap: 0 },
  row: { flexDirection: 'row', alignItems: 'center', paddingBottom: 6 },
  item: { flexDirection: 'row', alignItems: 'center', minHeight: 44, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: palette.border },
  heading: { ...typography.caption, color: palette.muted, flex: 1 },
  label: { ...typography.label, flex: 1, paddingRight: 8 },
  caption: { ...typography.caption, color: palette.muted, textAlign: 'center' },
  column: { width: '25%', alignItems: 'center' },
});
