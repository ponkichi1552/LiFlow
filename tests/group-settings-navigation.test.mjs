import test from 'node:test';
import assert from 'node:assert/strict';
import { screenHarness } from './helpers/screen-harness.mjs';

async function openGroup(platform, { owner = true, recordFailures = 0, requestFailures = 0, lastErrorCode = null, heldChanges = 0, overview, checkpoint, copyWorkspace, section, singleDevice = false } = {}) {
  let changed;
  let syncs = 0;
  let refreshes = 0;
  let recordReads = 0;
  let invitationReads = 0;
  const commands = [];
  const routes = [];
  const alerts = [];
  const roster = { body: { ownerUserId: 'owner', ownerDeviceId: 'owner-device', schedulerVersion: 'liflow-shared-2-draft-41', members: [
    { userId: 'owner', devices: [{ identity: { deviceId: 'owner-device' } }] },
    { userId: 'member', devices: [{ identity: { deviceId: 'member-device' } }] },
  ] } };
  if (singleDevice) roster.body.members = roster.body.members.slice(0, 1);
  const workspace = { protocol: 2, groupId: 'synthetic-group', userId: owner ? 'owner' : 'member',
    identity: { deviceId: owner ? 'owner-device' : 'member-device' }, roster: () => roster,
    record: async () => { if (recordReads++ < recordFailures) throw new Error('端末の設定を読み込めません。');
      return { status: 'active', displayName: '検査用グループ', lastErrorCode, lastSuccessfulSyncAt: null }; },
    checkpoint: checkpoint ?? (async () => ({ pendingCount: 2 })), readOverview: overview ?? (async () => ({ timeZone: 'Asia/Tokyo', members: [
      { id: 'owner', displayName: '所有者' }, { id: 'member', displayName: '参加者' },
    ], recoverySummary: { heldChanges } })),
    cloud: { listInvitations: async () => {
      if (invitationReads++ < requestFailures) throw new Error('参加申請を取得できません。');
      return [];
    }, listJoinRequests: async () => ({ requests: [] }) },
    session: { recovery: { enabled: true }, controller: { actions: {}, readModel: async () => ({ viewerUserId: owner ? 'owner' : 'member', adminUserId: 'owner',
      plan: { groupId: 'synthetic-group', initialized: true, occurrences: [], members: [], chores: [], history: [], range: { from: '2026-12-01', through: '2026-12-31', asOfDate: '2026-12-03' } }, requests: [], requestReviews: [], assignmentRequests: [], assignmentReviews: [] }) } }, sync: async options => {
        assert.equal(options.force, true);
        syncs++;
      },
    manager: { transferOwnership: async target => commands.push(['transfer', target]),
      removeMembers: async ids => commands.push(['remove', ids]), leave: async () => commands.push(['leave']),
      createInvitation: async () => { throw new Error('No invitation is created by navigation tests.'); } },
  };
  const props = { workspace, section, run: async work => { await work(); refreshes++; return true; }, busy: false };
  const screen = screenHarness('src/features/sharing/sharing-manager-screen.tsx', { platform, exportName: 'GroupDetail',
    props,
    effectDependencies: true, focusDependencies: true, effect: callback => callback(), layoutEffect: callback => callback(),
    navigate: (action, target) => routes.push([action, target]), alert: (...args) => alerts.push(args),
    mocks: {
      'expo-image': { Image: 'Image' },
      '@/hooks/use-workspace': { useWorkspace: () => ({ userId: workspace.userId, refreshSharing: async () => { refreshes++; } }) },
      '@/features/sharing/v2-ui/workspace-data': { useOptionalWorkspaceDisplay: () => null },
      '@/platform/sharing/workspaces': { copyV2SharingWorkspace: copyWorkspace, subscribeSharingChanges: callback => {
        changed = callback;
        return () => { changed = undefined; };
      }, sharingFailureMessage: () => '共有の同期に失敗しました。' },
      '@/platform/sharing/firebase-services': { isSharingConfigured: () => false },
      '@/platform/sharing/auth': {},
      '@/features/settings/chore-settings-sources': { ChoreSettingsSources: props => ({ type: 'Text', props: { children: `settings-scope:${props.first}` } }) },
      '@/features/sharing/group-creation-form': { GroupCreationForm: 'GroupCreationForm' },
      '@/features/sharing/v2/legacy-migration-panel': { LegacyMigrationPanel: 'LegacyMigrationPanel' },
      '@/features/sharing/v2/recovery-panel': { V2RecoveryPanel: 'V2RecoveryPanel' },
    },
  });
  for (let n = 0; n < 10 && !screen.text().trim(); n++) await screen.flush();
  return { screen, workspace, routes, alerts, commands, setBusy: busy => { props.busy = busy; screen.render(); }, showSection: async section => {
    props.section = section;
    screen.render();
    for (let n = 0; n < 4; n++) await screen.flush();
  }, notify: () => changed?.({ userId: workspace.userId, groupId: workspace.groupId }), syncs: () => syncs, refreshes: () => refreshes, invitationReads: () => invitationReads };
}

