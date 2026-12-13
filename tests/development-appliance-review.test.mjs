import assert from 'node:assert/strict';
import test from 'node:test';
import { screenHarness } from './helpers/screen-harness.mjs';

const file = 'src/features/development/ui-review/appliance-review.tsx';
const goodPdf = '見本_QA-MIST-02_取扱説明書.pdf';

function openPreview(t, platform, scenario, display = {}) {
  const props = { scenario };
  const externalCalls = [];
  const unexpected = action => () => { externalCalls.push(action); throw new Error(action); };
  const screen = screenHarness(file, {
    platform, props, ...display, exportName: 'ApplianceReview', effectDependencies: true,
    effect: callback => callback(), layoutEffect: callback => callback(), navigate: unexpected('router'),
    mocks: {
      'react-native-safe-area-context': {
        SafeAreaProvider: 'SafeAreaProvider', SafeAreaView: 'SafeAreaView',
        useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
      },
      'expo-document-picker': { getDocumentAsync: unexpected('system picker') },
      '@/features/appliance-care/api-client': { analyzeApplianceCareRequest: unexpected('analysis service') },
      '@/features/appliance-care/ai-account': { ApplianceAiAccount: unexpected('account') },
      '@/hooks/use-planner-data': { usePlannerData: unexpected('personal planner') },
      '@/platform/storage/appliance-manuals': { readScopedApplianceManual: unexpected('saved PDF') },
    },
  });
  t.after(() => { screen.unmount(); assert.deepEqual(externalCalls, []); });
  return { screen, switchTo(next) { props.scenario = next; screen.render(); } };
}

async function check(screen, label) {
  const node = screen.nodes().find(node => node.props.accessibilityRole === 'checkbox' && node.props.accessibilityLabel === label);
  assert.ok(node, label);
  node.props.onPress();
  await screen.flush();
}

test('Android PDF consent protects both actions using the dialog window and Back retains the selected PDF', async t => {
  const { screen } = openPreview(t, 'android', 'empty', { width: 320, fontScale: 2 });
  await screen.press('家電を追加');
  await screen.press('取扱説明書PDFを選ぶ');
  await screen.press(goodPdf);
  await screen.press('解析内容を確認');

  const dialog = screen.nodes().find(node => node.type === 'Modal');
  assert.ok(dialog);
  const provider = screen.nodes(dialog.children).find(node => node.type === 'SafeAreaProvider');
  assert.ok(provider, 'a native dialog has its own window insets');
  const footer = screen.nodes(provider.children).find(node => node.type === 'SafeAreaView' && node.props.edges?.bottom === 'additive');
  assert.ok(footer, 'keep the action area above the Android navigation bar');
  assert.ok(screen.nodes(footer.children).includes(screen.button('キャンセル')));
  assert.ok(screen.nodes(footer.children).includes(screen.button('送信に同意して解析')));

  dialog.props.onRequestClose();
  await screen.flush();
  assert.ok(screen.text().includes(goodPdf));
  assert.doesNotMatch(screen.text(), /送信に同意して解析/u);
  await screen.press('解析内容を確認');
  await screen.press('キャンセル');
  assert.ok(screen.text().includes(goodPdf));
});

test('the same appliance work row opens the result after a pending fixture completes', async t => {
  const { screen } = openPreview(t, 'ios', 'manual-pending');
  const filename = 'サーキュレーターの取扱説明書.pdf';
  await screen.press(`${filename}、解析中 · 個人`);
  assert.match(screen.text(), /解析中/u);
  await screen.press('確認用データの解析を完了');
  await screen.press(`${filename}、結果を確認 · 個人`);
  assert.match(screen.text(), /解析結果/u);
  assert.doesNotMatch(screen.text(), /型番の記載|周期の変更を保存/u);
  await screen.press('保存した家電のお手入れ詳細を開く');
  assert.match(screen.text(), /前面ガードを拭く/u);
});

