import { withUploadedManual } from './helpers/sharing-v2-appliance.mjs';
import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { screenHarness } from './helpers/screen-harness.mjs';
import { applianceAnalysisScreenWork } from './helpers/appliance-analysis-work.mjs';
import { scrollCalendarToDate, openCalendarDay } from './helpers/calendar-ui.mjs';
import { createDatabase } from './helpers/sqlite.mjs';
import { viewedGuideTriviaEntries } from '../src/features/chores/practical-guide-copy.ts';
import { groupGuideEntries } from '../src/features/chores/grouped-guides.ts';
import { hasChoreGuide } from '../src/features/chores/guide-content.ts';
import { plannerReadRetryDelays } from '../src/platform/storage/planner-read-retry.ts';
import { localDateFromDate, formatJapaneseDate } from '../src/domain/scheduling/local-date.ts';

const repository = await import('../src/platform/storage/repository.ts');
const { choreDisplayCategory } = await import('../src/domain/chores/chore-presentation.ts');
const today = localDateFromDate(new Date());

async function initialContext() {
  const h = createDatabase();
  await repository.initializeLocalDatabase(h.database);
  const snapshot = await repository.loadPlannerSnapshot(h.database, today);
  return { ...h, snapshot };
}

async function reachWasteStep(screen) {
  await screen.press('基本を全解除'); await screen.press('家事はあとで選ぶ'); await screen.press('ゴミ収集日');
  assert.ok(screen.text().includes('ゴミ収集日'), 'optional waste settings remain reachable before setup ends');
}

test('committed first-run setup retries only display loading after a refresh failure and cannot replay old choices', async t => {
  const h = await initialContext(); let reads = 0; let fail = true;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const screen = screenHarness('src/features/onboarding/first-run-setup.tsx', { exportName: 'FirstRunSetup', database: h.database,
    effectDependencies: true, effect: effect => effect(),
    props: { snapshot: h.snapshot, onComplete: async () => { reads++; if (fail) throw new Error('view read failed'); } } });
  try {
    await reachWasteStep(screen); await screen.press('設定を続ける'); await screen.press('設定して始める'); await screen.flush();
    assert.equal(h.connection.prepare('SELECT setup_completed FROM household_settings').get().setup_completed, 1);
    assert.match(screen.text(), /家事を読み込んでいます/u);
    assert.doesNotMatch(screen.text(), /再読込/u);
    assert.equal(screen.nodes().some(node => node.props.title === '設定して始める'), false);
    assert.equal(reads, 1);
    const before = h.connection.prepare('SELECT * FROM chore_state ORDER BY chore_id').all();
    fail = false;
    t.mock.timers.tick(plannerReadRetryDelays[0]);
    await screen.flush();
    assert.equal(reads, 2);
    assert.deepEqual(h.connection.prepare('SELECT * FROM chore_state ORDER BY chore_id').all(), before);
    await repository.completeFirstSetup(h.database, { frequencyMode: 'relaxed', restDays: [7], enabledChoreIds: [], previousDates: {}, weatherLocation: null });
    assert.equal(h.connection.prepare('SELECT frequency_mode FROM household_settings').get().frequency_mode, 'balanced');
    assert.deepEqual(h.connection.prepare('SELECT * FROM chore_state ORDER BY chore_id').all(), before);
  } finally { screen.unmount(); h.connection.close(); }
});

test('feature screen contract: onboarding can register weekly, biweekly and monthly waste then reach home', async () => {
  const h = await initialContext();
  try {
    let completed = 0;
    const screen = screenHarness('src/features/onboarding/first-run-setup.tsx', {
      exportName: 'FirstRunSetup', database: h.database,
      props: { snapshot: h.snapshot, onComplete: async () => { completed++; } },
    });
    await reachWasteStep(screen);
    await screen.change('ゴミの種類', '可燃ゴミ');
    assert.equal(screen.button('可燃ごみを選択').props.accessibilityState.selected, true);
    await screen.press('火曜'); await screen.press('収集日を追加');
    await screen.change('ゴミの種類', 'ふふ'); await screen.press('隔週'); await screen.press('木曜'); await screen.press('収集日を追加');
    await screen.change('ゴミの種類', 'そだい');
    await screen.press('粗大ごみを選択');
    await screen.press('毎月');
    await screen.change('毎月の収集日', '31');
    await screen.press('収集日を追加');
    await screen.press('設定を続ける'); await screen.press('設定して始める');
    assert.equal(completed, 1);
    const saved = await repository.loadPlannerSnapshot(h.database, today);
    assert.equal(saved.settings.setupCompleted, true);
    assert.deepEqual(saved.wasteSchedules.map(schedule => [schedule.recurrence, schedule.label]).sort(),
      [['biweekly', 'ふふ'], ['monthly', '粗大ごみ'], ['weekly', '可燃ごみ']]);
    assert.equal(saved.chores.filter((chore) => chore.enabled).length, 0);
  } finally { h.connection.close(); }
});

