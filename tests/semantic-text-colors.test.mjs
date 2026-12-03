import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { loadNativeModule } from './helpers/native-module.mjs';
import { screenHarness } from './helpers/screen-harness.mjs';
import { plannerLightColors, plannerDarkColors } from '../src/components/planner-theme.ts';
import { createTypography } from '../src/components/planner-text-roles.ts';
import { createRequire } from 'node:module';
import { realpathSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { contrastRatio } from './helpers/color-contrast.mjs';

function tabOptions(screen) {
  const { screenOptions } = screen.nodes().find(node => node.props.screenOptions).props;
  return screenOptions;
}

const flatten = style => Object.assign({}, ...[style].flat(Infinity).filter(Boolean));

test('Metro resolves native semantic typography on both mobile platforms while sharing one text scale', () => {
  const { resolve } = createRequire(import.meta.url)('metro-resolver');
  const directory = fileURLToPath(new URL('../src/components/', import.meta.url));
  for (const platform of ['ios', 'android']) {
    const result = resolve({ originModulePath: join(directory, 'planner-ui.tsx'),
      sourceExts: ['js', 'jsx', 'json', 'ts', 'tsx'], assetExts: new Set(), preferNativePlatform: true,
      getPackageForModule() { return null; }, fileSystemLookup(path) {
        try { return { exists: true, type: statSync(path).isDirectory() ? 'd' : 'f', realPath: realpathSync(path) }; }
        catch { return { exists: false }; }
      },
    }, './planner-typography', platform);
    assert.ok(result.filePath.endsWith('/planner-typography.native.ts'));
  }
});

test('shared text roles include native semantic foregrounds so uncolored notices remain readable in both themes', () => {
  for (const palette of [plannerLightColors, plannerDarkColors]) {
    const { typography } = loadNativeModule('src/components/planner-typography.native.ts', { './planner-colors': { palette }, './planner-text-roles.ts': { createTypography } });
    const themeColors = new Set(Object.values(palette));
    for (const [role, style] of Object.entries(typography)) {
      assert.ok(themeColors.has(style.color), `${role}: native foreground comes from the active theme`);
      assert.ok(contrastRatio(style.color, palette.surface) >= 4.5, `${role}: native text remains readable`);
    }
    // Native colors are dynamic opaque values, not only hex strings resolved at startup.
    const tokens = Object.fromEntries(Object.keys(palette).map(key => [key, Object.freeze({ semantic: key })]));
    const dynamic = loadNativeModule('src/components/planner-typography.native.ts', { './planner-colors': { palette: tokens }, './planner-text-roles.ts': { createTypography } }).typography;
    const dynamicColors = new Set(Object.values(tokens));
    for (const style of Object.values(dynamic)) assert.ok(dynamicColors.has(style.color), 'opaque native theme values remain intact');
  }
});

test('home arrows and checkboxes keep a lighter control color with contrast on tinted cards', () => {
  const light = plannerLightColors;
  assert.notEqual(light.accentControl, light.accent);
  for (const background of [light.surface, light.accentSoft, '#D2EBF8', '#D8EBC9', '#F7D9EA', '#E7DDF5', '#E6EBF3', '#D8E5EF', '#D9DFF1']) {
    assert.ok(contrastRatio(light.accentControl, background) >= 3, background);
  }
  for (const background of ['#B4DDF3', '#BEE0A5', '#F2C0DF', '#D7C7EF', '#BFD4E4', '#C0CAEA']) {
    assert.ok(contrastRatio(light.accentControlOnTint, background) >= 3, background);
  }
  assert.equal(light.accentIndicator, '#4AADE0');
  for (const colors of [light, plannerDarkColors]) {
    assert.ok(contrastRatio(colors.accentIndicatorInk, colors.accentIndicator) >= 4.5);
  }
  const arrow = screenHarness('src/components/chevron.tsx', { exportName: 'Chevron' });
  const stroke = arrow.nodes().find(node => flatten(node.props.style).borderRightWidth);
  assert.equal(flatten(stroke.props.style).borderColor, light.accentControl);
  arrow.unmount();
  for (const value of [false, true]) {
    const checkbox = screenHarness('src/components/settings-checkbox.tsx', {
      exportName: 'SettingsCheckboxMark', props: { value },
    });
    const container = checkbox.nodes().find(node => node.props.pointerEvents === 'none');
    const mark = flatten(container.props.style);
    assert.equal(mark.borderColor, light.accentControl);
    assert.equal(mark.backgroundColor, value ? light.accentIndicator : light.surface);
    if (value) assert.equal(flatten(container.props.children.props.style).color, light.accentIndicatorInk);
    checkbox.unmount();
  }
});

test('home footer uses its card border and a visible divider without intercepting either link', async () => {
  const opened = [];
  const screen = screenHarness('src/components/home-ui.tsx', { exportName: 'HomeLinks', props: {
    onHistory: () => opened.push('history'), onWaste: () => opened.push('waste'),
  } });
  const divider = screen.nodes().find(node => node.props.testID === 'home-links-divider');
  assert.equal(divider.props.pointerEvents, 'none');
  assert.equal(flatten(divider.props.style).backgroundColor, plannerLightColors.inputBorder);
  assert.equal(flatten(divider.props.style).width, 1);
  await screen.press('実施履歴を見る');
  await screen.press('ゴミ収集日を管理');
  assert.deepEqual(opened, ['history', 'waste']);
});

test('ThemedText keeps explicit theme and caller color precedence when text roles supply default foregrounds', () => {
  for (const [type, themeColor, style, expected] of [
    ['default', undefined, undefined, '#EEEEEE'], ['small', 'secondary', undefined, '#AACCFF'],
    ['linkPrimary', undefined, { color: '#2244CC' }, '#2244CC'], ['title', 'secondary', { color: '#FFCC00' }, '#FFCC00'],
  ]) {
    const screen = screenHarness('src/components/themed-text.tsx', { exportName: 'ThemedText', props: { type, themeColor, style, children: 'theme sample' }, mocks: {
      '@/hooks/use-theme': { useTheme: () => ({ text: '#EEEEEE', secondary: '#AACCFF' }) },
      '@/constants/theme': { Fonts: { mono: 'monospace' } },
      'react-native': { Text: 'Text', StyleSheet: { create: values => values }, Platform: { select: () => 500 } },
    } });
    assert.equal(flatten(screen.nodes().find(node => node.type === 'Text').props.style).color, expected);
  }
});

test('compact button typography preserves primary secondary quiet and destructive foreground meanings in both themes', () => {
  for (const palette of [plannerLightColors, plannerDarkColors]) for (const compact of [false, true]) {
    for (const [variant, color] of Object.entries({ primary: palette.accentInk, secondary: palette.accent, quiet: palette.accent, danger: palette.warning })) {
      const screen = screenHarness('src/components/planner-ui.tsx', { exportName: 'AppButton', colorScheme: palette === plannerDarkColors ? 'dark' : 'light', props: { variant, compact, title: 'Action', onPress() {} },
        mocks: { './planner-colors': { palette } } });
      assert.equal(flatten(screen.nodes().find(node => node.type === 'Text').props.style).color, color, `${variant} compact=${compact}`);
    }
  }
});

test('native tab labels keep navigator controlled active and inactive tint rather than a typography foreground override', () => {
  const screen = screenHarness('src/components/app-tabs.tsx');
  const options = tabOptions(screen);
  assert.ok(options); assert.equal(flatten(options.tabBarLabelStyle).color, undefined);
  assert.equal(options.tabBarActiveTintColor, plannerLightColors.accent);
  assert.equal(options.tabBarInactiveTintColor, plannerLightColors.muted);
});

test('the compact tab bar keeps the system bottom inset and room for larger Android labels', () => {
  for (const [platform, fontScale, extra] of [['android', 1, 0], ['android', 1.5, 10], ['ios', 1.5, 0]]) {
    const screen = screenHarness('src/components/app-tabs.tsx', { platform, fontScale, mocks: {
      'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 0, left: 0, right: 0, bottom: 24 }) },
    } });
    const options = tabOptions(screen);
    assert.equal(options.tabBarStyle.height, 56 + extra + 24);
    assert.equal(options.tabBarStyle.paddingBottom, 24);
    assert.equal(options.tabBarLabelStyle.lineHeight, 20);
    assert.equal(options.tabBarIconStyle.height, 24);
  }
});

test('native tab tints resolve to concrete colors in both themes so inactive destinations remain drawable during search input', () => {
  for (const platform of ['ios', 'android']) for (const colorScheme of ['light', 'dark']) {
    const screen = screenHarness('src/components/app-tabs.tsx', { platform, colorScheme });
    const options = tabOptions(screen);
    assert.match(options.tabBarActiveTintColor, /^#[0-9A-F]{6}$/i);
    assert.match(options.tabBarInactiveTintColor, /^#[0-9A-F]{6}$/i);
    assert.notEqual(options.tabBarInactiveTintColor, options.tabBarStyle.backgroundColor);
    screen.unmount();
  }
});
