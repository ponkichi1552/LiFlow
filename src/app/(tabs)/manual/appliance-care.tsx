import { readWithDisplayRetry, retryPlannerDisplayRead } from '@/platform/storage/planner-read-retry';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { ActionLabel, AppButton, Card, Page, SectionHeading, palette, typography } from '@/components/planner-ui';
import { NumberInputField } from '@/components/number-input-field';
import { parseSettingInteger } from '@/domain/chores/settings-patch';
import type { UploadedManualInput, ApplianceCareApiResponse, ProductVerifiedResponse } from '@/features/appliance-care/api-contracts';
import { ManualAnalysisForm } from '@/features/appliance-care/manual-analysis-form';
import { MaintenanceTaskCard } from '@/features/appliance-care/appliance-detail-content';
import { useLocalManualPages, type ApplianceManualAccess } from '@/features/appliance-care/appliance-manual-action';
import { SettingsHeader } from '@/components/settings-header';
import { useTargetAnalysisWork } from '@/features/appliance-care/use-analysis-work';
import { applianceReanalysisOptions, type AnalysisWork } from '@/features/appliance-care/analysis-work';
import { useAnalysisListOnTabReturn } from '@/features/appliance-care/use-analysis-list-on-tab-return';
import { useWorkspace } from '@/hooks/use-workspace';
import type { ApplianceCareTaskDraft } from '@/features/appliance-care/contracts';
import { automaticApplianceTasks, defaultApplianceCycles } from '@/features/appliance-care/auto-save-policy';
import { applianceDisplayName, appliancePrimaryName } from '@/features/appliance-care/display-name';
import { manualModelPageLabel, manualModelPages } from '@/features/appliance-care/manual-model-pages';
import { usePlannerData } from '@/hooks/use-planner-data';
import { loadApplianceCareReviewContext, saveReviewedApplianceCare, saveReviewedApplianceCycles } from '@/platform/storage/repository';
import type { ApplianceCareReviewContext } from '@/platform/storage/repository';
import { applianceTaskCadenceKey, findApplianceTaskChore } from '@/features/appliance-care/persistence-policy';
import { isCurrentManualViewer } from '@/platform/appliance-care/manual-viewer-access';
import type { ManualReadScope } from '@/platform/storage/appliance-access';
import { readScopedApplianceManual } from '@/platform/storage/appliance-manuals';
import { deviceAnalysisWork } from '@/platform/storage/analysis-work';

type PreparedReview = { updatedAt: string | null; cycles: Record<number, string> };

export default function ApplianceCareScreen() {
  const params = useLocalSearchParams<{ applianceId?: string; returnTo?: string; workId?: string }>();
  const applianceId = Array.isArray(params.applianceId) ? params.applianceId[0] : params.applianceId;
  const workId = Array.isArray(params.workId) ? params.workId[0] : params.workId;
  const returnToParam = Array.isArray(params.returnTo) ? params.returnTo[0] : params.returnTo;
  const { userId } = useWorkspace();
  const owner = isCurrentManualViewer(userId) ? userId : null;
  const returnTo = returnToParam === '/chores' ? '/chores' : returnToParam === '/manual' ? '/manual' : undefined;
  return <PrivateApplianceEditor key={JSON.stringify([owner, applianceId, workId])} applianceId={applianceId} workId={workId} returnTo={returnTo} owner={owner} />;
}