for (const platform of ['ios', 'android']) {
  test(`${platform} the local-PDF preview opens the same empty library as an unconfigured installation`, async t => {
    const { screen, switchTo } = openPreview(t, platform, 'empty-pdf-only');
    assert.ok(screen.button('端末の説明書を開く'));
    assert.match(screen.text(), /PDFの閲覧のみ可能です/u);
    assert.throws(() => screen.button('家電を追加'), /missing button/);
    switchTo('empty');
    assert.ok(screen.button('家電を追加'));
    assert.doesNotMatch(screen.text(), /PDFの閲覧のみ/u);
  });

  test(`${platform} the failed analysis opens its listed PDF and the confirmed replacement stays on the same job`, async t => {
    const { screen } = openPreview(t, platform, 'manual-job-failed');
    const original = 'サーキュレーターの取扱説明書.pdf';
    const replacement = '見本_型番の記載がない取扱説明書.pdf';
    await screen.press(original + '、解析できませんでした · 個人');
    assert.ok(screen.text().includes(original));
    assert.doesNotMatch(screen.text(), /見本_文字が読み取れない説明書/u);
    assert.match(screen.text(), /文字を読み取れませんでした/u);
    await screen.press('PDFを変更');
    await screen.press(replacement);
    await screen.press('解析内容を確認');
    assert.ok(screen.text().includes(replacement));
    assert.ok(!screen.text().includes(original));
    await screen.press('送信に同意して解析');
    await screen.press(replacement + '、結果を確認 · 個人');
    assert.match(screen.text(), /解析結果/u);
  });

  test(`${platform} appliance review opens scoped fixtures, long manuals and an empty legacy record`, async t => {
    const { screen, switchTo } = openPreview(t, platform, 'library', { flatListItemHeight: 50 });
    await screen.press('扇風機、書斎の卓上ファンのお手入れを開く（個人）');
    assert.match(screen.text(), /7日ごと/u);
    assert.match(screen.text(), /メーカー推奨：14日/u);
    await screen.press('家電一覧へ戻る');
    assert.equal(screen.nodes().find(node => node.type === 'FlatList').props.data.length, 4);
    switchTo('dense-library');
    const rows = screen.nodes().find(node => node.type === 'FlatList').props.data;
    assert.equal(rows.length, 16);
    assert.equal(new Set(rows.map(row => row.id)).size, 16);
    switchTo('partial');
    assert.match(screen.text(), /個人の家電は未取得/u);
    assert.ok(screen.nodes().find(node => node.type === 'FlatList').props.data.every(row => row.source === 'shared'));
    switchTo('many');
    await screen.press('お手入れの目次を開く');
    const modal = screen.nodes().find(node => node.type === 'Modal');
    const contents = screen.nodes(modal.children).find(node => node.type === 'FlatList');
    const lastTask = '保管袋のラベルを確認する';
    assert.equal(contents.props.data[11].name, lastTask);
    contents.props.onScroll({ nativeEvent: { contentOffset: { y: 500 } } });
    screen.render();
    await screen.press(lastTask);
    assert.ok(!screen.nodes().some(node => node.type === 'Modal'));
    assert.match(screen.text(), /保管する本体と袋の型番を照らし合わせる/u);
    switchTo('no-care');
    assert.match(screen.text(), /お手入れ項目はありません/u);
    assert.doesNotMatch(screen.text(), /説明書を開く/u);
    assert.ok(!screen.nodes().some(node => node.props.accessibilityLabel === 'お手入れの見出しを移動'));
    await screen.press('この家電を再解析');
    await screen.press('取扱説明書PDFを選ぶ');
    await screen.press('見本_QA-KETTLE-0_取扱説明書.pdf');
    await screen.press('再解析の内容を確認'); await screen.press('送信に同意して再解析');
    assert.match(screen.text(), /お手入れ 1項目/u);
    assert.match(screen.text(), /水位窓を確認する/u);
    await screen.press('戻る');
    assert.match(screen.text(), /お手入れ方法/u);
    assert.match(screen.text(), /お手入れ 1項目/u);
  });

  test(`${platform} unreadable appliance sample retries locally and retains only the chosen shared task`, async t => {
    const { screen, switchTo } = openPreview(t, platform, 'manual-error');
    assert.match(screen.text(), /文字を読み取れませんでした/u);
    assert.doesNotMatch(screen.text(), /解析内容を確認/u);
    await screen.press('PDFを変更');
    await screen.press(goodPdf);
    assert.doesNotMatch(screen.text(), /文字を読み取れませんでした/u);
    await screen.press('解析内容を確認'); await screen.press('送信に同意して解析');
    assert.equal(screen.button('確認した解析結果を共有する').props.disabled, true);
    await screen.press('水量表示を確認するへ移動');
    await check(screen, '「水量表示を確認する」を無効の共有家事として追加');
    const reviewRow = screen.nodes().find(node => node.props.accessibilityLabel === 'メーカー・型番・手順・注意事項を確認した');
    assert.equal(reviewRow.props.accessibilityRole, 'checkbox');
    assert.ok(reviewRow.children.some(text => text.type === 'Text' && text.children.join('') === reviewRow.props.accessibilityLabel));
    await check(screen, 'メーカー・型番・手順・注意事項を確認した');
    await screen.press('確認した解析結果を共有する');
    await screen.press('家電の操作へ移動');
    assert.match(screen.text(), /登録した共有家事水量表示を確認する/u);
    await screen.press('家電一覧へ戻る');
    await screen.press('加湿器、談話室の加湿器のお手入れを開く（グループ）');
    assert.match(screen.text(), /お手入れ方法/u);
    await screen.press('この共有家電を再解析');
    await screen.press('取扱説明書PDFを選ぶ');
    await screen.press(goodPdf);
    await screen.press('再解析の内容を確認'); await screen.press('送信に同意して再解析');
    await check(screen, 'メーカー・型番・手順・注意事項を確認した');
    await screen.press('確認した解析結果を共有する');
    assert.match(screen.text(), /登録した共有家事水量表示を確認する/u);
    switchTo('review');
    assert.equal(screen.button('確認した解析結果を共有する').props.disabled, true);
    assert.equal(screen.nodes().filter(node => node.props.accessibilityRole === 'checkbox' && node.props.accessibilityState.checked).length, 0);
  });

  test(`${platform} empty private appliance preview adds a sample, validates cycles and resets on reentry`, async t => {
    const { screen, switchTo } = openPreview(t, platform, 'empty');
    assert.match(screen.text(), /登録した家電はありません/u);
    await screen.press('家電を追加');
    assert.doesNotMatch(screen.text(), /解析内容を確認/u);
    await screen.press('取扱説明書PDFを選ぶ');
    await screen.press(goodPdf);
    await screen.press('解析内容を確認'); await screen.press('送信に同意して解析');
    await screen.change('タンクの外側を拭くの周期', '0');
    await screen.press('周期の変更を保存');
    assert.match(screen.text(), /1〜3650日の整数/u);
    await screen.change('タンクの外側を拭くの周期', '１２');
    await screen.press('周期の変更を保存');
    assert.match(screen.text(), /12日ごと/u);
    await screen.press('水量表示を確認するへ移動');
    assert.match(screen.text(), /定期予定なし/u);
    await screen.press('家電一覧へ戻る');
    screen.button('加湿器、談話室の加湿器のお手入れを開く（個人）');
    switchTo('single');
    switchTo('empty');
    assert.match(screen.text(), /登録した家電はありません/u);
  });
}

