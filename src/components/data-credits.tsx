import { useState } from 'react';
import { Linking, Pressable, StyleSheet, Text, View } from 'react-native';

import { palette, typography } from '@/components/planner-ui';
import { supabaseWeatherUrl } from '@/features/weather/met-server-provider';
import { AccordionSection } from '@/components/accordion-section';

function CreditLink({ title, url }: { title: string; url: string }) {
  const [failed, setFailed] = useState(false);
  return <View>
    <Pressable accessibilityRole="link" onPress={() => {
      setFailed(false);
      void Linking.openURL(url).catch(() => setFailed(true));
    }} style={styles.linkArea}><Text style={styles.link}>{title} ↗</Text></Pressable>
    {failed ? <Text style={styles.error}>リンクを開けませんでした。</Text> : null}
  </View>;
}

export function WeatherAttribution() {
  return <CreditLink title="Weather data: MET Norway · CC BY 4.0" url="https://www.met.no/en/free-meteorological-data/Licensing-and-crediting" />;
}

export function LocationAttribution() {
  return <CreditLink title="地域データ：Geolonia · CC BY 4.0" url="https://geolonia.github.io/japanese-addresses/" />;
}

export function DataCredits({ inline = false }: { inline?: boolean } = {}) {
  const [expanded, setExpanded] = useState(false);
  const content = <>
    <WeatherAttribution />
    {supabaseWeatherUrl() ? <>
      <CreditLink title="気象庁の予報 · LiFlowで表示用に加工" url="https://www.jma.go.jp/bosai/#contents=forecast" />
      <CreditLink title="Open-MeteoのNOAA GFS・GEFSデータ · CC BY 4.0" url="https://github.com/open-meteo/open-data" />
    </> : null}
    <LocationAttribution />
    <CreditLink title="データライセンス：CC BY 4.0" url="https://creativecommons.org/licenses/by/4.0/" />
    <Text style={styles.body}>選んだ市区町村の代表座標をMET Norwayに送り、取得した予報を時間帯ごとに集計します。代表座標はGeoloniaの住所データを市区町村ごとに集約したものです。</Text>
  </>;
  return inline ? <View style={{ gap: 12 }}>{content}</View> : <AccordionSection title="クレジット" expanded={expanded} onToggle={() => setExpanded((value) => !value)}>{content}</AccordionSection>;
}

const styles = StyleSheet.create({
  linkArea: { minHeight: 44, justifyContent: 'center' },
  link: { ...typography.caption, color: palette.accent, fontWeight: '600', textDecorationLine: 'underline' },
  body: { ...typography.caption, color: palette.muted },
  error: { ...typography.caption, color: palette.warning },
});
