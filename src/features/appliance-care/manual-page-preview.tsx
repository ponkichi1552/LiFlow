import { useRef, useState, type ComponentRef } from 'react';
import { Image, Modal, ScrollView, StyleSheet, Text, View, useColorScheme } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { SafeAreaView } from '../../components/screen-safe-area';
import { NavigationHeader, typography } from '../../components/planner-ui';
import { SettingsAction } from '../../components/settings-controls';
import { SettingsHeader } from '../../components/settings-header';
import { plannerColorsForScheme } from '../../components/planner-theme';
import { NavigationSwipeSurface } from '../../components/navigation-swipe-surface';

export function ManualPagePreview({ uri, page, onClose, onOpenPdf }: { uri: string; page: number; onClose(): void; onOpenPdf?(): void }) {
  const colors = plannerColorsForScheme(useColorScheme());
  const [aspect, setAspect] = useState(0.707);
  const [enlarged, setEnlarged] = useState(false);
  const [failed, setFailed] = useState(false);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const horizontal = useRef<ComponentRef<typeof ScrollView>>(null);
  const vertical = useRef<ComponentRef<typeof ScrollView>>(null);
  const width = enlarged ? viewport.width * 2.25 : Math.min(viewport.width, viewport.height * aspect);
  const toggleZoom = () => {
    if (enlarged) {
      // Reset the pan without remounting and decoding the existing page image.
      horizontal.current?.scrollTo({ x: 0, animated: false });
      vertical.current?.scrollTo({ y: 0, animated: false });
    }
    setEnlarged(!enlarged);
  };

  return <Modal visible onRequestClose={onClose} animationType="fade">
    <SafeAreaProvider>
      <NavigationSwipeSurface onPrevious={onClose} enabled={!enlarged}>
      <SafeAreaView style={[styles.screen, { backgroundColor: colors.background }]} accessibilityViewIsModal>
        <NavigationHeader><SettingsHeader title={`説明書 · ${page}ページ`} onBack={onClose} backAccessibilityLabel="説明書を閉じる"
          action={failed ? undefined : { title: enlarged ? '全体' : '拡大', accessibilityLabel: enlarged ? 'ページ全体を表示' : 'ページを拡大',
            onPress: toggleZoom }} /></NavigationHeader>
        <View style={styles.screen} onLayout={({ nativeEvent: { layout } }) => setViewport({ width: layout.width, height: layout.height })}>
          {failed ? <View style={styles.error}>
            <Text accessibilityRole="alert" style={[typography.body, { color: colors.warning }]}>ページを表示できませんでした。</Text>
            {onOpenPdf ? <SettingsAction title="説明書を開く" placement="page" onPress={onOpenPdf} /> : null}
          </View>
            : width > 0 ? <ScrollView ref={horizontal} horizontal scrollEnabled={enlarged} nestedScrollEnabled>
              <ScrollView ref={vertical} nestedScrollEnabled style={{ width: Math.max(width, viewport.width), height: viewport.height }}
                contentContainerStyle={styles.paper}>
                <Image source={{ uri }} accessibilityLabel={`説明書の${page}ページ`} resizeMode="contain" resizeMethod="scale"
                  style={{ width, height: width / aspect }} onError={() => setFailed(true)}
                  onLoad={({ nativeEvent: { source } }) => {
                    if (source.width > 0 && source.height > 0) setAspect(source.width / source.height);
                  }} />
              </ScrollView>
            </ScrollView> : null}
        </View>
      </SafeAreaView>
      </NavigationSwipeSurface>
    </SafeAreaProvider>
  </Modal>;
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  paper: { flexGrow: 1, alignItems: 'center', justifyContent: 'center' },
  error: { padding: 20, gap: 8 },
});
