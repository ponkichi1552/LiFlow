import './typescript-loader.mjs';
import assert from 'node:assert/strict';
import { syntheticPdf } from './synthetic-pdf.mjs';
import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve, dirname, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInThisContext } from 'node:vm';
import ts from 'typescript';

const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(import.meta.url);

/** Runs the real TSX screen and event handlers with deterministic hooks and Native host controls.
 * Native layout/animation still needs simulator checks; persistence and screen wiring run in CI.
 */
export function screenHarness(filename, options = {}) {
  const slots = new Map();
  const modules = new Map();
  let current;
  let tree = [];
  let mounted;
  const renderedKeys = new Map();
  let nextId = 0;
  const readError = options.readError ?? (() => null);
  const waitForInitialRead = async () => {};
  const jsx = (type, props, key) => ({ type, props: props ?? {}, key });
  const hook = (initial) => {
    const index = current.index++;
    const values = current.values;
    if (!(index in values)) values[index] = typeof initial === 'function' ? initial() : initial;
    return [values[index], (value) => { values[index] = typeof value === 'function' ? value(values[index]) : value; }];
  };
  const effect = (callback, deps, schedule) => {
    if (!options.effectDependencies) { schedule?.(callback); return; }
    const [value] = hook(() => ({ harnessEffect: true, mounted: false, deps: undefined, cleanup: undefined }));
    if (!value.mounted || !deps || !value.deps || deps.some((part, index) => !Object.is(part, value.deps[index]))) {
      value.mounted = true; value.deps = deps;
      schedule?.(() => { value.cleanup?.(); value.cleanup = callback(); return () => { value.cleanup?.(); value.cleanup = undefined; }; });
    }
  };
  const react = {
    // Rendering memoized children here still exercises their real handlers; native performance is checked separately.
    memo: component => component,
    useId: () => hook(() => `screen-harness-${++nextId}`)[0],
    createContext: value => { const context = { _currentValue: value }; context.Provider = { harnessContext: context }; return context; },
    useState: hook,
    startTransition: callback => callback(),
    useDeferredValue: value => options.deferredValue?.(value) ?? value,
    useRef: (value) => hook(() => ({ current: value }))[0],
    useMemo: (fn, deps) => {
      const [memo] = hook(() => ({ deps, value: fn() }));
      if (!deps || !memo.deps || deps.length !== memo.deps.length || deps.some((value, i) => !Object.is(value, memo.deps[i]))) {
        memo.deps = deps;
        memo.value = fn();
      }
      return memo.value;
    }, useCallback: (fn, deps) => react.useMemo(() => fn, deps), useEffect: (callback, deps) => effect(callback, deps, options.effect),
    useLayoutEffect: (callback, deps) => effect(callback, deps, options.layoutEffect),
    useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
    useContext: (context) => context._currentValue ?? null,
    createElement: (type, props, ...children) => jsx(type, { ...props, children }),
  };
  const transition = { duration: () => transition, springify: () => transition, reduceMotion: () => transition };
  const manualViewer = { isCurrentManualViewer: options.isCurrentManualViewer ?? (() => true) };
  const mocks = {
    '@/platform/appliance-care/manual-viewer-access': manualViewer,
    '../../platform/appliance-care/manual-viewer-access': manualViewer,
    '../../../platform/appliance-care/manual-viewer-access': manualViewer,
    'expo-apple-authentication': {
      AppleAuthenticationButton: props => jsx('Pressable', props),
      AppleAuthenticationButtonType: { CONTINUE: 1 },
      AppleAuthenticationButtonStyle: { WHITE: 0, WHITE_OUTLINE: 1 },
    },
    'expo-font': { useFonts: () => [true] },
    react,
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    'react-native': {
      ...Object.fromEntries(['Text', 'View', 'Pressable', 'TextInput', 'Switch', 'ScrollView', 'KeyboardAvoidingView', 'ActivityIndicator', 'Modal', 'Image'].map((name) => [name, name])),
      Keyboard: { dismiss() {} },
      FlatList: (props) => {
        const [position, setPosition] = hook(null); const first = position ?? props.initialScrollIndex ?? 0;
        return jsx('FlatList', { ...props, onScroll: event => {
          const offset = event.nativeEvent.contentOffset.y;
          if (props.getItemLayout && props.data?.length) {
            let low = 0; let high = props.data.length - 1;
            while (low < high) {
              const middle = Math.ceil((low + high) / 2);
              if (props.getItemLayout(props.data, middle).offset <= offset) low = middle; else high = middle - 1;
            }
            setPosition(low);
          } else if (options.flatListItemHeight) setPosition(Math.max(0, Math.floor(offset / options.flatListItemHeight)));
          props.onScroll?.({ ...event, nativeEvent: { layoutMeasurement: { width: options.width ?? 390, height: options.height ?? 844 }, ...event.nativeEvent } });
        }, children: [props.ListHeaderComponent,
          ...((props.data ?? []).length ? props.data.slice(first, first + (props.initialNumToRender ?? 10)).map((item, index) => props.renderItem({ item, index: index + first })) : [props.ListEmptyComponent]), props.ListFooterComponent] });
      },
      Platform: { OS: options.platform ?? process.env.HOUSEWORK_TEST_PLATFORM ?? 'ios' }, StatusBar: { currentHeight: 0 }, StyleSheet: { flatten: value => Array.isArray(value) ? Object.assign({}, ...value.map(part => Array.isArray(part) ? Object.assign({}, ...part) : part)) : value, create: (styles) => styles, hairlineWidth: 1, absoluteFill: { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0 } },
      useColorScheme: () => options.colorScheme ?? 'light',
      useWindowDimensions: () => ({ width: options.width ?? 390, height: options.height ?? 844, fontScale: options.fontScale ?? 1, scale: options.pixelRatio ?? 3 }),
      PanResponder: { create: callbacks => ({ panHandlers: callbacks }) },
      Animated: { View: 'AnimatedView', ValueXY: class {
        constructor(value = { x: 0, y: 0 }) { this.value = value; }
        setValue(value) { this.value = value; }
        getTranslateTransform() { return [{ translateX: this.value.x }, { translateY: this.value.y }]; }
      } },
      AppState: { currentState: 'active', addEventListener: (_event, listener) => { options.appStateListener?.(listener); return { remove() {} }; } },
      BackHandler: { addEventListener: (_event, listener) => { options.hardwareBackListener?.(listener); return { remove() {} }; } },
      Linking: { openURL: async url => options.openURL?.(url), openSettings: options.openSettings ?? (async () => {}) },
      Alert: { alert: (...args) => options.alert?.(...args) },
    },
    'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView', useSafeAreaInsets: () => ({ top: 0, left: 0, right: 0, bottom: 0 }) },
    'react-native-gesture-handler': { GestureHandlerRootView: 'GestureRootView', GestureDetector: props => jsx('NativeGestureDetector', props),
      usePanGesture: config => config, FlatList: props => mocks['react-native'].FlatList(props), ScrollView: 'ScrollView', GestureStateManager: { deactivate() {} } },
    'react-native-reanimated': {
      __esModule: true, default: { View: 'AnimatedView', FlatList: (props) => mocks['react-native'].FlatList(props) }, LinearTransition: transition,
      SlideInLeft: transition, SlideInRight: transition, ReduceMotion: { System: 'system' },
      Easing: { cubic: x => x ** 3, out: ease => x => 1 - ease(1 - x) },
      useSharedValue: (value) => hook(() => ({ value, get() { return this.value; }, set(next) { this.value = typeof next === 'function' ? next(this.value) : next; } }))[0], useAnimatedStyle: (fn) => fn(),
      useAnimatedRef: () => react.useRef(null), useScrollOffset: (_ref, initial) => ({ get: () => options.nativeScrollOffset?.() ?? initial?.get() ?? 0 }),
      useReducedMotion: () => options.reduceMotion ?? false, withTiming: (value, config) => { options.onTiming?.(value, config); return value; },
    },
    'expo-router': {
      useLocalSearchParams: () => options.params ?? {},
      useIsFocused: () => options.isFocused?.() ?? true,
      useRouter: () => options.scopedRouter ?? mocks['expo-router'].router,
      useRoute: () => options.route ?? { key: 'screen' },
      useNavigation: () => options.navigation ?? ({ addListener: (event, listener) => {
        options.navigationListener?.(event, listener);
        return () => options.navigationUnsubscribe?.(event, listener);
      },
        setParams: (value) => { options.params = { ...options.params, ...value }; } }),
      router: { ...Object.fromEntries(['push', 'navigate', 'replace', 'back', 'dismissTo'].map((name) => [name, (...args) => options.navigate?.(name, ...args)])),
        canGoBack: () => options.canGoBack?.() ?? true,
        setParams: (value) => { options.params = { ...options.params, ...value }; } },
      Tabs: { Screen: 'TabsScreen' }, useFocusEffect: (callback) => options.focusDependencies
        ? effect(callback, [callback], options.effect) : options.focusEffect?.(callback),
      usePreventRemove: (prevent, callback) => { options.preventRemove?.(prevent, callback); return () => options.disablePrevention?.(); },
    },
    'expo-sqlite': { useSQLiteContext: () => options.database },
    'expo-sqlite/kv-store': { __esModule: true, default: { getItemSync: () => null, setItemSync: () => {} } },
    // The app-only native Appearance bridge is outside category/save-flow tests.
    '../../hooks/use-app-appearance': { useAppAppearance: () => ({ preference: options.appearancePreference ?? 'system', set: next => options.setAppAppearance?.(next) }) },
    '../hooks/use-app-appearance': { useAppAppearance: () => ({ preference: options.appearancePreference ?? 'system', set: next => options.setAppAppearance?.(next) }) },
    'expo-symbols': { SymbolView: 'SymbolView' },
    'expo-splash-screen': { preventAutoHideAsync: async () => {}, hideAsync: async () => {} },
    '@expo/ui': { Host: 'NativeUIHost', Picker: Object.assign((props) => jsx('NativePicker', props), { Item: 'NativePickerItem' }) },
    'react-native-svg': { __esModule: true, default: 'Svg', Svg: 'Svg', ...Object.fromEntries(['Path', 'Rect', 'Line', 'Ellipse', 'G', 'Circle', 'Defs', 'LinearGradient', 'Stop'].map(name => [name, name])) },
    '@react-native-community/datetimepicker': { __esModule: true, default: 'DateTimePicker', DateTimePickerAndroid: { open: params => options.datePicker?.(params) } },
    'expo-linking': { openURL: async (url) => options.openURL?.(url) },
    // Native FlatList jumps are tested directly in chore-book tests. Other screen tests
    // inspect the requested virtual chapter instead of pretending all chapters are mounted.
    '../sharing/v2-ui/workspace-data': { useOptionalWorkspaceDisplay: () => null },
    '@/features/sharing/v2-ui/workspace-data': { useOptionalWorkspaceDisplay: () => null },
    // Screen tests without a native queue fixture exercise the legacy receipt
    // path. Durable queue wiring has explicit runtimes in completion-intents-ui.
    '../platform/storage/completion-intents': { personalCompletionIntents: () => undefined },
    '../../../platform/storage/completion-intents': { personalCompletionIntents: () => undefined, sharedCompletionIntents: () => undefined },
    '@/components/chore-book': { ChoreBook: (props) => jsx('ChoreBook', { ...props, children: [typeof props.titleAccessory === 'function' ? props.titleAccessory(props.chores.find(row => row.id === props.selectedId) ?? props.chores[0]) : props.titleAccessory, props.header,
      props.renderChore(props.chores.find(row => row.id === props.selectedId) ?? props.chores[0]),
      jsx(load(resolve(root, 'src/components/planner-ui.tsx')).BackButton, { onPress: props.onBack })] }) },
    // Personal-screen tests isolate the separately tested group controller and native identity runtime.
    '@/features/sharing/v2-ui/workspace-route': { V2WorkspaceRoute: props => jsx('V2WorkspaceRoute', props) },
    '@/hooks/use-planner-data': { usePlannerData: (scope) => scope?.personal && options.personalData ? options.personalData() : ({ loading: false, error: null, refresh: options.refresh ?? (async () => {}), database: options.database, snapshot: options.snapshot?.(), readSnapshot: options.snapshot ?? (() => null), readError, waitForInitialRead }) },
    // General screen fixtures supply the settings port. Its native lightweight
    // read, sharing of concurrent consumers and refresh behavior are tested separately.
    '@/hooks/use-personal-settings-data': { usePersonalSettingsData: () => options.personalData ? options.personalData()
      : ({ loading: false, error: null, refresh: options.refresh ?? (async () => {}), database: options.database,
        snapshot: options.snapshot?.(), readSnapshot: options.snapshot ?? (() => null), readError }) },
    '@/features/weather/use-municipality-suggestions': { useMunicipalitySuggestions: () => ({ status: 'idle', candidates: [] }) },
    '../../platform/notifications/expo-local-notification-gateway': { expoLocalNotificationGateway: { requestPermission: async () => false, hasPermission: async () => false } },
    '../../platform/appliance-care/manual-viewer': { showManualPdf: async () => { throw new Error('Native PDF viewer was not injected by this screen test'); } },
    '../../platform/notifications/notification-settings': { openDeviceNotificationSettings: options.openSettings ?? (async () => {}) },
    '@/platform/notifications/expo-local-notification-gateway': { ExpoLocalNotificationGateway: class { async requestPermission() { return false; } } },
    '@/features/google-sync/coordinator': { syncGoogleTasksAfterLocalCompletion: () => {} },
    // Account/native boundaries have dedicated real-SQLite and identity tests.
    '@/features/google-sync/account-switch': { activateCurrentGoogleTaskAccount: async () => {} },
    // Identity and the system file provider are tested independently; screen tests never open real sign-in or Files.
    '../../appliance-care/ai-account': { applianceAnalysisConfigured: () => true, ApplianceAiAccount: props => {
      props.onReady?.(true);
      return jsx('Text', { children: '検査用の正規端末・本人確認を注入済み' });
    } },
    '@/features/appliance-care/ai-account': { applianceAnalysisConfigured: () => true, ApplianceAiAccount: props => {
      props.onReady?.(true);
      return jsx('Text', { children: '検査用の正規端末・本人確認を注入済み' });
    } },
    'expo-document-picker': { getDocumentAsync: async () => ({ canceled: false, assets: [{ uri: 'file:///synthetic-cache/manual.pdf', name: 'manual.pdf' }] }) },
    expo: { requireOptionalNativeModule: () => null },
    'expo-file-system': { FileMode: { ReadOnly: 'r' }, Paths: { cache: { uri: 'file:///synthetic-cache' } }, File: class { constructor(uri) { this.uri = uri; } size = syntheticPdf().length; exists = true;
      open() {
        const bytes = syntheticPdf();
        return { offset: 0, async readBytes(length) { return bytes.subarray(this.offset, this.offset + length); }, close() {} };
      }
      async base64() { return syntheticPdf().toString('base64'); } delete() { this.exists = false; } } },
    // The real API client imports Native Platform. Screen tests inject responses explicitly; never start a paid API job implicitly.
    '../../appliance-care/api-client': { analyzeApplianceCareRequest: async () => { throw new Error('Appliance API transport was not injected by this screen test'); } },
    // Transport persistence is exercised with real SQLite in analysis-delivery.test.mjs.
    '@/platform/storage/analysis-deliveries': { deviceAnalysisDeliveries: () => undefined },
    '../../../platform/storage/analysis-deliveries': { deviceAnalysisDeliveries: () => undefined },
    '@/platform/sharing/workspaces': { hasOtherGoogleWorkspaceConnections: async () => false },
    '@/platform/sharing/firebase-services': { isSharingConfigured: () => true },
    // Native local-definition reads and signed additions have dedicated SQLite tests.
    '../../platform/sharing/v2-personal-chore-selection': { createNativeV2PersonalChoreSelection: () => ({
      read: async () => { throw new Error('Personal chore selection native port was not injected'); },
      add: async () => { throw new Error('Personal chore selection native port was not injected'); },
    }) },
    '../../../platform/sharing/startup-display': { startupDisplayCache: { read: async () => undefined, write: async () => {} } },
    '@/platform/sharing/startup-display': { readSavedStartupDisplay: async () => undefined, canShowPersonalStartup: async () => false, startupDisplayCache: { read: async () => undefined, write: async () => {} } },
    ...options.mocks,
  };

  const load = (path) => {
    if (modules.has(path)) return modules.get(path).exports;
    const mod = { exports: {} };
    modules.set(path, mod);
    let source = readFileSync(path, 'utf8');
    source = options.transformSource?.(path, source) ?? source;
    const { outputText } = ts.transpileModule(source, { compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
    }, fileName: path });
    const localRequire = (specifier) => {
      if (specifier in mocks) return mocks[specifier];
      let target = specifier.startsWith('@/') ? resolve(root, 'src', specifier.slice(2))
        : specifier.startsWith('.') ? resolve(dirname(path), specifier) : undefined;
      if (!target) return require(specifier);
      if (!extname(target)) target = ['.ts', '.tsx', '.mjs', '.js'].map((ext) => target + ext).find(existsSync) ?? target;
      // Metro aliases and relative imports of the same module share one boundary.
      // Preserve a fixture's explicit native/account port when a child uses a relative path.
      const sourceRoot = resolve(root, 'src') + sep;
      const alias = target.startsWith(sourceRoot) ? '@/' + target.slice(sourceRoot.length).split(sep).join('/').replace(/\.[cm]?[jt]sx?$/u, '') : null;
      if (alias && Object.hasOwn(options.mocks ?? {}, alias)) return mocks[alias];
      if (/\.(?:png|ttf)$/u.test(target) && existsSync(target)) return target;
      return target.endsWith('.tsx') ? load(target) : require(target);
    };
    runInThisContext(`(function(require,module,exports){${outputText}\n})`, { filename: path })(localRequire, mod, mod.exports);
    return mod.exports;
  };

  const expand = (element, path) => {
    if (element === null || element === undefined || typeof element === 'boolean') return [];
    if (Array.isArray(element)) return element.flatMap((child, index) => expand(child, `${path}/${child?.key ?? index}`));
    if (typeof element !== 'object') return [String(element)];
    if (element.type?.harnessContext) {
      const context = element.type.harnessContext, previous = context._currentValue;
      context._currentValue = element.props.value;
      try { return expand(element.props.children, `${path}/provider`); } finally { context._currentValue = previous; }
    }
    if (typeof element.type === 'function') {
      const identity = `${path}:${element.type.name}:${element.key ?? ''}`;
      if (element.key != null) {
        const keys = renderedKeys.get(element.type.name) ?? [];
        keys.push(element.key);
        renderedKeys.set(element.type.name, keys);
      }
      mounted.add(identity);
      if (!slots.has(identity)) slots.set(identity, []);
      const parent = current;
      current = { values: slots.get(identity), index: 0 };
      const output = element.type(element.props);
      current = parent;
      return expand(output, identity);
    }
    // A new key on a native host (not only a function component) remounts its
    // subtree, as React does when reopening an interactively dismissed Modal.
    const contents = element.type === 'Pressable' && typeof element.props.children === 'function'
      ? element.props.children({ pressed: false }) : element.props.children;
    const children = expand(contents, path + '/children' + (element.key == null ? '' : `/key:${element.key}`));
    return [{ ...element, children }];
  };
  const component = load(resolve(root, filename))[options.exportName ?? 'default'];
  assert.equal(typeof component, 'function', `${filename} must export a usable screen`);
  const text = (node) => typeof node === 'string' ? node : (node.children ?? []).map(text).join('');
  const nodes = (items = tree) => items.flatMap((item) => typeof item === 'string' ? [] : item.props.accessibilityElementsHidden
    ? [item] : [item, ...nodes(item.children)]);
  const render = () => {
    renderedKeys.clear();
    mounted = new Set(); tree = expand(jsx(component, options.props ?? {}), 'root');
    // React drops state when a keyed component leaves the tree, including when
    // switching back to a key seen on an earlier screen.
    for (const identity of slots.keys()) if (!mounted.has(identity)) {
      for (const value of slots.get(identity)) if (value?.harnessEffect) value.cleanup?.();
      slots.delete(identity);
    }
    return tree;
  };
  const flush = async () => { await new Promise(setImmediate); await new Promise(setImmediate); render(); };
  const button = (name) => {
    const found = nodes().find((node) => node.props.accessibilityRole === 'button'
      && (node.props.accessibilityLabel === name || text(node) === name));
    assert.ok(found, `missing button: ${name}`);
    return found;
  };
  render();
  return {
    render, nodes, text: () => tree.map(text).join(''), button, flush,
    componentKeys: name => renderedKeys.get(name) ?? [],
    unmount() {
      for (const values of slots.values()) for (const value of values) if (value?.harnessEffect) {
      value.cleanup?.();
      value.cleanup = undefined;
    }
      slots.clear();
      tree = [];
    },
    async press(name) {
      const node = button(name);
      assert.ok(!node.props.disabled && !node.props.accessibilityState?.disabled, `disabled button: ${name}`);
      await node.props.onPress({ stopPropagation() {} }); await flush();
    },
    async change(label, value) {
      const node = nodes().find((item) => item.type === 'TextInput' && item.props.accessibilityLabel === label);
      assert.ok(node, `missing input: ${label}`);
      assert.notEqual(node.props.editable, false, `read-only input: ${label}`);
      node.props.onChangeText(value); await flush();
    },
    async endEditing(label) {
      const node = nodes().find((item) => item.type === 'TextInput' && item.props.accessibilityLabel === label);
      assert.ok(node, `missing input: ${label}`);
      await node.props.onEndEditing?.(); await flush();
    },
  };
}