test('feature screen contract: waste onboarding can be skipped', async () => {
  const h = await initialContext();
  try {
    let completed = 0;
    const screen = screenHarness('src/features/onboarding/first-run-setup.tsx', {
      exportName: 'FirstRunSetup', database: h.database,
      props: { snapshot: h.snapshot, onComplete: async () => { completed++; } },
    });
    await screen.press('次へ'); await screen.press('設定して始める');
    const saved = await repository.loadPlannerSnapshot(h.database, today);
    assert.equal(completed, 1); assert.equal(saved.settings.setupCompleted, true); assert.equal(saved.wasteSchedules.length, 0);
  } finally { h.connection.close(); }
});

test('feature screen contract: onboarding keeps an unfinished waste entry and saves it when continuing', async () => {
  const h = await initialContext();
  try {
    const layout = [];
    const screen = screenHarness('src/features/onboarding/first-run-setup.tsx', {
      exportName: 'FirstRunSetup', database: h.database, effectDependencies: true, layoutEffect: callback => layout.push(callback),
      props: { snapshot: h.snapshot, onComplete: async () => {} },
    });
    await reachWasteStep(screen);
    await screen.change('ゴミの種類', 'かね'); await screen.press('可燃ごみを選択');
    await screen.press('設定を続ける'); await screen.press('ゴミ収集日');
    assert.equal(screen.nodes().find(node => node.props.accessibilityLabel === 'ゴミの種類' && node.props.value)?.props.value, '可燃ごみ');
    await screen.press('火曜');
    for (const callback of layout.splice(0)) callback();
    await screen.flush();
    await screen.press('収集日を追加して戻る');
    await screen.press('設定して始める');
    const saved = await repository.loadPlannerSnapshot(h.database, today);
    assert.deepEqual(saved.wasteSchedules.map(schedule => [schedule.label, schedule.collectionWeekdays]), [['可燃ごみ', [2]]]);
    screen.unmount();
  } finally { h.connection.close(); }
});

test('feature screen contract: waste settings keep live kana suggestions, recurrence controls and always visible upcoming list', async () => {
  const h = await initialContext();
  try {
    let snapshot = h.snapshot;
    const screen = screenHarness('src/app/waste.tsx', {
      database: h.database, snapshot: () => snapshot,
      refresh: async () => { snapshot = await repository.loadPlannerSnapshot(h.database, today); },
    });
    assert.ok(screen.text().includes('未登録'));
    assert.ok(!screen.text().includes('登録済み'));
    assert.ok(!screen.text().includes('0種類'));
    assert.ok(!screen.text().includes('例外日について'));
    await screen.change('ゴミの種類', 'かね');
    screen.button('可燃ごみを選択');
    await screen.press('可燃ごみを選択'); await screen.press('火曜'); await screen.press('収集日を追加');
    await screen.press('編集'); await screen.press('毎月'); await screen.change('毎月の収集日', '31'); await screen.press('変更を保存');
    assert.equal(snapshot.wasteSchedules.length, 1); assert.equal(snapshot.wasteSchedules[0].recurrence, 'monthly');
    assert.ok(screen.text().includes('1種類'));
    screen.button('今回は表示しない');
    assert.ok(!screen.nodes().some(node => node.props.accessibilityLabel === '次の収集日を開く'));
  } finally { h.connection.close(); }
});

