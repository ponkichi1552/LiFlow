import assert from 'node:assert/strict';
import test from 'node:test';
import { CHORE_CATALOG, createHouseholdChoreDefinitions } from '../src/domain/chores/catalog.ts';
import { createPersonalChoreDefinitions, PERSONAL_CHORE_CATALOG } from '../src/domain/chores/personal-catalog.ts';
import { practicalGuideForChore } from '../src/features/chores/practical-guide-content.ts';
import { hasChoreGuide } from '../src/features/chores/guide-content.ts';
import { viewedGuideLines, viewedGuideProcedure, viewedGuideTriviaEntries } from '../src/features/chores/practical-guide-copy.ts';
import { editorialGuideCopy } from '../src/features/chores/practical-guide-editorial-data.ts';
import { practicalGuideSafetyCopy } from '../src/features/chores/practical-guide-safety-copy.ts';

test('each active bundled chore has its own practical guidance and a reference', () => {
  const bundled = [...createPersonalChoreDefinitions('local'), ...createHouseholdChoreDefinitions('shared')];
  assert.deepEqual(Object.keys(editorialGuideCopy).sort(), bundled.map(chore => chore.id).sort());
  for (const chore of bundled) {
    const guide = practicalGuideForChore(chore);
    const { sections } = viewedGuideProcedure(chore);
    const listed = !editorialGuideCopy[chore.id].omitDefaultGuide;
    assert.equal(hasChoreGuide(chore), listed, chore.name);
    assert.equal(sections.some(section => section.steps.length), listed, chore.name);
    assert.ok(guide?.sources.length, chore.name);
    assert.ok(guide.sources.every(([title, url]) => title && new URL(url).protocol === 'https:'), chore.name);
  }
});

test('editorial copy preserves saved procedure edits and keeps shared built-in guidance readable', () => {
  const stove = createPersonalChoreDefinitions('local').find(chore => chore.id.endsWith('.014'));
  const steps = viewedGuideProcedure({ ...stove, id: `group.${stove.id}` }).sections;
  assert.deepEqual(steps.map(section => section.title), ['ガスコンロ', 'IH']);
  const custom = { ...stove, instructions: ['利用者が追加した手順'], tools: ['利用者が追加した道具'] };
  assert.deepEqual(viewedGuideProcedure(custom).sections[0].steps, custom.instructions);
  assert.deepEqual(viewedGuideLines(custom, 'tools', custom.tools), custom.tools);
  const toilet = createPersonalChoreDefinitions('local').find(chore => chore.id.endsWith('.003'));
  const before = structuredClone(toilet);
  const article = viewedGuideTriviaEntries(toilet).find(item => item.id.endsWith('.editorial-1'));
  assert.match(article.title, /お掃除リフト/u);
  assert.ok(!viewedGuideTriviaEntries({ ...toilet, applianceId: 'device' }).some(item => item.id === article.id));
  assert.deepEqual(toilet, before);
});
test('laundry lookup uses the bundled identity and leaves custom and manual chores alone', () => {
  const clothing = PERSONAL_CHORE_CATALOG.find(recipe => recipe.id.endsWith('.007'));
  const mat = PERSONAL_CHORE_CATALOG.find(recipe => recipe.id.endsWith('.017'));
  const shared = CHORE_CATALOG.find(chore => chore.id === 'builtin-chore-10');
  assert.ok(practicalGuideForChore(clothing)?.laundry);
  assert.ok(practicalGuideForChore(mat)?.laundry);
  assert.ok(practicalGuideForChore({ ...shared, id: `test-group.${shared.id}` })?.laundry);
  assert.equal(practicalGuideForChore({ ...clothing, customPersonal: true }), undefined);
  assert.equal(practicalGuideForChore({ ...clothing, applianceId: 'manual-for-a-specific-model' }), undefined);
  assert.equal(practicalGuideForChore({ ...clothing, id: 'user-renamed-chore' }), undefined);
});

test('the guide corrects unsafe bundled text while preserving user-written and manual variants', () => {
  const personal = PERSONAL_CHORE_CATALOG.find(recipe => recipe.id.endsWith('.056'));
  const original = personal.instructions.find(line => line.includes('先の洗剤'));
  assert.match(practicalGuideSafetyCopy(personal, original), /直後.*使わない/u);
  assert.equal(practicalGuideSafetyCopy(personal, `うちの手順：${original}`), `うちの手順：${original}`);
  assert.equal(practicalGuideSafetyCopy({ ...personal, customPersonal: true }, original), original);
  const shared = CHORE_CATALOG.find(chore => chore.id === 'builtin-chore-35');
  const cycle = shared.instructions.find(line => line.includes('庫内洗浄が必要'));
  assert.match(practicalGuideSafetyCopy({ ...shared, id: `group.${shared.id}` }, cycle), /部品を正しく戻す.*運転/u);
  assert.equal(practicalGuideSafetyCopy({ ...shared, applianceId: 'manual' }, cycle), cycle);
});

test('bathroom mold removal lists the cleaning product and worn protection before use while preserving product-specific mask guidance', () => {
  const mold = createPersonalChoreDefinitions('local').find(chore => chore.name === '浴室のカビ取り');
  const tools = viewedGuideLines(mold, 'tools', mold.tools);
  const steps = viewedGuideProcedure(mold).sections.flatMap(section => section.steps);
  assert.ok(tools.some(tool => tool.includes('材質に使えるカビ取り剤')));
  for (const item of ['ゴム手袋', '保護眼鏡']) {
    assert.ok(tools.includes(item));
    assert.ok(steps.some(step => step.includes(item)));
  }
  assert.ok(tools.includes('マスク（製品指定の場合）'));
  assert.ok(steps.some(step => step.includes('混ぜない')));
  assert.ok(steps.some(step => step.includes('換気')));
  assert.deepEqual(viewedGuideLines({ ...mold, tools: ['自分の道具'] }, 'tools', ['自分の道具']), ['自分の道具']);
});
