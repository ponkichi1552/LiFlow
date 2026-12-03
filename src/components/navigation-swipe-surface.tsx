import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { PanResponder, Platform, ScrollView, StyleSheet, View, useWindowDimensions, type StyleProp, type ViewStyle } from 'react-native';
import { GestureDetector, GestureHandlerRootView, usePanGesture } from 'react-native-gesture-handler';
import Animated, { useAnimatedRef, useAnimatedStyle, useScrollOffset, useSharedValue } from 'react-native-reanimated';

type Lock = (owner: object, locked: boolean) => void;
const SwipeLock = createContext<Lock | null>(null);
const travel = 56;
const threshold = 36;

type SwipeCapture = { enabled(): boolean; grant(): void; finish(dx: number): void; cancel(): void };

function createSwipeCapture() {
  let callbacks: SwipeCapture | undefined;
  let originX = NaN, originY = NaN;
  const pan = PanResponder.create({
    onMoveShouldSetPanResponderCapture: (_event, { dx, dy, moveX, moveY, numberActiveTouches }) => {
      if (!callbacks?.enabled() || numberActiveTouches !== 1 || Math.abs(dx) < 16 || Math.abs(dx) < Math.abs(dy) * 1.4) return false;
      // PanResponder resets dx/dy on grant, including when a single move crosses the threshold.
      originX = moveX - dx; originY = moveY - dy;
      return true;
    },
    onPanResponderGrant: () => callbacks?.grant(),
    onPanResponderRelease: (event, gesture) => {
      const movedX = (event?.nativeEvent?.pageX ?? NaN) - originX;
      const movedY = (event?.nativeEvent?.pageY ?? NaN) - originY;
      const dx = Number.isFinite(movedX) ? movedX : gesture.dx;
      const dy = Number.isFinite(movedY) ? movedY : gesture.dy;
      callbacks?.finish(Math.abs(dx) >= Math.abs(dy) * 1.4 ? dx : 0);
    },
    onPanResponderTerminate: () => callbacks?.cancel(),
    onPanResponderTerminationRequest: () => false,
    onShouldBlockNativeResponder: () => true,
  });
  return { panHandlers: pan.panHandlers, update(next: SwipeCapture) { callbacks = next; } };
}

