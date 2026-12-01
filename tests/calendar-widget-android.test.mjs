import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { loadNativeModule } from './helpers/native-module.mjs';

const android = new URL('../modules/liflow-calendar-widget/android/src/main/', import.meta.url);
const read = path => readFileSync(new URL(path, android), 'utf8');

test('Android calendar widget registers a private resizable provider without display settings', () => {
  const manifest = read('AndroidManifest.xml');
  const metadata = read('res/xml/liflow_calendar_widget_info.xml');
  assert.match(manifest, /<receiver\b[^>]*android:name="\.CalendarWidgetProvider"[^>]*android:exported="false"/u);
  assert.match(manifest, /android:resource="@xml\/liflow_calendar_widget_info"/u);
  assert.doesNotMatch(manifest, /CalendarWidgetConfigurationActivity|APPWIDGET_CONFIGURE/u);
  assert.match(manifest, /<activity\b[^>]*android:name="\.CalendarWidgetLaunchActivity"[^>]*android:exported="false"/u);
  assert.doesNotMatch(metadata, /android:configure|reconfigurable/u);
  assert.match(metadata, /android:targetCellHeight="1"/u);
  assert.match(metadata, /android:minResizeHeight="54dp"/u);
  const widgets = JSON.parse(readFileSync(new URL('../app.json', import.meta.url), 'utf8')).expo.plugins
    .find(plugin => Array.isArray(plugin) && plugin[0] === 'expo-widgets')[1].widgets;
  const choreWidget = widgets.find(widget => widget.name === 'NextChoreWidget').android;
  assert.equal(choreWidget.targetCellHeight, 1);
  assert.equal(choreWidget.minHeight, 54);
  assert.match(metadata, /android:resizeMode="horizontal\|vertical"/u);
  assert.doesNotMatch(read('res/layout/liflow_calendar_widget.xml'), /widget_configure|ic_menu_manage/u);
});

test('Android calendar widget publishes dated and expiring snapshots through its own native module', async () => {
  const writes = [];
  const { default: widget } = loadNativeModule('src/platform/widgets/TodayCalendarWidget.android.ts', {
    expo: { requireOptionalNativeModule(name) {
      assert.equal(name, 'LiFlowCalendarWidget');
      return { publish: async payload => writes.push(JSON.parse(payload)) };
    } },
  });
  const timestamp = Date.parse('2026-12-02T00:00:00Z');
  const deadline = timestamp + 900_000;
  const props = { date: '2026-12-02', rows: [{ title: '買い出し', time: '9:00' }], contentUntil: deadline };
  const expired = { rows: [], contentUntil: 0 };
  await widget.updateTimeline([{ date: new Date(timestamp), props }, { date: new Date(deadline), props: expired }]);
  assert.deepEqual(writes[0], [{ timestamp, props }, { timestamp: deadline, props: expired }]);
  await widget.updateSnapshot({ rows: [], accessUntil: 0 });
  assert.deepEqual(writes[1][0].props, { rows: [], accessUntil: 0 });
});
