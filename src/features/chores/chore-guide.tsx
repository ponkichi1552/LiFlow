import { Image, StyleSheet, Text, View } from 'react-native';
import Svg, { Path, Rect } from 'react-native-svg';
import type { ReactNode } from 'react';
import { Card, ScreenHeading, SectionHeading, palette, typography } from '../../components/planner-ui';
import { ChoreMeta } from '../../components/chore-meta';
import { ProcedureStep } from '../../components/procedure-step';
import type { ChoreDefinition } from '../../domain/chores/types';
import { hasChoreScheduleSettings } from '../../domain/chores/cycle-policy';
import { LaundryCareReference } from './laundry-care-reference';
import { practicalGuideForChore } from './practical-guide-content';
import { viewedGuideLine, viewedGuideTrivia } from './practical-guide-copy';
import { presentedChoreRecipe } from '../../domain/chores/chore-presentation';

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

export function ChoreGuide({ chore, mode, procedureAction, cadenceLabel }: { chore: ChoreDefinition; mode: import('@/domain/chores/types').FrequencyMode; procedureAction?: ReactNode; cadenceLabel?: string }) {
  const scheduleAction = hasChoreScheduleSettings(chore) ? procedureAction : undefined;
  const displayLines = (lines: string[], field: 'instructions' | 'cautions') => lines.map(line => viewedGuideLine(chore, field, line)).filter(line => line.trim());
  const instructions = displayLines(chore.instructions, 'instructions');
  const sections = chore.procedureSections?.map(section => ({ ...section, steps: displayLines(section.steps, 'instructions') })).filter(section => section.steps.length) ?? [];
  const tools = chore.tools.filter(line => line.trim());
  const cautions = displayLines(chore.cautions, 'cautions');
  const hasSteps = sections.length > 0 || instructions.length > 0;
  const revisedDescription = viewedGuideLine(chore, 'description', chore.description ?? '').trim();
  const description = revisedDescription !== chore.name.trim() ? revisedDescription : '';
  const guide = practicalGuideForChore(chore);
  const trivia = (chore.trivia ?? []).flatMap(item => viewedGuideTrivia(chore, item) ?? []);
  const showButtonShank = presentedChoreRecipe(chore)?.id === 'liflow-catalog-6.090' && Boolean(guide);
  const scheduleNotes = chore.schedulingNotes?.trim();
  const conditionLabel = chore.requiresCycleSelection && !chore.userIntervalDays ? scheduleNotes : undefined;
  const urgentCautions = Boolean(guide?.showCautionsFirst && cautions.length);
  const regularCautions = !urgentCautions && cautions.length > 0;
  const hasPreparation = regularCautions || tools.length > 0;
  const cautionRows = cautions.map(caution => <View key={caution} style={styles.listRow}>
    <Text accessible={false} accessibilityElementsHidden importantForAccessibility="no" style={styles.body}>・</Text>
    <Text style={[styles.body, styles.listText]}>{caution}</Text>
  </View>);
  return (
    <>
      <ScreenHeading title={chore.name} />
      {urgentCautions ? <Card style={styles.urgentCautionCard}>
        <Text accessibilityRole="header" style={styles.cautionHeading}>注意事項</Text>
        {cautionRows}
      </Card> : null}
      <ChoreMeta chore={chore} mode={mode} cadenceLabel={cadenceLabel ?? conditionLabel} />
      {scheduleNotes && scheduleNotes !== (cadenceLabel ?? conditionLabel) ? <Text style={styles.notes}>{scheduleNotes}</Text> : null}
      {scheduleAction}
      {description ? <Text style={styles.body}>{description}</Text> : null}
      {hasPreparation || hasSteps ? <Card>
        {hasPreparation ? <View style={[styles.preparation, hasSteps && styles.preparationDivider]}>
          {regularCautions ? <View style={styles.supportingBlock}>
            <SectionHeading title="注意事項" level="subsection" />
            {cautionRows}
          </View> : null}
          {tools.length ? <View style={styles.supportingBlock}>
            <SectionHeading title="必要な道具" level="subsection" />
            <Text style={styles.body}>{tools.join('、')}</Text>
          </View> : null}
        </View> : null}
        {hasSteps ? <>
          <SectionHeading title="家事の手順" />
          {sections.length ? sections.map((section) => (
            <View key={section.title} style={styles.procedureSection}>
              {section.title.trim() ? <Text accessibilityRole="header" style={styles.procedureTitle}>{section.title}</Text> : null}
              {section.steps.map((step, index) => <ProcedureStep key={`${index}-${step}`} step={step} index={index} />)}
            </View>
          )) : instructions.map((step, index) => (
            <ProcedureStep key={`${index}-${step}`} step={step} index={index} />
          ))}
        </> : null}
      </Card> : null}
      {/* Public Domain Mark 1.0. USDA photo by Lance Cheung, https://www.flickr.com/photos/usdagov/49990593307/. */}
      {guide?.leftoversPhoto ? <Image source={require('../../../assets/images/chore-leftovers-storage.jpg')} style={styles.photo}
        resizeMode="contain" accessible accessibilityLabel="残り物を小分けし、ふた付きの容器に入れて冷蔵した例" /> : null}
      {showButtonShank ? <ButtonShankFigure /> : null}
      {guide?.laundry ? <LaundryCareReference key={chore.id} /> : null}
      {guide?.tips.length || trivia.length ? <Card>
        {guide?.tips.length ? <View style={styles.supplementSection}>
          <SectionHeading title="判断のポイント" level="subsection" />
          {guide.tips.map(([title, text]) => <View key={title} style={styles.triviaItem}>
            <Text style={styles.triviaTitle}>{title}</Text>
            <Text style={styles.body}>{text}</Text>
          </View>)}
        </View> : null}
        {trivia.length ? <View style={styles.supplementSection}>
          <SectionHeading title="豆知識" level="subsection" />
          {trivia.map((trivia) => (
            <View key={trivia.id} style={styles.triviaItem}>
              <Text style={styles.triviaTitle}>{trivia.title}</Text>
              <Text style={styles.body}>{trivia.body}</Text>
            </View>
          ))}
        </View> : null}
      </Card> : null}
    </>
  );
}

const styles = StyleSheet.create({
  notes: { ...typography.caption, color: palette.muted },
  photo: { width: '100%', maxWidth: 499, aspectRatio: 499 / 333, alignSelf: 'center', borderRadius: 12 },
  figure: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4 },
  body: { ...typography.body, color: palette.ink }, procedureSection: { gap: 10 },
  procedureTitle: { ...typography.subheading, color: palette.ink, fontWeight: '700' },
  preparation: { gap: 12 },
  preparationDivider: { borderBottomColor: palette.border, borderBottomWidth: StyleSheet.hairlineWidth, paddingBottom: 12 },
  supportingBlock: { gap: 6 },
  urgentCautionCard: { backgroundColor: palette.warningSoft },
  cautionHeading: { ...typography.label, color: palette.warning, fontWeight: '700' },
  listRow: { flexDirection: 'row', alignItems: 'baseline', gap: 4 },
  listText: { flex: 1 },
  supplementSection: { gap: 10 },
  triviaItem: { gap: 6 }, triviaTitle: { ...typography.label, color: palette.ink, fontWeight: '700' },
});