/** Keep a horizontal control, or a child screen with its own gesture, in charge of touches that start there. */
export function NavigationSwipeExclusion({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const lock = useContext(SwipeLock);
  const owner = useRef({});
  useEffect(() => {
    const key = owner.current;
    return () => lock?.(key, false);
  }, [lock]);
  if (!lock) return style ? <View style={style}>{children}</View> : children;
  return <View style={style} onTouchStart={() => lock(owner.current, true)}
    onTouchEnd={event => { if (!event.nativeEvent.touches.length) lock(owner.current, false); }}
    onTouchCancel={() => lock(owner.current, false)}>{children}</View>;
}

type SurfaceProps = {
  children: ReactNode; onPrevious?: () => void; onNext?: () => void; enabled?: boolean; testID?: string;
};

export function NavigationSwipeSurface(props: SurfaceProps) {
  return Platform.OS === 'android' ? <AndroidSwipeSurface {...props} /> : <ScrollSwipeSurface {...props} />;
}

function AndroidSwipeSurface({ children, onPrevious, onNext, enabled = true, testID }: SurfaceProps) {
  const owners = useRef(new Set<object>());
  const [locked, setLocked] = useState(false);
  const sequence = useRef({ excluded: false, active: false, originX: 0, originY: 0 });
  const lock = useCallback<Lock>((owner, blocked) => {
    if (blocked) {
      owners.current.add(owner);
      sequence.current.excluded = true;
    } else {
      owners.current.delete(owner);
    }
    setLocked(owners.current.size > 0);
  }, []);
  const available = enabled && Boolean(onPrevious || onNext);
  // Observe Android MotionEvents before either a vertical list or a pressable takes the touch.
  const pan = usePanGesture({
    enabled: available && !locked,
    activeOffsetX: [-16, 16], failOffsetY: [-14, 14], maxPointers: 1, runOnJS: true, cancelsJSResponder: true,
    onBegin: ({ absoluteX, absoluteY }) => {
      sequence.current = { excluded: owners.current.size > 0, active: false, originX: absoluteX, originY: absoluteY };
    },
    onActivate: event => { sequence.current.active = !sequence.current.excluded && event.numberOfPointers === 1; },
    onUpdate: event => { if (event.numberOfPointers !== 1) sequence.current.active = false; },
    onDeactivate: event => {
      const state = sequence.current;
      const accepted = state.active && !state.excluded;
      state.active = false;
      if (!accepted || event.canceled || !available || owners.current.size) return;
      // Android resets its translation when the recognizer activates, even for a single long move.
      const dx = event.absoluteX - state.originX;
      const dy = event.absoluteY - state.originY;
      if (Math.abs(dx) < threshold || Math.abs(dx) < Math.abs(dy) * 1.4) return;
      (dx > 0 ? onPrevious : onNext)?.();
    },
    onFinalize: () => { sequence.current.active = false; },
  });
  return <SwipeLock.Provider value={lock}>
    <GestureHandlerRootView style={styles.page}>
      <GestureDetector gesture={pan}><View collapsable={false} testID={testID} style={styles.page}>{children}</View></GestureDetector>
    </GestureHandlerRootView>
  </SwipeLock.Provider>;
}

/** Let the native horizontal scroll cancel row presses while the child list retains vertical scrolling. */
function ScrollSwipeSurface({ children, onPrevious, onNext, enabled = true, testID }: SurfaceProps) {
  const windowWidth = useWindowDimensions().width;
  const [width, setWidth] = useState(windowWidth);
  const scroll = useAnimatedRef<ComponentRef<typeof ScrollView>>();
  const locks = useRef(new Set<object>());
  const drag = useRef({ active: false, handled: false, excluded: false, captured: false, timer: undefined as ReturnType<typeof setTimeout> | undefined });
  const center = onPrevious ? travel : 0;
  const initialOffset = useSharedValue(center);
  const nativeOffset = useScrollOffset(scroll, initialOffset);
  // Measure the swipe natively, but leave all visible movement to the tab or stack transition.
  const pinContent = useAnimatedStyle(() => ({ transform: [{ translateX: nativeOffset.get() - center }] }));
  const available = enabled && Boolean(onPrevious || onNext);
  const lock = useCallback<Lock>((owner, locked) => {
    if (locked) {
      locks.current.add(owner);
      drag.current.excluded = true;
    }
    else locks.current.delete(owner);
    scroll.current?.setNativeProps({ scrollEnabled: available && !locks.current.size });
  }, [available, scroll]);
  useLayoutEffect(() => {
    scroll.current?.setNativeProps({ scrollEnabled: available && !locks.current.size });
  }, [available, scroll]);
  const reset = useCallback((animated = false) => {
    scroll.current?.scrollTo({ x: center, y: 0, animated });
  }, [center, scroll]);
  useEffect(() => {
    const state = drag.current;
    state.active = false;
    state.handled = false;
    reset();
    return () => clearTimeout(state.timer);
  }, [reset, available]);

  const finish = (offset: number) => {
    const state = drag.current;
    if (state.handled) return;
    clearTimeout(state.timer);
    state.active = false;
    const distance = offset - center;
    const navigate = available && !state.excluded && !locks.current.size && Math.abs(distance) >= threshold
      ? (distance > 0 ? onNext : onPrevious) : undefined;
    state.handled = true;
    if (navigate) {
      navigate();
      // Return the outgoing page to its resting position after the navigation transition.
      state.timer = setTimeout(() => { reset(); state.handled = false; }, 220);
    } else {
      reset();
      state.timer = setTimeout(() => { state.handled = false; }, 120);
    }
  };
  // The JS responder cancels a full-width row press when its vertical list owns the native scroll.
  const pan = useMemo(() => createSwipeCapture(), []);
  useLayoutEffect(() => {
    pan.update({
      enabled: () => available && !drag.current.excluded && !locks.current.size,
      grant: () => {
        drag.current.captured = true;
        drag.current.active = true;
        clearTimeout(drag.current.timer);
      },
      finish: dx => finish(center - dx),
      cancel: () => { drag.current.captured = false; drag.current.active = false; },
    });
  });
  return <SwipeLock.Provider value={lock}><View style={styles.page} {...pan.panHandlers}>
    <ScrollView ref={scroll} testID={testID} horizontal directionalLockEnabled nestedScrollEnabled
      scrollEnabled={available} style={styles.page} bounces={false} overScrollMode="never"
      showsHorizontalScrollIndicator={false} scrollsToTop={false} decelerationRate="fast"
      keyboardShouldPersistTaps="handled" scrollEventThrottle={16}
      contentOffset={{ x: center, y: 0 }} contentContainerStyle={{ paddingLeft: center, paddingRight: onNext ? travel : 0 }}
      onLayout={event => { const measured = event.nativeEvent.layout.width; if (measured > 0) setWidth(measured); }}
      onContentSizeChange={() => reset()}
      onTouchStart={event => {
        if (event.nativeEvent.touches.length === 1) {
          clearTimeout(drag.current.timer);
          drag.current.captured = false;
          drag.current.handled = false;
        }
        drag.current.excluded = event.nativeEvent.touches.length !== 1 || locks.current.size > 0;
      }}
      onScrollBeginDrag={() => {
        if (drag.current.captured) return;
        clearTimeout(drag.current.timer);
        drag.current.active = true;
        drag.current.handled = false;
      }}
      onScroll={event => {
        const state = drag.current;
        const offset = event.nativeEvent.contentOffset.x;
        if (!state.active && !state.handled && available && Math.abs(offset - center) > 0.5) {
          // Trackpads on a mirrored phone or the web may only emit scroll events.
          clearTimeout(state.timer);
          state.timer = setTimeout(() => finish(offset), 120);
        }
      }}
      onScrollEndDrag={event => { if (!drag.current.captured) finish(event.nativeEvent.contentOffset.x); }}
      onMomentumScrollEnd={event => { if (!drag.current.captured) finish(event.nativeEvent.contentOffset.x); }}>
      <Animated.View style={[{ width, alignSelf: 'stretch' }, pinContent]}>{children}</Animated.View>
    </ScrollView>
  </View></SwipeLock.Provider>;
}

const styles = StyleSheet.create({ page: { flex: 1 } });
