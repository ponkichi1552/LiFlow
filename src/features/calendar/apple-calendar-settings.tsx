import { WorkspaceContext } from '../../contexts/workspace-context';
import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { SQLiteDatabase } from 'expo-sqlite';
import { Alert, Linking, View } from 'react-native';
import { SettingsAction, SettingsGroup, SettingsLabel, SettingsStatus } from '../../components/settings-controls';
import { SettingsCheckbox } from '../../components/settings-checkbox';
import { subscribeLocalCalendar } from '../../platform/storage/calendar-events';
import type { AppleCalendar } from '../../platform/apple-calendar/types';
import { appleCalendarRuntime } from '../../platform/apple-calendar/runtime';
export function AppleCalendarSettings({ database }: { database: SQLiteDatabase }) {
  const runtime = appleCalendarRuntime(database);
  const workspace = useContext(WorkspaceContext);
  const group = workspace?.active?.protocol === 2 && workspace.active.userId === workspace.userId ? workspace.active : null;
  const [shared, setShared] = useState(false);
  const [savedTarget, setSavedTarget] = useState<AppleCalendar | null>(null);
  const [selected, setSelected] = useState<AppleCalendar[]>([]);
  const [target, setTarget] = useState<string | null>(null);
  const [options, setOptions] = useState<AppleCalendar[] | null>(null);
  const [connected, setConnected] = useState(false);
  const [connectionIssue, setConnectionIssue] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [conflicts, setConflicts] = useState<{ event_id: string; anchor: string; issue: string; title: string }[]>([]);
  const load = useCallback(async () => {
    if (!runtime) return;
    const c = await runtime.readControl();
    setConnected(c.selected.length > 0);
    setConnectionIssue(await runtime.connectionIssue(c));
    setSavedTarget(c.selected.find((v) => v.id === c.target) ?? null);
    const sharedRuntime = await group?.appleCalendar?.();
    setShared(Boolean((await sharedRuntime?.readControl())?.target));
    setConflicts(await runtime.conflicts());
  }, [runtime, group]);
  useEffect(() => {
    void Promise.resolve()
      .then(load)
      .catch(() => setMessage('接続設定を読み込めませんでした。'));
    return subscribeLocalCalendar(database, (change) => {
      if (change === 'syncStatus' || change === 'appleConnection') void load().catch(() => {});
    });
  }, [load, database]);
  if (!runtime) return null;
  function act(fn: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setMessage('');
    void fn()
      .catch((error) => setMessage(error instanceof Error ? error.message : 'もう一度お試しください。'))
      .finally(() => {
        lock.current = false;
        setBusy(false);
      });
  }
  const choose = () =>
    act(async () => {
      const calendars = await runtime.prepare(),
        c = await runtime.readControl();
      setSelected(c.selected.filter((s) => calendars.some((a) => a.id === s.id && a.source === s.source)));
      setTarget(c.target);
      setOptions(calendars);
    });
  return (
    <SettingsGroup title="Appleカレンダー">
      {options ? (
        <>
          <SettingsStatus>iCloudのアカウントから、読み込むカレンダーを選んでください。</SettingsStatus>
          {options.length === 0 && <SettingsStatus>接続できるカレンダーがありません。</SettingsStatus>}
          {options.map((cal) => {
            const ambiguous = options.some(
              (other) => other.id !== cal.id && other.name === cal.name && other.sourceName === cal.sourceName
            );
            return (
              <SettingsCheckbox
                key={cal.id}
                label={cal.name}
                disabled={ambiguous}
                description={
                  cal.sourceName + (ambiguous ? '・iPhoneで区別できる名前に変更してください' : cal.writable ? '' : '・表示のみ')
                }
                value={selected.some((s) => s.id === cal.id)}
                onValueChange={(on) => {
                  setSelected((old) => (on ? [...old, cal] : old.filter((s) => s.id !== cal.id)));
                  if (!on && target === cal.id) setTarget(null);
                }}
              />
            );
          })}
          {selected.some((s) => s.writable) && (
            <>
              <SettingsLabel>LiFlowの予定の書き出し先</SettingsLabel>
              <SettingsStatus>
                選ぶと、新しい予定はここに追加されます。Google連携済みの予定は元のカレンダーで同期します。
              </SettingsStatus>
              {selected
                .filter((s) => s.writable)
                .map((cal) => (
                  <SettingsCheckbox
                    key={cal.id}
                    label={cal.name}
                    description={cal.sourceName}
                    value={target === cal.id}
                    onValueChange={(on) => setTarget(on ? cal.id : null)}
                  />
                ))}
            </>
          )}
          <SettingsAction
            title="選んだカレンダーを接続"
            intent="primary"
            disabled={busy || !selected.length}
            onPress={() =>
              act(async () => {
                await runtime.configure(selected, target);
                setOptions(null);
                await load();
              })
            }
          />
          <SettingsAction title="キャンセル" onPress={() => setOptions(null)} />
        </>
      ) : (
        <>
          <SettingsAction
            title={connected ? '接続するカレンダーを変更' : 'iCloudのカレンダーを選ぶ'}
            onPress={choose}
            disabled={busy}
          />
          {connected && (
            <SettingsAction
              title="接続を解除"
              intent="destructive"
              disabled={busy}
              onPress={() =>
                act(async () => {
                  await (await group?.appleCalendar?.())?.configure(null);
                  await runtime.configure([], null);
                  await load();
                })
              }
            />
          )}
        </>
      )}
      {group && !options && (savedTarget || shared) && (
        <SettingsCheckbox
          label="共有予定もAppleに書き出す"
          description="グループの予定を選んだカレンダーに表示します。"
          disabled={busy}
          value={shared}
          onValueChange={(on) =>
            act(async () => {
              const groupSync = await group.appleCalendar?.();
              if (!groupSync) throw Error('共有予定の連携を利用できません。');
              await groupSync.configure(on ? savedTarget : null);
              setShared(on);
              if (on) void groupSync.sync().catch(() => setMessage('共有予定を後で再同期します。'));
            })
          }
        />
      )}
      {conflicts.map((row) => (
        <View key={row.event_id + row.anchor}>
          <SettingsStatus>
            {row.title} {row.anchor}　{row.issue}
          </SettingsStatus>
          {!row.anchor && (
            <SettingsAction
              title="LiFlowだけに残す"
              disabled={busy}
              onPress={() =>
                act(async () => {
                  await runtime.keepLocalOnly(row.event_id);
                  await load();
                })
              }
            />
          )}
          {row.issue === 'Apple側で見つかりません。' ? (
            <SettingsAction
              title="LiFlowからも削除"
              intent="destructive"
              disabled={busy}
              onPress={() =>
                Alert.alert('この予定をLiFlowから削除しますか？', row.title, [
                  { text: 'キャンセル', style: 'cancel' },
                  {
                    text: '削除',
                    style: 'destructive',
                    onPress: () =>
                      act(async () => {
                        await runtime.confirmMissing(row.event_id);
                        await load();
                      }),
                  },
                ])
              }
            />
          ) : (
            <>
              <SettingsAction
                title="LiFlow側の内容を使う"
                disabled={busy}
                onPress={() =>
                  act(async () => {
                    await runtime.preferLocal(row.event_id, row.anchor);
                    await load();
                  })
                }
              />
              <SettingsAction
                title="Apple側の内容を使う"
                disabled={busy}
                onPress={() =>
                  act(async () => {
                    await runtime.acceptApple(row.event_id, row.anchor);
                    await load();
                  })
                }
              />
            </>
          )}
        </View>
      ))}
      {connectionIssue && <SettingsStatus>{connectionIssue}</SettingsStatus>}
      {connectionIssue.startsWith('iPhone') && (
        <SettingsAction title="iPhoneの設定を開く" onPress={() => act(() => Linking.openSettings())} />
      )}
      {message && <SettingsStatus>{message}</SettingsStatus>}
    </SettingsGroup>
  );
}
