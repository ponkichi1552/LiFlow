import { useFocusEffect } from 'expo-router';
import type { SQLiteDatabase } from 'expo-sqlite';
import { useCallback, useRef, useState } from 'react';
import { AppState, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from '../../components/screen-safe-area';
import { AppButton, palette, typography } from '../../components/planner-ui';
import { Chevron } from '../../components/chevron';
import { subscribeLocalCalendar } from '../../platform/storage/calendar-events';
import { subscribeToGoogleAccountChanges } from '../google-sync/account-change-events';
import { waitForInitialFrame } from '../planner/initial-display-gate';
import { GoogleConflictComparison, type GoogleCalendarConflict, type GoogleConflictChoice } from './google-conflict-comparison';
import type { PersonalGoogleCalendarSync } from './personal-google-sync';

const conflictKey = (row: GoogleCalendarConflict) => JSON.stringify([row.connection.subject, row.calendarId, row.googleId, row.version]);

export function GoogleCalendarConflictPrompt({ row, busy = false, error, onChoose, onLater }: {
  row: GoogleCalendarConflict; busy?: boolean; error?: string; onChoose(choice: GoogleConflictChoice): void; onLater(): void;
}) {
  return <Modal visible transparent animationType="fade" presentationStyle="overFullScreen"
    statusBarTranslucent navigationBarTranslucent onRequestClose={onLater}>
    <SafeAreaView style={styles.overlay}>
      <View accessibilityViewIsModal style={styles.card}>
        <Text accessibilityRole="header" style={styles.title}>予定の変更を選ぶ</Text>
        <ScrollView style={styles.details} contentContainerStyle={styles.detailsContent}>
          <GoogleConflictComparison row={row} onChoose={onChoose} busy={busy} />
        </ScrollView>
        {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
        <AppButton title="あとで確認" variant="quiet" compact disabled={busy} onPress={onLater} />
      </View>
    </SafeAreaView>
  </Modal>;
}

type ReviewSource = { database: SQLiteDatabase; runtime: PersonalGoogleCalendarSync; rows: GoogleCalendarConflict[] };
type ReviewVisit = { database: SQLiteDatabase; accountGeneration: number; read(): Promise<void> };
const foreground = () => AppState.currentState !== 'background' && AppState.currentState !== 'inactive';

/** Observe local candidates while the destination is focused. Visibility never starts synchronization. */
function useGoogleConflictReview(database: SQLiteDatabase) {
  const [data, setData] = useState<ReviewSource | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<{ key: string; text: string }>();
  const currentVisit = useRef<ReviewVisit | null>(null);
  const lock = useRef(false);
  useFocusEffect(useCallback(() => {
    let generation = 0;
    const visit: ReviewVisit = { database, accountGeneration: 0, read: async () => {
      if (currentVisit.current !== visit || !foreground()) return;
      const id = ++generation;
      try {
        const { nativePersonalGoogleCalendar } = await import('../../platform/google-calendar/personal-runtime');
        if (currentVisit.current !== visit || generation !== id || !foreground()) return;
        const runtime = nativePersonalGoogleCalendar(database);
        const rows = await runtime.readConflicts({ currentAccountOnly: true });
        if (currentVisit.current === visit && generation === id && foreground()) {
          setData(rows.length ? { database, runtime, rows } : null);
        }
      } catch { /* The existing settings entry remains available if a local read fails. */ }
    } };
    currentVisit.current = visit;
    const stopCalendar = subscribeLocalCalendar(database, change => { if (change === 'sync' || change === 'events') void visit.read(); });
    const stopAccount = subscribeToGoogleAccountChanges(database, () => {
      visit.accountGeneration++; generation++; setData(null); setError(undefined); void visit.read();
    });
    const screen = AppState.addEventListener('change', state => {
      if (state === 'active') void visit.read();
      else { generation++; setData(null); }
    });
    void waitForInitialFrame(true).then(visit.read);
    return () => {
      currentVisit.current = null;
      setData(null); setError(undefined);
      stopCalendar(); stopAccount(); screen.remove();
    };
  }, [database]));

  const rows = data?.database === database ? data.rows : [];
  const choose = async (row: GoogleCalendarConflict, choice: GoogleConflictChoice) => {
    const visit = currentVisit.current;
    if (!data || !visit || visit.database !== data.database || lock.current || !foreground() || choice === 'local' && !row.canKeepLocal) return;
    const key = conflictKey(row);
    const accountGeneration = visit.accountGeneration;
    const current = () => currentVisit.current === visit && visit.accountGeneration === accountGeneration;
    lock.current = true; setSaving(true); setError(undefined);
    try {
      await data.runtime.resolveConflict(row, choice);
      if (current()) {
        // Invalidate an overlapping read before removing the saved conflict.
        void visit.read();
        setData(value => value?.database === data.database
          ? { ...value, rows: value.rows.filter(candidate => conflictKey(candidate) !== key) } : value);
        // This is the existing sync path triggered by an explicit choice.
        void data.runtime.sync({ force: true }).catch(() => undefined);
      }
    } catch (cause) {
      if (current()) {
        setError({ key, text: cause instanceof Error ? cause.message : '予定の変更を保存できませんでした。' });
        void visit.read();
      }
    } finally { lock.current = false; setSaving(false); }
  };
  return { rows, saving, error, choose };
}

export function HomeGoogleConflictReview({ database }: { database: SQLiteDatabase }) {
  const { rows, saving, error, choose } = useGoogleConflictReview(database);
  const [deferred, setDeferred] = useState<ReadonlySet<string>>(() => new Set());
  const row = rows.find(candidate => !deferred.has(conflictKey(candidate)));
  if (!row) return null;
  return <GoogleCalendarConflictPrompt row={row} busy={saving} error={error?.key === conflictKey(row) ? error.text : undefined}
    onChoose={choice => { void choose(row, choice); }} onLater={() => {
      if (!saving) setDeferred(previous => new Set([...previous, ...rows.map(conflictKey)]));
    }} />;
}

export function CalendarGoogleConflictReview({ database }: { database: SQLiteDatabase }) {
  const review = useGoogleConflictReview(database);
  const connection = review.rows[0]?.connection;
  return connection ? <CalendarGoogleConflictNotice key={JSON.stringify(connection)} {...review} /> : null;
}

export function CalendarGoogleConflictNotice({ rows, saving, error, choose }: {
  rows: readonly GoogleCalendarConflict[]; saving?: boolean; error?: { key: string; text: string };
  choose(row: GoogleCalendarConflict, choice: GoogleConflictChoice): void | Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const row = rows[0];
  if (!row) return null;
  const label = `個人予定の変更を確認（${rows.length}件）`;
  return <>
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityHint="GoogleとLiFlowの変更を比較します"
      onPress={() => setOpen(true)} style={({ pressed }) => [styles.notice, pressed && styles.pressed]}>
      <Text style={styles.noticeText}>{label}</Text><Chevron color={palette.accent} />
    </Pressable>
    {open ? <GoogleCalendarConflictPrompt row={row} busy={saving} error={error?.key === conflictKey(row) ? error.text : undefined}
      onChoose={choice => { void choose(row, choice); }} onLater={() => { if (!saving) setOpen(false); }} /> : null}
  </>;
}

const styles = StyleSheet.create({
  notice: { minHeight: 44, paddingHorizontal: 14, paddingVertical: 6, flexDirection: 'row', alignItems: 'center',
    gap: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: palette.border },
  noticeText: { ...typography.caption, color: palette.accent, fontWeight: '600', flex: 1 },
  pressed: { backgroundColor: palette.accentSoft },
  overlay: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 20, backgroundColor: palette.overlay },
  card: { width: '100%', maxWidth: 440, maxHeight: '100%', padding: 18, gap: 12, backgroundColor: palette.surface,
    borderRadius: 18, borderWidth: StyleSheet.hairlineWidth, borderColor: palette.border },
  title: { ...typography.subheading, color: palette.ink, fontWeight: '700' },
  details: { flexGrow: 0, flexShrink: 1 },
  detailsContent: { gap: 10 },
  error: { ...typography.caption, color: palette.warning },
});
