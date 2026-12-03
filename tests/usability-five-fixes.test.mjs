import './helpers/typescript-loader.mjs';
import test from 'node:test';
import { Buffer } from 'node:buffer';
import assert from 'node:assert/strict';
import { screenHarness } from './helpers/screen-harness.mjs';
import { createDatabase } from './helpers/sqlite.mjs';
import { syntheticPdf } from './helpers/synthetic-pdf.mjs';
import { loadNativeModule } from './helpers/native-module.mjs';
import { openCalendarDay, selectCalendarView } from './helpers/calendar-ui.mjs';
import { verifyManualContent } from '../src/features/appliance-care/manual-document.ts';
import { openSavedManual } from '../src/features/appliance-care/open-saved-manual.ts';
import { manualEvidencePages } from '../src/features/appliance-care/manual-page-evidence.ts';
import { calendarChoreTimeLabel } from '../src/features/calendar/chore-time-label.ts';
import { choreCalendarSpan } from '../src/domain/chores/calendar-timing.ts';
import { storeApplianceManualInside } from '../src/platform/storage/appliance-manual-storage.ts';
const repo = await import('../src/platform/storage/repository.ts');
const { readLocalCalendar } = await import('../src/platform/storage/calendar-events.ts');
const { readApplianceManual } = await import('../src/platform/storage/appliance-manuals.ts');
const flush = async ui => { for (let i = 0; i < 18; i++) await ui.flush(); };
const originalClock = { allDay: false, startMinute: 600, endMinute: 615, endDayOffset: 0, timeZone: 'Asia/Tokyo' };
async function fixture(t, repeat = true) {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-11-14T00:00:00Z') });
  const h = createDatabase(); t.after(() => h.connection.close()); await repo.initializeLocalDatabase(h.database);
  await repo.completeFirstSetup(h.database, { frequencyMode: 'balanced', restDays: [1,2,3,4,5,6,7], enabledChoreIds: [], previousDates: {}, weatherLocation: null });
  const chore = await repo.registerPersonalCalendarChore(h.database, { operationId: 'calendar-intent.usability-create', name: '時刻を変更する家事', date: '2026-11-14', repeat, ...(repeat ? { intervalDays: 7 } : {}), timing: originalClock });
  const data = { database: h.database, snapshot: await repo.loadPlannerSnapshot(h.database), error: null, refresh: async () => { data.snapshot = await repo.loadPlannerSnapshot(h.database); } };
  const entry = data.snapshot.scheduleEntries.find(row => row.choreId === chore.id);
  return { ...h, chore, data, entry };
}

test('editing one timed chore occurrence retains its cadence future clocks retry identity and exact undo', async t => {
  const { database, chore, entry } = await fixture(t); const before = await repo.readPersonalChoreDate(database, chore.id, entry.id);
  assert.deepEqual(before.calendarTiming, originalClock);
  const timing = { ...originalClock, startMinute: 1380, endMinute: 45, endDayOffset: 1 };
  const command = { operationId: 'calendar-intent.usability-move', choreId: chore.id, roundId: entry.id, planRevision: before.planRevision,
    definition: before.signature, date: '2026-11-15', timing, recordedAt: new Date().toISOString() };
  await repo.movePersonalChoreDate(database, command); await repo.movePersonalChoreDate(database, command);
  let snapshot = await repo.loadPlannerSnapshot(database); const moved = snapshot.scheduleEntries.find(row => row.choreId === chore.id);
  assert.equal(moved.id, entry.id); assert.deepEqual(moved.calendarTime, choreCalendarSpan(command.date, timing));
  assert.equal((await repo.readPersonalCalendarChore(database, chore.id)).signature, before.signature);
  await assert.rejects(repo.movePersonalChoreDate(database, { ...command, timing: originalClock }), /同じ操作/);
  await assert.rejects(repo.movePersonalChoreDate(database, { ...command, operationId: 'calendar-intent.usability-stale', date: '2026-11-16' }), /更新/);
  await assert.rejects(repo.movePersonalChoreDate(database, { ...command, operationId: 'calendar-intent.usability-invalid', timing: { ...timing, endDayOffset: 0 } }), /終了/);
  t.mock.timers.setTime(Date.parse('2026-11-15T12:00:00Z'));
  const receipt = await repo.completeChoreWithReceipt(database, moved); assert.ok(receipt);
  snapshot = await repo.loadPlannerSnapshot(database); const next = snapshot.scheduleEntries.find(row => row.choreId === chore.id);
  assert.ok(next);
  assert.deepEqual(next.calendarTime, choreCalendarSpan(next.suggestedDate, originalClock), 'this occurrence does not rewrite future clocks');
  assert.equal(await repo.undoCompletionReceipt(database, receipt), true);
  assert.deepEqual((await repo.loadPlannerSnapshot(database)).scheduleEntries.find(row => row.choreId === chore.id).calendarTime, moved.calendarTime);
  assert.equal((await readLocalCalendar(database)).events.length, 0);
});

