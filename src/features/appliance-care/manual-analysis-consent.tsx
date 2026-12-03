import { Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { SafeAreaProvider, SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppButton, palette, typography } from '../../components/planner-ui';
import { usePlannerBorderStyles } from '../../components/use-planner-border-styles';
import { NavigationSwipeSurface } from '../../components/navigation-swipe-surface';

type ConsentProps = {
  filename: string;
  shared: boolean;
  reanalysis: boolean;
  onCancel(): void;
  onConfirm(): void;
};

export function ManualAnalysisConsent(props: ConsentProps) {
  return <Modal transparent statusBarTranslucent navigationBarTranslucent animationType="slide" onRequestClose={props.onCancel}>
    <SafeAreaProvider><NavigationSwipeSurface onPrevious={props.onCancel}>
      <ConsentSheet {...props} />
    </NavigationSwipeSurface></SafeAreaProvider>
  </Modal>;
}

function ConsentSheet({ filename, shared, reanalysis, onCancel, onConfirm }: ConsentProps) {
  const styles = usePlannerBorderStyles(baseStyles);
  const insets = useSafeAreaInsets();
  const { width, fontScale } = useWindowDimensions();
  const sidePadding = Math.max(20, insets.left, insets.right);
  const horizontal = Math.min(540, width) - sidePadding * 2 >= 300 * fontScale;

  return <View style={[styles.overlay, { paddingTop: Math.max(12, insets.top) }]}>
    <Pressable accessible={false} importantForAccessibility="no" style={StyleSheet.absoluteFill} onPress={onCancel} />
    <View accessibilityViewIsModal style={styles.sheet}>
      <ScrollView bounces={false} style={styles.scroll} contentContainerStyle={[styles.content, { paddingHorizontal: sidePadding }]}>
        <Text accessibilityRole="header" style={styles.title}>{reanalysis ? '再解析の確認' : '解析の確認'}</Text>
        <View style={styles.file}>
          <Text style={styles.label}>送信するPDF</Text>
          <Text style={styles.filename}>{filename}</Text>
        </View>
        <View style={styles.explanation}>
          <Text style={styles.label}>送信先と目的</Text>
          <Text style={styles.body}>PDFをLiFlowのサーバー経由でOpenAIへ送信し、家電のお手入れ手順を作成します。</Text>
        </View>
        <View style={styles.explanation}>
          <Text style={styles.label}>解析結果</Text>
          <Text style={styles.body}>{shared ? '内容を確認してから、共有グループに保存できます。' : '個人用の家電に保存します。'}</Text>
        </View>
      </ScrollView>
      <SafeAreaView edges={{ bottom: Platform.OS === 'android' ? 'additive' : 'maximum' }}
        style={[styles.actions, horizontal && styles.horizontal, { paddingHorizontal: sidePadding }]}>
        <AppButton title="キャンセル" variant="neutral" style={horizontal && styles.action} onPress={onCancel} />
        <AppButton title={reanalysis ? '送信に同意して再解析' : '送信に同意して解析'} style={horizontal && styles.confirm} onPress={onConfirm} />
      </SafeAreaView>
    </View>
  </View>;
}

const baseStyles = StyleSheet.create({
  overlay: { flex: 1, justifyContent: 'flex-end', backgroundColor: palette.overlay },
  sheet: { width: '100%', maxWidth: 540, maxHeight: '100%', alignSelf: 'center', minHeight: 0,
    borderTopLeftRadius: 22, borderTopRightRadius: 22, backgroundColor: palette.surface, overflow: 'hidden' },
  scroll: { flexGrow: 0 },
  content: { paddingTop: 22, paddingBottom: 18, gap: 16 },
  title: { ...typography.section, color: palette.ink },
  file: { paddingHorizontal: 12, paddingVertical: 10, gap: 4, borderWidth: 1, borderColor: palette.border,
    borderRadius: 12, backgroundColor: palette.elevated },
  explanation: { gap: 4 },
  label: { ...typography.caption, color: palette.muted, fontWeight: '600' },
  filename: { ...typography.body, color: palette.ink, fontWeight: '600' },
  body: { ...typography.body, color: palette.ink },
  actions: { paddingTop: 10, paddingBottom: 16, gap: 8, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: palette.border },
  horizontal: { flexDirection: 'row' },
  action: { flex: 2 },
  confirm: { flex: 3 },
});
