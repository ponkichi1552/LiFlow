import { createDraftNavigation } from '../../settings/draft-navigation.ts';
import { parseSettingInteger } from '../../../domain/chores/settings-patch.ts';
import { parseLocalDate } from '../../../domain/scheduling/local-date.ts';
import type { LocalDate } from '../../../domain/shared/types.ts';
import type { SharedChoreConfiguration, SharedChorePolicy } from '../v2/model.ts';
import { canonicalJson } from '../operations.ts';
import { createV2ConfigurationAutosave } from './configuration-autosave.ts';
import { cloneResponsibilityPolicy, responsibilityPolicyError } from './responsibility-policy.ts';

const limits = { intervalDays: [1, 3650], windowBeforeDays: [0, 14], windowAfterDays: [0, 14] } as const;
type NumericField = keyof typeof limits;
function texts(configuration: SharedChoreConfiguration) {
  return { intervalDays: String(configuration.intervalDays), windowBeforeDays: String(configuration.windowBeforeDays),
    windowAfterDays: String(configuration.windowAfterDays), anchorDate: configuration.anchorDate, monthly: configuration.monthly === true, once: configuration.once === true, active: configuration.active !== false,
    policy: cloneResponsibilityPolicy(configuration.policy) };
}
export interface V2EditorInput { configuration: SharedChoreConfiguration; effectiveFrom: LocalDate;
  save: Parameters<typeof createV2ConfigurationAutosave>[0]['save']; onSaved: () => Promise<void> }

/** An external store keeps remote updates and queued drafts coherent without render-time ref writes. */
export function createV2ConfigurationEditorState(initial: V2EditorInput) {
  let input = initial;
  let effectiveFrom = initial.effectiveFrom;
  let draft = texts(initial.configuration);
  let refreshError: string | null = null;
  const listeners = new Set<() => void>();
  const autosave = createV2ConfigurationAutosave({ configuration: initial.configuration, effectiveFrom: () => effectiveFrom,
    save: (edits, from) => input.save(edits, from), onSaved: async () => {
      refreshError = null;
      await input.onSaved();
    },
    onRefreshError: () => { refreshError = '保存済みです。表示を更新できなかったため、再度開いて確認してください。'; },
  });
  function state() {
    return { draft, effectiveFrom, status: autosave.getSnapshot(), refreshError, ...navigation.state(),
      hasDraft: Object.keys(draft).some((field) => autosave.isDirty(field as keyof typeof draft)),
      policyError: responsibilityPolicyError(draft.policy),
      anchorError: (() => { try {
        parseLocalDate(draft.anchorDate);
        return draft.anchorDate > effectiveFrom ? '繰り返しの開始日は設定の適用開始日以前にしてください。' : null;
      }
        catch { return '日付を年-月-日で入力してください。'; } })() };
  }
  const discard = () => {
    for (const field of Object.keys(draft)) autosave.discard(field as keyof typeof draft);
    autosave.updateDisplayed(input.configuration);
    draft = texts(input.configuration);
    effectiveFrom = input.effectiveFrom;
    publish();
  };
  const navigation = createDraftNavigation({ flush: () => flush(), discard,
    invalid: () => Boolean(snapshot.anchorError || snapshot.policyError || Object.keys(limits).some(field => numberError(field as NumericField))),
    failed: () => autosave.getSnapshot().phase === 'error', publish: () => publish() });
  let snapshot = state();
  function publish() {
    const next = state(); if (canonicalJson(next) === canonicalJson(snapshot)) return;
    snapshot = next;
    for (const listener of listeners) try { listener(); } catch { /* Observer failures cannot discard drafts. */ }
  }
  autosave.subscribe(publish);
  const numberError = (field: NumericField) => {
    const [min, max] = limits[field];
    return parseSettingInteger(draft[field], min, max) === undefined ? `${min}〜${max}日の整数で入力してください。` : null;
  };
  const flush = async () => {
    const saved = await autosave.flush();
    return saved && !snapshot.hasDraft && !snapshot.anchorError && !Object.keys(limits).some((field) => numberError(field as NumericField));
  };
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    getSnapshot: () => snapshot,
    updateInput(next: V2EditorInput) {
      if (next.configuration.ruleVersion < input.configuration.ruleVersion) {
        input = { ...next, configuration: input.configuration }; return;
      }
      if (!snapshot.hasDraft && !['pending', 'saving', 'error'].includes(autosave.getSnapshot().phase)) effectiveFrom = next.configuration.anchorDate > next.effectiveFrom ? next.configuration.anchorDate : next.effectiveFrom;
      input = next;
      autosave.updateDisplayed(next.configuration);
      const received = texts(next.configuration);
      draft = Object.fromEntries(Object.entries(received).map(([field, value]) => [field, autosave.isDirty(field as keyof typeof received)
        ? draft[field as keyof typeof received] : value])) as typeof draft; publish();
    },
    flush,
    resumeNavigation: navigation.resumeNavigation, navigateAfterSave: navigation.navigateAfterSave,
    hasDraft: () => snapshot.hasDraft, numberError,
    changeNumber(field: NumericField, text: string) {
      draft = { ...draft, [field]: text };
      const [min, max] = limits[field];
      const value = parseSettingInteger(text, min, max);
      if (value === undefined) autosave.invalidate(field); else autosave.enqueue(field, value);
      publish();
    },
    changeAnchor(text: string) {
      if (snapshot.hasDraft && !autosave.isDirty('anchorDate') || ['saving'].includes(autosave.getSnapshot().phase)) return;
      draft = { ...draft, anchorDate: text as LocalDate };
      try {
        parseLocalDate(text as LocalDate);
        effectiveFrom = text > input.effectiveFrom ? text as LocalDate : input.effectiveFrom;
        autosave.enqueue('anchorDate', text as LocalDate);
      }
      catch { autosave.invalidate('anchorDate'); } publish();
    },
    changeActive(value: boolean) {
      draft = { ...draft, active: value };
      autosave.enqueue('active', value, true);
      publish();
    },
    changeMonthly(value: boolean) {
      draft = { ...draft, monthly: value };
      autosave.enqueue('monthly', value, true);
      publish();
    },
    changeCadence(mode: 'once' | 'interval' | 'monthly') {
      const once = mode === 'once'; const monthly = mode === 'monthly';
      draft = { ...draft, once, monthly };
      autosave.enqueue('once', once);
      autosave.enqueue('monthly', monthly);
      publish();
      void autosave.flush();
    },
    changePolicy(value: SharedChorePolicy) {
      const policy = cloneResponsibilityPolicy(value);
      draft = { ...draft, policy };
      if (responsibilityPolicyError(policy)) autosave.invalidate('policy');
      else autosave.enqueue('policy', policy, true);
      publish();
    },
    discard,
  };
}
