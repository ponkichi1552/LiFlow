import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { hasChoreGuide } from '../src/features/chores/guide-content.ts';
import { unifiedGuideCatalog } from '../src/features/chores/guide-catalog.ts';
import { createPersonalChoreDefinitions } from '../src/domain/chores/personal-catalog.ts';
import { groupGuideEntries, groupedGuideFor, guideDisplayName } from '../src/features/chores/grouped-guides.ts';
import { canConfigureChoreSchedule } from '../src/features/chores/manual-calendar-recipes.ts';
import { screenHarness } from './helpers/screen-harness.mjs';

const chore=(id,extra={})=>({id,name:id,category:'追加した家事',enabled:true,description:'',instructions:[],procedureSections:[],tools:[],cautions:[],...extra});

test('shared round instructions keep preparations and safety information ahead of the original work sequence', t => {
  const screen = screenHarness('src/features/sharing/v2-ui/chore-procedures.tsx', { exportName: 'V2ChoreProcedures', props: {
    chore: chore('扇風機の手入れ', { tools: ['柔らかい布'], cautions: ['ガードの中に指を入れない'], instructions: ['電源を切る', '外側を乾拭きする'] }),
  } });
  t.after(() => screen.unmount());
  assert.match(screen.text(), /柔らかい布.*ガードの中に指を入れない.*電源を切る.*外側を乾拭きする/u);
});
test('schedule-only chores have no library entry while meaningful descriptions and procedure content remain eligible',()=>{
 const empty=chore('空の説明');assert.equal(hasChoreGuide(empty),false);
 assert.equal(hasChoreGuide(chore('空白',{description:' \n',instructions:[' '],procedureSections:[{title:'見出しだけ',steps:[]}]})),false);
 for(const value of [{description:'拭いて掃除します。'},{instructions:['掃除する']},{procedureSections:[{title:'準備',steps:['電源を切る']}]},{tools:['布']},{cautions:['感電に注意']},{trivia:[{body:'汚れをためない工夫'}]}])assert.equal(hasChoreGuide(chore('説明あり',value)),true);
 assert.equal(empty.enabled,true);assert.deepEqual(empty.instructions,[]);
});
test('an empty shared guide cannot hide the meaningful personal guide for the same chore',()=>{
 const shared=chore('shared',{name:'テーブルを拭く'}),personal=chore('private',{name:'テーブルを拭く',description:'やわらかい布で拭きます。'});
 const before=structuredClone({shared,personal});assert.deepEqual(unifiedGuideCatalog([shared],[personal]).map(row=>row.id),['personal:private']);
 assert.deepEqual({shared,personal},before);
 assert.deepEqual(unifiedGuideCatalog([{...shared,instructions:['布で拭く']}],[personal]).map(row=>row.id),['shared:shared']);
});

test('checking payment dates and putting items away remain recordable without default guides', async t => {
 const seeded = createPersonalChoreDefinitions('local');
 const payment = seeded.find(item => item.id === 'liflow-catalog-6.095');
 const before = structuredClone(payment);
 const shared = { ...payment, id: `group.${payment.id}` };
 assert.equal(hasChoreGuide(payment), false);
 assert.equal(hasChoreGuide(shared), false);
 assert.equal(canConfigureChoreSchedule(payment), true);
 const tidying = seeded.find(item => item.id === 'liflow-catalog-6.091');
 assert.equal(hasChoreGuide(tidying), false);
 assert.equal(canConfigureChoreSchedule(tidying), true);
 assert.deepEqual(unifiedGuideCatalog([shared], [payment]), []);
 assert.equal(hasChoreGuide({ ...shared, instructions: ['毎月の決まった請求を確認する'] }), true);
 const recorded = [];
 const ui = screenHarness('src/features/chores/chore-library.tsx', {
   exportName: 'ChoreLibrary', props: { chores: seeded, recording: {
     dateControl: null, checked: () => false, locked: () => false, toggle: item => recorded.push(item.id),
   } },
 });
 t.after(() => ui.unmount());
 await ui.change('家事名を検索', '支払い');
 const record = ui.nodes().find(node => node.props.accessibilityRole === 'checkbox' && node.props.accessibilityLabel === payment.name);
 assert.ok(record);
 record.props.onPress();
 assert.deepEqual(recorded, [payment.id]);
 assert.deepEqual(payment, before);
});

