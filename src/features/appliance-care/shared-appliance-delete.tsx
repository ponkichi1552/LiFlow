import { Text } from 'react-native';
import { AppButton, Card, palette, typography } from '../../components/planner-ui';
import { SettingsAction } from '../../components/settings-controls';

export function SharedApplianceDelete({ confirming, disabled, onAsk, onCancel, onDelete }: {
  confirming: boolean; disabled?: boolean; onAsk(): void; onCancel(): void; onDelete(): void;
}) {
  if (!confirming) return <SettingsAction title="この共有家電を削除" intent="destructive" disabled={disabled} onPress={onAsk} />;
  return <Card>
    <Text style={{ ...typography.body, color: palette.ink }}>グループ全員の家電一覧から削除します。登録した家事・周期・実施履歴は残ります。</Text>
    <AppButton title="共有家電の削除を確定" variant="danger" disabled={disabled} onPress={onDelete} />
    <SettingsAction title="削除をやめる" intent="auxiliary" disabled={disabled} onPress={onCancel} />
  </Card>;
}