test('feature screen contract: calendar renders weekly labels in headers and monthly labels on dates without resetting selected date', async () => {
  const h = await initialContext();
  try {
    await repository.saveWeeklyWasteSchedule(h.database, { id: 'weekly', label: '可燃ごみ', collectionWeekdays: [2] });
    await repository.saveWeeklyWasteSchedule(h.database, { id: 'monthly', label: '粗大ごみ', collectionWeekdays: [], recurrence: 'monthly', monthlyDay: 28 });
    const snapshot = await repository.loadPlannerSnapshot(h.database, today);
    const screen = screenHarness('src/app/(tabs)/explore.tsx', { database: h.database, snapshot: () => snapshot });
    assert.ok(screen.nodes().some((node) => node.props.accessibilityLabel === '火曜日、可燃ごみ'));
    assert.ok(screen.nodes().some((node) => node.type === 'Pressable' && node.props.accessibilityLabel?.includes('粗大ごみ')));
    const firstDay = `${today.slice(0, 7)}-01`;
    await openCalendarDay(screen, firstDay, { chores: false }); await screen.press('月表示に戻る');
    const nextMonth = `${Number(today.slice(0, 4)) + (today.slice(5, 7) === '12' ? 1 : 0)}-${String(Number(today.slice(5, 7)) % 12 + 1).padStart(2, '0')}-01`;
    await scrollCalendarToDate(screen, nextMonth); await scrollCalendarToDate(screen, firstDay);
    const retained = screen.nodes().find(node => node.props.accessibilityLabel?.startsWith(`${formatJapaneseDate(firstDay, { year: true })}、`));
    assert.equal(retained.props.accessibilityState.selected, true);
    assert.ok(!screen.text().includes('を含む実施期間'), 'browsing weeks does not expand chore periods');
  } finally { h.connection.close(); }
});

test('feature screen contract: individual settings enable unknown chores and home completion/undo/disable stay consistent', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(`${today}T01:00:00Z`) });
  const h = await initialContext();
  try {
    await repository.completeFirstSetup(h.database, { frequencyMode: 'balanced', restDays: [], enabledChoreIds: [], previousDates: {}, weatherLocation: null });
    let snapshot = await repository.loadPlannerSnapshot(h.database, today);
    const chore = snapshot.chores.find((item) => item.load === 'normal' && !item.archived);
    let displayedDate = today;
    const shared = { database: h.database, snapshot: () => snapshot,
      refresh: async () => { snapshot = await repository.loadPlannerSnapshot(h.database, displayedDate); } };
    const settings = screenHarness('src/app/chores/[id].tsx', { ...shared, params: { id: chore.id } });
    const enabledCheckbox = () => settings.nodes().find(node => node.props.accessibilityRole === 'checkbox' && node.props.accessibilityLabel === '家事を有効にする');
    assert.equal(enabledCheckbox().props.accessibilityState.checked, false);
    enabledCheckbox().props.onPress(); settings.render();
    await settings.change('家事周期の日数', '17'); await settings.endEditing('家事周期の日数');
    const plans = snapshot.scheduleEntries.filter(entry => entry.choreId === chore.id);
    assert.equal(plans.length, 1, 'enabling an unknown chore immediately saves one real first round');
    displayedDate = plans[0].suggestedDate;
    t.mock.timers.setTime(Date.parse(`${displayedDate}T01:00:00Z`)); await shared.refresh();
    const home = screenHarness('src/app/(tabs)/index.tsx', shared);
    const checkbox = (verb) => home.nodes().find((node) => node.props.accessibilityLabel === `${chore.name}を${verb}`);
    assert.ok(checkbox('完了'), 'the distributed first round is usable on its actual scheduled day');
    checkbox('完了').props.onPress(); await home.flush();
    assert.ok(checkbox('未完了に戻す'));
    assert.equal(enabledCheckbox().props.accessibilityState.checked, true);
    enabledCheckbox().props.onPress(); await settings.flush();
    home.render(); assert.ok(!checkbox('完了') && !checkbox('未完了に戻す'), 'disabled chores must disappear from active cards');
    assert.equal(snapshot.completions.length, 1);
    assert.equal(enabledCheckbox().props.accessibilityState.checked, false);
    enabledCheckbox().props.onPress(); settings.render(); await settings.change('家事周期の日数', '30'); await settings.endEditing('家事周期の日数');
    home.render(); assert.ok(checkbox('未完了に戻す'));
    checkbox('未完了に戻す').props.onPress(); await home.flush();
    assert.ok(checkbox('完了')); assert.ok(!checkbox('未完了に戻す'));
    assert.equal(snapshot.chores.find((item) => item.id === chore.id).recommendedCycleDays, 30);
  } finally { h.connection.close(); }
});

