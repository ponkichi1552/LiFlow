import type { ChoreDefinition } from '../../domain/chores/types';
import type { LocalDate } from '../../domain/shared/types';
import { parseSettingInteger } from '../../domain/chores/settings-patch.ts';
import { applyPersonalChoreSettingsPatch, type PersonalChoreSettingsPatch } from '../../domain/chores/personal-settings-patch.ts';
import { createAutosaveQueue } from './autosave-queue.ts';
import { createDraftNavigation } from './draft-navigation.ts';

export interface ChoreSectionDraft { title: string; text: string }
const lines = (text: string) => text.split(/\r?\n/u).map(value => value.trim()).filter(Boolean);

/** Private fields only. Each write is a patch against the latest definition, not a stale whole-document replacement. */
export function createChoreAdvancedEditor(chore: ChoreDefinition, today: LocalDate, save: (patch: PersonalChoreSettingsPatch) => Promise<void>) {
  let base = chore;
  const format = (value: ChoreDefinition) => ({ name: value.name, description: value.description,
    instructions: value.instructions.join('\n'), tools: value.tools.join('\n'), cautions: value.cautions.join('\n'),
    sections: (value.procedureSections ?? []).map(section => ({ title: section.title, text: section.steps.join('\n') })),
    startDate: value.personalSchedule?.startDate ?? null, once: Boolean(value.personalSchedule?.once), monthly: value.personalSchedule?.monthlyDay !== undefined,
    monthlyDay: value.personalSchedule?.monthlyDay?.toString() ?? '' });
  let raw = format(chore); let persisted = raw; let errors: Record<string, string> = {};
  let saving: typeof raw | undefined;
  const listeners = new Set<() => void>(); let publish = () => {};
  const draftKeys = (key: string): (keyof typeof raw)[] => {
    if (key === 'personalScheduleStartDate') return ['startDate'];
    if (key === 'personalScheduleCadence') return ['once', 'monthly', 'monthlyDay'];
    return key === 'procedureSections' ? ['sections'] : [key as keyof typeof raw];
  };
  const queue = createAutosaveQueue<PersonalChoreSettingsPatch>({ save: async pending => {
    const patch = { ...pending };
    // Switching back to days before the monthly edit reached the writer
    // cancels that edit. Other queued fields still belong to this save.
    if (patch.personalScheduleCadence?.mode === 'interval' && !base.personalSchedule?.once && base.personalSchedule?.monthlyDay === undefined) {
      delete patch.personalScheduleCadence;
      if (!Object.keys(patch).length) return;
    }
    const accepted = applyPersonalChoreSettingsPatch(base, patch);
    saving = format(accepted);
    // Only the accepted patch advances the baseline. Partial text in raw stays
    // independent while this write is in progress.
    try { await save(patch); base = accepted; persisted = saving; }
    finally { saving = undefined; }
  } });
  const dirty = () => (Object.keys(raw) as (keyof typeof raw)[]).some(key =>
    raw[key] !== persisted[key] && (key !== 'sections' || JSON.stringify(raw.sections) !== JSON.stringify(persisted.sections)));
  const discard = () => {
    queue.discard();
    raw = { ...persisted, sections: persisted.sections.map(section => ({ ...section })) };
    errors = {};
    publish();
  };
  const discardInvalid = () => {
    // Invalid text may have replaced a valid value already sent to the writer.
    // Returning before that save finishes must show the same value being saved.
    const fallback = saving ?? persisted;
    for (const key of Object.keys(errors).flatMap(draftKeys)) raw = { ...raw, [key]: fallback[key] };
    errors = {};
  };
  const navigation = createDraftNavigation({ flush: () => queue.flush(), discard, discardInvalid, invalid: () => Object.keys(errors).length > 0,
    failed: () => queue.getSnapshot().phase === 'error', publish: () => publish() });
  let snapshot = { raw, errors, status: queue.getSnapshot(), hasDraft: dirty(), ...navigation.state() };
  publish = () => {
    snapshot = { raw, errors, status: queue.getSnapshot(), hasDraft: dirty(), ...navigation.state() };
    for (const listener of listeners) listener();
  };
  queue.subscribe(() => {
    if (queue.getSnapshot().phase === 'saved') {
      // A transient monthly selection supplies a preview date. A later interval
      // choice can supersede that selection while the automatic reset is pending.
      if (navigation.state().leaving) raw = persisted;
      else if (!errors.personalScheduleStartDate && !errors.personalScheduleCadence && raw.startDate !== persisted.startDate) {
        raw = { ...raw, startDate: persisted.startDate };
      }
    }
    publish();
  });
  const validate = (field: keyof PersonalChoreSettingsPatch, patch: PersonalChoreSettingsPatch, immediate = false) => {
    try {
      // A switch away from a monthly rule may still be saving. The writer validates the reset against that result.
      if (patch.personalScheduleStartDate !== null || queue.getSnapshot().phase !== 'saving') applyPersonalChoreSettingsPatch(base, patch);
      const { [field]: _, ...remaining } = errors;
      errors = remaining;
      queue.enqueue(patch, immediate);
    }
    catch (cause) {
      queue.remove(field);
      errors = { ...errors, [field]: cause instanceof Error ? cause.message : '入力を確認してください。' };
    }
    publish();
  };
  const changeSchedule = (patch: Partial<Pick<typeof raw, 'startDate' | 'once' | 'monthly' | 'monthlyDay'>>) => {
    const monthly = patch.monthly ?? (patch.once ? false : raw.monthly);
    const once = patch.once ?? (patch.monthly === undefined && raw.once);
    const changedCadence = monthly !== raw.monthly || once !== raw.once || patch.monthlyDay !== undefined;
    const startDate = patch.startDate === undefined ? raw.startDate : patch.startDate;
    const changedDate = startDate !== raw.startDate;
    if (!changedDate && !changedCadence) return;
    const monthlyDay = patch.monthlyDay ?? (monthly ? raw.monthly ? raw.monthlyDay : String(Number((startDate ?? today).slice(8))) : '');
    raw = { ...raw, startDate, monthly, monthlyDay, once };
    if (changedDate) validate('personalScheduleStartDate', { personalScheduleStartDate: startDate }, true);
    if (!changedCadence) return;
    const day = parseSettingInteger(raw.monthlyDay, 1, 31);
    if (raw.monthly && day === undefined) {
      queue.remove('personalScheduleCadence');
      errors = { ...errors, personalScheduleCadence: '毎月の日付は1〜31日で入力してください。' };
      publish();
      return;
    }
    const cadence = raw.monthly && day !== undefined ? { mode: 'monthly' as const, day } : { mode: raw.once ? 'once' as const : 'interval' as const };
    if (startDate === null && (once || monthly)) raw = { ...raw, startDate: today };
    validate('personalScheduleCadence', { personalScheduleCadence: { startDateWhenMissing: startDate ?? today, ...cadence } }, patch.once !== undefined || patch.monthly !== undefined);
  };
  return {
    getSnapshot: () => snapshot, subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    flush: queue.flush, discard, ...navigation,
    changeSchedule,
    changeText(field: 'name' | 'description' | 'instructions' | 'tools' | 'cautions', value: string) {
      raw = { ...raw, [field]: value };
      validate(field, { [field]: field === 'name' || field === 'description' ? value : lines(value) });
    },
    changeSections(sections: ChoreSectionDraft[]) {
      raw = { ...raw, sections };
      validate('procedureSections', { procedureSections: sections.map(section => ({ title: section.title, steps: lines(section.text) })) });
    },
  };
}
