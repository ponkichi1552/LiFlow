import { useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { FormTextInput } from '../../components/form-text-input';
import { AppButton, palette, typography } from '../../components/planner-ui';

export function ApplianceNicknameEditor({ nickname, revision, shared, disabled, onSave }: {
  nickname: string; revision: string; shared?: boolean; disabled?: boolean; onSave(value: string): Promise<void>;
}) {
  const [draft, setDraft] = useState<{ value: string; revision: string }>();
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const writing = useRef(false);
  if (!draft) return <AppButton title="呼び名を編集" compact variant="quiet" disabled={disabled} onPress={() => {
    setError('');
    setDraft({ value: nickname, revision });
  }} />;
  const stale = revision !== draft.revision;
  return <View style={styles.editor}>
    <Text style={styles.label}>{shared ? '共有の呼び名' : '家電の呼び名'}</Text>
    <FormTextInput accessibilityLabel="家電の呼び名" placeholder="例：リビングの扇風機" value={draft.value} maxLength={120}
      editable={!disabled && !saving && !stale} style={styles.input} onChangeText={value => { setDraft({ ...draft, value }); setError(''); }} />
    {stale || error ? <Text accessibilityRole="alert" style={styles.error}>{stale ? '家電が更新されました。閉じて編集し直してください。' : error}</Text> : null}
    <View style={styles.actions}>
      <AppButton title="閉じる" variant="quiet" compact disabled={saving} onPress={() => setDraft(undefined)} />
      <AppButton title="呼び名を保存" compact disabled={disabled || saving || stale || draft.value.trim() === nickname} onPress={async () => {
        if (writing.current || disabled || stale) return;
        writing.current = true; setSaving(true);
        try { await onSave(draft.value); setDraft(undefined); }
        catch (cause) { setError(cause instanceof Error ? cause.message : '呼び名を保存できませんでした。'); }
        finally { writing.current = false; setSaving(false); }
      }} />
    </View>
  </View>;
}

const styles = StyleSheet.create({
  editor: { gap: 6 }, label: { ...typography.label, color: palette.ink },
  input: { borderWidth: 1, borderColor: palette.border, borderRadius: 10, paddingHorizontal: 12 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8 },
  error: { ...typography.caption, color: palette.warning },
});