test('feature screen contract: verified appliance analysis auto-saves maker intervals and Japanese category ids', async () => {
  const h = await initialContext();
  try {
    await repository.completeFirstSetup(h.database, { frequencyMode: 'balanced', restDays: [], enabledChoreIds: [], previousDates: {}, weatherLocation: null });
    const tasks = [
      { name: 'フィルターを洗う', recommendedIntervalDays: 30, recommendedConditions: [], steps: ['電源を切る'], tools: ['布'], safetyCautions: ['乾燥させる'], evidence: [{ url: 'https://www.dyson.co.jp/support' }] },
      { name: '汚れを拭く', steps: ['布で拭く'], tools: ['布'], safetyCautions: [], evidence: [{ url: 'https://www.dyson.co.jp/support' }] },
    ];
    const verified = { status: 'verified', product: { manufacturer: 'Dyson', productName: 'V12', modelNumber: 'SV20', modelPages: [1], category: 'vacuum_cleaner' },
      officialSources: { manualUrl: 'https://www.dyson.co.jp/support' },
      analysis: { manufacturer: 'Dyson', model: 'SV20', analyzedAt: new Date().toISOString(), requiresUserReview: true, tasks } };
    let sent;
    const updatedAnalysisTime = new Date(Date.parse(verified.analysis.analyzedAt) + 1000).toISOString();
    const screen = screenHarness('src/app/(tabs)/manual/appliance-care.tsx', { database: h.database, effectDependencies: true, effect: callback => callback(),
      mocks: applianceAnalysisScreenWork(async request => {
        sent = request;
        const basis = request.forceReanalysis ? { ...verified, analysis: { ...verified.analysis, analyzedAt: updatedAnalysisTime } } : verified;
        return withUploadedManual(basis, request.manual);
      }).mocks,
    });
    assert.match(screen.text(), /送信は同意後.*新しい解析の受付時に1回分/u);
    await screen.press('取扱説明書PDFを選ぶ'); await screen.flush();
    await screen.press('解析内容を確認');
    assert.equal(sent, undefined, 'picking the file and reading the consent sheet must not submit the PDF');
    await screen.press('送信に同意して解析');
    for (let n = 0; n < 10 && !screen.text().includes('解析結果を保存しました'); n++) await screen.flush();
    assert.equal(sent.identifyFromManual, true);
    const saved = await repository.loadPlannerSnapshot(h.database, today);
    assert.equal(saved.appliances.length, 1, 'analysis must save without an additional button press');
    const care = saved.chores.filter((chore) => chore.applianceId === saved.appliances[0].id);
    assert.equal(care.length, 1); assert.equal(care[0].manufacturerRecommendedIntervalDays, 30); assert.equal(care[0].enabled, true);
    assert.ok(saved.scheduleEntries.some((entry) => entry.choreId === care[0].id), 'maker intervals must reach the actual Scheduler');
    screen.button('保存した家電のお手入れ詳細を開く');
    assert.match(screen.text(), /解析結果/u);
    assert.ok(screen.text().indexOf('お手入れ項目・周期の変更') < screen.text().indexOf('PDFを変更'));
    assert.equal(saved.appliances[0].category, 'vacuum_cleaner');
    assert.deepEqual(saved.appliances[0].analysis.modelPages, [1]);
    assert.ok(screen.text().includes('型番の記載　PDF 1ページ'));
    await screen.change('フィルターを洗うの周期', '45'); await screen.press('周期の変更を保存');
    const updated = await repository.loadPlannerSnapshot(h.database, today);
    assert.equal(updated.appliances.length, 1, 'cycle edits must not duplicate appliance');
    assert.equal(updated.chores.find((chore) => chore.id === care[0].id).userIntervalDays, 45);
    await screen.change('フィルターを洗うの周期', ''); await screen.press('周期の変更を保存');
    const reset = await repository.loadPlannerSnapshot(h.database, today);
    assert.equal(reset.chores.find((chore) => chore.id === care[0].id).userIntervalDays, undefined, 'clearing an override must restore the maker interval');
    await screen.change('汚れを拭くの周期', '14'); await screen.press('周期の変更を保存');
    let noMaker = (await repository.loadPlannerSnapshot(h.database, today)).chores.find((chore) => chore.applianceTaskName === '汚れを拭く');
    assert.equal(noMaker.enabled, true);
    await screen.change('汚れを拭くの周期', ''); await screen.press('周期の変更を保存');
    noMaker = (await repository.loadPlannerSnapshot(h.database, today)).chores.find((chore) => chore.id === noMaker.id);
    assert.equal(noMaker.enabled, false); assert.equal(noMaker.requiresCycleSelection, true); assert.equal(noMaker.userIntervalDays, undefined);
    await screen.change('汚れを拭くの周期', '7'); await screen.press('周期の変更を保存');
    noMaker = (await repository.loadPlannerSnapshot(h.database, today)).chores.find((chore) => chore.id === noMaker.id);
    assert.equal(noMaker.enabled, true, 'setting a previously missing interval must make the task schedulable');
    await screen.press('PDFを変更'); await screen.flush();
    assert.doesNotMatch(screen.text(), /この解析は見つかりませんでした/u);
    await screen.press('再解析の内容を確認'); await screen.press('送信に同意して再解析');
    for (let n = 0; n < 12 && !screen.text().includes('解析結果を保存しました'); n++) await screen.flush();
    assert.equal(sent.forceReanalysis, true);
    const replaced = (await repository.loadPlannerSnapshot(h.database, today)).appliances;
    assert.equal(replaced.length, 1);
    assert.equal(replaced[0].id, saved.appliances[0].id);
    assert.equal(replaced[0].analysis.analyzedAt, updatedAnalysisTime);
  } finally { h.connection.close(); }
});

