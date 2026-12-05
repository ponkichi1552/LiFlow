const iosStoreIdentity = require('./server/appliance-care-api/src/ios-store-identity.json');

function updateWidgetSigningConfig(extra, widget) {
  const { eas } = extra;
  const build = eas?.build;
  const experimental = build?.experimental;
  const ios = experimental?.ios;
  if (!ios?.appExtensions) return extra;
  const appExtensions = ios.appExtensions.map(extension => extension.targetName !== 'ExpoWidgetsTarget' ? extension : {
    ...extension,
    bundleIdentifier: widget.bundleIdentifier,
    entitlements: {
      ...extension.entitlements,
      'com.apple.security.application-groups': [widget.groupIdentifier],
    },
  });
  return {
    ...extra,
    eas: { ...eas, build: { ...build, experimental: { ...experimental, ios: { ...ios, appExtensions } } } },
  };
}

module.exports = ({ config }) => {
  const storeDistribution = process.env.EAS_BUILD_PROFILE === 'production' || process.env.LIFLOW_DISTRIBUTION === 'store';
  if (storeDistribution) {
    const buildPlatform = process.env.EAS_BUILD_PLATFORM;
    const needsAppleStore = buildPlatform !== 'android';
    const needsGoogleStore = buildPlatform !== 'ios';
    if (process.env.EXPO_PUBLIC_LIFLOW_SUBSCRIPTIONS !== 'required') throw new Error('Store builds require verified LiFlow subscriptions.');
    if (process.env.EXPO_PUBLIC_APPLIANCE_NATIVE_PROOF !== 'required') throw new Error('Store builds require appliance app attestation.');
    if (needsAppleStore && process.env.EXPO_PUBLIC_APPLE_SHARING_ENABLED !== 'true') {
      throw new Error('iOS Store builds require Sign in with Apple alongside Google sign-in.');
    }
    if (needsGoogleStore && !/^[0-9]{6,20}$/.test(process.env.EXPO_PUBLIC_APPLIANCE_PLAY_PROJECT_NUMBER ?? '')) {
      throw new Error('Android builds require the Play Integrity project number.');
    }
    for (const field of [
      ...(needsAppleStore ? ['EXPO_PUBLIC_APPLE_SUBSCRIPTION_PRODUCT_ID'] : []),
      ...(needsGoogleStore ? ['EXPO_PUBLIC_GOOGLE_SUBSCRIPTION_PRODUCT_ID', 'EXPO_PUBLIC_GOOGLE_SUBSCRIPTION_BASE_PLAN_ID'] : []),
      'EXPO_PUBLIC_SUBSCRIPTION_PUBLIC_KEY',
      'EXPO_PUBLIC_APPLIANCE_CARE_API_URL', 'EXPO_PUBLIC_LIFLOW_TERMS_URL', 'EXPO_PUBLIC_LIFLOW_PRIVACY_URL',
      'EXPO_PUBLIC_FIREBASE_API_KEY', 'EXPO_PUBLIC_FIREBASE_PROJECT_ID', 'EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN', 'EXPO_PUBLIC_FIREBASE_APP_ID',
      'EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID', 'EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID']) {
      if (!process.env[field]?.trim()) throw new Error(`Store billing configuration is required: ${field}`);
    }
    if (!/^[a-f0-9]{64}$/.test(process.env.EXPO_PUBLIC_SUBSCRIPTION_PUBLIC_KEY)) throw new Error('Invalid subscription verification public key.');
    const hybridManualKey = process.env.EXPO_PUBLIC_APPLIANCE_CARE_XWING_PUBLIC_KEY;
    if (hybridManualKey !== undefined && hybridManualKey !== '') {
      if (!/^[a-f0-9]{2432}$/.test(hybridManualKey.trim())) throw new Error('Invalid appliance X-Wing encryption public key.');
    } else if (!/^[a-f0-9]{64}$/.test(process.env.EXPO_PUBLIC_APPLIANCE_CARE_UPLOAD_KEY ?? '')) {
      throw new Error('Invalid appliance manual encryption public key.');
    }
    for (const field of ['EXPO_PUBLIC_APPLIANCE_CARE_API_URL', 'EXPO_PUBLIC_LIFLOW_TERMS_URL', 'EXPO_PUBLIC_LIFLOW_PRIVACY_URL']) {
      const url = new URL(process.env[field]);
      if (url.protocol !== 'https:' || url.username || url.password || url.hash || field === 'EXPO_PUBLIC_APPLIANCE_CARE_API_URL' && url.search) throw new Error('Store services and legal links must use HTTPS.');
    }
  }
  const appleTeamId = process.env.APPLE_TEAM_ID?.trim() || null;
  const applianceAttest = process.env.EXPO_PUBLIC_APPLIANCE_NATIVE_PROOF === 'required';
  const appleSharingEnabled = process.env.EXPO_PUBLIC_APPLE_SHARING_ENABLED === 'true';
  if (appleTeamId && !/^[A-Z0-9]{10}$/.test(appleTeamId)) {
    throw new Error('APPLE_TEAM_ID must be a 10-character Apple development team ID.');
  }
  const webClientId = process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID?.trim()
    || process.env.GOOGLE_WEB_CLIENT_ID?.trim() || null;
  const iosClientId = process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID?.trim()
    || process.env.GOOGLE_IOS_CLIENT_ID?.trim() || null;
  const iosClientIdSuffix = '.apps.googleusercontent.com';
  if (iosClientId && !iosClientId.endsWith(iosClientIdSuffix)) {
    throw new Error('EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID must be a Google OAuth client ID.');
  }
  const iosUrlScheme = iosClientId ? `com.googleusercontent.apps.${iosClientId.slice(0, -iosClientIdSuffix.length)}` : null;
  const explicitIosUrlScheme = process.env.GOOGLE_IOS_REVERSED_CLIENT_ID?.trim();
  if (iosClientId && explicitIosUrlScheme && explicitIosUrlScheme !== iosUrlScheme) {
    throw new Error('GOOGLE_IOS_REVERSED_CLIENT_ID must match the iOS Google OAuth client ID.');
  }
  const hasNativeGoogleConfiguration = Boolean(webClientId && iosClientId && iosUrlScheme);
  const plugins = (config.plugins ?? []).filter((plugin) => {
    const name = typeof plugin === 'string' ? plugin : plugin[0];
    return name !== 'react-native-nitro-google-signin' && name !== 'expo-apple-authentication' && name !== 'expo-iap';
  });
  let extra = config.extra;
  if (storeDistribution) {
    const widget = {
      bundleIdentifier: `${iosStoreIdentity.bundleIdentifier}.ExpoWidgetsTarget`,
      groupIdentifier: `group.${iosStoreIdentity.bundleIdentifier}`,
    };
    const widgetIndex = plugins.findIndex(plugin => Array.isArray(plugin) && plugin[0] === 'expo-widgets');
    if (widgetIndex >= 0) plugins[widgetIndex] = ['expo-widgets', { ...plugins[widgetIndex][1], ...widget }];
    if (extra) extra = updateWidgetSigningConfig(extra, widget);
  }

  if (hasNativeGoogleConfiguration) {
    plugins.push(['react-native-nitro-google-signin', { iosUrlScheme }]);
    plugins.push('./plugins/with-google-sign-in-redirect');
  }
  if (!plugins.some((plugin) => (typeof plugin === 'string' ? plugin : plugin[0]) === 'expo-secure-store')) {
    plugins.push(['expo-secure-store', { configureAndroidBackup: false }]);
  }
  // Expo's isolated transactions open a new native connection. A PRAGMA on
  // the original connection cannot enable its foreign-key constraints.
  const sqliteIndex = plugins.findIndex(plugin => (typeof plugin === 'string' ? plugin : plugin[0]) === 'expo-sqlite');
  const sqliteOptions = sqliteIndex < 0 || typeof plugins[sqliteIndex] === 'string' ? {} : plugins[sqliteIndex][1] ?? {};
  const sqliteFlags = (flags = '') => `${flags.replace(/(?:^|\s)-DSQLITE_DEFAULT_FOREIGN_KEYS(?:=\S+)?(?=\s|$)/g, ' ').trim()} -DSQLITE_DEFAULT_FOREIGN_KEYS=1`.trim();
  const sqlite = ['expo-sqlite', { ...sqliteOptions, customBuildFlags: sqliteFlags(sqliteOptions.customBuildFlags),
    ...(sqliteOptions.ios?.customBuildFlags !== undefined ? { ios: { ...sqliteOptions.ios, customBuildFlags: sqliteFlags(sqliteOptions.ios.customBuildFlags) } } : {}),
    ...(sqliteOptions.android?.customBuildFlags !== undefined ? { android: { ...sqliteOptions.android, customBuildFlags: sqliteFlags(sqliteOptions.android.customBuildFlags) } } : {}),
  }];
  if (sqliteIndex < 0) plugins.push(sqlite); else plugins[sqliteIndex] = sqlite;
  plugins.push(['./plugins/with-optional-apple-sign-in', { enabled: appleSharingEnabled }]);
  plugins.push('./plugins/with-sharing-private-storage');
  plugins.push('./plugins/with-liflow-theme');
  plugins.push('./plugins/with-android-api-styles');
  plugins.push('./plugins/with-android-security-dependencies');
  plugins.push('./plugins/with-android-startup-profile');
  plugins.push(['expo-iap', { android: { store: 'play' } }]);
  if (!plugins.some(plugin => (typeof plugin === 'string' ? plugin : plugin[0]) === '@react-native-community/datetimepicker')) {
    plugins.push('@react-native-community/datetimepicker');
  }

  return {
    ...config,
    ios: {
      ...config.ios,
      ...(storeDistribution ? iosStoreIdentity : {}),
      ...(appleTeamId ? { appleTeamId } : {}),
      ...(applianceAttest ? { entitlements: { ...config.ios?.entitlements,
        'com.apple.developer.devicecheck.appattest-environment': 'production' } } : {}),
      usesAppleSignIn: appleSharingEnabled,
    },
    plugins,
    extra: {
      ...extra,
      googleSyncOAuth: {
        webClientId,
        iosClientId,
        configured: hasNativeGoogleConfiguration,
      },
    },
  };
};
