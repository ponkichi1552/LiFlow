import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import type { ApplianceCareUsage, UploadedManualInput } from './api-contracts';
import { ManualUploadInput } from './manual-upload-input';
import { ManualAnalysisConsent } from './manual-analysis-consent';
import { ApplianceAiAccount, applianceAnalysisConfigured } from '@/features/appliance-care/ai-account';
import { SettingsAction, SettingsGroup } from '../../components/settings-controls';
import { palette, typography } from '../../components/planner-ui';

type ManualAnalysisControlsProps = {
  retained?: boolean; hasManual: boolean; disabled: boolean; inputDisabled?: boolean; phase?: 'preparing' | 'analyzing'; reviewing?: boolean;
  canAnalyze: boolean; reanalysis?: boolean; shared?: boolean;
  filename?: string; documentKey?: object | string; getDocumentKey?(): object | string | undefined; reviewScope?: string;
  picking?: boolean; onPickingChange?(picking: boolean): boolean | void;
  invalidManual?: string;
  onRetryStatus?(): void;
  onManual(manual: UploadedManualInput | undefined, filename?: string): void;
  onAnalyze(): void;
};

/** Personal and shared registration both accept a PDF without a product-entry step. */
export function ManualAnalysisForm({ usage, onReady, ...props }: ManualAnalysisControlsProps & {
  usage?: ApplianceCareUsage; onReady(ready: boolean): void;
}) {
  return <ManualAnalysisControls {...props} unavailable={!applianceAnalysisConfigured()} renderAccount={visible =>
    <ApplianceAiAccount visible={visible} disabled={props.inputDisabled ?? false} onReady={onReady} usageOverride={usage} />} />;
}

export function ManualAnalysisControls({ retained, hasManual, filename, disabled, inputDisabled = false, phase, reviewing = false, picking, canAnalyze,
  reanalysis = false, shared = false, invalidManual, documentKey, getDocumentKey, reviewScope,
  onManual, onPickingChange, onAnalyze, onRetryStatus, renderAccount, unavailable = false }: ManualAnalysisControlsProps & {
  unavailable?: boolean;
  renderAccount?(visible: boolean): ReactNode;
}) {
  const hasDocument = hasManual || retained;
  const showAnalysis = Boolean(hasDocument && !phase && !invalidManual && !reviewing && !unavailable);
  const selectedName = filename ?? (retained ? '保存済みの取扱説明書' : '選択したPDF');
  const approvalTarget = documentKey ?? selectedName;
  const canConfirm = showAnalysis && canAnalyze && !disabled && !inputDisabled && !picking;
  const [review, setReview] = useState<{
    target: object | string; scope?: string; filename: string; shared: boolean; reanalysis: boolean;
  } | null>(null);
  const openApproval = useRef<typeof review>(null);
  const currentReview = review && canConfirm && review.target === approvalTarget && review.scope === reviewScope
    && review.filename === selectedName && review.shared === shared && review.reanalysis === reanalysis;
  if (review && !currentReview) setReview(null);
  useLayoutEffect(() => {
    if (!currentReview) openApproval.current = null;
  }, [currentReview, approvalTarget, canConfirm, reanalysis, reviewScope, selectedName, shared]);
  const closeReview = () => {
    openApproval.current = null;
    setReview(null);
  };
  const picker = phase ? <View style={{ gap: 8 }}>
    {filename ? <Text numberOfLines={2} style={[typography.body, { color: palette.ink }]}>{filename}</Text> : null}
    {phase === 'analyzing' && onRetryStatus ? <>
      <Text accessibilityRole="alert" style={[typography.caption, { color: palette.warning }]}>解析状況を更新できませんでした。</Text>
      <SettingsAction title="解析状況を確認" placement="page" onPress={onRetryStatus} />
    </> : <>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <ActivityIndicator accessible={false} color={palette.accent} />
        <Text accessibilityLiveRegion="polite" style={[typography.control, { color: palette.ink, flex: 1 }]}>
          {phase === 'preparing' ? 'PDFを準備中…' : '解析中'}
        </Text>
      </View>
      {phase === 'analyzing' ? <Text style={[typography.caption, { color: palette.muted }]}>家電一覧で状況を確認できます。</Text> : null}
    </>}
  </View> : unavailable ? <View style={{ gap: 8 }}>
    {filename || reviewing ? <Text style={[typography.body, { color: palette.ink }]}>{filename ?? '保存済みの取扱説明書'}</Text> : null}
    {invalidManual ? <Text accessibilityRole="alert" style={[typography.caption, { color: palette.warning }]}>{invalidManual}</Text> : null}
    {!reviewing ? <Text style={[typography.body, { color: palette.muted }]}>この環境ではPDFを解析できません。</Text> : null}
  </View>
    : <ManualUploadInput retained={retained} selected={hasManual} filename={filename} disabled={inputDisabled}
    needsReplacement={Boolean(invalidManual)} analysisError={invalidManual} onPickingChange={onPickingChange} onChange={onManual} />;

  return <View style={{ gap: 14 }}>
    {hasDocument || phase ? <SettingsGroup title="取扱説明書" compact>{picker}</SettingsGroup> : picker}
    {renderAccount?.(showAnalysis)}
    {showAnalysis && canAnalyze && !disabled ? <SettingsAction intent="primary" placement="page" compact={false}
      title={reanalysis ? '再解析の内容を確認' : '解析内容を確認'} disabled={inputDisabled || picking}
      onPress={() => {
        if (!canConfirm || openApproval.current || getDocumentKey && getDocumentKey() !== approvalTarget) return;
        const next = { target: approvalTarget, scope: reviewScope, filename: selectedName, shared, reanalysis };
        openApproval.current = next;
        setReview(next);
      }} /> : null}
    {currentReview ? <ManualAnalysisConsent filename={selectedName} shared={shared} reanalysis={reanalysis}
      onCancel={closeReview} onConfirm={() => {
        if (openApproval.current !== review) return;
        closeReview();
        if (getDocumentKey && getDocumentKey() !== approvalTarget) return;
        onAnalyze();
      }} /> : null}
  </View>;
}
