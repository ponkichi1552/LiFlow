import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { screenHarness } from './helpers/screen-harness.mjs';

for (const platform of ['ios', 'android']) test(`${platform} an older membership refresh cannot replace a newer group after its identity check resumes`, async () => {
  const effects = [];
  const owner = 'member';
  const makeGroup = groupId => ({ userId: owner, groupId, status: 'active', protocol: 2, drain: async () => {} });
  const firstGroup = makeGroup('original');
  const nextGroup = makeGroup('updated');
  let membership = firstGroup;
  let pauseAfterSelection = false;
  let delayIdentity = false;
  const paused = Promise.withResolvers();
  const resumed = Promise.withResolvers();
  const screen = screenHarness('src/hooks/use-workspace.tsx', { platform, exportName: 'WorkspaceProvider',
    effect: callback => effects.push(callback), mocks: {
      '@/components/planner-ui': {}, '@/contexts/workspace-context': { WorkspaceContext: { Provider: 'WorkspaceContextProvider' } },
      '@/platform/sharing/auth': {}, '@/platform/sharing/private-calendar-sync': {},
      '@/platform/sharing/startup-display': { readSavedStartupDisplay: async () => null, startupDisplayCache: { read: async () => null } },
      '@/platform/sharing/workspaces': {
        readSharingSelection: async () => firstGroup, hasSharingSessionEnabled: async () => true,
        sharingSessionUser: async () => {
          if (delayIdentity) { delayIdentity = false; paused.resolve(); await resumed.promise; }
          return { uid: owner };
        },
        currentSharingWorkspace: async () => membership,
        openSharedWorkspace: async record => record,
        saveSharingSelection: async selection => {
          if (pauseAfterSelection && selection === firstGroup) { pauseAfterSelection = false; delayIdentity = true; }
        },
        subscribeSharingChanges: () => () => {},
      },
    } });
  const dispose = effects[0]();
  const state = () => screen.nodes().find(node => node.props.value?.ready)?.props.value;
  try {
    await screen.flush();
    assert.equal(state().active, firstGroup);
    pauseAfterSelection = true;
    const oldRefresh = state().refreshSharing();
    await paused.promise;
    membership = nextGroup;
    await state().refreshSharing();
    await screen.flush();
    assert.equal(state().active, nextGroup);
    resumed.resolve();
    await oldRefresh;
    await screen.flush();
    assert.equal(state().active, nextGroup, 'the completed membership change owns the displayed workspace');
    assert.equal(state().group, nextGroup);
  } finally { resumed.resolve(); dispose?.(); screen.unmount(); }
});
