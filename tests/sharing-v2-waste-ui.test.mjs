import { openCalendarDay } from './helpers/calendar-ui.mjs';
import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { screenHarness } from './helpers/screen-harness.mjs';
import { fixture, seeds, now, groupId, receiptsFor } from './helpers/sharing-v2-repository-fixture.mjs';
import { createV2GroupController } from '../src/features/sharing/v2/controller.ts';
import { createV2ScreenSession } from '../src/features/sharing/v2-ui/screen-session.ts';
import { loadSharedFacts, applyReceivedSharedFacts, readSharingCheckpoint, listSharingOutbox } from '../src/platform/storage/sharing-ledger.ts';
import { createGroupChoreSettingsSource } from '../src/features/settings/group-chore-settings-source.ts';
const day = '2026-10-27'; const range = { from: day, through: '2026-11-10', asOfDate: day };
const weekly = { label: '可燃ごみ', recurrence: 'weekly', collectionWeekdays: [2] };
const ids = field => field.candidates.map(candidate => candidate.operationId);
const rule = value => ({ recurrence: value.recurrence, collectionWeekdays: value.collectionWeekdays, anchorDate: value.anchorDate ?? null, monthlyDay: value.monthlyDay ?? null });
const checkbox = (screen, hidden = false, label = '可燃ごみ') => screen.nodes().find(node => node.props.accessibilityRole === 'checkbox'
  && node.props.accessibilityLabel === `${label}の${day}のゴミ出しを${hidden ? '再表示' : '非表示'}`);
const typeInput = screen => {
  const input = screen.nodes().find(node => node.type === 'TextInput' && node.props.accessibilityLabel === 'ゴミの種類');
  assert.ok(input, 'collection input is available without opening another form'); return input;
};
async function settle(screen, predicate) { for (let n = 0; n < 45 && !predicate(); n++) await screen.flush(); assert.ok(predicate(), screen.text()); }
async function receive(device, facts) { const checkpoint = await readSharingCheckpoint(device.database, groupId);
  await applyReceivedSharedFacts(device.database, groupId, facts, String(facts.length), device.repository.project, checkpoint.cursor, now().getTime(), device.repository.evidenceForServerReceipts(receiptsFor(facts))); }
