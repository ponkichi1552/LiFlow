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
  assert.equal(ui.button('素材別の洗い方・しまい方を閉じる').props.accessibilityState.expanded, true);
  ui.nodes().find(node => node.props.accessibilityLabel === '個人用の家事説明').props.onPress();
  await ui.flush();
  assert.equal(ui.button('素材別の洗い方・しまい方を開く').props.accessibilityState.expanded, false);
  await ui.press('戻る');
  assert.equal(ui.nodes().find(node => node.props.accessibilityLabel === label).props.value, 'しるく');
  assert.ok(ui.button('洗濯の説明を開く'));
});
