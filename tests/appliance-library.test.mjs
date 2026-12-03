import './helpers/typescript-loader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { screenHarness } from './helpers/screen-harness.mjs';
import { loadNativeModule } from './helpers/native-module.mjs';
import { applianceAnalysisScreenWork } from './helpers/appliance-analysis-work.mjs';
import { createDatabase } from './helpers/sqlite.mjs';
import { readPersonalApplianceLibrary } from '../src/platform/storage/personal-appliance-library.ts';

for (const platform of ['ios', 'android']) {
  test(`${platform} the appliance tab opens a device PDF without registration, analysis or an upload copy`, async t => {
    const uri = platform === 'ios' ? 'file:///temporary/Sample.pdf' : 'content://documents/sample';
    let choice = uri, supported = true, pickCount = 0;
    const previews = [];
    const viewer = loadNativeModule('src/platform/appliance-care/manual-viewer.ts', {
      'expo-document-picker': { getDocumentAsync: async options => {
        assert.deepEqual(options, { type: 'application/pdf', multiple: false, copyToCacheDirectory: false });
        pickCount++;
        return choice ? { canceled: false, assets: [{ uri: choice, name: 'Sample.pdf' }] } : { canceled: true };
      } },
      'expo-file-system': { File: class {
        constructor(path) { assert.equal(path, uri); }
        async canPreview() { return supported; }
        async preview(options) { previews.push(options); }
      } },
    });
    const screen = screenHarness('src/app/(tabs)/manual/index.tsx', { platform,
      navigate: () => assert.fail('Reading a local PDF must not start registration'), mocks: {
        '@/components/workspace-tab': { WorkspaceTab: ({ children }) => children },
        '@/hooks/use-workspace': { useWorkspace: () => ({}) },
        '@/features/appliance-care/personal-appliance-library': { usePersonalApplianceLibrary: () => ({ items: [] }) },
        '@/features/appliance-care/use-analysis-work': { useAnalysisWorkList: () => ({ items: [] }) },
        '@/features/appliance-care/ai-account': { applianceAnalysisConfigured: () => false },
        '../../platform/appliance-care/manual-viewer': viewer,
      },
    });
    t.after(() => screen.unmount());
    const title = '端末の説明書を開く';
    assert.match(screen.text(), /端末の説明書を開く.*登録した家電はありません。.*PDFの閲覧のみ可能です。/u);
    assert.doesNotMatch(screen.text(), /PDFから家電を追加できません/u);
    const press = screen.button(title).props.onPress;
    await Promise.all([press(), press()]); await screen.flush();
    assert.equal(pickCount, 1);
    assert.deepEqual(previews, [{ mimeType: 'application/pdf', title: 'Sample.pdf' }]);
    supported = false; await screen.press(title);
    assert.match(screen.text(), /PDFを開けませんでした/u);
    choice = null; await screen.press(title);
    assert.doesNotMatch(screen.text(), /PDFを開けませんでした/u);
    choice = 'https://example.invalid/manual.pdf'; supported = true; await screen.press(title);
    assert.match(screen.text(), /PDFを開けませんでした/u);
    assert.equal(previews.length, 1);
  });
  test(`${platform} appliance kinds are visible alongside retained model identity and open the original saved item`, async () => {
    const item = { id: 'washer', source: 'personal', manufacturer: 'Panasonic', productName: 'NA-TEST', modelNumber: 'QA-1', category: 'washing_machine', displayName: 'Panasonic NA-TEST（QA-1）' };
    const before = structuredClone(item), calls = [];
    const review = { ...item, id: 'review', source: 'shared', displayName: '二階の洗濯機', needsReview: true };
    const screen = screenHarness('src/features/appliance-care/appliance-library.tsx', { exportName: 'ApplianceLibrary', platform,
      props: { items: [item, review], onOpen: (...args) => calls.push(args), onAdd() {} } });
    assert.match(screen.text(), /洗濯機/u); assert.match(screen.text(), /Panasonic NA-TEST（QA-1）/u);
    await screen.press('洗濯機、Panasonic NA-TEST（QA-1）のお手入れを開く（個人）');
    const status = screen.button('洗濯機、二階の洗濯機のお手入れを開く（グループ）');
    assert.equal(status.props.accessibilityValue, undefined);
    assert.doesNotMatch(screen.text(), /確認が必要です/u);
    await screen.press('洗濯機、二階の洗濯機のお手入れを開く（グループ）');
    assert.deepEqual(calls, [['personal', 'washer'], ['shared', 'review']]); assert.deepEqual(item, before);
  });
  test(`${platform} one appliance library opens personal and group items by scope even when their IDs match`, async () => {
    const calls = []; const row = { id: 'same-id', manufacturer: 'Maker', modelNumber: 'M1' };
    const screen = screenHarness('src/features/appliance-care/appliance-library.tsx', { exportName: 'ApplianceLibrary', platform, props: {
      joined: true, busy: true, items: [{ ...row, source: 'personal', displayName: '自分の家電' }, { ...row, source: 'shared', displayName: '共有の家電' }],
      onOpen: (...args) => calls.push(args), onAdd() {},
    } });
    assert.match(screen.text(), /自分の家電/u); assert.match(screen.text(), /共有の家電/u);
    await screen.press('自分の家電のお手入れを開く（個人）'); await screen.press('共有の家電のお手入れを開く（グループ）');
    assert.deepEqual(calls, [['personal', 'same-id'], ['shared', 'same-id']]);
    assert.equal(screen.button('共有家電を追加').props.disabled, true);
    const list = screen.nodes().find(node => node.type === 'FlatList'); assert.equal(new Set(list.props.data.map(list.props.keyExtractor)).size, 2);
  });
  test(`${platform} adding a joined appliance opens PDF registration directly without product input or duplicate navigation`, async () => {
    const calls = []; let focused;
    const screen = screenHarness('src/features/appliance-care/appliance-library.tsx', { exportName: 'ApplianceLibrary', platform,
      effect: callback => callback(), navigationListener: (event, listener) => { if (event === 'focus') focused = listener; }, props: {
        joined: true, items: [], onOpen() {}, onAdd: (...args) => calls.push(args),
      } });
    const add = screen.button('共有家電を追加'); add.props.onPress(); add.props.onPress(); await screen.flush();
    assert.deepEqual(calls, [['shared']]);
    assert.equal(screen.nodes().some(node => node.type === 'TextInput' || node.type === 'Modal' || node.props.accessibilityRole === 'radio'), false);
    focused(); await screen.press('共有家電を追加'); assert.deepEqual(calls, [['shared'], ['shared']]);
  });
  test(`${platform} joined appliance navigation retains personal storage and opens PDF review without product input`, async () => {
    const navigation = []; const personal = { database: {}, snapshot: { appliances: [{ id: 'private', displayName: '自分の家電' }] }, refresh() {} };
    const active = { protocol: 2, groupId: 'group', userId: 'user', identity: { deviceId: 'device' } };
    const screen = screenHarness('src/features/sharing/v2-ui/workspace-route.tsx', { exportName: 'V2WorkspaceRoute', platform, props: { view: 'appliances' }, navigate: (...args) => navigation.push(args), mocks: {
      '../../../hooks/use-workspace': { useWorkspace: () => ({ ready: true, active, userId: 'user', group: { displayName: '家族' } }) },
      '../../../hooks/use-planner-data': { usePlannerData: options => { assert.equal(options.personal, true); return personal; } },
      './workspace-data': { useWorkspaceDisplay: () => ({ loadSession: async () => {}, subscribe: () => () => {}, peek: () => undefined }) },
      './group-screen': { V2GroupScreen: 'GroupScreen', readOptionsForView: () => ({ management: true, appliances: true }) },
    } });
    const props = screen.nodes().find(node => node.type === 'GroupScreen').props;
    assert.equal(props.personalGuide.snapshot, personal.snapshot);
    props.onPersonalAppliance('private');
    assert.deepEqual(navigation.at(-1), ['push', { pathname: '/manual/appliances/[id]', params: { id: 'private', returnTo: '/manual' } }]);
    assert.equal(props.onAddPersonalAppliance, undefined, 'a joined group has no second registration destination');
    props.onApplianceReview(); assert.deepEqual(navigation.at(-1), ['push', { pathname: '/manual/shared-review', params: {} }]);
  });
  test(`${platform} personal appliance detail and analysis always request the private planner while joined`, () => {
    const data = { database: {}, snapshot: { appliances: [], chores: [] }, refresh() {} }; let reads = 0;
    const mock = { usePlannerData: options => { assert.equal(options.personal, true); reads++; return data; } };
    for (const file of ['src/app/(tabs)/manual/appliances/[id]/index.tsx', 'src/app/(tabs)/manual/appliance-care.tsx']) {
      screenHarness(file, { platform, params: { id: 'private', returnTo: '/manual' }, mocks: {
        ...applianceAnalysisScreenWork(() => assert.fail('No paid API calls in screen tests')).mocks, '@/hooks/use-planner-data': mock,
      } });
    }
    assert.equal(reads, 2);
  });
}

