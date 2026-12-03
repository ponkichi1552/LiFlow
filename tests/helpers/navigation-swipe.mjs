import assert from 'node:assert/strict';

export const navigationSurface = screen => screen.nodes().find(node =>
  node.type === 'NativeGestureDetector' || (node.props.horizontal && node.props.onScrollEndDrag));

export function swipeNavigation(node, dx, { dy = 0, fingers = 1, canceled = false, singleMove = false } = {}) {
  assert.ok(node, 'the current page has a navigation gesture');
  const gesture = node.props.gesture;
  if (gesture) {
    const start = { absoluteX: 300, absoluteY: 180, numberOfPointers: fingers, translationX: 0, translationY: 0, canceled: false };
    // Android restarts translation when the pan activates, even if that MOVE is the whole swipe.
    const activateX = singleMove ? dx : Math.sign(dx) * Math.min(17, Math.abs(dx));
    const activateY = singleMove ? dy : 0;
    const active = { ...start, absoluteX: start.absoluteX + activateX, absoluteY: start.absoluteY + activateY };
    const end = { ...start, absoluteX: start.absoluteX + dx, absoluteY: start.absoluteY + dy,
      translationX: dx - activateX, translationY: dy - activateY, canceled };
    gesture.onBegin(start);
    gesture.onActivate(active);
    if (!singleMove) gesture.onUpdate(end);
    gesture.onDeactivate(end);
    gesture.onDeactivate(end);
    gesture.onFinalize(end);
  } else {
    const scroll = node.props;
    scroll.onTouchStart({ nativeEvent: { touches: Array.from({ length: fingers }) } });
    scroll.onScrollBeginDrag();
    const release = { nativeEvent: { contentOffset: { x: scroll.contentOffset.x - dx, y: 0 } } };
    scroll.onScrollEndDrag(release);
    scroll.onMomentumScrollEnd(release);
  }
}