test('default related guides group the explanations and keep distinct schedule identities and saved copy', () => {
 const seeded = createPersonalChoreDefinitions('local');
 const named = name => seeded.find(chore => chore.name === name);
 const laundry = named('衣類・タオルの洗濯');
 const lace = named('レースカーテンの洗濯');
 const bathtub = named('浴槽だけの清掃');
 const items = seeded.filter(groupedGuideFor);
 assert.equal(items.length, 30);
 assert.deepEqual(new Set(groupGuideEntries(items).map(guideDisplayName)), new Set([
   '洗濯', '部屋の清掃', '浴室の清掃', 'シンクの清掃', '窓まわりの清掃',
 ]));
 assert.ok(groupGuideEntries(items, lace.id).some(chore => chore.id === lace.id));
 assert.ok(!groupGuideEntries(items, lace.id).some(chore => chore.id === laundry.id));
 assert.equal(groupedGuideFor({ ...bathtub, id: `shared:group.${bathtub.id}` }), groupedGuideFor(bathtub));
 assert.equal(groupedGuideFor({ ...lace, instructions: ['うちのカーテンは手洗い'] }), undefined);
 assert.ok(items.every(canConfigureChoreSchedule), 'every grouped chore keeps a dedicated settings entry');
});

test('guide search finds the grouped washing article while completion search keeps the lace curtain as its own choice', async t => {
 const chores = createPersonalChoreDefinitions('local');
 const recorded = [];
 const library = screenHarness('src/features/chores/chore-library.tsx', { exportName: 'ChoreLibrary', props: { chores } });
 const recording = screenHarness('src/features/chores/chore-library.tsx', { exportName: 'ChoreLibrary', props: { chores,
   recording: { dateControl: null, checked: () => false, locked: () => false, toggle: item => recorded.push(item.id) },
 } });
 t.after(() => { library.unmount(); recording.unmount(); });
 await library.change('家事、素材、困りごとを検索', 'レースカーテン');
 assert.ok(library.button('洗濯の説明を開く'));
 assert.ok(!library.nodes().some(node => node.props.accessibilityLabel === 'レースカーテンの洗濯の説明を開く'));
 await recording.change('家事名を検索', 'レースカーテン');
 recording.nodes().find(node => node.props.accessibilityRole === 'checkbox' && node.props.accessibilityLabel === 'レースカーテンの洗濯').props.onPress();
 assert.deepEqual(recorded, ['liflow-catalog-6.080']);
});
for(const platform of ['ios','android'])test(`${platform} the added-chore library omits empty guides and reveals newly supplied steps without changing schedule settings`,async t=>{
 const rows=[chore('予定だけ'),chore('手順あり',{instructions:['水をあげる']})],before=structuredClone(rows);const opened=[];
 const props={chores:rows,onOpen:id=>opened.push(id)};
 const s=screenHarness('src/features/chores/chore-library.tsx',{exportName:'ChoreLibrary',platform,props});
 t.after(()=>s.unmount());
 await s.press('追加した家事、1件');
 assert.equal(s.text().includes('予定だけ'),false);
 await s.press('手順ありの説明を開く');
 assert.deepEqual(opened,['手順あり']);
 assert.deepEqual(rows,before);
 props.chores=[{...rows[0],instructions:['登録後の手順']},rows[1]];
 s.render();
 assert.ok(s.nodes().some(n=>n.props.accessibilityLabel==='予定だけの説明を開く'));
 assert.deepEqual(rows,before);
});