function controller(device) {
  let n = 0;
  return createV2GroupController(device.repository, { makeId: () => `waste-ui-${device.options.userId}-${++n}`, now, sync: async () => {} });
}
async function setup() {
  const base = await fixture(); const owner = await base.device(); await owner.repository.commit(seeds()); const c = controller(owner);
  let failAfterAdd = false; let failRead = false; let heldRead; let preferences = 0; const mounted = [];
  const decorated = { ...c, actions: { ...c.actions, addWasteSchedule: async value => {
    const result = await c.actions.addWasteSchedule(value);
    if (failAfterAdd) {
    failRead = true;
    failAfterAdd = false;
  }
    return result;
  } } };
  const source = createV2ScreenSession({ controller: decorated, groupId, userId: 'owner', now,
    readPreferences: () => {
      preferences++;
      return { ownerUserId: 'owner', settings: { frequencyMode: 'balanced', restDays: [], loadLimits: { heavyDailyLimit: 2, normalDailyLimit: 3 } } };
    } });
  const session = { ...source, readModel: async options => {
    if (heldRead) { const gate = heldRead; heldRead = undefined; gate.entered.resolve(); await gate.release.promise; }
    if (failRead) {
    failRead = false;
    throw new Error('injected view failure');
  }
    return source.readModel(options);
  } };
  async function mount(platform, view = 'waste', onBack = () => {}) {
    let focus; const screen = screenHarness('src/features/sharing/v2-ui/group-screen.tsx', { exportName: 'V2GroupScreen', platform,
      props: { purpose: 'workspace', view, lifecycleManaged: true, loadSession: async () => session, onBack, onConfiguration() {}, onHistory() {} }, focusEffect: callback => { focus = callback; },
      effectDependencies: true, effect: callback => callback() });
    const leave = focus(); mounted.push(() => { leave(); screen.unmount(); });
    await settle(screen, () => view === 'calendar' ? screen.nodes().some(node => node.props.testID === 'calendar-weeks') : screen.text().includes(view === 'waste' ? '収集日を追加' : '今日の家事'));
    return screen;
  }
  return { base, owner, c, mount, holdNextRead() {
    const gate = { entered: Promise.withResolvers(), release: Promise.withResolvers() }; heldRead = gate; return gate;
  }, failAfterNextAdd: () => { failAfterAdd = true; }, preferences: () => preferences,
    read: () => c.readModel(range, { waste: true }), close: () => { mounted.forEach(leave => leave()); owner.connection.close(); } };
}
async function selectType(screen, query, label) { await screen.change('ゴミの種類', query); await screen.press(`${label}を選択`); }
for (const platform of ['ios', 'android']) {
  test(`${platform} inline group collections and the standalone editor update the same signed schedule without duplicate registration or private planning`, async () => {
    const f = await setup();
    const record = { userId: 'owner', groupId, status: 'active', localGeneration: 'inline-waste' };
    const workspace = { protocol: 2, userId: 'owner', groupId, session: { controller: f.c }, record: async () => record };
    const source = createGroupChoreSettingsSource(record, async () => workspace, undefined, undefined, true);
    let screen;
    try {
      await source.refresh();
      screen = screenHarness('src/features/settings/chore-settings-sources.tsx', { exportName: 'ChoreSettingsSources', platform,
        props: { group: record }, personalData: () => { throw new Error('inline shared waste must not load the personal planner'); }, mocks: {
          '@/contexts/workspace-context': { WorkspaceContext: { _currentValue: { userId: 'owner', group: record } } },
          './use-group-chore-settings': { useGroupChoreSettings: (_selection, includeWaste) => {
            assert.equal(includeWaste, true);
            return { ...source.getSnapshot(), source };
          } },
        } });
      assert.ok(screen.text().includes('ゴミ収集日')); assert.ok(typeInput(screen));
      assert.equal(screen.nodes().some(node => ['FlatList', 'ScrollView'].includes(node.type)), false);
      await selectType(screen, 'かねん', '可燃ごみ'); await screen.press('火曜'); await screen.press('収集日を追加');
      await settle(screen, () => typeInput(screen).props.value === '' && screen.text().includes('1種類'));
      let value = await f.read(); const id = value.waste.schedules[0].id;
      const standalone = await f.mount(platform);
      await standalone.press('「可燃ごみ」の共有収集日を編集');
      await standalone.press('毎月');
      await standalone.change('毎月の収集日', '21');
      await standalone.press('変更を保存');
      await settle(standalone, () => typeInput(standalone).props.value === '');
      await source.refresh(); await screen.flush();
      value = source.getSnapshot().snapshot.model;
      assert.equal(value.waste.schedules.length, 1);
      assert.equal(value.waste.schedules[0].id, id);
      assert.equal(value.waste.schedules[0].monthlyDay, 21);
      await screen.press('「可燃ごみ」の共有収集日を編集'); await screen.change('毎月の収集日', '19'); await screen.press('変更を保存');
      await settle(screen, () => typeInput(screen).props.value === '');
      const reopened = await f.mount(platform); await reopened.press('「可燃ごみ」の共有収集日を編集');
      assert.equal(reopened.nodes().find(node => node.type === 'TextInput' && node.props.accessibilityLabel === '毎月の収集日').props.value, '19');
      value = await f.read();
      assert.equal(value.waste.schedules.length, 1);
      assert.equal(value.waste.schedules[0].id, id);
      assert.equal(f.preferences(), 0);
    } finally { screen?.unmount(); f.close(); }
  });
  test(`${platform} shared waste management registers all recurrence modes with the group date and never reads private planning`, async () => {
    const f = await setup();
    try {
      const screen = await f.mount(platform); const before = (await listSharingOutbox(f.owner.database, groupId)).length;
      assert.match(screen.text(), /グループ全員に共有/u); assert.equal(f.preferences(), 0);
      assert.equal(typeInput(screen).props.value, '');
      for (const [mode, query, label] of [['毎週', 'かねん', '可燃ごみ'], ['隔週', 'びん', 'びん'], ['毎月', 'そだい', '粗大ごみ']]) {
        await selectType(screen, query, label);
        if (mode !== '毎週') await screen.press(mode);
        if (mode === '毎月') await screen.change('毎月の収集日', '31'); else await screen.press('火曜');
        await screen.press('収集日を追加'); await settle(screen, () => typeInput(screen).props.value === '');
      }
      const value = await f.read(); const fortnight = value.waste.schedules.find(entry => entry.label === 'びん');
      assert.equal(fortnight.recurrence, 'biweekly'); assert.equal(fortnight.anchorDate, day);
      assert.equal(value.waste.schedules.find(entry => entry.label === '粗大ごみ').monthlyDay, 31);
      assert.equal(value.waste.schedules.length, 3); assert.equal(f.preferences(), 0);
      assert.equal((await listSharingOutbox(f.owner.database, groupId)).length, before + 3);
      assert.ok(screen.nodes().some(node => node.props.accessibilityRole === 'checkbox'));
      assert.ok(!screen.nodes().some(node => node.props.accessibilityLabel === '次の収集日を開く'));
      assert.ok(screen.text().includes('3種類'));
    } finally { f.close(); }
  });

  test(`${platform} shared collection reminders are display-only while management hides and restores exactly one date without changing chores`, async () => {
    const f = await setup();
    try {
      await f.c.actions.addWasteSchedule(weekly); const before = await f.read(); const home = await f.mount(platform, 'home');
      const list = home.nodes().find(node => node.type === 'FlatList');
      const todayRows = list.props.data.filter(row => row.kind === 'today').map(row => row.item);
      assert.equal(todayRows[0].source, 'shared');
      assert.equal(todayRows.some(row => row.source === 'waste'), false);
      assert.match(home.text(), /今日のゴミ出し\s*可燃ごみ/u);
      assert.equal((home.text().match(/今日のゴミ出し/gu) ?? []).length, 1);
      assert.equal(checkbox(home), undefined);
      const management = await f.mount(platform);
      assert.ok(checkbox(management)); await checkbox(management).props.onPress(); await settle(management, () => Boolean(checkbox(management, true)));
      const hidden = await f.read();
      for (const field of ['chores', 'occurrences', 'history', 'policy', 'commonSettings']) assert.deepEqual(hidden.plan[field], before.plan[field]);
      assert.equal(hidden.waste.occurrences.filter(entry => entry.hidden).length, 1);
      assert.equal(hidden.waste.occurrences.find(entry => entry.occurrence.date === '2026-11-03').hidden, false);
      const calendar = await f.mount(platform, 'calendar');
      const date = calendar.nodes().find(node => node.props.accessibilityRole === 'button' && node.props.accessibilityLabel?.startsWith('2026年10月27日'));
      assert.match(date.props.accessibilityLabel, /非表示の収集/u);
      await openCalendarDay(calendar, day); assert.equal(checkbox(calendar, true), undefined); assert.equal(checkbox(calendar), undefined);
      assert.equal(calendar.text().includes('可燃'), false, 'the hidden weekly collection must not reappear in the detailed date heading');
      await checkbox(management, true).props.onPress(); await settle(management, () => Boolean(checkbox(management)) && !checkbox(management, true));
      assert.equal((await f.read()).waste.occurrences.find(entry => entry.occurrence.date === day).hidden, false);
      const restoredHome = await f.mount(platform, 'home');
      assert.match(restoredHome.text(), /可燃ごみ/u); assert.equal(checkbox(restoredHome), undefined);
      const restoredCalendar = await f.mount(platform, 'calendar'); await openCalendarDay(restoredCalendar, day);
      assert.match(restoredCalendar.text(), /可燃ごみ/u); assert.equal(checkbox(restoredCalendar), undefined);
    } finally { f.close(); }
  });

  test(`${platform} shared calendar waste labels retain collection identities while task counts exclude collections`, async () => {
    const f = await setup();
    try {
      await f.c.actions.addWasteSchedule({ label: '粗大ゴみ', recurrence: 'monthly', collectionWeekdays: [], monthlyDay: 27 });
      await f.c.actions.addWasteSchedule({ label: 'びん', recurrence: 'biweekly', collectionWeekdays: [2], anchorDate: day });
      const screen = await f.mount(platform, 'calendar');
      const cell = screen.nodes().find(node => node.props.accessibilityRole === 'button' && node.props.accessibilityLabel?.startsWith('2026年10月27日'));
      assert.match(cell.props.accessibilityLabel, /未完了の共有家事1件/u);
      const nextCell = screen.nodes().find(node => node.props.accessibilityRole === 'button' && node.props.accessibilityLabel?.startsWith('2026年10月29日'));
      assert.ok(nextCell, 'the next date remains selectable beside a date with several collections');
      const captions = screen.nodes().filter(node => node.type === 'Text');
      assert.ok(captions.some(node => node.children.join('') === '粗大'));
      assert.ok(captions.filter(node => node.children.join('') === '粗大').every(node => !/[ごゴ][みミ]/u.test(node.children.join(''))));
      await openCalendarDay(screen, day);
      const checks = screen.nodes().filter(node => node.props.accessibilityRole === 'checkbox');
      assert.equal(checks.length, 0);
      assert.ok(screen.nodes().some(node => node.props.accessibilityRole === 'button' && node.props.accessibilityLabel?.startsWith('床を掃除する')));
      assert.ok(screen.text().includes('粗大ゴみ') && screen.text().includes('びん'));
      assert.equal((await f.read()).waste.schedules.find(row => row.label === '粗大ゴみ').label, '粗大ゴみ');
    } finally { f.close(); }
  });

  test(`${platform} an open shared waste form changes only edited values and refuses a newer same-field overwrite`, async () => {
    const f = await setup();
    try {
      await f.c.actions.addWasteSchedule(weekly); const base = (await f.read()).waste.rows[0]; const screen = await f.mount(platform);
      await screen.press('「可燃ごみ」の共有収集日を編集');
      await f.c.actions.editWasteSchedule(base.id, [{ field: 'rule', value: rule({ recurrence: 'monthly', collectionWeekdays: [], monthlyDay: 28 }), basisOperationIds: ids(base.fields.rule) }]);
      await selectType(screen, 'しげん', '資源ごみ'); await screen.press('変更を保存');
      await settle(screen, () => typeInput(screen).props.value === '');
      let row = (await f.read()).waste.rows[0];
      assert.equal(row.schedule.recurrence, 'monthly');
      assert.equal(row.schedule.monthlyDay, 28);
      assert.equal(row.label, '資源ごみ');
      await screen.press('「資源ごみ」の共有収集日を編集');
      await f.c.actions.editWasteSchedule(row.id, [{ field: 'label', value: '缶', basisOperationIds: ids(row.fields.label) }]);
      const before = await listSharingOutbox(f.owner.database, groupId);
      await selectType(screen, 'びん', 'びん'); await screen.press('変更を保存'); await settle(screen, () => screen.text().includes('別の変更が届いています'));
      row = (await f.read()).waste.rows[0]; assert.equal(row.label, '缶'); assert.deepEqual(await listSharingOutbox(f.owner.database, groupId), before);
      assert.equal(screen.nodes().find(node => node.type === 'TextInput' && node.props.accessibilityLabel === 'ゴミの種類').props.value, 'びん');
    } finally { f.close(); }
  });

  test(`${platform} a committed shared collection keeps Back active during refresh and only registers once`, async t => {
    const f = await setup(); t.after(() => f.close()); let backs = 0;
    const screen = await f.mount(platform, 'waste', () => { backs++; });
    await selectType(screen, 'かねん', '可燃ごみ'); await screen.press('火曜');
    const gate = f.holdNextRead(); t.after(() => gate.release.resolve());
    const save = screen.button('収集日を追加'); save.props.onPress(); save.props.onPress();
    await gate.entered.promise; await screen.flush();
    assert.equal(screen.button('保存中…').props.disabled, true);
    await screen.press('戻る'); assert.equal(backs, 1);
    assert.equal((await f.read()).waste.schedules.length, 1);
    gate.release.resolve(); await settle(screen, () => typeInput(screen).props.editable);
  });

  test(`${platform} a durable shared waste addition survives a failed refresh and retries only its read without creating another schedule`, async t => {
    const f = await setup();
    try {
      const screen = await f.mount(platform); const before = (await listSharingOutbox(f.owner.database, groupId)).length;
      await selectType(screen, 'かねん', '可燃ごみ'); await screen.press('火曜');
      // Hold only this display retry. Signed-event verification yields to real
      // zero-delay timers under CPU load and must finish before asserting the save.
      const timeout = globalThis.setTimeout;
      let retry;
      t.mock.method(globalThis, 'setTimeout', (callback, delay, ...args) => {
        if (delay === 400) { retry = () => callback(...args); return undefined; }
        return timeout(callback, delay, ...args);
      });
      f.failAfterNextAdd(); const save = screen.button('収集日を追加'); save.props.onPress(); save.props.onPress();
      await settle(screen, () => typeInput(screen).props.editable === false && !screen.text().includes('保存中') && !screen.text().includes('未登録'));
      assert.equal((await f.read()).waste.schedules.length, 1); assert.equal(screen.button('収集日を追加').props.disabled, true);
      assert.equal(typeInput(screen).props.editable, false);
      assert.doesNotMatch(screen.text(), /収集日は保存済みです|表示を更新/u);
      assert.equal(typeof retry, 'function');
      retry();
      await settle(screen, () => screen.text().includes('登録済み1種類'));
      assert.equal((await f.read()).waste.schedules.length, 1); assert.equal((await listSharingOutbox(f.owner.database, groupId)).length, before + 1);
    } finally { f.close(); }
  });

  test(`${platform} shared waste conflicts reveal whole candidates only on request and reject an obsolete resolution button`, async () => {
    const f = await setup(); const member = await f.base.device('member', f.base.member);
    try {
      await f.c.actions.addWasteSchedule(weekly);
      await receive(member, await loadSharedFacts(f.owner.database, groupId));
      const b = controller(member);
      const base = (await f.read()).waste.rows[0];
      await f.c.actions.editWasteSchedule(base.id, [{ field: 'rule', value: rule({ recurrence: 'monthly', collectionWeekdays: [], monthlyDay: 15 }), basisOperationIds: ids(base.fields.rule) }]);
      await b.actions.editWasteSchedule(base.id, [{ field: 'rule', value: rule({ recurrence: 'biweekly', collectionWeekdays: [2], anchorDate: day }), basisOperationIds: ids(base.fields.rule) }]);
      await receive(f.owner, await loadSharedFacts(member.database, groupId)); const screen = await f.mount(platform);
      assert.equal(screen.nodes().some(node => node.props.accessibilityRole === 'button' && node.children?.join('') === '候補1で収集ルールを解決'), false);
      await screen.press(`${base.id}のruleの候補1を確認`); const obsolete = screen.button('候補1で収集ルールを解決');
      let row = (await f.read()).waste.rows[0]; const chosen = row.fields.rule.candidates[1].value;
      await f.c.actions.editWasteSchedule(row.id, [{ field: 'rule', value: chosen, basisOperationIds: ids(row.fields.rule), resolveOperationIds: ids(row.fields.rule) }]);
      const before = await listSharingOutbox(f.owner.database, groupId); await obsolete.props.onPress();
      await settle(screen, () => !screen.text().includes('収集ルールの候補'));
      row = (await f.read()).waste.rows[0];
      assert.equal(row.schedule.recurrence, chosen.recurrence);
      assert.deepEqual(await listSharingOutbox(f.owner.database, groupId), before);
      assert.match(screen.text(), /別の変更が届いています/u);
    } finally { member.connection.close(); f.close(); }
  });

  test(`${platform} an unresolved shared waste hide decision stays read-only on home and is resolved only in management`, async () => {
    const f = await setup(); const member = await f.base.device('member', f.base.member);
    try {
      await f.c.actions.addWasteSchedule(weekly);
      let entry = (await f.read()).waste.occurrences[0];
      await f.c.actions.setWasteOccurrenceHidden(entry.selection, true);
      await receive(member, await loadSharedFacts(f.owner.database, groupId)); const b = controller(member);
      await f.c.actions.setWasteOccurrenceHidden((await f.read()).waste.occurrences[0].selection, false);
      await b.actions.setWasteOccurrenceHidden((await b.readModel(range, { waste: true })).waste.occurrences[0].selection, false);
      await b.actions.setWasteOccurrenceHidden((await b.readModel(range, { waste: true })).waste.occurrences[0].selection, true);
      await receive(f.owner, await loadSharedFacts(member.database, groupId)); const home = await f.mount(platform, 'home');
      assert.equal(checkbox(home), undefined); assert.match(home.text(), /表示設定が重なっています/u);
      assert.equal(home.nodes().some(node => node.props.accessibilityLabel === 'この収集日を表示する'), false);
      const screen = await f.mount(platform);
      assert.equal(checkbox(screen).props.accessibilityState.disabled, true); assert.match(screen.text(), /表示と非表示の変更が重なりました/u);
      await screen.press('この収集日を表示する'); await settle(screen, () => checkbox(screen)?.props.accessibilityState.disabled === false);
      entry = (await f.read()).waste.occurrences[0]; assert.equal(entry.hidden, false);
    } finally { member.connection.close(); f.close(); }
  });

  test(`${platform} shared waste editing saves the latest numeric input even when its enabled save handler ran before another paint`, async () => {
    const f = await setup();
    try {
      await f.c.actions.addWasteSchedule({ label: '粗大ごみ', recurrence: 'monthly', collectionWeekdays: [], monthlyDay: 28 });
      const screen = await f.mount(platform); await screen.press('「粗大ごみ」の共有収集日を編集');
      const save = screen.button('変更を保存');
      const input = screen.nodes().find(node => node.type === 'TextInput' && node.props.accessibilityLabel === '毎月の収集日');
      input.props.onChangeText('17'); save.props.onPress();
      await settle(screen, () => typeInput(screen).props.value === '');
      assert.equal((await f.read()).waste.schedules[0].monthlyDay, 17);
    } finally { f.close(); }
  });

  test(`${platform} a shared deletion conflict needs a reviewed restoration form and removing the schedule still keeps its signed history`, async () => {
    const f = await setup(); const member = await f.base.device('member', f.base.member);
    try {
      await f.c.actions.addWasteSchedule(weekly);
      await receive(member, await loadSharedFacts(f.owner.database, groupId));
      const b = controller(member);
      const base = (await f.read()).waste.rows[0]; await f.c.actions.deleteWasteSchedule(base.id, base.revision);
      await b.actions.editWasteSchedule(base.id, [{ field: 'label', value: '資源ごみ', basisOperationIds: ids(base.fields.label) }]);
      await receive(f.owner, await loadSharedFacts(member.database, groupId)); const screen = await f.mount(platform);
      const before = await listSharingOutbox(f.owner.database, groupId);
      await screen.press('「資源ごみ」を残す内容を確認'); assert.match(screen.text(), /入力した内容で表示中の競合を解決/u);
      assert.deepEqual(await listSharingOutbox(f.owner.database, groupId), before);
      await screen.press('変更を保存'); await settle(screen, () => !screen.text().includes('削除と編集が重なっています'));
      assert.equal((await f.read()).waste.schedules[0].label, '資源ごみ');
      await screen.press('「資源ごみ」の共有収集日を削除'); const beforeDelete = await listSharingOutbox(f.owner.database, groupId);
      assert.match(screen.text(), /グループ全員の予定から削除/u); assert.deepEqual(await listSharingOutbox(f.owner.database, groupId), beforeDelete);
      await screen.press('この共有収集日を削除する'); await settle(screen, () => screen.text().includes('未登録') && !screen.text().includes('登録済み'));
      assert.equal((await f.read()).waste.schedules.length, 0);
      assert.ok((await loadSharedFacts(f.owner.database, groupId)).filter(fact => fact.operation.entityId === base.id).length >= 5);
    } finally { member.connection.close(); f.close(); }
  });
}