test('unavailable PDF analysis leaves saved appliances visible', async t => {
  const calls = [];
  const screen = screenHarness('src/features/appliance-care/appliance-library.tsx', { exportName: 'ApplianceLibrary', props: {
    items: [{ id: 'saved', source: 'personal', displayName: '保存済みの掃除機', manufacturer: null, modelNumber: null }], analysisAvailable: false,
    onOpen: (...args) => calls.push(args), onAdd: () => assert.fail('unavailable upload'),
  } });
  t.after(() => screen.unmount());
  assert.match(screen.text(), /登録済みの家電は開けます/u);
  assert.equal(screen.nodes().some(node => node.props.accessibilityLabel === '家電を追加'), false);
  const saved = screen.nodes().find(node => node.props.accessibilityRole === 'button' && node.props.accessibilityLabel?.includes('保存済みの掃除機'));
  assert.ok(saved);
  await screen.press(saved.props.accessibilityLabel);
  assert.deepEqual(calls, [['personal', 'saved']]);
});

test('the local-PDF-only hint is limited to the empty native library with analysis unavailable', t => {
  const base = { items: [], analysisAvailable: false, allowDeviceManual: true, onOpen() {}, onAdd() {} };
  for (const variation of [{ analysisAvailable: true }, { items: [{ id: 'saved', source: 'personal', displayName: '扇風機' }] },
    { hasAnalysis: true }, { analysisPending: true }, { personalReady: false }, { allowDeviceManual: false }]) {
    const screen = screenHarness('src/features/appliance-care/appliance-library.tsx', {
      exportName: 'ApplianceLibrary', platform: 'ios', props: { ...base, ...variation },
    });
    t.after(() => screen.unmount());
    assert.doesNotMatch(screen.text(), /PDFの閲覧のみ/u);
  }
});