for (const platform of ['ios', 'android']) test(`${platform} laundry search opens its matching reference and returns to the same results`, async t => {
  const chores = createPersonalChoreDefinitions('lookup-test');
  const params = {};
  const ui = screenHarness('src/app/(tabs)/guide.tsx', {
    platform, params,
    // This route usually stubs the native book. Resolve its actual component to exercise the scroll callback.
    transformSource: (path, source) => path.replaceAll('\\', '/').endsWith('/(tabs)/guide.tsx')
      ? source.replace("'@/components/chore-book'", "'../../components/chore-book'") : source,
    snapshot: () => ({ household: { id: 'lookup-test' }, chores, settings: { frequencyMode: 'balanced' } }),
    mocks: { '@/components/workspace-tab': { WorkspaceTab: ({ children }) => children } },
  });
  t.after(() => ui.unmount());

  const searchLabel = '家事、素材、困りごとを検索';
  const results = () => ui.nodes().filter(node => node.props.accessibilityLabel?.endsWith('の説明を開く'))
    .map(node => node.props.accessibilityLabel);
  for (const [query, heading, first, later, result] of [
    ['せんたくひょうじ', '洗濯表示の見方', '記号は温度や強さの上限です', '洗濯機', '洗濯'],
    ['しるく', '素材別の洗い方・しまい方', 'シルク', '綿・麻', '洗濯'],
    ['絹', '素材別の洗い方・しまい方', 'シルク', '綿・麻', 'アイロンがけ'],
  ]) {
    await ui.change(searchLabel, query);
    const before = results();
    assert.ok(before.includes(`${result}の説明を開く`));
    await ui.press(`${result}の説明を開く`);
    assert.equal(ui.button(`${heading}を閉じる`).props.accessibilityState.expanded, true);
    const article = ui.text();
    assert.ok(article.indexOf(first) >= 0 && article.indexOf(first) < article.indexOf(later), query);
    await ui.press(`${heading}を閉じる`);
    assert.equal(ui.button(`${heading}を開く`).props.accessibilityState.expanded, false);
    await ui.press('戻る');
    assert.equal(ui.nodes().find(node => node.props.accessibilityLabel === searchLabel).props.value, query);
    assert.deepEqual(results(), before);
  }
  await ui.change(searchLabel, '洗濯');
  await ui.press('洗濯の説明を開く');
  assert.equal(ui.button('素材別の洗い方・しまい方を開く').props.accessibilityState.expanded, false);
  assert.equal(ui.button('洗濯表示の見方を開く').props.accessibilityState.expanded, false);
  const list = () => ui.nodes().find(node => node.type === 'FlatList');
  const pinnedNames = () => {
    const inDocument = new Set(ui.nodes(list().children));
    return ui.nodes().filter(node => node.props.accessibilityRole === 'header' && !inDocument.has(node))
      .map(node => node.children.join(''));
  };
  assert.ok(pinnedNames().includes('洗濯'));
  const next = list().props.data[1];
  list().props.onViewableItemsChanged({ viewableItems: [{ isViewable: true, item: next }] });
  ui.render();
  assert.ok(pinnedNames().includes(guideDisplayName(next)));
  assert.ok(!pinnedNames().includes('洗濯'));
});

test('shared library opens a material for the selected audience and keeps the personal and shared guides independent', async t => {
  const privateChore = createPersonalChoreDefinitions('local').find(chore => chore.id === 'liflow-catalog-6.007');
  const shared = { ...privateChore, id: `group.${privateChore.id}`, enabled: true };
  const model = {
    plan: { groupId: 'group', commonSettings: { name: '検証用グループ' }, chores: [shared], members: [], occurrences: [] },
    configurations: [], viewerUserId: 'member', adminUserId: 'owner',
  };
  const props = {
    purpose: 'workspace', view: 'chores', lifecycleManaged: true,
    initialDisplay: { session: { controller: { actions: {} } }, model },
    personalGuide: { snapshot: { chores: [privateChore], settings: { frequencyMode: 'balanced' } } },
    onGuide(id, source) { Object.assign(props, { view: 'guide', choreId: id, guideSource: source }); },
    onBack() { Object.assign(props, { view: 'chores', choreId: undefined, guideSource: undefined }); },
  };
  const ui = screenHarness('src/features/sharing/v2-ui/group-screen.tsx', { exportName: 'V2GroupScreen', props });
  t.after(() => ui.unmount());
  const label = '家事、素材、困りごとを検索';
  await ui.change(label, 'しるく');
  await ui.press('洗濯の説明を開く');
  assert.equal(props.guideSource, 'shared');
  const chapters = ui.nodes().find(node => node.type === 'FlatList');
  const insideChapters = ui.nodes(chapters.children);
  assert.ok(ui.nodes().some(node => node.props.accessibilityRole === 'header' && node.children.join('') === '洗濯'
    && !insideChapters.includes(node)));
  assert.equal(ui.button('素材別の洗い方・しまい方を閉じる').props.accessibilityState.expanded, true);
  ui.nodes().find(node => node.props.accessibilityLabel === '個人用の家事説明').props.onPress();
  await ui.flush();
  assert.equal(ui.button('素材別の洗い方・しまい方を開く').props.accessibilityState.expanded, false);
  await ui.press('戻る');
  assert.equal(ui.nodes().find(node => node.props.accessibilityLabel === label).props.value, 'しるく');
  assert.ok(ui.button('洗濯の説明を開く'));
});

