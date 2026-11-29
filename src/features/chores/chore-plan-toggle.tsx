import { useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { SettingsCheckbox } from '../../components/settings-checkbox';
import { retryPlannerDisplayRead } from '../../platform/storage/planner-read-retry';
import { AppButton, palette, typography } from '../../components/planner-ui';

export function ChorePlanToggle({ name, enabled, readOnly = false, requiresCycleSelection = false, onConfigure, save, retryRead }: {
  name: string; enabled: boolean; readOnly?: boolean; save: (enabled: boolean) => Promise<{ refreshed: boolean } | void>;
  requiresCycleSelection?: boolean; onConfigure?: () => void;
  retryRead?: () => Promise<boolean>;
}) {
  const [pending, setPending] = useState<boolean | null>(null); const [error, setError] = useState<string | null>(null); const running = useRef(false);
  const [readPending, setReadPending] = useState(false);
  const [readFailed, setReadFailed] = useState(false);
  const read = useRef(retryRead);
  useEffect(() => { read.current = retryRead; }, [retryRead]);
  const finishRead = (recovered: boolean) => {
    setReadFailed(!recovered);
    if (recovered) { setPending(null); setReadPending(false); }
  };
  useEffect(() => {
    if (readPending) return retryPlannerDisplayRead(() => read.current?.() ?? Promise.resolve(false), finishRead);
  }, [readPending]);
  useEffect(() => {
    if (!running.current && pending === enabled) { setPending(null); setReadPending(false); setReadFailed(false); setError(null); }
  }, [enabled, pending]);
  const change = async (value: boolean) => {
    if (running.current || readOnly) return;
    if (value && requiresCycleSelection && onConfigure) { onConfigure(); return; }
    running.current = true; setPending(value); setError(null); let retain = false;
    try { const result = await save(value); if (result?.refreshed === false) { retain = true; setReadPending(true); } }
    catch { setError('予定の設定を保存できませんでした。'); }
    finally { running.current = false; if (!retain) setPending(null); }
  };
  return <View style={{ maxWidth: 180, gap: 4 }}><View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
    <Text style={[typography.caption, { color: palette.muted }]}>予定に追加</Text><SettingsCheckbox value={pending ?? enabled} disabled={readOnly || pending !== null}
      accessibilityLabel={`${name}を予定に追加`} accessibilityHint={readOnly ? '有効・無効はグループの管理者が変更できます' : undefined} onValueChange={value => void change(value)} />
  </View>{error ? <Text accessibilityRole="alert" style={[typography.caption, { color: palette.warning }]}>{error}</Text> : null}
    {readPending && readFailed ? <>
      <Text accessibilityRole="alert" style={[typography.caption, { color: palette.warning }]}>変更は保存済みです。</Text>
      {retryRead ? <AppButton title="表示を再読込" variant="quiet" compact onPress={() => {
        if (running.current) return; running.current = true;
        void retryRead().then(finishRead, () => finishRead(false)).finally(() => { running.current = false; });
      }} /> : null}
    </> : null}</View>;
}