function PrivateApplianceEditor({ applianceId: initialApplianceId, workId, returnTo, owner }: { applianceId?: string; workId?: string; owner: string | null; returnTo?: '/chores' | '/manual' }) {
  const { database, refresh, readError } = usePlannerData({ personal: true });
  const [applianceId, setApplianceId] = useState(initialApplianceId);
  const [selectedWorkId, setSelectedWorkId] = useState(workId);
  const { value: analysis, focused, failed: workReadFailed, retry: retryWorkRead } = useTargetAnalysisWork(database, owner, undefined, applianceId, selectedWorkId);
  const trackSubmission = useAnalysisListOnTabReturn(analysis);
  const [canAnalyze, setCanAnalyze] = useState(false);
  const [manual, setManual] = useState<UploadedManualInput>();
  const [filename, setFilename] = useState<string>();
  const [picking, setPicking] = useState(false); const pickingRef = useRef(false);
  const manualRef = useRef<UploadedManualInput | undefined>(undefined);
  const [category, setCategory] = useState('');
  const [received, setReceived] = useState<{ owner: string; result: ApplianceCareApiResponse } | null>(null);
  const result = received?.owner === owner ? received?.result ?? null : null;
  const savedApplianceId = useRef<string | undefined>(applianceId);
  const [analysisSaved, setAnalysisSaved] = useState(false);
  const savingRef = useRef(false);
  const appliedWork = useRef<string | null>(null);
  const [preparedReview, setPreparedReview] = useState<PreparedReview>();
  const [cycleValues, setCycleValues] = useState<Record<number, string>>({});
  const [working, setWorking] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [savedContext, setSavedContext] = useState<ApplianceCareReviewContext | null>(null);
  const [targetRead, setTargetRead] = useState<{ database: typeof database; found: boolean } | null>(null);
  const [targetRetry, setTargetRetry] = useState(0);
  const [displayError, setDisplayError] = useState(false);
  const [displayRetry, setDisplayRetry] = useState(false);
  const currentTarget = targetRead?.database === database ? targetRead : null;
  const targetError = Boolean(applianceId && currentTarget?.found === false);
  const loadingAppliance = Boolean(applianceId) && !currentTarget;
  const applianceAvailable = !applianceId || currentTarget?.found === true;
  const analyzing = analysis?.state === 'pending';
  const previous = analysis && analysis.state !== 'pending' ? analysis : null;
  const retainedDigest = previous?.manualDigest ?? savedContext?.appliance.analysis?.manualSource?.sha256;

  useEffect(() => {
    if (!applianceId) return;
    return readWithDisplayRetry(() => loadApplianceCareReviewContext(database, applianceId, owner), context => {
      setSavedContext(context);
      setTargetRead({ database, found: Boolean(context) });
      if (context) setCategory(context.appliance.category ?? '');
    }, () => setTargetRead(current => current && current.database === database && current.found ? current : { database, found: false }));
  }, [applianceId, database, owner, targetRetry]);

  const verified = result?.status === 'verified' ? result : undefined;
  const invalidManual = result?.status === 'error' && result.code === 'INVALID_MANUAL';
  const displayed = analysisSaved ? savedContext?.appliance : undefined;
  const displayedProduct = displayed ?? verified?.product;
  const verifiedName = displayedProduct ? applianceDisplayName(displayedProduct) : '';
  const primaryName = displayedProduct ? appliancePrimaryName({ ...displayedProduct, analysis: verified?.analysis }, verifiedName) : '';
  const modelPage = verified?.analysis.manualSource && (displayed
    ? manualModelPageLabel(displayed.modelNumber, displayed.analysis.modelPages)
    : manualModelPageLabel(verified.product.modelNumber, verified.product.modelPages));
  const savedId = savedContext?.appliance.id;
  const manualAccess = useLocalManualPages(analysisSaved && savedId && verified?.analysis.manualSource ? {
    database, digest: verified.analysis.manualSource.sha256, label: primaryName, accessKey: JSON.stringify([owner, savedId]),
    readScope: { kind: 'appliance', id: savedId, owner },
  } : undefined);
  const cycleBaseline = useMemo(() => verified && savedContext ? defaultApplianceCycles(verified.analysis, savedContext.chores) : null,
    [verified, savedContext]);
  const cyclesChanged = Boolean(cycleBaseline && verified?.analysis.tasks.some((_, index) => (cycleValues[index] ?? '').normalize('NFKC').trim() !== cycleBaseline[index]));

  const analyze = async () => {
    if (savingRef.current || pickingRef.current || analyzing || !applianceAvailable || invalidManual) return;
    if (!canAnalyze || !owner) { setMessage('ログインと正規端末の確認が済むまで家電AIは利用できません。'); return; }
    savingRef.current = true;
    setWorking(true);
    setPreparing(true);
    setMessage(null);
    setSavedNotice(null);
    setReceived(null);
    setAnalysisSaved(false);
    setDisplayError(false);
    try {
      const id = await trackSubmission(async () => {
        const scope: ManualReadScope | undefined = previous ? { kind: 'analysis', id: previous.id, owner }
          : savedId ? { kind: 'appliance', id: savedId, owner } : undefined;
        const stored = !manualRef.current && retainedDigest && scope
          ? await readScopedApplianceManual(database, retainedDigest, scope, () => isCurrentManualViewer(owner)) : null;
        const submitted = manualRef.current ?? (stored && { base64: stored, rightsConfirmed: true as const });
        if (!submitted) throw new Error('取扱説明書PDFを選んでください。');
        const reanalysis = applianceReanalysisOptions(applianceId ? savedContext?.appliance : undefined);
        const { startAnalysisWork } = await import('@/platform/appliance-care/analysis-work');
        return startAnalysisWork(database, { owner, target: { applianceId }, filename: manualRef.current ? filename : previous?.filename ?? savedContext?.appliance.displayName,
          ...(savedContext && applianceId ? { basis: { personalUpdatedAt: savedContext.appliance.updatedAt } } : {}),
          requiredManualDigest: reanalysis.requiredManualDigest,
          request: { identifyFromManual: true, manual: submitted, ...reanalysis.request } });
      });
      setSelectedWorkId(id);
    } catch {
      setMessage('解析を開始できませんでした。');
    } finally {
      savingRef.current = false;
      setWorking(false);
      setPreparing(false);
    }
  };

  const refreshSavedAppliance = useCallback(async (verifiedResult: ProductVerifiedResponse) => {
    if (!savedApplianceId.current) return;
    try {
      const context = await loadApplianceCareReviewContext(database, savedApplianceId.current, owner);
      if (!context) throw new Error('保存した家電を読み込めませんでした。');
      if (context.appliance.analysis.analyzedAt !== verifiedResult.analysis.analyzedAt
        || context.appliance.analysis.manualSource?.sha256 !== verifiedResult.analysis.manualSource?.sha256) {
        throw new Error('家電の解析結果が更新されました。');
      }
      await refresh();
      if (readError?.()) throw new Error('家電一覧を読み直せませんでした。');
      setSavedContext(context);
      setCycleValues(defaultApplianceCycles(verifiedResult.analysis, context.chores));
      setDisplayError(false); setDisplayRetry(false);
      return true;
    } catch { return false; }
  }, [database, owner, refresh, readError]);
  useEffect(() => {
    if (!displayRetry || !focused || !verified || !owner) return;
    return retryPlannerDisplayRead(async () => await refreshSavedAppliance(verified) ?? false, recovered => {
      setDisplayRetry(false); setDisplayError(!recovered);
    });
  }, [displayRetry, focused, owner, verified, refreshSavedAppliance]);
  const recoverSavedDisplay = useCallback(async (output: ProductVerifiedResponse) => {
    if (!await refreshSavedAppliance(output)) setDisplayRetry(true);
  }, [refreshSavedAppliance]);
  const retryDisplay = async () => {
    if (!verified || savingRef.current || pickingRef.current) return;
    savingRef.current = true; setWorking(true);
    try { setDisplayError(!await refreshSavedAppliance(verified)); }
    finally { savingRef.current = false; setWorking(false); }
  };
  const persistAnalysis = useCallback(async (verifiedResult: ProductVerifiedResponse, review: PreparedReview, values?: Record<number, string>) => {
    const approvedTasks = values ? automaticApplianceTasks(verifiedResult.analysis, values).map((approved, index) =>
      (values[index] ?? '').normalize('NFKC').trim() === review.cycles[index] ? { task: approved.task } : approved)
      : verifiedResult.analysis.tasks.map(task => ({ task }));
    const modelPages = verifiedResult.analysis.manualSource && manualModelPages(verifiedResult.product.modelNumber, verifiedResult.product.modelPages);
    if (!owner || !isCurrentManualViewer(owner)) throw new Error('解析結果を保存するアカウントを確認してください。');
    const saved = await saveReviewedApplianceCare(database, {
      ...(savedApplianceId.current ? { applianceId: savedApplianceId.current } : {}),
      manufacturer: verifiedResult.product.manufacturer,
      productName: verifiedResult.product.productName,
      modelNumber: verifiedResult.product.modelNumber,
      category: verifiedResult.product.category ?? category,
      officialProductUrl: verifiedResult.officialSources.productUrl,
      manualUrl: verifiedResult.officialSources.manualUrl,
    }, { ...verifiedResult.analysis, ...(modelPages ? { modelPages } : {}) }, approvedTasks, undefined, review.updatedAt, owner);
    savedApplianceId.current = saved.applianceId;
    setAnalysisSaved(true);
    setSavedNotice(`解析結果を保存しました${saved.scheduledTaskCount ? `・定期予定${saved.scheduledTaskCount}件` : ''}${saved.duplicateTaskCount ? `・同名の登録済み${saved.duplicateTaskCount}件` : ''}`);
    await recoverSavedDisplay(verifiedResult);
  }, [database, category, owner, recoverSavedDisplay]);

  const applyVerifiedAnalysis = useCallback(async (work: AnalysisWork, output: ProductVerifiedResponse) => {
    const id = applianceId ?? `appliance.analysis.${work.id}`;
    savedApplianceId.current = id;
    const context = await loadApplianceCareReviewContext(database, id, owner);
    if (applianceId && !context) throw new Error('登録した家電を読み込めませんでした。');
    if (context?.appliance.analysis?.analyzedAt === output.analysis.analyzedAt
      && context.appliance.analysis?.manualSource?.sha256 === work.manualDigest) {
      setAnalysisSaved(true);
      await recoverSavedDisplay(output);
      return;
    }
    if (applianceId && context && !work.basis?.personalUpdatedAt && Date.parse(context.appliance.updatedAt) > work.createdAt) {
      throw new Error('解析の開始後に家電が更新されました。最新の家電を開いてください。');
    }
    const review = { updatedAt: work.basis?.personalUpdatedAt ?? context?.appliance.updatedAt ?? null,
      cycles: defaultApplianceCycles(output.analysis, context?.chores) };
    setPreparedReview(review);
    setCycleValues(review.cycles);
    await persistAnalysis(output, review);
  }, [applianceId, database, owner, persistAnalysis, recoverSavedDisplay]);

  const removeSavedWork = useCallback(async (viewer: string, id: string) => {
    // The appliance is committed. Reopening a retained receipt checks its digest and analysis date before saving.
    await deviceAnalysisWork(database).remove(viewer, id).catch(() => setMessage('保存済みの解析が一覧に残っています。'));
  }, [database]);

  useEffect(() => {
    if (!focused || !owner || !applianceAvailable || !analysis?.result || appliedWork.current === analysis.id || savingRef.current || working) return;
    appliedWork.current = analysis.id;
    const output = analysis.result;
    if (output.status === 'verified') savingRef.current = true;
    void Promise.resolve().then(async () => {
      setReceived({ owner, result: output });
      if (output.status !== 'verified') return;
      setWorking(true);
      setAnalysisSaved(false);
      setMessage(null);
      setSavedNotice(null);
      setPreparedReview(undefined);
      setCycleValues({});
      await applyVerifiedAnalysis(analysis, output);
      await removeSavedWork(owner, analysis.id);
    }).catch(() => {
      setMessage('解析結果を保存できませんでした。');
    }).finally(() => { savingRef.current = false; setWorking(false); });
  }, [analysis, applianceAvailable, applyVerifiedAnalysis, focused, owner, removeSavedWork, working]);

  const saveChanges = async () => {
    if (!verified || displayError || displayRetry || savingRef.current || pickingRef.current) return;
    if (!owner || !isCurrentManualViewer(owner)) { setMessage('アカウントを確認して家電を開き直してください。'); return; }
    savingRef.current = true;
    setWorking(true);
    setMessage(null);
    setSavedNotice(null);
    try {
      if (analysisSaved) {
        if (!savedContext || !cycleBaseline) throw new Error('保存した家電を読み直してください。');
        const edits = automaticApplianceTasks(verified.analysis, cycleValues).flatMap(({ task, userIntervalDays }, index) => {
          if ((cycleValues[index] ?? '').normalize('NFKC').trim() === cycleBaseline[index]) return [];
          const chore = findApplianceTaskChore(savedContext.appliance, savedContext.chores, task.name);
          return [{ taskName: task.name, expectedCadence: applianceTaskCadenceKey(chore), days: userIntervalDays }];
        });
        await saveReviewedApplianceCycles(database, savedContext.appliance.id, savedContext.appliance.updatedAt, edits, owner);
        await recoverSavedDisplay(verified);
        setSavedNotice('周期の変更を保存しました');
      } else {
        if (!analysis || analysis.id !== appliedWork.current) throw new Error('解析を開き直してください。');
        if (preparedReview) await persistAnalysis(verified, preparedReview, cycleValues);
        else await applyVerifiedAnalysis(analysis, verified);
        await removeSavedWork(owner, analysis.id);
      }
    }
    catch (cause) {
      setMessage(cause instanceof RangeError ? '周期は1〜3650日の整数で入力してください。'
        : analysisSaved ? '周期を保存できませんでした。' : '解析結果を保存できませんでした。');
    }
    finally { savingRef.current = false; setWorking(false); }
  };

  const openSavedAppliance = () => {
    if (!savedApplianceId.current) return;
    router.push({ pathname: '/manual/appliances/[id]', params: { id: savedApplianceId.current, ...(returnTo ? { returnTo } : {}) } });
  };

  const manualForm = <ManualAnalysisForm retained={Boolean(retainedDigest)} hasManual={Boolean(manual)}
    documentKey={manual ?? retainedDigest} getDocumentKey={() => manualRef.current ?? retainedDigest} reviewScope={owner ?? undefined}
    filename={analyzing ? analysis?.filename : filename ?? analysis?.filename} phase={analyzing ? 'analyzing' : preparing ? 'preparing' : undefined}
    picking={picking} canAnalyze={canAnalyze} reanalysis={Boolean(applianceId)} reviewing={Boolean(verified)}
    onRetryStatus={workReadFailed ? retryWorkRead : undefined}
    invalidManual={invalidManual ? result.message : undefined}
    usage={result?.usage} onReady={setCanAnalyze} onPickingChange={value => {
      if (value && (savingRef.current || analyzing)) return false;
      pickingRef.current = value; setPicking(value);
    }}
    disabled={!applianceAvailable} inputDisabled={!applianceAvailable || working}
    onManual={(value, name) => {
      if (!value || savingRef.current) return;
      if (analysisSaved && savedApplianceId.current) setApplianceId(savedApplianceId.current);
      setSelectedWorkId(undefined);
      manualRef.current = value;
      setManual(value);
      setFilename(name);
      setReceived(null);
      setAnalysisSaved(false);
      setMessage(null);
      setSavedNotice(null);
      setDisplayError(false);
    }} onAnalyze={() => void analyze()} />;

  const goBack = () => { if (returnTo) router.dismissTo(returnTo); else router.back(); };
  const header = <SettingsHeader title={verified ? '解析結果' : applianceId ? 'PDFを再解析' : '家電を追加'} onBack={goBack} />;
  if (selectedWorkId && !analysis && !result && !preparing) return <Page header={header} onEdgeBack={goBack}>
    <Text accessibilityRole={workReadFailed || analysis === null || !owner ? 'alert' : undefined} style={styles.body}>
      {workReadFailed ? '保存した解析を読み込めませんでした。' : !owner || analysis === null ? 'この解析は見つかりませんでした。' : '保存した解析を読み込んでいます。'}
    </Text>
    {workReadFailed ? <AppButton title="解析状況を確認" onPress={retryWorkRead} /> : null}
  </Page>;
  return (
    <Page keyboardAware header={header} onEdgeBack={goBack}>
      {targetError ? <Card><Text accessibilityRole="alert" style={styles.message}>登録した家電を読み込めませんでした。</Text>
        <AppButton title="家電を再読込" variant="secondary" onPress={() => {
          setTargetRead(null);
          setTargetRetry(before => before + 1);
        }} /></Card> : null}
      {loadingAppliance ? <Text style={styles.note}>家電を読み込んでいます。</Text> : null}
      {message ? <Text accessibilityRole="alert" style={styles.message}>{message}</Text> : null}
      {displayError ? <Card><Text accessibilityRole="alert" style={styles.message}>家電は保存済みです。</Text>
        <AppButton title="表示を再読込" variant="secondary" disabled={working || picking} onPress={() => void retryDisplay()} /></Card> : null}
      {result?.status === 'not_found' ? (
        <Card><Text accessibilityRole="alert" style={styles.body}>製品を特定できませんでした。</Text></Card>
      ) : null}
      {result?.status === 'error' && !invalidManual ? (
        <Card><Text accessibilityRole="alert" style={styles.body}>{result.message}</Text></Card>
      ) : null}
      {result?.status === 'ambiguous' ? <Card><Text style={styles.body}>製品を特定できませんでした。</Text></Card> : null}

      {verified ? (
        <>
          <Pressable accessibilityRole={analysisSaved ? 'button' : undefined}
            accessibilityLabel={analysisSaved ? '保存した家電のお手入れ詳細を開く' : undefined} disabled={!analysisSaved}
            accessibilityValue={analysisSaved ? { text: primaryName } : undefined}
            onPress={openSavedAppliance} style={styles.resultNavigation}>
            <Text style={styles.resultTitle}>{primaryName}</Text>
            {primaryName !== verifiedName ? <Text style={styles.note}>{verifiedName}</Text> : null}
            {analysisSaved ? <>
              <Text accessibilityLiveRegion="polite" style={styles.note}>{savedNotice ?? '保存済み'}</Text>
              <ActionLabel label="お手入れ詳細を開く" style={styles.link} />
            </>
              : <Text accessibilityLiveRegion="polite" style={styles.note}>{working ? '解析結果を保存中…' : message ? '' : '解析結果は未保存です。'}</Text>}
          </Pressable>
          {!analysisSaved && !working ? <AppButton title="解析結果の保存を再試行" variant="secondary" onPress={() => void saveChanges()} disabled={picking} /> : null}
          {modelPage ? <Text style={styles.note}>{modelPage}</Text> : null}
        </>
      ) : null}

      {!verified ? manualForm : null}
      {verified ? (
        <>
          {verified.analysis.tasks.length ? <SectionHeading title="お手入れ項目・周期の変更" /> : <Text style={styles.note}>お手入れ項目はありません。</Text>}
          {verified.analysis.tasks.map((task, index) => (
            <TaskReviewCard
              key={`${index}-${task.name}`}
              task={task}
              manual={manualAccess}
              working={working || displayError || displayRetry || (!analysisSaved && !preparedReview)}
              cycleValue={cycleValues[index] ?? ''}
              onChangeCycle={(value) => setCycleValues((current) => ({ ...current, [index]: value }))}
            />
          ))}
          {analysisSaved && cyclesChanged ? <AppButton title={working ? '保存中…' : '周期の変更を保存'} onPress={() => void saveChanges()} disabled={working || picking || displayError || displayRetry} /> : null}
          {manualForm}
        </>
      ) : null}
    </Page>
  );
}