test('every grouped recipe keeps a same-ID custom tip searchable, while withdrawn stock tips stay withdrawn', async () => {
  const { guideSearchText } = await import('../src/features/chores/guide-search.ts');
  const { viewedGuideTriviaEntries } = await import('../src/features/chores/practical-guide-copy.ts');
  const grouped = createPersonalChoreDefinitions('test').filter(chore => groupedGuideFor(chore));
  let examples = 0;
  for (const chore of grouped) {
    const visibleIds = new Set(viewedGuideTriviaEntries(chore).map(tip => tip.id));
    for (const tip of chore.trivia ?? []) for (const field of ['title', 'body']) {
      const custom = 'この家専用の確認事項' + examples++;
      const changed = { ...chore, trivia: chore.trivia.map(row => row === tip ? { ...tip, [field]: custom } : row) };
      assert.equal(groupedGuideFor(changed), undefined, chore.id + ' ' + field);
      assert.equal(guideSearchText(changed).includes(custom), field === 'body' || visibleIds.has(tip.id), tip.id);
      assert.ok(groupGuideEntries([chore, changed]).includes(changed));
    }
  }
  assert.ok(examples > 0);
});

test('a reader can find and open a saved tip from the chore library', async t => {
  const chores = createPersonalChoreDefinitions('test');
  const original = chores.find(chore => chore.id === 'liflow-catalog-6.001');
  const custom = '玄関に置いた専用の布を使う';
  const changed = { ...original, trivia: original.trivia.map((tip, i) => i === 0 ? { ...tip, body: custom } : tip) };
  let opened;
  const library = screenHarness('src/features/chores/chore-library.tsx', { exportName: 'ChoreLibrary',
    props: { chores: chores.map(chore => chore === original ? changed : chore), onOpen: id => { opened = id; } } });
  t.after(() => library.unmount());
  await library.change('家事、素材、困りごとを検索', custom);
  await library.press(changed.name + 'の説明を開く');
  assert.equal(opened, changed.id);
  const detail = screenHarness('src/features/chores/chore-guide.tsx', { exportName: 'ChoreGuide',
    props: { chore: changed, mode: 'balanced' } });
  t.after(() => detail.unmount());
  assert.ok(detail.text().includes(custom));
});

for (const platform of ['ios', 'android']) test(`${platform} grouped and individual guides put the plan toggle directly after the selected chore cadence`, t => {
  const seeded = createPersonalChoreDefinitions('placement');
  const grouped = seeded.find(chore => chore.id.endsWith('.015'));
  const ordinary = { ...grouped, id: 'custom', personalRecipeId: undefined, customPersonal: true, name: '来客後の清掃',
    instructions: ['机を拭く'], description: '客間を元に戻す。', schedulingNotes: '来客した日に合わせる。' };
  const reason = '予定を移動した理由';
  for (const chore of [grouped, ordinary]) {
    const ui = screenHarness('src/features/chores/chore-guide.tsx', { exportName: 'ChoreGuide', platform, props: { chore,
      mode: 'balanced', cadenceLabel: '選択した周期', dayReason: reason,
      procedureAction: { type: 'Text', props: { children: '定期予定に入れる' } } } });
    t.after(() => ui.unmount());
    const visible = ui.text();
    assert.ok(visible.includes(chore.name));
    assert.match(visible, /選択した周期[^]*?定期予定に入れる/u);
    const action = visible.indexOf('定期予定に入れる');
    assert.ok(action < visible.indexOf('日程の理由'));
    assert.ok(action < visible.indexOf(chore === grouped ? groupedGuideFor(grouped).sections[0].title : ordinary.description));
    assert.equal(visible.split('定期予定に入れる').length, 2);
  }
});

for (const platform of ['ios', 'android']) test(`${platform} everyday searches surface the intended guide before passing mentions`, async t => {
  const chores = createPersonalChoreDefinitions('search');
  const ui = screenHarness('src/features/chores/chore-library.tsx', { exportName: 'ChoreLibrary', platform, props: { chores } });
  t.after(() => ui.unmount());
  const search = async query => {
    await ui.change('家事、素材、困りごとを検索', query);
    return ui.nodes().map(node => node.props.accessibilityLabel).filter(label => label?.endsWith('の説明を開く'));
  };
  for (const chore of groupGuideEntries(chores.filter(chore => !chore.archived && hasChoreGuide(chore)))) {
    const name = guideDisplayName(chore);
    assert.equal((await search(name))[0], name + 'の説明を開く', name);
  }
  for (const [query, first] of [['お風呂 カビ', '浴室のカビ取り'], ['風呂掃除', '浴室の清掃'],
    ['トイレ掃除', 'トイレの清掃'], ['掃除機', '掃除機のお手入れ']]) {
    assert.equal((await search(query))[0], first + 'の説明を開く', query);
  }
  assert.deepEqual(await search('排水溝'), await search('排水口'));
  assert.match((await search('キッチン 換気扇'))[0], /^レンジフード/);
});

