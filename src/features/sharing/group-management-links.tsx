import { View } from 'react-native';
import { SettingsRow } from '../settings/settings-navigation';

/** Group-wide controls and this user's integrations have separate entry points. */
export const GROUP_MANAGEMENT_SECTIONS = {
  common: [['グループ名・ルール', '/group-v2/group-rules']],
  google: [['共有家事のGoogle Tasks連携', '/group-v2/google-tasks'], ['共有予定のGoogle表示', '/group-v2/google-calendar']],
  notifications: [['共有家事の通知', '/group-v2/notifications']],
} as const;
type Section = keyof typeof GROUP_MANAGEMENT_SECTIONS;
type Target = typeof GROUP_MANAGEMENT_SECTIONS[Section][number][1];
export function GroupManagementLinks({ section, busy, onSelect }: { section: Section; busy: boolean; onSelect: (target: Target) => void }) {
  return <View>{GROUP_MANAGEMENT_SECTIONS[section].map(([title, target]) => <SettingsRow key={target} title={title} disabled={busy} onPress={() => onSelect(target)} />)}</View>;
}
