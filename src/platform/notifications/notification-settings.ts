import { applicationId } from 'expo-application';
import { Linking, Platform } from 'react-native';

export async function openDeviceNotificationSettings(): Promise<void> {
  if (Platform.OS === 'ios') {
    // UIApplication.openNotificationSettingsURLString (iOS 16+, below this SDK's minimum).
    try { await Linking.openURL('app-settings:notifications'); return; }
    catch { /* Older/custom system handlers can still open the app's settings. */ }
  } else if (Platform.OS === 'android' && Number(Platform.Version) >= 26 && applicationId) {
    try {
      await Linking.sendIntent('android.settings.APP_NOTIFICATION_SETTINGS', [
        { key: 'android.provider.extra.APP_PACKAGE', value: applicationId },
      ]);
      return;
    } catch { /* Some manufacturer settings apps only accept the generic entry. */ }
  }
  await Linking.openSettings();
}
