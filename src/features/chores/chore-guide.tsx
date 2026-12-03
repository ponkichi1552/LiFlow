import { Image, StyleSheet, Text, View } from 'react-native';
import Svg, { Path, Rect } from 'react-native-svg';
import { useState, type ReactNode } from 'react';
import { AccordionSection } from '../../components/accordion-section';
import { Card, ScreenHeading, SectionHeading, palette, typography } from '../../components/planner-ui';
import { ChoreMeta } from '../../components/chore-meta';
import { ProcedureStep } from '../../components/procedure-step';
import type { ChoreDefinition } from '../../domain/chores/types';
import { hasChoreScheduleSettings } from '../../domain/chores/cycle-policy';
import { LaundryCareReference } from './laundry-care-reference';
import { practicalGuideForChore } from './practical-guide-content';
import { viewedGuideLine, viewedGuideTrivia } from './practical-guide-copy';
import { presentedChoreRecipe } from '../../domain/chores/chore-presentation';

function GuideDetails({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return <AccordionSection title="詳しい手順・注意点" expanded={open} onToggle={() => setOpen(value => !value)}>
    {children}
  </AccordionSection>;
}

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
  const cautionCard = cautions.length ? <Card style={styles.cautionCard}>
    <Text style={styles.cautionHeading}>注意事項</Text>
    {cautions.map((caution) => <Text key={caution} style={styles.cautionText}>・{caution}</Text>)}
  </Card> : null;
  const detailedCautions = guide?.showCautionsFirst ? null : cautionCard;
  const details = description || tools.length || detailedCautions || hasSteps || trivia.length || guide?.leftoversPhoto || showButtonShank ? (
    <>
      {description ? <Text style={styles.body}>{description}</Text> : null}
      {/* Public Domain Mark 1.0. USDA photo by Lance Cheung, https://www.flickr.com/photos/usdagov/49990593307/. */}
      {guide?.leftoversPhoto ? <Image source={require('../../../assets/images/chore-leftovers-storage.jpg')} style={styles.photo}
        resizeMode="contain" accessible accessibilityLabel="残り物を小分けし、ふた付きの容器に入れて冷蔵した例" /> : null}
      {showButtonShank ? <ButtonShankFigure /> : null}
      {tools.length ? <Card>
        <SectionHeading title="必要な道具" />
        <View style={styles.toolList}>{tools.map((tool) => <Text key={tool} style={styles.toolText}>・{tool}</Text>)}</View>
      </Card> : null}
      {detailedCautions}
      {hasSteps ? <Card>
        <SectionHeading title="家事の手順" />
        {sections.length ? sections.map((section) => (
          <View key={section.title} style={styles.procedureSection}>
            {section.title.trim() ? <Text style={styles.procedureTitle}>{section.title}</Text> : null}
            {section.steps.map((step, index) => <ProcedureStep key={`${index}-${step}`} step={step} index={index} />)}
          </View>
        )) : instructions.map((step, index) => (
          <ProcedureStep key={`${index}-${step}`} step={step} index={index} />
        ))}
      </Card> : null}
      {trivia.length ? (
        <Card style={styles.triviaCard}>
          <Text style={styles.triviaHeading}>豆知識</Text>
          {trivia.map((trivia) => (
            <View key={trivia.id} style={styles.triviaItem}>
              <Text style={styles.triviaTitle}>{trivia.title}</Text>
              <Text style={styles.triviaBody}>{trivia.body}</Text>
            </View>
          ))}
        </Card>
      ) : null}
    </>
  ) : null;
  return (
    <>
      <ScreenHeading title={chore.name} />
      {guide?.showCautionsFirst ? cautionCard : null}
      <ChoreMeta chore={chore} mode={mode} cadenceLabel={cadenceLabel ?? conditionLabel} />
      {scheduleNotes && scheduleNotes !== (cadenceLabel ?? conditionLabel) ? <Text style={styles.notes}>{scheduleNotes}</Text> : null}
      {scheduleAction}
      {guide?.tips.length ? <Card>
        <SectionHeading title="判断のポイント" />
        {guide.tips.map(([title, text]) => <View key={title} style={styles.triviaItem}>
          <Text style={styles.triviaTitle}>{title}</Text>
          <Text style={styles.body}>{text}</Text>
        </View>)}
      </Card> : null}
      {guide?.laundry ? <LaundryCareReference key={chore.id} /> : null}
      {guide && details ? <GuideDetails key={chore.id}>{details}</GuideDetails> : details}
    </>
  );
}

const styles = StyleSheet.create({
  notes: { ...typography.caption, color: palette.muted },
  photo: { width: '100%', maxWidth: 499, aspectRatio: 499 / 333, alignSelf: 'center', borderRadius: 12 },
  figure: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4 },
  body: { ...typography.body, color: palette.ink }, procedureSection: { gap: 10 },
  procedureTitle: { ...typography.subheading, color: palette.ink, fontWeight: '700' },
  toolList: { gap: 6 }, toolText: { ...typography.body, color: palette.ink },
  cautionCard: { backgroundColor: palette.warningSoft }, cautionHeading: { ...typography.subheading, color: palette.warning, fontWeight: '700' }, cautionText: { ...typography.body, color: palette.ink },
  triviaCard: { backgroundColor: palette.accentSoft }, triviaHeading: { ...typography.subheading, color: palette.ink, fontWeight: '700' }, triviaItem: { gap: 6 }, triviaTitle: { ...typography.label, color: palette.ink, fontWeight: '700' }, triviaBody: { ...typography.body, color: palette.ink },
});
