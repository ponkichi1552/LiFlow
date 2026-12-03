import { StyleSheet, Text, View } from 'react-native';
import { palette, SectionHeading, typography } from '../../../components/planner-ui';
import { ProcedureStep } from '../../../components/procedure-step';
import type { ChoreDefinition } from '../../../domain/chores/types';
import { omitsDefaultGuide, viewedGuideLine, viewedGuideLines, viewedGuideProcedure } from '../../chores/practical-guide-copy';

/** Shared and private displays reuse the rendering, while their data and commands stay separate. */
export function V2ChoreProcedures({ chore }: { chore: Pick<ChoreDefinition, 'id' | 'personalRecipeId' | 'category' | 'archived' | 'customPersonal' | 'applianceId' | 'applianceCareSource' | 'description' | 'instructions' | 'procedureSections' | 'tools' | 'cautions'> }) {
  const { emergency, sections } = viewedGuideProcedure(chore);
  const cautions = viewedGuideLines(chore, 'cautions', chore.cautions);
  const tools = viewedGuideLines(chore, 'tools', chore.tools);
  const description = viewedGuideLine(chore, 'description', chore.description);
  if (omitsDefaultGuide(chore) && !emergency && !sections.length && !cautions.length && !tools.length && !description) return null;
  return <View style={{ gap: 12 }}>
    {emergency ? <View style={styles.emergency}>
      <Text accessibilityRole="header" style={styles.emergencyTitle}>{emergency.title}</Text>
      {emergency.steps.map(step => <Text key={step} style={styles.body}>・{step}</Text>)}
    </View> : null}
    {description ? <Text style={styles.body}>{description}</Text> : null}
    {tools.length ? <View style={{ gap: 6 }}><SectionHeading title="必要な道具" level="subsection" />{tools.map(tool => <Text key={tool} style={styles.body}>・{tool}</Text>)}</View> : null}
    {cautions.length ? <View style={{ gap: 6 }}><SectionHeading title="注意事項" level="subsection" />{cautions.map((text, index) => <Text key={index} style={styles.body}>・{text}</Text>)}</View> : null}
    {sections.map((section, sectionIndex) => <View key={sectionIndex} style={{ gap: 8 }}>{section.title ? <SectionHeading title={section.title} level="subsection" /> : null}
      {section.steps.map((step, index) => <ProcedureStep key={index} step={step} index={index} />)}
    </View>)}
    {!sections.length && !emergency ? <Text style={styles.caption}>手順はまだ登録されていません。</Text> : null}
  </View>;
}
const styles = StyleSheet.create({
  emergency: { backgroundColor: palette.warningSoft, borderRadius: 12, padding: 12, gap: 6 },
  emergencyTitle: { ...typography.control, color: palette.warning, fontWeight: '700' },
  body: { ...typography.body, color: palette.ink }, caption: { ...typography.caption, color: palette.muted },
});
