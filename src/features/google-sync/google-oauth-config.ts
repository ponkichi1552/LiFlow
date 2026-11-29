import Constants from 'expo-constants';
import { requireOptionalNativeModule } from 'expo';

export interface GoogleSyncOAuthConfig {
  webClientId: string | null;
  iosClientId: string | null;
  configured: boolean;
}

export function getGoogleSyncOAuthConfig(): GoogleSyncOAuthConfig {
  const extra = Constants.expoConfig?.extra?.googleSyncOAuth as Partial<GoogleSyncOAuthConfig> | undefined;
  return {
    webClientId: typeof extra?.webClientId === 'string' ? extra.webClientId : null,
    iosClientId: typeof extra?.iosClientId === 'string' ? extra.iosClientId : null,
    configured: extra?.configured === true,
  };
}

/** Metro and OTA manifests can change independently of the iOS URL handler. */
export function hasEmbeddedGoogleOAuthConfig(config: GoogleSyncOAuthConfig): boolean {
  const nativeConstants = requireOptionalNativeModule<{
    manifest?: { extra?: { googleSyncOAuth?: Partial<GoogleSyncOAuthConfig> } };
  }>('ExponentConstants');
  const embedded = nativeConstants?.manifest?.extra?.googleSyncOAuth;
  return embedded?.configured === true
    && embedded.webClientId === config.webClientId
    && embedded.iosClientId === config.iosClientId;
}