test('saved manual preview verifies original local bytes and refuses missing tampered or obsolete content without writes', async t => {
  const h = createDatabase(); t.after(() => h.connection.close()); await repo.initializeLocalDatabase(h.database);
  const content = syntheticPdf().toString('base64'); const verified = verifyManualContent(content);
  await storeApplianceManualInside(h.database, content, verified.sha256);
  const scope = { kind: 'shared', owner: 'test-viewer', groupId: 'group', id: 'appliance' };
  await h.database.runAsync(`INSERT INTO appliance_shared_copies(owner_uid,group_id,shared_id,personal_id,source_digest,manual_digest)
    VALUES(?,?,?,?,?,?)`, scope.owner, scope.groupId, scope.id, 'personal', 'source', verified.sha256);
  const changes = () => h.connection.prepare('SELECT total_changes() AS n').get().n;
  const before = changes(); const shown = [];
  const input = { database: h.database, scope, digest: verified.sha256, isCurrent: () => true,
    present: async (bytes, digest) => shown.push({ bytes, digest }) };
  await openSavedManual(input);
  assert.equal(shown.length, 1);
  assert.deepEqual(shown[0].bytes, verified.bytes);
  assert.equal(shown[0].digest, verified.sha256);
  await assert.rejects(openSavedManual({ ...input, scope: { ...scope, owner: 'someone-else' } }), /保存されていません/);
  await openSavedManual({ ...input, isCurrent: () => false }); assert.equal(shown.length, 1);
  assert.equal(changes(), before);
  assert.equal(await readApplianceManual(h.database, verified.sha256), content);
  const corrupt = Buffer.from('%PDF-wrong original content more than thirty two bytes').toString('base64');
  await h.database.runAsync('UPDATE appliance_manual_documents SET content_base64=? WHERE sha256=?', corrupt, verified.sha256);
  const changed = changes();
  await assert.rejects(openSavedManual(input), /一致しません/);
  assert.equal(shown.length, 1); assert.equal(changes(), changed);
  await h.database.runAsync('DELETE FROM appliance_manual_documents WHERE sha256=?', verified.sha256);
  await assert.rejects(openSavedManual(input), /保存されていません/);
  assert.equal(shown.length, 1);
});

test('chore time labels preserve the display zone overnight dates and the absence of unspecified clocks', () => {
  assert.equal(calendarChoreTimeLabel(undefined, 'Asia/Tokyo'), undefined);
  assert.equal(calendarChoreTimeLabel(choreCalendarSpan('2026-11-14', originalClock), 'Asia/Tokyo'), '10:00–10:15');
  assert.equal(calendarChoreTimeLabel(choreCalendarSpan('2026-11-14', { ...originalClock, startMinute: 1380, endMinute: 15, endDayOffset: 1 }), 'Asia/Tokyo'), '23:00–翌日 00:15');
});

