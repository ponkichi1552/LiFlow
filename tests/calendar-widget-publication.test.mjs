import assert from 'node:assert/strict';
import test from 'node:test';
import { loadNativeModule } from './helpers/native-module.mjs';

function setup() {
  let account = { phase: 'active', userId: 'a' };
  let display;
  let nextWrite;
  const entered = [];
  const write = async props => {
    const wait = nextWrite;
    nextWrite = undefined;
    entered.push(props.label ?? 'locked');
    if (wait) {
      wait.enter();
      await wait.promise;
    }
    display = props.label ?? 'locked';
  };
  const api = loadNativeModule('src/platform/widgets/calendar-widget-output.native.ts', {
    '@/platform/subscription/runtime': {
      subscriptionRequired: true, subscriptionSnapshot: () => account,
      subscriptionAccessDeadline: async () => Number.MAX_SAFE_INTEGER,
    },
    './TodayCalendarWidget': { updateTimeline: rows => write(rows[0].props), updateSnapshot: write },
  });
  return {
    write: label => api.publishCalendarWidget(() => [{ date: new Date(0), props: { label } }], () => true),
    lock() { account = { phase: 'locked', userId: null }; return api.lockCalendarWidget(); },
    hold() {
      let release, enter;
      const entered = new Promise(resolve => { enter = resolve; });
      nextWrite = { enter, promise: new Promise(resolve => { release = resolve; }) };
      return { entered, release };
    },
    displayed: () => display, entered,
  };
}

test('the latest calendar widget wins when the requested display returns to an earlier value during a native write', async () => {
  const widget = setup();
  await widget.write('A');
  const pending = widget.hold();
  const intermediate = widget.write('B');
  await pending.entered;
  const latest = widget.write('A');
  await Promise.resolve();
  pending.release();
  await Promise.all([intermediate, latest]);
  assert.equal(widget.displayed(), 'A');
  await widget.write('A');
  assert.deepEqual(widget.entered, ['A', 'B', 'A']);
});

test('locking the calendar widget remains effective when a previous account has a native write in flight', async () => {
  const widget = setup();
  const pending = widget.hold();
  const previous = widget.write('prior-account');
  await pending.entered;
  const locked = widget.lock();
  await Promise.resolve();
  pending.release();
  await Promise.all([previous, locked]);
  assert.equal(widget.displayed(), 'locked');
});
