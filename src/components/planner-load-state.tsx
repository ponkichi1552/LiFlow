import { useRef, useState, type ReactNode } from 'react';
import { Text } from 'react-native';

import { BackButton, Card, Page, ScreenHeading, palette, typography } from '@/components/planner-ui';
import { SettingsAction } from '@/components/settings-controls';

export function PlannerLoadState({ title, message, error, retry, retryTitle = 'もう一度読み込む', onBack, onEdgeBack, header, startupReady = Boolean(error || onBack || onEdgeBack || header) }: {
  title?: string;
  message: string;
  error: string | null;
  retry?: () => Promise<void>;
  retryTitle?: string;
  onBack?: () => void;
  onEdgeBack?: () => void;
  header?: ReactNode;
  startupReady?: boolean;
}) {
  const [retrying, setRetrying] = useState(false);
  const inFlight = useRef(false);
  const retryLoad = async () => {
    if (!retry || inFlight.current) return;
    inFlight.current = true;
    setRetrying(true);
    try { await retry(); }
    catch { /* Keep the existing error and allow another attempt. */ }
    finally {
      inFlight.current = false;
      setRetrying(false);
    }
  };
  return (
    <Page startupReady={startupReady} onEdgeBack={onEdgeBack} header={header ?? (onBack ? <BackButton onPress={onBack} /> : undefined)}>
      {title ? <ScreenHeading title={title} description={error ? undefined : message} />
        : !error ? <Text style={{ ...typography.body, color: palette.muted }}>{message}</Text> : null}
      {error ? (
        <Card>
          <Text accessibilityRole="alert" style={{ color: palette.warning }}>{error}</Text>
          {retry ? <SettingsAction title={retrying ? '再読み込み中…' : retryTitle} onPress={() => void retryLoad()} disabled={retrying} /> : null}
        </Card>
      ) : null}
    </Page>
  );
}