test('a failed saved PDF remains identifiable when the analysis service is unavailable', t => {
  const name = 'サーキュレーターの取扱説明書.pdf';
  const screen = screenHarness('src/features/appliance-care/manual-analysis-form.tsx', {
    exportName: 'ManualAnalysisControls', props: { retained: true, hasManual: false, filename: name, unavailable: true,
      disabled: false, canAnalyze: false, invalidManual: '文字を読み取れませんでした。',
      onAnalyze: () => assert.fail('unavailable analysis'), onManual: () => assert.fail('unavailable picker') },
  });
  t.after(() => screen.unmount());
  assert.ok(screen.text().includes(name));
  assert.match(screen.text(), /文字を読み取れませんでした。.*この環境ではPDFを解析できません/u);
  assert.throws(() => screen.button('解析内容を確認'), /missing button/);
});

test('unconfigured empty personal and shared libraries open appliance help without prompting a PDF or retry', async () => {
  for (const joined of [false, true]) {
    const routes = [];
    const screen = screenHarness('src/features/appliance-care/appliance-library.tsx', {
      exportName: 'ApplianceLibrary', navigate: (...args) => routes.push(args),
      props: { items: [], joined, analysisAvailable: false, onOpen() {}, onAdd: () => assert.fail('unavailable upload') },
    });
    assert.match(screen.text(), /このアプリではPDFから家電を追加できません/u);
    assert.throws(() => screen.button(joined ? '共有家電を追加' : '家電を追加'), /missing button/);
    assert.throws(() => screen.button('解析状況を確認'), /missing button/);
    await screen.press('家電の使い方');
    assert.deepEqual(routes, [['push', { pathname: '/help', params: { section: '家電の登録とお手入れ' } }]]);
    screen.unmount();
  }
});

