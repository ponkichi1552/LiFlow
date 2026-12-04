import { customChoreReady } from './custom-chore-readiness';
import { router, useFocusEffect } from 'expo-router';
import { backOrReplace, personalChoreSettings } from '../settings/settings-back';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Text } from 'react-native';
import { AppButton, Page, SectionHeading, typography, palette } from '../../components/planner-ui';
import { SettingsPanel } from '../../components/settings-controls';
import { SettingsCheckbox } from '../../components/settings-checkbox';
import { usePersonalSettingsData } from '@/hooks/use-personal-settings-data';
import { addPersonalChore } from '../../platform/storage/repository';
import { optionalCustomChoreInput } from '../../domain/chores/custom-chore';
import { ChoreAddHeader, CustomChoreFields } from './custom-chore-fields';
import { initialCustomChoreOptions, CustomChoreOptionsFields, CustomChoreStepsField, parsedCustomChoreOptions } from './custom-chore-options';
import { useChoreDraftExit } from './use-chore-draft-exit';

const initialDraft = { name: '', interval: '', learnCadenceFromHistory: false, ...initialCustomChoreOptions };

export function AddPersonalChoreScreen() {
  const data = usePersonalSettingsData();
  const [draft, setDraft] = useState(initialDraft); const input = useRef(draft);
  const pending = useRef(false);
  const alive = useRef(true);
  const visit = useRef(0);
  useFocusEffect(useCallback(() => () => { visit.current++; }, []));
  const created = useRef<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [savedId, setSavedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const dirty = !savedId && draft !== initialDraft && Object.keys(initialDraft).some(key => {
    const field = key as keyof typeof initialDraft;
    return draft[field] !== initialDraft[field];
  });
  const allowSavedExit = useChoreDraftExit(dirty, busy && !savedId, pending);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const edit = (patch: Partial<typeof draft>) => {
    if (pending.current || created.current) return;
    input.current = { ...input.current, ...patch };
    setDraft(input.current);
    setError(null);
  };
  const open = (id: string) => router.replace({ pathname: '/settings/chore/[id]', params: { id, source: 'personal' } });
  const save = async () => {
    if (pending.current) return; pending.current = true; setBusy(true); setError(null);
    const savingVisit = visit.current;
    try {
      if (!created.current) {
        const cycle = optionalCustomChoreInput(input.current.name, input.current.interval);
        const value = { ...cycle, ...parsedCustomChoreOptions(input.current),
          ...(cycle.intervalDays === undefined && input.current.learnCadenceFromHistory ? { learnCadenceFromHistory: true } : {}) };
        const chore = await addPersonalChore(data.database, value); created.current = chore.id;
        if (alive.current) setSavedId(chore.id);
      }
      await data.refresh(); if (data.readError()) throw new Error('端末に追加済みです。もう一度開いてください。');
      if (alive.current && savingVisit === visit.current) { allowSavedExit(); open(created.current); }
    } catch (cause) { if (alive.current) setError(created.current ? '端末に追加済みです。もう一度開いてください。' : cause instanceof Error ? cause.message : '追加できませんでした。'); }
    finally { pending.current = false; if (alive.current) setBusy(false); }
  };
  return <Page keyboardAware header={<ChoreAddHeader onBack={() => { if (created.current) visit.current++; backOrReplace(router, personalChoreSettings); }} disabled={busy && !savedId} />} contentStyle={{ paddingTop: 10 }}
    footer={<>{error ? <Text accessibilityRole="alert" style={[typography.caption, { color: palette.warning, paddingBottom: 8 }]}>{error}</Text> : null}
      <AppButton title={savedId ? '追加済みの家事を開く' : '追加'} onPress={() => void save()} disabled={busy || !savedId && !customChoreReady(draft.name, draft.interval, true)} /></>}>
    <SettingsPanel><CustomChoreFields name={draft.name} interval={draft.interval} optionalCycle disabled={busy || Boolean(savedId)} onName={name => edit({ name })} onInterval={interval => edit({ interval })} />
      {!draft.interval.trim() ? <SettingsCheckbox label="実施履歴から予定を提案" value={draft.learnCadenceFromHistory} disabled={busy || Boolean(savedId)}
        onValueChange={learnCadenceFromHistory => edit({ learnCadenceFromHistory })} /> : null}
    </SettingsPanel>
    <SectionHeading title="任意" level="subsection" />
    <SettingsPanel><CustomChoreOptionsFields value={draft} onChange={edit} disabled={busy || Boolean(savedId)} />
      <CustomChoreStepsField value={draft.steps} onChange={steps=>edit({steps})} disabled={busy || Boolean(savedId)} /></SettingsPanel>
  </Page>;
}