test('native manual viewing writes verified bytes locally and never presents an obsolete request after preparation', async () => {
  const bytes = verifyManualContent(syntheticPdf().toString('base64')).bytes; const calls = [];
  let current = true; let cancelDuringWrite = false;
  const viewer = loadNativeModule('src/platform/appliance-care/manual-viewer.ts', { 'expo-file-system': {
    Paths: { cache: 'file:///app-cache/' }, File: class {
      constructor(root, name) { calls.push(['file', root, name]); }
      get exists() { return true; }
      create() {} async write(value) { calls.push(['write']); assert.deepEqual(value, bytes); if (cancelDuringWrite) current = false; }
      async canPreview(options) { calls.push(['canPreview', options]); return true; }
      async preview(options) { calls.push(['preview', options]); }
    },
  } });
  await viewer.showManualPdf(bytes, 'a'.repeat(64), '掃除機の説明書', () => current);
  assert.equal(calls.filter(row => row[0] === 'preview').length, 1);
  assert.deepEqual(calls.find(row => row[0] === 'preview')[1], { mimeType: 'application/pdf', title: '掃除機の説明書' });
  await viewer.showManualPdf(bytes, 'a'.repeat(64), '掃除機の説明書', () => current);
  assert.equal(calls.filter(row => row[0] === 'write').length, 1);
  cancelDuringWrite = true; await viewer.showManualPdf(bytes, 'b'.repeat(64), '掃除機の説明書', () => current);
  assert.equal(calls.filter(row => row[0] === 'preview').length, 2);
});

test('manual references link only to explicit pages of the retained original', () => {
  const digest = 'a'.repeat(64); const url = 'liflow-manual://sha256/' + digest;
  const evidence = ['物理p.１７「給水カバー」', 'PDF p.17「清掃」', 'p.14「Maintenance」; p.8 図#21', '24, Troubleshooting',
    'p.47–48（Steam Clean）', '1–3ページ', 'p.62–p.64', '2（図4）', '36 — TROUBLESHOOTING', 'p.6#15',
    '第4章', '第5–6章', '3.2 設定', '12:30', 'BBZ156HF',
    '型番SP32–SP34', '22–25 mm', 'p.12–11', 'p.99–101', 'p.1000', 'p.0', '101頁', '目次',
    '物理PDFページ5（印刷ページ4）', 'PDF 12ページ（印刷 10ページ）'].map(pageOrSection => ({ url, pageOrSection }));
  evidence.push({ url: 'https://example.com/manual.pdf', pageOrSection: '19ページ' },
    { url: 'liflow-manual://sha256/' + 'b'.repeat(64), pageOrSection: '20ページ' });
  assert.deepEqual(manualEvidencePages(evidence, digest), [1, 2, 5, 6, 8, 12, 14, 17, 24, 36, 47, 62]);
});

test('specified manual page uses a private local render and removes abandoned cache files', async () => {
  const source = verifyManualContent(syntheticPdf().toString('base64'));
  const files = new Map(); const rendered = [];
  let result = true; let current = true; let cancel = false;
  const cache = { list: () => [] };
  const viewer = loadNativeModule('src/platform/appliance-care/manual-viewer.ts', {
    'expo-file-system': { Paths: { cache }, File: class {
      constructor(root, name) { assert.equal(root, cache); this.name = name; this.uri = 'file:///app-cache/' + name; }
      get exists() { return files.has(this.uri); }
      create() { files.set(this.uri, true); }
      async write(bytes) { assert.deepEqual(bytes, source.bytes); }
      delete() { files.delete(this.uri); }
    } },
    expo: { requireOptionalNativeModule: name => {
      assert.equal(name, 'LiFlowPdfInspection');
      return { renderPagePreview: async (uri, page) => {
        assert.ok(files.has(uri)); rendered.push(page);
        files.set(uri.replace(/\.pdf$/u, '.jpg'), true);
        if (cancel) current = false;
        return result;
      } };
    } },
  });
  const preview = await viewer.prepareManualPage(source.bytes, source.sha256, 17, () => current);
  assert.deepEqual(rendered, [17]);
  assert.deepEqual([...files.keys()], [preview.uri]);
  preview.close();
  assert.equal(files.size, 0);
  result = false;
  await assert.rejects(viewer.prepareManualPage(source.bytes, source.sha256, 24, () => current), /24ページ/);
  assert.equal(files.size, 0);
  result = true; cancel = true;
  assert.equal(await viewer.prepareManualPage(source.bytes, source.sha256, 10, () => current), undefined);
  assert.equal(files.size, 0);
});