test('feature screen contract guard rejects a virtual removal of the waste onboarding step', async () => {
  const h = await initialContext();
  try {
    const screen = screenHarness('src/features/onboarding/first-run-setup.tsx', {
      exportName: 'FirstRunSetup', database: h.database,
      props: { snapshot: h.snapshot, onComplete: async () => {} },
      transformSource: (path, source) => {
        if (!path.endsWith('first-run-setup.tsx')) return source;
        const withoutWaste = source.replace("const optionalSettings = ['previous', 'weather', 'waste']", "const optionalSettings = ['previous', 'weather']");
        assert.notEqual(withoutWaste, source, 'the mutation removes the waste setup entry');
        return withoutWaste;
      },
    });
    await assert.rejects(reachWasteStep(screen), /missing button: ゴミ収集日/u);
  } finally { h.connection.close(); }
});

test('feature screen contract: chore categories, kana heading search and trivia collection remain usable', async () => {
  const h = await initialContext();
  try {
    const kitchen = h.snapshot.chores.find(chore => chore.name === 'コンロ周りの念入りな清掃'); assert.ok(kitchen);
    kitchen.trivia = [{ id: 'qa-kitchen-tip', title: '掃除の豆知識', body: '片付けてから作業を始めます。' }];
    const routes = [];
    const screen = screenHarness('src/app/(tabs)/guide.tsx', { database: h.database, snapshot: () => h.snapshot, flatListItemHeight: 100, navigate: (...args) => routes.push(args) });
    const category = choreDisplayCategory(kitchen);
    const visibleGuides = groupGuideEntries(h.snapshot.chores.filter(chore => !chore.archived && hasChoreGuide(chore)));
    const count = visibleGuides.filter(chore => choreDisplayCategory(chore) === category).length;
    await screen.press(`${category}、${count}件`);
    assert.ok(!screen.text().includes('に分類されている家事です。'), 'redundant category copy stays removed');
    const seen = new Set();
    const list = () => screen.nodes().find(node => node.type === 'FlatList');
    for (let index = 0; index < list().props.data.length; index += 5) {
      list().props.onScroll({ nativeEvent: { contentOffset: { y: index * 100 } } }); await screen.flush();
      for (const node of screen.nodes()) if (node.props.accessibilityLabel?.endsWith('の説明を開く')) seen.add(node.props.accessibilityLabel);
    }
    assert.equal(seen.size, count, 'every expanded chore remains reachable through the virtualized list');
    list().props.onScroll({ nativeEvent: { contentOffset: { y: 0 } } }); await screen.flush();
    await screen.press(`${category}、${count}件`);
    await screen.change('家事、素材、困りごとを検索', 'こんろ');
    const first = screen.nodes().find((node) => node.props.accessibilityRole === 'button' && node.props.accessibilityLabel?.endsWith('の説明を開く'));
    assert.ok(first.props.accessibilityLabel.startsWith('コンロ'), 'kana heading matches must come first');
    await screen.press(kitchen.name + 'の説明を開く');
    assert.ok(screen.text().includes('注意事項') && screen.text().includes('豆知識'));
    assert.ok(!screen.text().includes('手順、必要な道具、注意事項を確認できます。'), 'obsolete detail header must not return');
    await screen.press('前の画面に戻る'); await screen.change('家事、素材、困りごとを検索', '');
    const triviaCount = h.snapshot.chores.flatMap(viewedGuideTriviaEntries).length;
    const triviaRow = list().props.data.findIndex(row => row.kind === 'trivia');
    assert.ok(triviaRow >= 0);
    list().props.onScroll({ nativeEvent: { contentOffset: { y: triviaRow * 100 } } }); await screen.flush();
    await screen.press(`豆知識、${triviaCount}件の豆知識`);
    assert.ok(screen.nodes().some(node => node.props.accessibilityLabel === '豆知識を検索'));
    const articles = screen.nodes().find(node => node.props.testID === 'trivia-library');
    assert.equal(articles.props.data.length, triviaCount);
    assert.ok(articles.props.data.some(item => item.trivia.id === 'qa-kitchen-tip'));
    const added = articles.props.data.find(item => item.trivia.id === 'liflow-catalog-6.003.editorial-1');
    assert.ok(added);
    await screen.change('豆知識を検索', 'お掃除リフト');
    await screen.press(`${added.trivia.title}、${added.chore.name}`);
    const [kind, route] = routes.at(-1); assert.equal(kind, 'push'); assert.equal(route.pathname, '/trivia');
    const detail = screenHarness('src/app/trivia.tsx', { database: h.database, snapshot: () => h.snapshot, params: route.params });
    try { assert.ok(detail.text().includes(added.trivia.body)); detail.button('豆知識一覧に戻る'); } finally { detail.unmount(); }
  } finally { h.connection.close(); }
});