function TaskReviewCard({ task, manual, working, cycleValue, onChangeCycle }: {
  task: ApplianceCareTaskDraft;
  manual?: ApplianceManualAccess;
  working: boolean;
  cycleValue: string;
  onChangeCycle: (value: string) => void;
}) {
  const invalid = cycleValue.trim() !== '' && parseSettingInteger(cycleValue, 1, 3650) === undefined;
  return <MaintenanceTaskCard task={task} manual={manual} schedule={<View>
      <View style={styles.cycleRow}>
        <View style={styles.flexCopy}>
          <Text style={styles.fieldLabel}>周期</Text>
        </View>
        <NumberInputField value={cycleValue} editable={!working} onChangeText={onChangeCycle} accessibilityLabel={`${task.name}の周期`} placeholder="任意" />
      </View>
      {invalid ? <Text accessibilityRole="alert" style={styles.message}>1〜3650日の整数で入力してください。</Text>
        : <Text style={styles.note}>{task.recommendedIntervalDays === undefined ? '空欄なら定期予定なし' : `空欄なら推奨の${task.recommendedIntervalDays}日`}</Text>}
    </View>} />;
}

const styles = StyleSheet.create({
  field: { gap: 6 },
  resultNavigation: { borderWidth: 1, borderColor: palette.border, borderRadius: 16, padding: 16, gap: 6 },
  fieldLabel: { ...typography.label, color: palette.ink, fontWeight: '700' },
  note: { ...typography.caption, color: palette.muted },
  body: { ...typography.body, color: palette.muted },
  message: { ...typography.body, color: palette.warning },
  resultTitle: { ...typography.section, color: palette.ink, fontWeight: '700' },
  link: { ...typography.label, color: palette.accent, fontWeight: '600' },
  cycleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, paddingVertical: 8, borderTopWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: palette.border },
  flexCopy: { flex: 1, gap: 3 },
});