test('manual page zoom keeps the loaded page mounted and resets panning when returning to the full page', async t => {
  const ui = screenHarness('src/features/appliance-care/manual-page-preview.tsx', {
    exportName: 'ManualPagePreview', platform: 'android',
    props: { uri: 'file:///app-cache/manual-page.jpg', page: 2, onClose() {} },
  });
  t.after(() => ui.unmount());
  const layout = ui.nodes().find(node => node.props.onLayout);
  layout.props.onLayout({ nativeEvent: { layout: { width: 390, height: 700 } } }); ui.render();
  const scrollers = () => ui.nodes().filter(node => node.type === 'ScrollView');
  const [initial] = scrollers();
  const panning = [];
  initial.props.ref.current = { scrollTo: position => panning.push(position) };
  scrollers()[1].props.ref.current = { scrollTo: position => panning.push(position) };
  await ui.press('ページを拡大');
  assert.equal(scrollers()[0].key, initial.key);
  assert.equal(scrollers()[0].props.scrollEnabled, true);
  await ui.press('ページ全体を表示');
  assert.equal(scrollers()[0].key, initial.key);
  assert.equal(scrollers()[0].props.scrollEnabled, false);
  assert.deepEqual(panning, [{ x: 0, animated: false }, { y: 0, animated: false }]);
});