for (const platform of ['ios', 'android']) test(`${platform} window track searches open the grouped guide but record the individual chore`, async t => {
  const chores = createPersonalChoreDefinitions('search');
  const file = 'src/features/chores/chore-library.tsx';
  const guide = screenHarness(file, { exportName: 'ChoreLibrary', platform, props: { chores } });
  t.after(() => guide.unmount());
  await guide.change('家事、素材、困りごとを検索', '窓のレール');
  assert.ok(guide.button('窓まわりの清掃の説明を開く'));
  const toggled = [];
  const recording = { checked: () => false, locked: () => false, toggle: item => toggled.push(item.personalRecipeId) };
  const record = screenHarness(file, { exportName: 'ChoreLibrary', platform, props: { chores, recording } });
  t.after(() => record.unmount());
  for (const term of ['窓のレール', '窓レールの掃除', 'サッシ・レールの清掃']) {
    await record.change('家事名を検索', term);
    const matches = record.nodes().filter(n => n.props.accessibilityRole === 'checkbox');
    assert.deepEqual(matches.map(n => n.props.accessibilityLabel), ['サッシ・レールの清掃']);
    matches[0].props.onPress();
  }
  assert.deepEqual(toggled, Array(3).fill('liflow-catalog-6.071'));
});

for (const platform of ['ios', 'android']) test(`${platform} every individual chore name finds its grouped guide and refreshes after an edit`, async t => {
  const chores = createPersonalChoreDefinitions('search');
  let opened;
  const props = { chores, onOpen: id => { opened = id; } };
  const ui = screenHarness('src/features/chores/chore-library.tsx', { exportName: 'ChoreLibrary', platform, props });
  t.after(() => ui.unmount());
  const search = async name => {
    await ui.change('家事、素材、困りごとを検索', name);
    return ui.nodes().map(row => row.props.accessibilityLabel).filter(label => label?.endsWith('の説明を開く'));
  };
  for (const item of chores.filter(groupedGuideFor)) {
    const first = (await search(item.name))[0];
    assert.equal(first, guideDisplayName(item) + 'の説明を開く', item.name);
    await ui.press(first);
    assert.equal(opened, item.id, item.name);
  }
  const sheets = 'シーツの交換・洗濯';
  await search('');
  assert.deepEqual(await search(sheets), ['洗濯の説明を開く']);
  props.chores = chores.map(item => item.name === sheets ? { ...item, instructions: ['専用ネットに入れる'] } : item);
  ui.render();
  assert.deepEqual(await search(sheets), [sheets + 'の説明を開く']);
  assert.deepEqual(await search('専用ネットに入れる'), [sheets + 'の説明を開く']);
});

for (const platform of ['ios', 'android']) test(`${platform} opening a grouped guide by an individual name targets that exact schedule`, async t => {
  const chores = createPersonalChoreDefinitions('schedule-lookup');
  const ui = screenHarness('src/app/(tabs)/guide.tsx', {
    platform, params: {},
    snapshot: () => ({ household: { id: 'schedule-lookup' }, chores, settings: { frequencyMode: 'balanced' } }),
    mocks: { '@/components/workspace-tab': { WorkspaceTab: ({ children }) => children } },
  });
  t.after(() => ui.unmount());
  for (const [query, name] of [
    ['シーツの交換・洗濯', 'シーツの交換・洗濯'],
    ['レースカーテン', 'レースカーテンの洗濯'],
    ['窓のレール', 'サッシ・レールの清掃'],
  ]) {
    await ui.change('家事、素材、困りごとを検索', query);
    const target = chores.find(item => item.name === name);
    await ui.press(guideDisplayName(target) + 'の説明を開く');
    assert.ok(ui.nodes().some(node => node.props.accessibilityLabel === name + 'を定期予定に入れる'), query);
    await ui.press('戻る');
  }
});
