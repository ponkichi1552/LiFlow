import { useState, type ReactNode } from 'react';
import type { SQLiteDatabase } from 'expo-sqlite';
import { Text, View } from 'react-native';
import { AccordionSection } from '../../../components/accordion-section';
import { AppButton, palette, typography } from '../../../components/planner-ui';
import { ApplianceLibrary, type ApplianceLibraryItem } from '../../appliance-care/appliance-library';
import { applianceAnalysisConfigured } from '../../appliance-care/ai-account';
import { retainedApplianceId } from '../../../platform/storage/appliance-access';
import type { V2GroupScreenModel } from '../v2/controller';
import { AnalysisWorkRows } from '../../appliance-care/analysis-work-rows';
import { useAnalysisWorkList } from '../../appliance-care/use-analysis-work';

export function V2ApplianceLibrary({ viewerUserId, groupId, appliances, personal, personalDatabase, showPersonalUnavailable, allowDeviceManual, busy, header, onOpen, onReview, onPersonal, onPersonalReview }: {
  viewerUserId: string; groupId: string; appliances?: V2GroupScreenModel['appliances']; personal?: readonly Omit<ApplianceLibraryItem, 'source'>[];
  showPersonalUnavailable?: boolean; allowDeviceManual?: boolean; busy: boolean; header?: ReactNode;
  personalDatabase?: SQLiteDatabase;
  onOpen?: (id: string) => void; onReview?: (id?: string, workId?: string) => void;
  onPersonal?: (id: string) => void; onPersonalReview?: (id?: string, workId?: string) => void;
}) {
  const [deletedOpen, setDeletedOpen] = useState(false);
  const rows = appliances?.rows ?? [];
  const groupRows = rows.filter(row => !row.deleted);
  const shownCopies = new Set(groupRows.map(row => retainedApplianceId(viewerUserId, groupId, row.id)));
  const items: ApplianceLibraryItem[] = [
    ...(personal ?? []).filter(row => appliances ? !shownCopies.has(row.id) : row.copyGroupId !== groupId)
      .map(row => ({ ...row, source: 'personal' as const })),
    ...groupRows.map(row => ({ ...row, source: 'shared' as const })),
  ];
  const analysis = useAnalysisWorkList(personalDatabase, viewerUserId, groupId);
  return <ApplianceLibrary key={JSON.stringify([viewerUserId, groupId])} joined allowDeviceManual={allowDeviceManual} items={items} personalReady={Boolean(personal)} showPersonalUnavailable={showPersonalUnavailable} sharedReady={Boolean(appliances)}
    busy={busy} hasAnalysis={analysis.items.length > 0 || Boolean(analysis.failed)} analysisPending={analysis.pending} analysisAvailable={applianceAnalysisConfigured()}
    header={<>{header}<AnalysisWorkRows items={analysis.items} showScope onRetry={analysis.failed ? analysis.retry : undefined}
      onOpen={item => (item.groupId ? onReview : onPersonalReview)?.(item.applianceId, item.id)} /></>}
    onOpen={(source, id) => source === 'personal' ? onPersonal?.(id) : onOpen?.(id)}
    onAdd={() => onReview?.()}
    footer={rows.some(row => row.deleted) ? <AccordionSection title="削除した共有家電" expanded={deletedOpen} onToggle={() => setDeletedOpen(value => !value)}>
      {rows.filter(row => row.deleted).map(row => <View key={row.id}><Text style={[typography.caption, { color: palette.muted }]}>{row.displayName}</Text>
        <AppButton title={`「${row.displayName}」の復元内容を確認`} variant="quiet" onPress={() => onOpen?.(row.id)} /></View>)}
    </AccordionSection> : undefined} />;
}