for (const platform of ['ios', 'android']) {
  test(`${platform} notification recovery targets device permission settings and retains a system fallback`, async () => {
    const calls = []; let refuse = false;
    const native = { OS: platform, Version: platform === 'android' ? 29 : '27.2' };
    const applicationId = 'jp.liflow.test';
    const intent = ['android.settings.APP_NOTIFICATION_SETTINGS', [{ key: 'android.provider.extra.APP_PACKAGE', value: applicationId }]];
    const direct = platform === 'ios' ? 'app-settings:notifications' : intent;
    const settings = loadNativeModule('src/platform/notifications/notification-settings.ts', {
      'expo-application': { applicationId },
      'react-native': {
        Platform: native, Linking: {
          openURL: async url => { calls.push(url); if (refuse) throw new Error('unsupported system route'); },
          sendIntent: async (...args) => { calls.push(args); if (refuse) throw new Error('unsupported system route'); },
          openSettings: async () => { calls.push('app-settings'); },
        },
      },
    });
    await settings.openDeviceNotificationSettings();
    assert.deepEqual(calls, [direct]);
    calls.length = 0; refuse = true; await settings.openDeviceNotificationSettings();
    assert.deepEqual(calls, [direct, 'app-settings']);
    if (platform === 'android') {
      native.Version = 25;
      calls.length = 0; await settings.openDeviceNotificationSettings();
      assert.deepEqual(calls, ['app-settings']);
    }
  });
  test(`${platform} timed chore sheet edits start end and dates together only on explicit save`, async t => {
    const { database, chore, data, entry } = await fixture(t); let picker; let closed = 0;
    const before = await repo.readPersonalChoreDate(database, chore.id, entry.id);
    const ui = screenHarness('src/app/calendar-chore-date.tsx', { platform, effectDependencies: true, effect: fn => fn(), datePicker: value => { picker = value; }, mocks: {
      'expo-router': { router: { back: () => { closed++; } }, Stack: { Screen: 'StackScreen' }, useLocalSearchParams: () => ({ choreId: chore.id, entryId: entry.id }) },
      '../../hooks/use-planner-data': { usePlannerData: () => data },
    } }); t.after(() => ui.unmount()); await flush(ui);
    const pick = async (label, date) => {
      await ui.press(`${label}を選択`);
      if (platform === 'ios') {
        ui.nodes().find(row => row.type === 'DateTimePicker').props.onValueChange({}, new Date(date));
        await ui.flush();
        await ui.press(`${label}の選択を完了`);
      }
      else { picker.onValueChange({}, new Date(date)); await ui.flush(); }
    };
    await pick('開始日', '2026-11-16T12:00:00Z'); await pick('開始時刻', '2026-11-16T19:00:00Z');
    assert.equal(ui.button('終了時刻を選択').props.accessibilityValue.text, '19:15');
    await pick('終了時刻', '2026-11-16T20:30:00Z');
    assert.deepEqual(await repo.readPersonalChoreDate(database, chore.id, entry.id), before, 'picking values is not a save');
    const save = ui.button('今回の日時を保存'); save.props.onPress(); save.props.onPress(); await flush(ui);
    assert.equal(closed, 1); const after = await repo.loadPlannerSnapshot(database);
    assert.deepEqual(after.scheduleEntries.find(row => row.id === entry.id).calendarTime,
      choreCalendarSpan('2026-11-16', { ...originalClock, startMinute: 1140, endMinute: 1230 }));
    assert.equal((await repo.readPersonalCalendarChore(database, chore.id)).signature, before.signature);
  });

  test(`${platform} list calendars show explicit chore clocks once while day cards retain their original action`, async t => {
    const { database, chore, data } = await fixture(t, false);
    data.snapshot = { ...data.snapshot, timeZone: 'Asia/Tokyo' };
    const ui = screenHarness('src/app/(tabs)/explore.tsx', { platform, database, snapshot: () => data.snapshot, mocks: {
      '@/components/workspace-tab': { WorkspaceTab: props => props.children },
      '@/features/calendar/use-local-calendar': { useLocalCalendar: () => undefined },
    } }); t.after(() => ui.unmount()); await openCalendarDay(ui, '2026-11-14'); await selectCalendarView(ui, 'リスト表示');
    assert.ok(ui.text().includes('10:00–10:15'));
    assert.equal(ui.nodes().filter(row => row.props.accessibilityLabel === `${chore.name}の今回の日付を変更`).length, 1);
    assert.ok(!ui.nodes().some(row => row.props.accessibilityRole === 'checkbox'));
    await selectCalendarView(ui, '1日表示');
    assert.ok(ui.nodes().some(row => row.props.accessibilityLabel === `${chore.name}を編集`));
    assert.equal(ui.button(`${chore.name}の今回の日付を変更`).props.accessibilityValue, undefined);
    data.snapshot = { ...data.snapshot, timeZone: 'UTC' }; await ui.flush();
    await selectCalendarView(ui, 'リスト表示');
    assert.ok(ui.text().includes('01:00–01:15'));
  });

  test(`${platform} compact calendar sources are accessible while home completion and guide actions stay intact`, async () => {
    for (const source of ['personal', 'shared']) {
      let opened = 0; let completed = 0;
      const props = { compact: true, mixedSources: true, source, chore: { id: 'bath', name: '浴室の清掃', householdId: '' },
        onOpen: () => { opened++; }, onToggle: () => { completed++; }, calendarTimeLabel: '10:00–10:15' };
      const ui = screenHarness('src/components/task-checkbox-row.tsx', { platform, exportName: 'TaskCheckboxRow', props });
      try {
        const row = ui.button('浴室の清掃の説明を開く'); assert.ok(row.props.accessibilityHint.includes(source === 'personal' ? '個人の家事' : '共有の家事'));
        assert.equal(row.props.accessibilityValue.text, '10:00–10:15');
        await ui.press('浴室の清掃の説明を開く');
        assert.equal(opened, 1);
        assert.equal(completed, 0);
        props.compact = false; props.home = true; ui.render();
        const checkbox = ui.nodes().find(row => row.props.accessibilityRole === 'checkbox' && row.props.accessibilityLabel === '浴室の清掃を完了');
        assert.ok(checkbox); checkbox.props.onPress(); await ui.flush(); assert.equal(completed, 1);
      } finally { ui.unmount(); }
    }
  });

  test(`${platform} manual action opens the retained original once and cancels an opening after the displayed account changes`, async () => {
    const content = syntheticPdf().toString('base64'); const { sha256 } = verifyManualContent(content); let read; let reads = 0; const shown = [];
    let activeOwner = 'account-a';
    const database = { getFirstAsync: async sql => {
      if (!sql.includes('SELECT content_base64')) return {};
      reads++;
      return { content_base64: await new Promise(resolve => { read = resolve; }) };
    } };
    const props = { database, digest: sha256, label: '掃除機', accessKey: 'account-a:appliance', readScope: { kind: 'appliance', id: 'appliance', owner: 'account-a' } };
    const ui = screenHarness('src/features/appliance-care/appliance-manual-action.tsx', { platform, exportName: 'ApplianceManualAction', props, effectDependencies: true,
      focusDependencies: true, isCurrentManualViewer: owner => owner === activeOwner, effect: fn => fn(), layoutEffect: fn => fn(), mocks: {
      '../../platform/appliance-care/manual-viewer': { showManualPdf: async (bytes, digest, title, guard) => {
        assert.ok(guard());
        shown.push({ bytes, digest, title });
      } },
    } });
    try {
      const button = ui.button('説明書を開く'); button.props.onPress(); button.props.onPress(); await ui.flush(); assert.equal(reads, 1);
      read(content); await flush(ui); assert.equal(shown.length, 1); assert.equal(shown[0].title, '掃除機の説明書');
      assert.deepEqual(shown[0].bytes, verifyManualContent(content).bytes);
      await ui.press('説明書を開く'); activeOwner = 'account-b'; read(content); await flush(ui); assert.equal(shown.length, 1);
      activeOwner = 'account-a';
      await ui.press('説明書を開く'); props.accessKey = 'account-b:appliance'; ui.render(); read(content); await flush(ui); assert.equal(shown.length, 1);
    } finally { ui.unmount(); }
  });

  test(`${platform} tapping a manual page shows that page and closes it when workspace access changes`, async () => {
    const content = syntheticPdf().toString('base64'); const { sha256 } = verifyManualContent(content);
    const pageCalls = []; let closed = 0;
    const props = {
      task: { name: '給水カバーのお手入れ', steps: ['給水カバーを外す'], tools: [], safetyCautions: [],
        evidence: [{ url: 'liflow-manual://sha256/' + sha256, pageOrSection: '17ページ「給水カバー」' }] },
      manual: { database: { getFirstAsync: async sql => sql.includes('SELECT content_base64') ? { content_base64: content } : {} },
        digest: sha256, label: '加湿器', accessKey: 'account-a:appliance', readScope: { kind: 'appliance', id: 'appliance', owner: 'account-a' } },
    };
    const ui = screenHarness('src/features/appliance-care/appliance-detail-content.tsx', {
      platform, exportName: 'MaintenanceTaskCard', props, effectDependencies: true, focusDependencies: true,
      effect: fn => fn(), layoutEffect: fn => fn(), mocks: {
        '../../platform/appliance-care/manual-viewer': { prepareManualPage: async (bytes, digest, page, guard) => {
          assert.ok(guard()); assert.equal(digest, sha256);
          assert.deepEqual(bytes, verifyManualContent(content).bytes);
          pageCalls.push(page);
          return { uri: 'file:///app-cache/manual-page.jpg', close: () => { closed++; } };
        } },
        './manual-page-preview': { ManualPagePreview: 'ManualPagePreview' },
      },
    });
    try {
      await ui.press('説明書の17ページを開く'); await flush(ui);
      assert.deepEqual(pageCalls, [17]);
      assert.equal(ui.nodes().find(node => node.type === 'ManualPagePreview')?.props.page, 17);
      props.manual = { ...props.manual, accessKey: 'account-b:appliance' }; ui.render(); await flush(ui);
      assert.equal(closed, 1);
      assert.equal(ui.nodes().some(node => node.type === 'ManualPagePreview'), false);
    } finally { ui.unmount(); }
  });

  test(`${platform} page links wait for the original locally and appear when it is saved`, async () => {
    const digest = 'a'.repeat(64);
    const reference = 'liflow-manual://sha256/' + digest;
    const manualSource = { kind: 'user_upload', sha256: digest };
    const task = { name: '水洗い', steps: ['給水カバーを外す'], tools: [], safetyCautions: [],
      evidence: [{ url: reference, pageOrSection: 'p.17' }] };
    const appliance = { id: 'book', manufacturer: 'メーカー', productName: '加湿器', modelNumber: null,
      displayName: '加湿器', officialManualUrl: reference, analysis: { analyzedAt: '2026-11-21T00:00:00Z', manualSource, tasks: [task] } };
    const props = { database: {}, context: { appliance, chores: [] } };
    let stored = false; let onChange;
    let probes = 0;
    const ui = screenHarness('src/features/appliance-care/appliance-detail-content.tsx', { platform, exportName: 'ApplianceDetailContent',
      props, focusDependencies: true, effectDependencies: true, effect: fn => fn(), layoutEffect: fn => fn(), mocks: {
        '../../platform/storage/appliance-manuals': { hasScopedApplianceManual: async () => { probes++; return stored; } },
        './library-changes': { subscribeApplianceLibraryChanges: listener => { onChange = listener; return () => { onChange = undefined; }; } },
      } });
    try {
      await flush(ui);
      assert.equal(probes, 1);
      assert.match(ui.text(), /給水カバーを外す/u);
      assert.equal(ui.nodes().some(node => node.props.accessibilityLabel === '説明書の17ページを開く'), false);
      stored = true; onChange(); await flush(ui);
      ui.button('説明書の17ページを開く');
      assert.equal(probes, 2);
    } finally { ui.unmount(); }
  });

  test(`${platform} denied notifications open device settings and finish only the pending enable request after permission is granted`, async () => {
    let listener; let opened = 0; let granted = false; let enabled = 0;
    const props = { scope: 'personal', checkPermission: async () => granted, onGranted: async () => { enabled++; } };
    const ui = screenHarness('src/features/notifications/notification-permission-recovery.tsx', { platform, exportName: 'NotificationPermissionRecovery', props,
      effectDependencies: true, effect: fn => fn(), layoutEffect: fn => fn(), appStateListener: fn => { listener = fn; }, openSettings: async () => { opened++; } });
    try {
      listener('active'); await flush(ui); assert.equal(enabled, 0);
      const button = ui.button('端末の設定を開く'); button.props.onPress(); button.props.onPress(); await flush(ui); assert.equal(opened, 1);
      listener('active'); await flush(ui); assert.equal(enabled, 0);
      granted = true;
      listener('active');
      await flush(ui);
      assert.equal(enabled, 0, 'a previous visit that ended without granting must not auto-enable later');
      await ui.press('端末の設定を開く'); listener('active'); listener('active'); await flush(ui); assert.equal(enabled, 1);
      listener('active'); await flush(ui); assert.equal(enabled, 1);
      await ui.press('端末の設定を開く'); props.scope = 'another-account'; ui.render(); listener('active'); await flush(ui); assert.equal(enabled, 1);
    } finally { ui.unmount(); }
  });

  test(`${platform} calendar notification denial preserves the saved switch and exposes the device settings recovery action`, async () => {
    let permitted = false; const writes = []; let listener; const settings = { enabled: false };
    const ui = screenHarness('src/features/calendar/calendar-notification-settings.tsx', { platform, exportName: 'CalendarNotificationSettings', props: { database: {} },
      effectDependencies: true, effect: fn => fn(), layoutEffect: fn => fn(), appStateListener: fn => { listener = fn; }, mocks: {
        './use-calendar-reminders': { useCalendarReminders: () => ({ settings, loading: false, error: null }) },
        '../../platform/storage/calendar-reminders': { setCalendarNotificationsEnabled: async (_db, value) => {
          writes.push(value);
          settings.enabled = value;
        } },
        '../../platform/notifications/expo-local-notification-gateway': { expoLocalNotificationGateway: { requestPermission: async () => permitted, hasPermission: async () => permitted } },
      } });
    try {
      ui.nodes().find(row => row.props.accessibilityRole === 'checkbox').props.onPress(); await flush(ui);
      assert.equal(settings.enabled, false); assert.deepEqual(writes, []);
      await ui.press('端末の設定を開く'); permitted = true; listener('active'); await flush(ui);
      assert.deepEqual(writes, [true]); assert.equal(settings.enabled, true);
      assert.ok(!ui.nodes().some(row => row.props.accessibilityLabel === '端末の設定を開く'));
    } finally { ui.unmount(); }
  });

  test(`${platform} a blocked calendar enable opens system settings once and finishes only after the permission is granted`, async () => {
    let permitted = false; let opened = 0; const writes = []; const listeners = new Set();
    const settings = { enabled: false, defaultMinutes: null, rules: [] };
    const ui = screenHarness('src/features/calendar/calendar-notification-settings.tsx', { platform, exportName: 'CalendarNotificationSettings',
      props: { database: {} }, effectDependencies: true, effect: fn => fn(), layoutEffect: fn => fn(),
      appStateListener: fn => listeners.add(fn), openURL: async () => { opened++; }, openSettings: async () => { opened++; }, mocks: {
        './use-calendar-reminders': { useCalendarReminders: () => ({ settings, loading: false, error: null }) },
        '../../platform/storage/calendar-reminders': { async setCalendarNotificationsEnabled(_db, value) {
          writes.push(value);
          settings.enabled = value;
        } },
        '../../platform/notifications/expo-local-notification-gateway': { expoLocalNotificationGateway: {
          async requestPermission(onSettingsRequired) { if (!permitted) onSettingsRequired(); return permitted; },
          hasPermission: async () => permitted,
        } },
      } });
    try {
      const checkbox = () => ui.nodes().find(row => row.props.accessibilityRole === 'checkbox');
      assert.equal(opened, 0);
      checkbox().props.onPress(); await flush(ui);
      assert.equal(opened, 1); assert.deepEqual(writes, []);
      for (const listener of [...listeners]) listener('active');
      await flush(ui); assert.deepEqual(writes, []);
      checkbox().props.onPress(); await flush(ui); assert.equal(opened, 2);
      permitted = true;
      for (const listener of [...listeners]) listener('active');
      await flush(ui);
      assert.deepEqual(writes, [true]); assert.equal(checkbox().props.accessibilityState.checked, true);
    } finally { ui.unmount(); }
  });
}

