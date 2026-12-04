import { StyleSheet, Text, View } from 'react-native';
import Svg, { Path, Rect } from 'react-native-svg';
import type { ReactNode } from 'react';
import { DayReason } from './day-reason';
import { ScreenHeading, SectionHeading, palette, typography } from '../../components/planner-ui';
import { ChoreMeta } from '../../components/chore-meta';
import { ProcedureStep } from '../../components/procedure-step';
import type { ChoreDefinition } from '../../domain/chores/types';
import { hasChoreScheduleSettings } from '../../domain/chores/cycle-policy';
import type { LaundryLookup } from './guide-search';
import { LaundryCareReference } from './laundry-care-reference';
import { practicalGuideForChore } from './practical-guide-content';
import { viewedGuideLine, viewedGuideLines, viewedGuideProcedure, viewedGuideTriviaEntries } from './practical-guide-copy';
import { presentedChoreRecipe } from '../../domain/chores/chore-presentation';
import { groupedGuideFor } from './grouped-guides';

function ButtonShankFigure() {
  return <View style={styles.figure} accessible accessibilityRole="image"
    accessibilityLabel="穴あきボタンの側面。ボタンと布の間を通る糸を、横から巻いて束ねた部分が糸足です。">
    <Svg width={145} height={86} viewBox="0 0 145 86" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Rect x={9} y={65} width={104} height={11} rx={2} fill={palette.accentSoft} stroke={palette.muted} />
      <Path d="M40 25h45q7 0 7 5t-7 5H40q-7 0-7-5t7-5Z" fill={palette.background} stroke={palette.ink} strokeWidth={2} />
      <Path d="M53 67V30q10-7 20 0v37M57 66V32m12 34V32M52 46l22-2m-22 7 22-2m-22 7 22-2m-22 7 22-2" fill="none" stroke={palette.accent} strokeWidth={2} strokeLinecap="round" />
      <Path d="M79 52h51m-51 0 7-4m-7 4 7 4" fill="none" stroke={palette.muted} strokeWidth={1.5} />
    </Svg>
    <Text style={styles.triviaTitle} accessible={false}>糸足</Text>
  </View>;
}

function GuideBullets({ lines }: { lines: readonly string[] }) {
  return <View style={styles.bullets}>{lines.map((line, index) => <View key={`${index}-${line}`} style={styles.bulletRow}>
    <Text accessible={false} accessibilityElementsHidden importantForAccessibility="no" style={styles.bulletMarker}>•</Text>
    <Text style={styles.bulletText}>{line}</Text>
  </View>)}</View>;
}

function GuideSteps({ steps }: { steps: readonly string[] }) {
  return <View style={styles.steps}>{steps.map((step, index) => (
    <ProcedureStep key={`${index}-${step}`} step={step} index={index} />
  ))}</View>;
}

