import { PanResponder } from 'react-native';
import type { PanResponderGestureState } from 'react-native';

/** Native invokes these after a gesture; committed handlers are installed in a layout effect. */
export function createCalendarGesture() {
  let canStart = (_gesture: PanResponderGestureState) => false;
  let release = (_gesture: PanResponderGestureState) => {};
  let origin: { x: number; y: number } | null = null;
  const control = PanResponder.create({
    onMoveShouldSetPanResponderCapture: (_event, gesture) => {
      if (!canStart(gesture)) return false;
      // React Native zeroes dx/dy on grant, even if one move already crossed the release threshold.
      origin = { x: gesture.moveX - gesture.dx, y: gesture.moveY - gesture.dy };
      return true;
    },
    onPanResponderRelease: (event, gesture) => {
      const start = origin;
      origin = null;
      const dx = (event?.nativeEvent?.pageX ?? NaN) - (start?.x ?? NaN);
      const dy = (event?.nativeEvent?.pageY ?? NaN) - (start?.y ?? NaN);
      release(Number.isFinite(dx) && Number.isFinite(dy) ? { ...gesture, dx, dy } : gesture);
    },
    onPanResponderTerminate: () => { origin = null; }, onPanResponderTerminationRequest: () => false,
    onShouldBlockNativeResponder: () => true });
  return { panHandlers: control.panHandlers, update: (handlers: { canStart: typeof canStart; release: typeof release }) => {
    canStart = handlers.canStart;
    release = handlers.release;
  } };
}
