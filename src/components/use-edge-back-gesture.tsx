import { useMemo } from 'react';
import { PanResponder, Platform } from 'react-native';

/** Opt in only on screens with no horizontal content gesture. */
export function useEdgeBackGesture(onBack?: () => void) {
  return useMemo(() => onBack && Platform.OS === 'ios' ? PanResponder.create({
    onMoveShouldSetPanResponderCapture: (_event, { moveX, dx, dy, numberActiveTouches }) => {
      const startX = moveX - dx; // PanResponder assigns x0 only after granting the gesture.
      return numberActiveTouches === 1 && startX >= 0 && startX < 22 && dx > 12 && dx > 1.5 * Math.abs(dy);
    },
    onPanResponderRelease: (_event, { dx, dy }) => { if (dx > 48 && dx > 1.5 * Math.abs(dy)) onBack(); },
  }).panHandlers : undefined, [onBack]);
}