export function ChoreGuide({ chore, mode, procedureAction, cadenceLabel, dayReason, lookup }: { chore: ChoreDefinition; lookup?: LaundryLookup; mode: import('@/domain/chores/types').FrequencyMode; procedureAction?: ReactNode; cadenceLabel?: string; dayReason?: string }) {
  const scheduleAction = hasChoreScheduleSettings(chore) ? procedureAction : undefined;
  const groupedGuide = groupedGuideFor(chore);
  const scheduleNotes = chore.schedulingNotes?.trim();
  const conditionLabel = chore.requiresCycleSelection && !chore.userIntervalDays ? scheduleNotes : undefined;
  const cadence = <><ChoreMeta chore={chore} mode={mode} cadenceLabel={cadenceLabel ?? conditionLabel} />{scheduleAction}</>;
  if (groupedGuide) return <>
    <ScreenHeading title={groupedGuide.title} />
    {scheduleAction ? <View style={styles.schedule}>
      {groupedGuide.title !== chore.name ? <SectionHeading title={chore.name} level="subsection" /> : null}
      {cadence}
    </View> : null}
    {dayReason ? <DayReason key={dayReason} text={dayReason} /> : null}
    {groupedGuide.laundry ? <LaundryCareReference lookup={lookup} /> : null}
    {groupedGuide.sections.map(({ title, lines }) => <View key={title} style={styles.section}>
      <SectionHeading title={title} level="subsection" />
      <GuideBullets lines={lines} />
    </View>)}
  </>;
  const { emergency, sections } = viewedGuideProcedure(chore);
  const tools = viewedGuideLines(chore, 'tools', chore.tools);
  const cautions = viewedGuideLines(chore, 'cautions', chore.cautions);
  const revisedDescription = viewedGuideLine(chore, 'description', chore.description ?? '').trim();
  const description = revisedDescription !== chore.name.trim() ? revisedDescription : '';
  const guide = practicalGuideForChore(chore);
  const trivia = viewedGuideTriviaEntries(chore);
  const showButtonShank = presentedChoreRecipe(chore)?.id === 'liflow-catalog-6.090' && Boolean(guide);
  const moveCautionsFirst = !emergency && guide?.showCautionsFirst && cautions.length > 0;
  const urgentNotice = emergency ?? (moveCautionsFirst ? { title: '注意事項', steps: cautions } : undefined);
  const laundryReference = guide?.laundry ? <View style={styles.references}><LaundryCareReference key={chore.id} lookup={lookup} /></View> : null;
  return (
    <>
      <ScreenHeading title={chore.name} />
      {cadence}
      {urgentNotice ? <View style={styles.urgentCautionCard}>
        <Text accessibilityRole="header" style={styles.cautionHeading}>{urgentNotice.title}</Text>
        <GuideBullets lines={urgentNotice.steps} />
      </View> : null}
      {lookup ? laundryReference : null}
      {dayReason ? <DayReason key={dayReason} text={dayReason} /> : null}
      {scheduleNotes && scheduleNotes !== (cadenceLabel ?? conditionLabel) ? <Text style={styles.notes}>{scheduleNotes}</Text> : null}
      {description ? <Text style={styles.summary}>{description}</Text> : null}
      {tools.length ? <View style={styles.toolsSection}>
        <SectionHeading title="必要な道具" level="subsection" />
        <GuideBullets lines={tools} />
      </View> : null}
      {sections.length ? <View style={styles.section}>
        <Text accessibilityRole="header" style={styles.stepsHeading}>家事の手順</Text>
        {sections.map((section, index) => (
          <View key={`${index}-${section.title}`} style={styles.procedureSection}>
            {section.title.trim() ? <Text accessibilityRole="header" style={styles.procedureTitle}>{section.title}</Text> : null}
            <GuideSteps steps={section.steps} />
          </View>
        ))}
      </View> : null}
      {!moveCautionsFirst && cautions.length ? <View style={styles.section}>
        <SectionHeading title="注意事項" level="subsection" />
        <GuideBullets lines={cautions} />
      </View> : null}
      {showButtonShank ? <ButtonShankFigure /> : null}
      {!lookup ? laundryReference : null}
      {guide?.tips.length || trivia.length ? <View style={styles.supplementPanel}>
        {guide?.tips.length ? <View style={styles.supplementSection}>
          <Text accessibilityRole="header" style={styles.supplementHeading}>判断のポイント</Text>
          {guide.tips.map(([title, text]) => <View key={title} style={styles.triviaItem}>
            <Text style={styles.triviaTitle}>{title}</Text>
            <Text style={styles.supplementText}>{text}</Text>
          </View>)}
        </View> : null}
        {trivia.length ? <View style={styles.supplementSection}>
          <Text accessibilityRole="header" style={styles.supplementHeading}>豆知識</Text>
          {trivia.map((trivia) => (
            <View key={trivia.id} style={styles.triviaItem}>
              <Text style={styles.triviaTitle}>{trivia.title}</Text>
              <Text style={styles.supplementText}>{trivia.body}</Text>
            </View>
          ))}
        </View> : null}
      </View> : null}
    </>
  );
}

const styles = StyleSheet.create({
  schedule: { gap: 8 },
  notes: { ...typography.caption, color: palette.muted },
  figure: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4 },
  summary: { ...typography.label, color: palette.muted },
  procedureSection: { gap: 4 },
  procedureTitle: { ...typography.control, color: palette.ink, fontWeight: '700' },
  section: { gap: 12, marginTop: 10 },
  stepsHeading: { ...typography.section, color: palette.accent, fontWeight: '700' },
  toolsSection: { backgroundColor: palette.elevated, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 10, gap: 6 },
  urgentCautionCard: { backgroundColor: palette.warningSoft, borderRadius: 12, padding: 12, gap: 6 },
  cautionHeading: { ...typography.control, color: palette.warning, fontWeight: '700' },
  bullets: { gap: 4 },
  bulletRow: { flexDirection: 'row', alignItems: 'baseline', gap: 8 },
  bulletMarker: { ...typography.label, color: palette.muted },
  bulletText: { ...typography.label, color: palette.ink, flex: 1 },
  steps: { gap: 14 },
  references: { gap: 2, marginTop: 8 },
  supplementPanel: { backgroundColor: palette.goldSoft, borderRadius: 12, padding: 14, gap: 18, marginTop: 8 },
  supplementSection: { gap: 10 },
  supplementHeading: { ...typography.control, color: palette.gold, fontWeight: '700' },
  triviaItem: { gap: 6 }, triviaTitle: { ...typography.label, color: palette.ink, fontWeight: '700' },
  supplementText: { ...typography.label, color: palette.ink },
});
