import assert from 'node:assert/strict';
import test from 'node:test';
import { navigationSurface, swipeNavigation } from './helpers/navigation-swipe.mjs';
import { screenHarness } from './helpers/screen-harness.mjs';

for (const platform of ['ios', 'android']) {
  test(`${platform} swipes the personal or shared tab to its actual neighbor and preserves list taps`, async t => {
    const names = ['index', 'explore', 'guide', 'manual'];
    const paths = ['/(tabs)', '/(tabs)/explore', '/(tabs)/guide', '/(tabs)/manual'];
    const routes = names.map(name => ({ name }));
    for (const [view, name] of [['home', 'index'], ['chores', 'guide'], ['appliances', 'manual']]) {
      const calls = [];
      let focused = true;
      const state = { type: 'tab', index: names.indexOf(name), routes };
      const tab = { getState: () => undefined, isFocused: () => focused };
      const nested = { getState: () => ({ type: 'stack', index: 0, routes: [{ name: 'index' }] }), getParent: () => tab, isFocused: () => focused };
      const opts = { platform, scopedRouter: { navigate: path => calls.push(path) }, navigation: view === 'appliances' ? nested : tab, props: { view,
        children: { type: 'Pressable', props: { accessibilityRole: 'button', accessibilityLabel: '家事を開く', onPress: () => calls.push('open') } } },
        exportName: 'TabNavigationSwipe' };
      const screen = screenHarness('src/components/tab-navigation-swipe.tsx', opts);
      t.after(() => screen.unmount());
      const surface = () => screen.nodes().find(n => n.props.testID === `tab-swipe-${view}`).props;
      const detector = navigationSurface(screen);
      const swipe = (distance, fingers = 1) => swipeNavigation(detector, -distance, { fingers });
      if (platform === 'android') {
        assert.equal(detector.type, 'NativeGestureDetector');
        assert.equal(surface().collapsable, false);
        assert.deepEqual(detector.props.gesture.activeOffsetX, [-16, 16]);
        assert.deepEqual(detector.props.gesture.failOffsetY, [-14, 14]);
        assert.equal(detector.props.gesture.cancelsJSResponder, true);
        assert.ok(!screen.nodes().some(node => node.props.horizontal || node.props.onMoveShouldSetPanResponderCapture));
      } else {
        assert.equal(surface().directionalLockEnabled, true);
        assert.equal(surface().nestedScrollEnabled, true);
      }
      swipe(10); swipe(46, 2);
      assert.deepEqual(calls, []);
      if (state.index < routes.length - 1) { swipe(48); assert.equal(calls.pop(), paths[state.index + 1]); }
      if (state.index > 0) { swipe(-48); assert.equal(calls.pop(), paths[state.index - 1]); }
      assert.deepEqual(calls, []);
      focused = false; swipe(state.index ? -48 : 48);
      assert.deepEqual(calls, []);
      focused = true;
      await screen.press('家事を開く');
      assert.deepEqual(calls, ['open']);
    }
  });

  if (platform === 'android') test('android navigates from Home when the entire 246dp drag arrives in the activating move', t => {
    const calls = [];
    const screen = screenHarness('src/components/tab-navigation-swipe.tsx', {
      platform, exportName: 'TabNavigationSwipe', props: { view: 'home', children: '今日の家事' },
      navigation: { isFocused: () => true }, scopedRouter: { navigate: path => calls.push(path) },
    });
    t.after(() => screen.unmount());
    const detector = navigationSurface(screen);
    swipeNavigation(detector, -246, { dy: 240, singleMove: true });
    swipeNavigation(detector, -246, { canceled: true, singleMove: true });
    swipeNavigation(detector, -246, { fingers: 2, singleMove: true });
    assert.deepEqual(calls, []);
    swipeNavigation(detector, -246, { singleMove: true });
    assert.deepEqual(calls, ['/(tabs)/explore']);
  });

  if (platform === 'ios') test(`${platform} captures a wide-row horizontal release inside a vertical list exactly once`, t => {
    const calls = [];
    const screen = screenHarness('src/components/navigation-swipe-surface.tsx', { platform,
      exportName: 'NavigationSwipeSurface', layoutEffect: fn => fn(), props: { testID: 'row', children: '家事の説明',
        onPrevious: () => calls.push('back'), onNext: () => calls.push('next') } });
    t.after(() => screen.unmount());
    const native = screen.nodes().find(node => node.props.testID === 'row').props;
    const pan = screen.nodes().find(node => node.props.onMoveShouldSetPanResponderCapture).props;
    const move = (dx, dy, numberActiveTouches = 1) => ({ dx, dy, moveX: 250 + dx, moveY: 160 + dy, numberActiveTouches });
    const shouldCapture = gesture => pan.onMoveShouldSetPanResponderCapture(null, gesture);
    assert.equal(shouldCapture(move(-4, 90)), false);
    assert.equal(shouldCapture(move(-48, 3, 2)), false);
    for (const dx of [-90, 90]) {
      native.onTouchStart({ nativeEvent: { touches: [{}] } });
      assert.equal(shouldCapture(move(dx, 4)), true);
      pan.onPanResponderGrant();
      native.onScrollBeginDrag();
      native.onScrollEndDrag({ nativeEvent: { contentOffset: { x: 56, y: 0 } } });
      pan.onPanResponderRelease({ nativeEvent: { pageX: 250 + dx, pageY: 164 } }, { dx: 0, dy: 0 });
      native.onMomentumScrollEnd({ nativeEvent: { contentOffset: { x: 56 - dx, y: 0 } } });
    }
    assert.deepEqual(calls, ['next', 'back']);
  });

  if (platform === 'ios') test(`${platform} a drag followed by momentum recenters before the next ordinary swipe`, async t => {
    const calls = [], offsets = [];
    const screen = screenHarness('src/components/navigation-swipe-surface.tsx', { platform,
      exportName: 'NavigationSwipeSurface', props: { testID: 'cycle', children: '本文',
        onPrevious: () => calls.push('previous'), onNext: () => calls.push('next') } });
    t.after(() => screen.unmount());
    const surface = screen.nodes().find(node => node.props.testID === 'cycle').props;
    surface.ref.current = { scrollTo: options => offsets.push(options.x) };
    for (const x of [112, 0]) {
      const end = { nativeEvent: { contentOffset: { x, y: 0 } } };
      surface.onScrollBeginDrag();
      surface.onScrollEndDrag(end);
      surface.onMomentumScrollEnd(end);
      await new Promise(resolve => setTimeout(resolve, 240));
    }
    assert.deepEqual(calls, ['next', 'previous']);
    assert.deepEqual(offsets, [56, 56]);
  });

  test(`${platform} a child horizontal control retains an entire touch and a disabled detail stays on its tab`, t => {
    const calls = [];
    let lock;
    const jsx = (type, props, key) => {
      if (type?.harnessContext) lock = props.value;
      return { type, props, key };
    };
    const options = { platform, mocks: { 'react/jsx-runtime': { jsx, jsxs: jsx } }, props: { testID: 'surface', children: '本文', onPrevious: () => calls.push('previous'), onNext: () => calls.push('next') },
      exportName: 'NavigationSwipeSurface' };
    const screen = screenHarness('src/components/navigation-swipe-surface.tsx', options);
    t.after(() => screen.unmount());
    if (platform === 'android') {
      const gesture = () => navigationSurface(screen).props.gesture;
      const strip = {}, start = { numberOfPointers: 1, absoluteX: 100, absoluteY: 200, translationX: 0, translationY: 0, canceled: false };
      const end = { ...start, absoluteX: 200 };
      const first = gesture();
      first.onBegin(start);
      lock(strip, true);
      screen.render(); assert.equal(gesture().enabled, false);
      lock(strip, false);
      first.onActivate(end); first.onDeactivate(end);
      assert.deepEqual(calls, []);
      screen.render();
      swipeNavigation(navigationSurface(screen), 90, { dy: 100 });
      swipeNavigation(navigationSurface(screen), 90, { canceled: true });
      assert.deepEqual(calls, []);
      swipeNavigation(navigationSurface(screen), 90);
      assert.deepEqual(calls, ['previous']);
      options.props.enabled = false; screen.render();
      assert.equal(gesture().enabled, false);
      swipeNavigation(navigationSurface(screen), -90);
      assert.deepEqual(calls, ['previous']);
      return;
    }
    const scroll = () => screen.nodes().find(node => node.props.testID === 'surface').props;
    const metrics = x => ({ nativeEvent: { contentOffset: { x, y: 0 } } });
    const s = scroll();
    const native = [];
    s.ref.current = { scrollTo() {}, setNativeProps: value => native.push(value.scrollEnabled) };
    // Reproduce a nested date strip releasing the lock immediately before the native drag-end arrives.
    assert.ok(lock);
    const strip = {};
    lock(strip, true);
    s.onTouchStart({ nativeEvent: { touches: [{}] } });
    s.onScrollBeginDrag();
    lock(strip, false);
    s.onScrollEndDrag(metrics(0));
    assert.deepEqual(calls, []);
    assert.deepEqual(native, [false, true]);
    s.onTouchStart({ nativeEvent: { touches: [{}] } }); s.onScrollBeginDrag(); s.onScrollEndDrag(metrics(0));
    assert.deepEqual(calls, ['previous']);
    options.props.enabled = false;
    screen.render();
    assert.equal(scroll().scrollEnabled, false);
    scroll().onScrollBeginDrag(); scroll().onScrollEndDrag(metrics(112));
    assert.deepEqual(calls, ['previous']);
  });
}