test('returning to the personal appliance tab can retry a failing analysis read and open the exact PDF work', async t => {
  const routes = [];
  const ready = { id: 'pdf-work-id', applianceId: 'saved-appliance', filename: 'manual.pdf', state: 'ready' };
  let failed = true, items = [];
  const screen = screenHarness('src/app/(tabs)/manual/index.tsx', {
    snapshot: () => ({ appliances: [] }), navigate: (...args) => routes.push(args),
    mocks: {
      '@/components/workspace-tab': { WorkspaceTab: ({ children }) => children },
      '@/hooks/use-workspace': { useWorkspace: () => ({ userId: 'owner' }) },
      '@/features/appliance-care/use-analysis-work': {
        useAnalysisWorkList: () => ({ items, failed, retry() { failed = false; items = [ready]; } }),
      },
    },
  });
  t.after(() => screen.unmount());
  assert.doesNotMatch(screen.text(), /登録した家電はありません/u);
  await screen.press('解析状況を確認');
  failed = true; await screen.flush();
  await screen.press('manual.pdf、結果を確認');
  assert.deepEqual(routes, [['push', { pathname: '/manual/appliance-care', params: {
    applianceId: 'saved-appliance', returnTo: '/manual', workId: 'pdf-work-id',
  } }]]);
});

test('the joined appliance library hides only the retained copy of a shown shared appliance', async t => {
  const { retainedApplianceId } = await import('../src/platform/storage/appliance-access.ts');
  const shared = { id: 'group-washer', manufacturer: 'Maker', modelNumber: 'M1', displayName: '共有の洗濯機' };
  const copy = { ...shared, id: retainedApplianceId('owner', 'group', shared.id) };
  const personal = { ...shared, id: 'personal-washer', displayName: '個人の洗濯機' };
  const opened = [];
  const screen = screenHarness('src/features/sharing/v2-ui/appliance-library.tsx', { exportName: 'V2ApplianceLibrary',
    props: { viewerUserId: 'owner', groupId: 'group', appliances: { rows: [shared] },
      personal: [copy, personal], onOpen: id => opened.push(['shared', id]), onPersonal: id => opened.push(['personal', id]) },
    mocks: { './use-analysis-work': { useAnalysisWorkList: () => ({ items: [] }) } },
  });
  t.after(() => screen.unmount());
  const list = screen.nodes().find(node => node.type === 'FlatList');
  assert.deepEqual(list.props.data.map(row => row.id), [personal.id, shared.id]);
  list.props.renderItem({ item: list.props.data[0] }).props.onPress();
  list.props.renderItem({ item: list.props.data[1] }).props.onPress();
  assert.deepEqual(opened, [['personal', personal.id], ['shared', shared.id]]);
});

test('a cold appliance tab opens the saved list immediately and waits for real empty data', async t => {
  const routes = [];
  const cached = { id: 'saved', source: 'personal', displayName: '寝室の家電', manufacturer: null, modelNumber: null };
  let library = { items: [cached] }, pending = true;
  const screen = screenHarness('src/app/(tabs)/manual/index.tsx', {
    platform: 'android', navigate: (...args) => routes.push(args),
    mocks: {
      '@/components/workspace-tab': { WorkspaceTab: ({ children }) => children },
      '@/hooks/use-planner-data': { usePlannerData: () => assert.fail('the tab must not await the planner') },
      '@/hooks/use-workspace': { useWorkspace: () => ({ userId: 'owner' }) },
      '@/features/appliance-care/personal-appliance-library': { usePersonalApplianceLibrary: () => library },
      '@/features/appliance-care/use-analysis-work': { useAnalysisWorkList: () => ({ items: [], pending }) },
    },
  });
  t.after(() => screen.unmount());
  assert.match(screen.text(), /家電一覧/u);
  assert.doesNotMatch(screen.text(), /読み込んでいます|登録した家電はありません/u);
  await screen.press('寝室の家電のお手入れを開く（個人）');
  assert.equal(routes[0][1].params.id, 'saved');
  library = { items: [cached], failed: true, refresh() {} }; screen.render();
  assert.match(screen.text(), /家電一覧を更新できませんでした|寝室の家電/u);
  await screen.press('寝室の家電のお手入れを開く（個人）');
  library = { items: [] }; screen.render();
  assert.doesNotMatch(screen.text(), /登録した家電はありません/u);
  pending = false; screen.render();
  assert.match(screen.text(), /登録した家電はありません/u);
});

