import { router } from 'expo-router';
import { Text } from 'react-native';
import { SafeAreaView } from '@/components/screen-safe-area';
import { WorkspaceTab } from '@/components/workspace-tab';
import { AppButton, palette, typography } from '@/components/planner-ui';
import { ApplianceLibrary } from '@/features/appliance-care/appliance-library';
import { applianceAnalysisConfigured } from '@/features/appliance-care/ai-account';
import { useSQLiteContext } from 'expo-sqlite';
import { useWorkspace } from '@/hooks/use-workspace';
import { useAnalysisWorkList } from '@/features/appliance-care/use-analysis-work';
import { AnalysisWorkRows } from '@/features/appliance-care/analysis-work-rows';
import { finishStartupDisplay } from '@/platform/diagnostics/startup-splash';
import { usePersonalApplianceLibrary } from '@/features/appliance-care/personal-appliance-library';

export default function ManualScreen() {
  return <WorkspaceTab view="appliances"><PersonalManualScreen /></WorkspaceTab>;
}

function PersonalManualScreen() {
  const database = useSQLiteContext();
  const library = usePersonalApplianceLibrary();
  const { userId } = useWorkspace();
  const analysis = useAnalysisWorkList(database, userId);
  const hasAnalysis = analysis.items.length > 0 || Boolean(analysis.failed);
  const openAnalysis = (applianceId?: string, workId?: string) => router.push({ pathname: '/manual/appliance-care', params: { applianceId, ...(workId ? { workId } : {}), returnTo: '/manual' } });
  return <SafeAreaView edges={['top']} style={{ flex: 1, backgroundColor: palette.background }} onLayout={finishStartupDisplay}>
    <ApplianceLibrary key={JSON.stringify(userId ?? null)} allowDeviceManual items={library?.items ?? []} personalReady={library?.items !== undefined} showPersonalUnavailable={false}
      hasAnalysis={hasAnalysis} analysisPending={analysis.pending} analysisAvailable={applianceAnalysisConfigured()}
      header={<>{library?.failed ? <>
        <Text accessibilityRole="alert" style={[typography.caption, { color: palette.warning }]}>家電一覧を更新できませんでした。</Text>
        <AppButton title="再読込" variant="quiet" compact onPress={library.refresh} />
      </> : null}
        <AnalysisWorkRows items={analysis.items} onRetry={analysis.failed ? analysis.retry : undefined}
          onOpen={item => openAnalysis(item.applianceId, item.id)} /></>}
      onOpen={(_source, id) => router.push({ pathname: '/manual/appliances/[id]', params: { id, returnTo: '/manual' } })}
      onAdd={() => openAnalysis()} />
  </SafeAreaView>;
}