for (const platform of ['ios', 'android']) {
  test(`${platform} a single participant and device never receive an instruction to wait for another device`, async () => {
    const ui = await openGroup(platform, { singleDevice: true });
    try { assert.doesNotMatch(ui.screen.text(), /ほかの端末|相手の端末/u); assert.equal(ui.syncs(), 0); }
    finally { ui.screen.unmount(); }
  });
  test(`${platform} group settings open shared controls directly without synchronizing or exposing private integrations`, async () => {
    const ui = await openGroup(platform); const { screen } = ui;
    try {
      assert.match(screen.text(), /家事ごとの設定/u);
      assert.ok(!screen.text().includes('検査用グループ'), 'group identity remains in its editing destination instead of the settings heading');
      assert.equal(screen.button('メンバー・招待').props.accessibilityValue.text, '2人');
      assert.equal(screen.button('同期・復旧').props.accessibilityValue.text, '未送信 2件');
      const nativeText = node => typeof node === 'string' ? node : (node.children ?? []).map(nativeText).join('');
      const buttons = screen.nodes().filter(node => node.props.accessibilityRole === 'button').map(node => node.props.accessibilityLabel ?? nativeText(node));
      const everydayFirst = ['家事ごとの設定', 'メンバー・招待', 'グループ名・ルール'];
      const positions = everydayFirst.map(title => buttons.indexOf(title));
      assert.ok(positions.every((position, index) => position >= 0 && (!index || position > positions[index - 1])), 'daily controls precede infrequent group identity setup');
      assert.ok(!/Google|通知|Widget|実施履歴|参加端末/u.test(screen.text()));
      assert.match(screen.text(), /日時・担当変更の申請/u); assert.match(screen.text(), /同期・復旧/u);
      assert.ok(buttons.includes('日時・担当変更の申請')); assert.ok(buttons.includes('同期・復旧'));
      await screen.press('グループ名・ルール');
      assert.deepEqual(ui.routes, [['push', '/group-v2/group-rules']]);
      assert.equal(ui.syncs(), 0); assert.equal(ui.refreshes(), 0, 'opening a destination does not start a data refresh');
      await screen.press('家事ごとの設定');
      assert.deepEqual(ui.routes.at(-1), ['push', { pathname: '/sharing/group/[groupId]', params: { groupId: 'synthetic-group', section: 'chores' } }]);
      await ui.showSection('chores');
      assert.match(screen.text(), /settings-scope:group/u); assert.ok(!screen.text().includes('settings-scope:personal'));
      assert.equal(ui.routes.at(-1)[1].params.section, 'chores', 'collections are embedded rather than requiring another navigation');
      await ui.showSection(undefined);
      assert.doesNotMatch(screen.text(), /申請はありません|最終同期/u);
      assert.ok(!screen.nodes().some(node => node.type === 'V2RecoveryPanel'));
      await screen.press('日時・担当変更の申請');
      assert.equal(ui.routes.at(-1)[1].params.section, 'requests');
      await ui.showSection('requests');
      assert.equal((screen.text().match(/申請はありません。/gu) ?? []).length, 1, 'an empty request page shows one message');
      await ui.showSection(undefined);
      assert.ok(!screen.nodes().some(node => node.props.accessibilityState?.expanded !== undefined));
      await screen.press('同期・復旧');
      assert.equal(ui.routes.at(-1)[1].params.section, 'sync'); assert.equal(ui.syncs(), 0);
      await ui.showSection('sync');
      assert.match(screen.text(), /未送信：2件/u);
      assert.ok(screen.nodes().some(node => node.type === 'V2RecoveryPanel'));
      await screen.press('今すぐ同期'); assert.equal(ui.syncs(), 1); assert.equal(ui.refreshes(), 1);
      assert.equal(ui.invitationReads(), 0, 'closed member settings do not fetch unrelated invitations during a manual sync');
    } finally { screen.unmount(); }
  });

  test(`${platform} member and invitation controls preserve owner-device authority and removal confirmation`, async () => {
    for (const owner of [true, false]) {
      const ui = await openGroup(platform, { owner, section: 'members' }); const { screen } = ui;
      try {
        await screen.flush();
        assert.equal(ui.invitationReads(), owner ? 1 : 0, 'the owner sees join requests on opening without an extra fetch button or refresh');
        assert.match(screen.text(), /参加者/u);
        const text = node => typeof node === 'string' ? node : (node.children ?? []).map(text).join('');
        const has = title => screen.nodes().some(node => node.props.accessibilityRole === 'button' && (node.props.accessibilityLabel === title || text(node) === title));
        assert.equal(has('招待コードとQRを作る'), owner); assert.equal(has('参加者を除名'), owner);
        const transfer = '参加者の端末 r-deviceに管理者権限を引き継ぐ';
        assert.equal(has(transfer), owner);
        if (owner) {
          await screen.press(transfer); assert.match(ui.alerts.at(-1)[1], /参加者の端末 r-device/u);
          await screen.press('参加者を除名'); assert.deepEqual(ui.commands, []);
          const confirmation = ui.alerts.at(-1); assert.equal(confirmation[0], '参加者を除名しますか？');
          await confirmation[2].find(choice => choice.text === '除名する').onPress(); await screen.flush();
          assert.deepEqual(ui.commands, [['remove', ['member']]]);
        }
        await ui.showSection(undefined);
        assert.ok(!has('グループから退出'));
        await ui.showSection('members'); await screen.press('グループから退出'); assert.equal(ui.commands.some(([command]) => command === 'leave'), false);
        assert.match(ui.alerts.at(-1)[1], /未送信の変更が2件/u);
      } finally { screen.unmount(); }
    }
  });

  test(`${platform} group settings keep actionable failures reachable and allow a safe read retry`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const ui = await openGroup(platform, { recordFailures: 4, requestFailures: 4, lastErrorCode: 'sharing/test-failure', heldChanges: 3 });
    const { screen } = ui;
    try {
      assert.doesNotMatch(screen.text(), /グループ設定を読み込めません/u);
      for (const delay of [400, 1_200, 3_000]) { t.mock.timers.tick(delay); await screen.flush(); }
      assert.match(screen.text(), /グループ設定を読み込めません/u);
      await screen.press('もう一度読み込む'); await screen.flush();
      assert.match(screen.text(), /家事ごとの設定/u); assert.ok(!screen.text().includes('グループ設定を読み込めません'));
      assert.equal(screen.button('同期・復旧').props.accessibilityValue.text, '同期に失敗');
      await ui.showSection('sync');
      assert.match(screen.text(), /共有の同期に失敗しました/u); assert.match(screen.text(), /確認待ちの変更が3件/u);
      assert.equal(ui.syncs(), 0); assert.deepEqual(ui.commands, []);
      assert.ok(screen.nodes().filter(node => node.props.accessibilityRole === 'alert').length >= 2);
      await ui.showSection('members');
      for (const delay of [400, 1_200, 3_000]) { t.mock.timers.tick(delay); await screen.flush(); }
      assert.match(screen.text(), /参加申請を読み込めません/u); assert.ok(!screen.text().includes('申請はありません'));
      await screen.press('参加申請を再試行'); await screen.flush();
      assert.match(screen.text(), /申請はありません/u); assert.equal(ui.invitationReads(), 5);
      assert.equal(ui.refreshes(), 0); assert.deepEqual(ui.commands, []);
    } finally { screen.unmount(); }
  });
}

