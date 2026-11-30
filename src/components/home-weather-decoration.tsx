import { useFocusEffect } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { useCallback } from 'react';
import { Animated, AppState, Easing, StyleSheet, View, useAnimatedValue } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';
import Svg, { Path } from 'react-native-svg';
import type { PlannerColorScheme } from './planner-theme';

type DecorationProps = { scheme: PlannerColorScheme };

export function HomeWeatherMoon({ scheme }: DecorationProps) {
  return <View aria-hidden pointerEvents="none" style={styles.moon}>
    <SymbolView name={{ ios: 'moon.fill', android: 'bedtime', web: 'bedtime' }}
      size={30} tintColor={scheme === 'dark' ? '#E3D9B8' : '#5D638F'} />
  </View>;
}

const rainPaths = [
  'M10 3l-4 10 M36 1l-4 9 M64 7l-5 11 M91 2l-4 9 M121 6l-4 10 M18 33l-4 10 M45 30l-4 10 M73 35l-4 10 M103 29l-5 11 M126 34l-4 10',
  'M23 15l-4 9 M48 18l-4 9 M79 16l-4 9 M107 18l-4 9 M12 46l-4 9 M36 43l-4 9 M65 47l-4 9 M94 44l-4 9 M117 47l-4 9',
];

export function HomeWeatherRain({ scheme }: DecorationProps) {
  const reduceMotion = useReducedMotion();
  const value = useAnimatedValue(0);
  useFocusEffect(useCallback(() => {
    if (reduceMotion) return;
    let animation: Animated.CompositeAnimation | undefined;
    const stop = () => { animation?.stop(); value.setValue(0); };
    const play = () => {
      stop();
      animation = Animated.timing(value, { toValue: 1, duration: 1700, easing: Easing.linear, useNativeDriver: true, isInteraction: false });
      animation.start();
    };
    if (AppState.currentState === 'active') play();
    const listener = AppState.addEventListener('change', state => {
      if (state === 'active') play();
      else stop();
    });
    return () => { listener.remove(); stop(); };
  }, [reduceMotion, value]));
  const color = scheme === 'dark' ? '#B7DEFF' : '#315D80';
  return <View aria-hidden pointerEvents="none" style={styles.rainWindow} testID="home-rain-decoration">
    <Animated.View style={[styles.rain,
      reduceMotion ? { opacity: 0.38, transform: [{ translateY: -15 }] } : {
        opacity: value.interpolate({ inputRange: [0, 0.12, 0.74, 1], outputRange: [0, 0.86, 0.78, 0] }),
        transform: [
          { translateY: value.interpolate({ inputRange: [0, 1], outputRange: [-25, 3] }) },
          { translateX: value.interpolate({ inputRange: [0, 1], outputRange: [6, -6] }) },
        ],
      }]}>
      <Svg width="100%" height="100%" viewBox="0 0 132 57">
        {rainPaths.map((path, index) => <Path key={path} d={path} stroke={color} strokeWidth={2.1}
          strokeOpacity={index === 0 ? 0.96 : 0.66} strokeLinecap="round" />)}
      </Svg>
    </Animated.View>
  </View>;
}

const styles = StyleSheet.create({
  moon: { position: 'absolute', right: 26, bottom: -18, opacity: 0.65 },
  rainWindow: { position: 'absolute', right: 22, bottom: -18, width: 132, height: 27, overflow: 'hidden' },
  rain: { width: '100%', height: 57 },
});
