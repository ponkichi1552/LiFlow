import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, Text, View, useColorScheme } from 'react-native';

import { AccordionSection } from '@/components/accordion-section';
import { Page, typography } from '@/components/planner-ui';
import { plannerColorsForScheme } from '@/components/planner-theme';
import { SearchField } from '@/components/search-field';
import { SettingsAction, SettingsLabel } from '@/components/settings-controls';
import { SettingsHeader } from '@/components/settings-header';
import { normalizeSearchText, searchTerms } from '@/domain/search/normalized-search';
import { HELP_GROUPS, HELP_SECTIONS, type HelpSection } from '@/features/help/help-content';

const searchIndex = HELP_SECTIONS.map(section => ({
  section,
  text: normalizeSearchText([section.title, section.keywords ?? '', ...section.paragraphs].join(' ')),
}));

export default function HelpScreen() {
  const { section } = useLocalSearchParams<{ section?: string }>();
  const selected = section ? HELP_SECTIONS.find(item => item.title === section || item.legacyTitle === section) : undefined;
  return <HelpContents key={selected?.title} selected={selected} />;
}

function HelpContents({ selected }: { selected?: HelpSection }) {
  const colors = plannerColorsForScheme(useColorScheme());
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set(selected ? [selected.title] : []));
  const terms = searchTerms(query);
  const matches = terms.length ? searchIndex.filter(item => terms.every(term => item.text.includes(term))).map(item => item.section) : [];
  const groups = selected ? [selected.group, ...HELP_GROUPS.filter(group => group !== selected.group)] : HELP_GROUPS;
  const back = () => router.back();

  const renderTopics = (topics: readonly HelpSection[]) => <View style={[styles.topics, { backgroundColor: colors.elevated }]}>
    {topics.map(topic => (
      <AccordionSection key={topic.title} listRow title={topic.title} expanded={expanded.has(topic.title)}
        onToggle={() => setExpanded(current => {
          const next = new Set(current);
          if (next.has(topic.title)) next.delete(topic.title);
          else next.add(topic.title);
          return next;
        })}>
        {topic.paragraphs.map(paragraph => (
          <View key={paragraph} style={styles.bullet}>
            <Text accessible={false} importantForAccessibility="no" style={[styles.marker, { color: colors.accent }]}>•</Text>
            <Text style={[styles.body, { color: colors.ink }]}>{paragraph}</Text>
          </View>
        ))}
        {topic.settings ? <SettingsAction title={topic.settings.title} intent="auxiliary" onPress={() => {
          if (topic.settings?.section === 'calendar') router.push('/settings/calendar');
          else if (topic.settings) router.push({ pathname: '/settings', params: { section: topic.settings.section } });
        }} /> : null}
      </AccordionSection>
    ))}
  </View>;

  return <Page keyboardAware onEdgeBack={back} header={<SettingsHeader title="ヘルプ" onBack={back} />}
    contentStyle={styles.page} scrollProps={{ bounces: false }}>
    <SearchField value={query} onChangeText={setQuery} placeholder="使い方を検索" accessibilityLabel="使い方を検索" />
    {terms.length ? matches.length ? renderTopics(matches)
      : <Text accessibilityLiveRegion="polite" style={[styles.empty, { color: colors.muted }]}>一致する項目はありません。</Text>
      : groups.map(group => {
        const topics = HELP_SECTIONS.filter(topic => topic.group === group && topic !== selected);
        if (selected?.group === group) topics.unshift(selected);
        return <View key={group} style={styles.group}><SettingsLabel>{group}</SettingsLabel>{renderTopics(topics)}</View>;
      })}
  </Page>;
}

const styles = StyleSheet.create({
  page: { gap: 18, paddingTop: 6 },
  group: { gap: 7 },
  topics: { borderRadius: 14, overflow: 'hidden' },
  bullet: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  marker: { ...typography.label },
  body: { ...typography.label, flex: 1 },
  empty: { ...typography.caption, paddingVertical: 8 },
});