for (const [returnTo, expected] of [['home', '/(tabs)'], ['calendar', '/(tabs)/explore']]) {
  test(`feature screen contract: guide detail returns to ${returnTo}`, async () => {
    const h = await initialContext();
    try {
      const calls = [];
      const screen = screenHarness('src/app/(tabs)/guide.tsx', { database: h.database, snapshot: () => h.snapshot,
        params: { choreId: h.snapshot.chores.find((item) => !item.archived).id, returnTo }, navigate: (...args) => calls.push(args) });
      await screen.press('前の画面に戻る'); assert.deepEqual(calls, [['navigate', expected]]);
    } finally { h.connection.close(); }
  });
}

test('feature screen contract: accordion exposes its expanded state and toggles in both directions', async () => {
  const props = { title: '生活リズム', expanded: true, onToggle: () => { props.expanded = !props.expanded; }, children: '本文' };
  const screen = screenHarness('src/components/accordion-section.tsx', { exportName: 'AccordionSection', props });
  assert.equal(screen.button('生活リズムを閉じる').props.accessibilityState.expanded, true);
  await screen.press('生活リズムを閉じる');
  assert.equal(screen.button('生活リズムを開く').props.accessibilityState.expanded, false);
  await screen.press('生活リズムを開く');
  assert.equal(screen.button('生活リズムを閉じる').props.accessibilityState.expanded, true);
});
