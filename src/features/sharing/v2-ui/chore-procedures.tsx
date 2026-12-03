import { StyleSheet, Text, View } from 'react-native';
import { palette, SectionHeading, typography } from '../../../components/planner-ui';
import { ProcedureStep } from '../../../components/procedure-step';
import type { ChoreDefinition } from '../../../domain/chores/types';
import { viewedGuideLine } from '../../chores/practical-guide-copy';

/** Shared and private displays reuse the rendering, while their data and commands stay separate. */
export function V2ChoreProcedures({ chore }: { chore: Pick<ChoreDefinition, 'id' | 'personalRecipeId' | 'category' | 'archived' | 'customPersonal' | 'applianceId' | 'applianceCareSource' | 'description' | 'instructions' | 'procedureSections' | 'tools' | 'cautions'> }) {
  const source = chore.procedureSections?.length ? chore.procedureSections : [{ title: '', steps: chore.instructions }];
  const sections = source.map(section => ({ ...section, steps: section.steps.map(step => viewedGuideLine(chore, 'instructions', step)).filter(Boolean) }));
  const cautions = chore.cautions.map(text => viewedGuideLine(chore, 'cautions', text)).filter(Boolean);
  const description = viewedGuideLine(chore, 'description', chore.description);
  return <View style={{ gap: 12 }}>{description ? <Text style={styles.body}>{description}</Text> : null}
    {chore.tools.length ? <View style={{ gap: 6 }}><SectionHeading title="必要な道具" level="subsection" /><Text style={styles.body}>{chore.tools.join('・')}</Text></View> : null}
    {cautions.length ? <View style={{ gap: 6 }}><SectionHeading title="注意事項" level="subsection" />{cautions.map((text, index) => <Text key={index} style={styles.body}>・{text}</Text>)}</View> : null}
    {sections.map((section, sectionIndex) => <View key={sectionIndex} style={{ gap: 8 }}>{section.title ? <SectionHeading title={section.title} level="subsection" /> : null}
      {section.steps.length ? section.steps.map((step, index) => <ProcedureStep key={index} step={step} index={index} />) : <Text style={styles.caption}>手順はまだ登録されていません。</Text>}
    </View>)}
  </View>;
}
const styles = StyleSheet.create({
  body: { ...typography.body, color: palette.ink }, caption: { ...typography.caption, color: palette.muted },
});