test('icon-only chevrons use the active theme control accent when the appearance changes', async () => {
  const { plannerLightColors, plannerDarkColors } = await import('../src/components/planner-theme.ts');
  const props = {};
  const settings = { exportName: 'Chevron', colorScheme: 'light', props };
  const ui = screenHarness('src/components/chevron.tsx', settings);
  const strokeColor = () => ui.nodes().flatMap(node => Array.isArray(node.props.style) ? node.props.style : []).find(style => style?.transform)?.borderColor;
  try {
    assert.equal(strokeColor(), plannerLightColors.accentControl);
    settings.colorScheme = 'dark';
    ui.render();
    assert.equal(strokeColor(), plannerDarkColors.accentControl);
  } finally { ui.unmount(); }
});

test('date picker month arrows share the icon-only control color and expose disabled state', async t => {
  const { plannerLightColors } = await import('../src/components/planner-theme.ts');
  const today = '1900-01-01';
  const ui = screenHarness('src/components/calendar-day-picker.tsx', {
    exportName: 'CalendarDayPicker', colorScheme: 'light',
    props: { today, selected: () => false, onSelect() {} },
  });
  const arrowColor = () => ui.nodes().flatMap(node => Array.isArray(node.props.style) ? node.props.style : [])
    .filter(style => style?.transform && style.borderColor).map(style => style.borderColor);
  t.after(() => ui.unmount());
  assert.equal(ui.button('日付カレンダーの前の月').props.disabled, true);
  assert.equal(ui.button('日付カレンダーの次の月').props.disabled, false);
  assert.deepEqual(arrowColor(), [plannerLightColors.disabled, plannerLightColors.accentControl]);
});