for (const platform of ['ios', 'android']) test(`${platform} group detail coalesces changes during a read and publishes the fresh final overview`, async () => {
  let active = 0; let maximum = 0; let reads = 0; const gates = [];
  const ui = await openGroup(platform, { overview: async () => {
    reads++; active++; maximum = Math.max(maximum, active);
    await new Promise(resolve => gates.push(resolve)); active--;
    return { timeZone: 'Asia/Tokyo', members: [{ id: 'owner', displayName: `確認済み${reads}` }] };
  } });
  try {
    for (let i = 0; i < 10; i++) ui.notify();
    await new Promise(resolve => setTimeout(resolve, 100)); await ui.screen.flush();
    assert.equal(reads, 1); gates.shift()();
    for (let i = 0; i < 5; i++) await ui.screen.flush();
    assert.equal(reads, 2); assert.equal(maximum, 1);
    assert.match(ui.screen.text(), /家事ごとの設定/, 'first successful data is visible while the next coalesced read finishes');
    gates.shift()(); await ui.screen.flush();
    await ui.showSection('members');
    assert.match(ui.screen.text(), /確認済み2/);
  } finally { gates.forEach(resolve => resolve()); ui.screen.unmount(); }
});

for (const platform of ['ios', 'android']) test(`${platform} browsing group settings while a confirmed copy waits keeps the chosen destination`, async t => {
  let finish, copies = 0;
  const ui = await openGroup(platform, { copyWorkspace: async () => {
    copies++;
    return new Promise(resolve => { finish = () => resolve({ groupId: 'new-group' }); });
  } });
  t.after(() => ui.screen.unmount());
  await ui.screen.press('新しいグループへ引き継ぐ');
  ui.alerts.at(-1)[2].find(choice => choice.text === '引き継ぐ').onPress();
  ui.setBusy(true);
  assert.equal(copies, 1);
  assert.equal(ui.screen.button('新しいグループへ引き継ぐ').props.accessibilityState.disabled, true);
  for (const title of ['家事ごとの設定', 'メンバー・招待', 'グループ名・ルール', '日時・担当変更の申請', '要確認', '同期・復旧']) {
    assert.ok(!ui.screen.button(title).props.accessibilityState?.disabled, title);
  }
  await ui.screen.press('メンバー・招待');
  finish(); await ui.screen.flush();
  assert.equal(ui.refreshes(), 1);
  assert.deepEqual(ui.routes, [['push', { pathname: '/sharing/group/[groupId]', params: { groupId: 'synthetic-group', section: 'members' } }]]);
});

test('group subsections start their own verified reads without a settings overview or checkpoint', async () => {
  for (const section of ['chores', 'requests', 'review']) {
    let unrelated = 0;
    const unrelatedRead = async () => { unrelated++; throw new Error('unrelated read unavailable'); };
    const ui = await openGroup('ios', { section, overview: unrelatedRead, checkpoint: unrelatedRead });
    try {
      for (let i = 0; i < 4; i++) await ui.screen.flush();
      assert.equal(unrelated, 0);
      assert.match(ui.screen.text(), section === 'chores' ? /settings-scope:group/u
        : section === 'requests' ? /申請はありません/u : /確認が必要な項目はありません/u);
    } finally { ui.screen.unmount(); }
  }
});