test('a shared appliance list has usable personal rows during the first read and waits to declare it empty', async t => {
  const props = { viewerUserId: 'owner', groupId: 'group', personal: [
    { id: 'held', copyGroupId: 'group', displayName: '閲覧中グループのコピー' },
    { id: 'other', copyGroupId: 'old', displayName: '退会後に残した家電' },
  ] };
  const screen = screenHarness('src/features/sharing/v2-ui/appliance-library.tsx', { exportName: 'V2ApplianceLibrary',
    props, mocks: { './use-analysis-work': { useAnalysisWorkList: () => ({ items: [], pending: false }) } } });
  t.after(() => screen.unmount());
  const rows = () => screen.nodes().find(node => node.type === 'FlatList').props.data;
  assert.deepEqual(rows().map(row => row.id), ['other']);
  props.personal = []; screen.render();
  assert.doesNotMatch(screen.text(), /登録した家電はありません/u);
  props.appliances = { rows: [] }; screen.render();
  assert.match(screen.text(), /登録した家電はありません/u);
});

test('personal appliance summary reads only the current owner, preserves legacy names and tracks retained copies', async t => {
  const { initializeLocalDatabase } = await import('../src/platform/storage/repository.ts');
  const { database, connection } = createDatabase();
  t.after(() => connection.close());
  await initializeLocalDatabase(database);
  const insert = connection.prepare(`INSERT INTO appliances
    (id, household_id, manufacturer, product_name, model_number, display_name, official_manual_url, analysis_json, local_owner_uid, created_at, updated_at)
    VALUES (?, 'local-household', '', '', '', ?, '', ?, ?, 'now', 'now')`);
  insert.run('legacy', '倉庫の家電', '{"tasks":[{"name":"クリアビンを洗う","instructions":"unneeded instructions"}]}', null);
  insert.run('owner-row', '自分の家電', '{}', 'owner');
  insert.run('another-row', '別アカウント', '{}', 'other');
  connection.prepare('INSERT INTO appliance_shared_copies (owner_uid,group_id,shared_id,personal_id,source_digest) VALUES (?,?,?,?,?)')
    .run('owner', 'old-group', 'previous', 'owner-row', 'digest');
  const ownerRows = await readPersonalApplianceLibrary(database, 'owner');
  const legacy = ownerRows.find(row => row.id === 'legacy');
  assert.deepEqual(legacy.analysis.tasks, [{ name: 'クリアビンを洗う' }]);
  assert.equal(ownerRows.find(row => row.id === 'owner-row').copyGroupId, 'old-group');
  assert.equal(ownerRows.some(row => row.id === 'another-row'), false);
  assert.deepEqual((await readPersonalApplianceLibrary(database, null)).map(row => row.id), ['legacy']);
});