for (const platform of ['ios', 'android']) {
  test(`${platform} searches the dense appliance sample by scope and room, then can move its nickname to another room`, async t => {
    const { screen } = openPreview(t, platform, 'dense-library');
    await screen.press('共有');
    await screen.change('家電を検索', '図書室');
    const matches = () => screen.nodes().filter(node => node.props.accessibilityLabel?.includes('のお手入れを開く'));
    assert.equal(matches().length, 2);
    const purifier = matches().find(node => node.props.accessibilityLabel.startsWith('空気清浄機'));
    assert.ok(purifier);
    await screen.press(purifier.props.accessibilityLabel);
    await screen.press('呼び名を編集');
    await screen.change('家電の呼び名', '廊下の空気清浄機');
    await screen.press('呼び名を保存');
    await screen.press('家電一覧へ戻る');
    await screen.change('家電を検索', '廊下');
    assert.equal(matches().length, 1);
    assert.match(matches()[0].props.accessibilityLabel, /廊下の空気清浄機.*グループ/u);
  });
}

for (const platform of ['ios', 'android']) test(`${platform} appliance cycle explains a cleared entry without saving it`, async t => {
  const saved = [];
  let closed = 0;
  const open = initialDays => {
    const ui = screenHarness('src/features/appliance-care/appliance-cycle-editor.tsx', {
      exportName: 'ApplianceCycleEditor', platform, props: { taskName: 'テスト', initialDays,
        onClose: () => closed++, onSave: async days => { saved.push(days); } },
    });
    t.after(() => ui.unmount());
    return ui;
  };
  const fresh = open(undefined);
  assert.doesNotMatch(fresh.text(), /1〜3650/);
  const ui = open(4);
  await ui.change('実施周期', '');
  assert.match(ui.text(), /1〜3650/);
  assert.ok(ui.button('周期を保存').props.disabled);
  await ui.press('周期の編集を閉じる');
  assert.deepEqual(saved, []);
  const reopened = open(4);
  await reopened.change('実施周期', '5');
  assert.doesNotMatch(reopened.text(), /1〜3650/);
  await reopened.press('周期を保存');
  assert.deepEqual(saved, [5]);
  assert.equal(closed, 2);
});
