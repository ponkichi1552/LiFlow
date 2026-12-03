import assert from 'node:assert/strict';
import test from 'node:test';
import { CHORE_CATALOG } from '../src/domain/chores/catalog.ts';
import { PERSONAL_CHORE_CATALOG } from '../src/domain/chores/personal-catalog.ts';
import { practicalGuideForChore } from '../src/features/chores/practical-guide-content.ts';
import { practicalGuideSafetyCopy } from '../src/features/chores/practical-guide-safety-copy.ts';

test('each active bundled chore has its own practical guidance and a reference', () => {
  const personal = PERSONAL_CHORE_CATALOG.filter(recipe => recipe.availability === 'available');
  const titles = new Set();
  for (const chore of personal) {
    const guide = practicalGuideForChore(chore);
    assert.ok(guide?.tips.length, chore.name);
    assert.ok(guide.sources.every(([title, url]) => title && new URL(url).protocol === 'https:'), chore.name);
    assert.ok(guide.sources.length > 0, chore.name);
    assert.equal(titles.has(guide.tips[0][0]), false, chore.name);
    titles.add(guide.tips[0][0]);
  }
  for (const chore of CHORE_CATALOG) assert.ok(practicalGuideForChore(chore)?.tips.length, chore.name);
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