test('the appliance analysis list reads the committed WAL view during a planner write', async t => {
  const { withPlannerDatabaseOperation } = await import('../src/platform/storage/repository.ts');
  const { deviceAnalysisWork } = await import('../src/platform/storage/analysis-work.ts');
  const directory = mkdtempSync(join(tmpdir(), 'liflow-appliance-list-'));
  const path = join(directory, 'personal.db');
  const { database, connection } = createDatabase(path);
  t.after(() => { connection.close(); rmSync(directory, { recursive: true }); });
  connection.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE appliance_analysis_work (id, owner, group_id, appliance_id, filename, state, created_at, retry_at);
    INSERT INTO appliance_analysis_work VALUES ('saved', 'owner', '', '', 'manual.pdf', 'pending', 1, 0);`);
  database.withExclusiveTransactionAsync = async work => {
    const peer = createDatabase(path);
    try { await peer.database.withTransactionAsync(() => work(peer.database)); }
    finally { peer.connection.close(); }
  };
  let started, finish;
  const queued = new Promise(resolve => { started = resolve; });
  const write = withPlannerDatabaseOperation(database, async () => {
    connection.exec("BEGIN; UPDATE appliance_analysis_work SET state='ready';");
    await new Promise(resolve => { finish = resolve; started(); });
    connection.exec('COMMIT;');
  });
  await queued;
  let deadline;
  try {
    const timeout = new Promise((_, reject) => { deadline = setTimeout(() => reject(new Error('analysis list waited for the planner')), 2000); });
    const rows = await Promise.race([deviceAnalysisWork(database).list('owner'), timeout]);
    assert.equal(rows[0].state, 'pending');
  } finally { clearTimeout(deadline); finish(); await write; }
  assert.equal((await deviceAnalysisWork(database).list('owner'))[0].state, 'ready');
});

test('the actual appliance library combines scope and room, product or model terms and opens the matching ID', async t => {
  const calls = [];
  const fan = { productName: '卓上ファン', category: 'fan', manufacturer: '見本', modelNumber: 'FAN-01' };
  const items = [
    { ...fan, id: 'overlap', source: 'personal', displayName: '書斎の扇風機' },
    { ...fan, id: 'overlap', source: 'shared', displayName: '客間の扇風機' },
    { ...fan, id: 'guest', source: 'personal', displayName: '客間の扇風機' },
  ];
  const props = { items, joined: true, onAdd() {}, onOpen: (...args) => calls.push(args) };
  const screen = screenHarness('src/features/appliance-care/appliance-library.tsx', { exportName: 'ApplianceLibrary', props });
  t.after(() => screen.unmount());
  const ids = () => screen.nodes().find(node => node.type === 'FlatList').props.data.map(item => [item.source, item.id]);
  await screen.change('家電を検索', '客間　ＦＡＮ-０１');
  assert.deepEqual(ids(), [['shared', 'overlap'], ['personal', 'guest']]);
  await screen.press('共有');
  assert.deepEqual(ids(), [['shared', 'overlap']]);
  const row = screen.nodes().find(node => node.props.accessibilityLabel?.includes('のお手入れを開く'));
  await screen.press(row.props.accessibilityLabel);
  assert.deepEqual(calls, [['shared', 'overlap']]);
  await screen.change('家電を検索', '書斎');
  assert.match(screen.text(), /一致する家電はありません/u);
  assert.doesNotMatch(screen.text(), /登録した家電はありません/u);
  await screen.press('個人');
  assert.deepEqual(ids(), [['personal', 'overlap']]);
  await screen.press('検索語を消去');
  await screen.press('すべて');
  assert.equal(ids().length, 3);
  props.items = items.slice(0, 1);
  screen.render();
  assert.throws(() => screen.button('共有'), /missing button/);
  assert.equal(screen.nodes().some(node => node.props.accessibilityLabel === '家電を検索'), false);
});

test('the personal detail route saves the room nickname to the same appliance shown by the normal library', async t => {
  const repo = await import('../src/platform/storage/repository.ts');
  const { applianceResult } = await import('./helpers/sharing-v2-appliance.mjs');
  const { database, connection } = createDatabase();
  t.after(() => connection.close());
  await repo.initializeLocalDatabase(database);
  const { product, analysis, officialSources } = applianceResult();
  await repo.saveReviewedApplianceCare(database, { ...product, applianceId: 'my-cleaner', manualUrl: officialSources.manualUrl },
    analysis, [], undefined, null, 'owner');
  let focus;
  const screen = screenHarness('src/app/(tabs)/manual/appliances/[id]/index.tsx', {
    database, params: { id: 'my-cleaner', returnTo: '/manual' }, focusEffect: callback => { focus = callback; },
    mocks: { '@/hooks/use-workspace': { useWorkspace: () => ({ userId: 'owner' }) }, '@/platform/storage/repository': repo },
  });
  const cleanup = focus();
  t.after(() => { cleanup(); screen.unmount(); });
  await screen.flush();
  await screen.press('呼び名を編集');
  await screen.change('家電の呼び名', '階段下の掃除機');
  await screen.press('呼び名を保存');
  assert.match(screen.text(), /階段下の掃除機/u);
  assert.deepEqual((await readPersonalApplianceLibrary(database, 'owner')).map(item => [item.id, item.displayName]), [['my-cleaner', '階段下の掃除機']]);
  assert.deepEqual(await readPersonalApplianceLibrary(database, 'other'), []);
});
