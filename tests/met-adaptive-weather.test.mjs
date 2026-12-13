import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import test from 'node:test';
import { createDatabase } from './helpers/sqlite.mjs';
import { screenHarness } from './helpers/screen-harness.mjs';
import { fitOpenMeteoSnapshot, validOpenMeteoRain } from '../server/appliance-care-api/src/weather/open-meteo-rain.mjs';
import { forecastDetailDays, splitOpenMeteoDetails, validOpenMeteoDetails } from '../server/appliance-care-api/src/weather/open-meteo-details.mjs';
import { createMetWeatherEvaluator, parseMetForecast } from '../server/appliance-care-api/src/weather/forecast.mjs';
import { parseDetailedMetForecast, retainMetForecastDay, validDetailedMetForecast } from '../server/appliance-care-api/src/weather/forecast-details.mjs';
import { retainJmaForecastDay, selectJmaForecast } from '../server/appliance-care-api/src/weather/jma-forecast.mjs';
import { weatherCacheRevision } from '../server/appliance-care-api/src/weather/regional-store.mjs';
const { MetServerForecastProvider, weatherPlanningIntervals } = await import('../src/features/weather/met-server-provider.ts');
const { dailyWeatherAt, detailedForecastDaysAt, homeForecastAt, homeForecastDetailsAt, homeLaundryRainAt, homeWeeklyForecastAt, weatherDetailsAt } = await import('../src/features/weather/home-forecast.ts');
const { forecastMetricAxes, forecastRainSummary, forecastTemperatureSummary, hourlyForecastSeries, metricChartSamples, metricSampleAt, metricSeries, metricValue, temperatureAxis, weatherLineRuns, windRangeBands } = await import('../src/features/weather/weather-metrics.ts');
const { personalChoreUsesWeather, personalLaundryDryingWindow } = await import('../src/features/weather/chore-weather.ts');
const { searchJapaneseMunicipalities, municipalityWeatherLocation } = await import('../src/features/weather/municipality-search.ts');
const { adaptiveDryingSuitability, placeAdaptiveRounds } = await import('../src/domain/scheduling/adaptive/placement.ts');
const { addDays } = await import('../src/domain/scheduling/local-date.ts');
const repository = await import('../src/platform/storage/repository.ts');
const { peekRegionalWeather, publishRegionalWeatherCache, readRegionalWeatherForDisplay, readRegionalWeatherInside, saveRegionalWeatherInside, subscribeRegionalWeatherCache } = await import('../src/platform/storage/regional-weather.ts');
const { readPersonalAdaptiveContextInside } = await import('../src/platform/storage/repository-adaptive.ts');
const { createPersonalChoreDefinitions } = await import('../src/domain/chores/personal-catalog.ts');
const HOUR = 3_600_000; const start = Date.parse('2026-11-05T00:00:00Z');
const location = municipalityWeatherLocation(searchJapaneseMunicipalities('新宿区')[0], '新宿');

test('weather detail displays one rain probability with its exact window and keeps gaps between multiple windows', t => {
  const metric = 'precipitationProbability';
  const day = '2026-11-05';
  const midnight = Date.parse(`${day}T00:00:00+09:00`);
  const zero = { time: midnight, end: midnight + 6 * HOUR, value: 0 };
  const next = { time: midnight + 12 * HOUR, end: midnight + 18 * HOUR, value: 50 };
  const show = (samples, time) => screenHarness('src/features/weather/weather-metric-graph.tsx', { exportName: 'MetricGraph', props: {
    metric, samples, day, time, forecastTimes: [midnight, midnight + 8 * HOUR, next.time], onSelect() {},
    axis: { bottom: 0, top: 100, ticks: [0, 25, 50, 75, 100] },
  } });
  const single = show([zero], midnight + 8 * HOUR);
  t.after(() => single.unmount());
  assert.match(single.text(), /0%.*00:00〜06:00/u);
  assert.equal(single.nodes().some(node => node.props.testID === `weather-plot-${metric}`), false);
  const multiple = show([zero, next], midnight + 8 * HOUR);
  t.after(() => multiple.unmount());
  assert.equal(multiple.nodes().find(node => node.props.testID === `weather-plot-${metric}`).props.accessibilityValue.text, '08:00、予報なし');
  assert.match(multiple.text(), /100%/u);
});
function forecast(from = '2026-11-05', wet = () => false, days = 7) {
  const stamp = Date.parse(`${from}T00:00:00Z`);
  return parseMetForecast({ properties: { meta: { updated_at: new Date(start).toISOString(), units: { precipitation_amount: 'mm' } },
    timeseries: Array.from({ length: days * 24 }, (_, i) => ({ time: new Date(stamp + i * HOUR).toISOString(), data: {
      next_1_hours: { summary: { symbol_code: wet(i) ? 'rain' : 'clearsky_day' }, details: { precipitation_amount: wet(i) ? 1 : 0 } } } })) } });
}
function cache(value = forecast(), stamp = start) {
  const row = { schemaVersion: 1, regionId: location.municipalityId, fetchedAt: new Date(stamp).toISOString(), checkedAt: new Date(stamp).toISOString(),
    expiresAt: new Date(stamp + HOUR).toISOString(), lastModified: new Date(stamp).toUTCString(), forecast: value };
  return { ...row, revision: weatherCacheRevision(row) };
}

test('weather graph taps choose an hour without consuming horizontal or vertical drags', t => {
  const day = '2026-11-05';
  const midnight = Date.parse(day + 'T00:00:00+09:00');
  const times = Array.from({ length: 24 }, (_, i) => midnight + i * HOUR);
  for (const platform of ['ios', 'android', 'web']) {
    const selected = [];
    const ui = screenHarness('src/features/weather/weather-metric-graph.tsx', {
      exportName: 'MetricGraph', platform, props: {
        metric: 'air_temperature', samples: times.map((time, i) => ({ time, value: 8 + i / 2 })), day, time: times[9],
        forecastTimes: times, onSelect: value => selected.push(value),
      },
    });
    t.after(() => ui.unmount());
    const plot = ui.nodes().find(node => node.props.testID === 'weather-plot-air_temperature');
    assert.equal(plot.type, 'View');
    const handlers = plot.props;
    assert.equal(handlers.onStartShouldSetResponder, undefined);
    assert.equal(handlers.onPress, undefined);
    handlers.onLayout({ nativeEvent: { layout: { width: 300 } } });
    const event = (x, y = 42) => ({ nativeEvent: {
      identifier: 2, touches: [{}], locationX: x, pageX: 400 + x, pageY: 50 + y,
      offsetX: x, pointerId: 2, isPrimary: true, button: 0,
    } });
    const [down, move, up, cancel] = platform === 'web'
      ? [handlers.onPointerDown, handlers.onPointerMove, handlers.onPointerUp, handlers.onPointerCancel]
      : [handlers.onTouchStart, handlers.onTouchMove, handlers.onTouchEnd, handlers.onTouchCancel];
    down(event(150));
    move(event(152));
    up(event(153));
    assert.deepEqual(selected, [times[12]], 'a stationary tap with slight finger jitter selects noon');
    down(event(240));
    up(event(50));
    down(event(240));
    move(event(190));
    up(event(240));
    down(event(120));
    move(event(120, 95));
    up(event(120, 95));
    down(event(120));
    cancel();
    up(event(120));
    assert.deepEqual(selected, [times[12]], 'horizontal or vertical motion and cancellation retain the selected hour');
    handlers.onAccessibilityAction({ nativeEvent: { actionName: 'increment' } });
    assert.deepEqual(selected, [times[12], times[10]]);
  }
});

function dayScroll(ui, panel) {
  return ui.nodes().find(node => node.type === 'ScrollView' && node.props.testID === `weather-swipe-${panel}`)?.props;
}

function scrollOffset(x, y = 0) {
  return { nativeEvent: { contentOffset: { x, y } } };
}

function dragDay(scroll, dx) {
  const x = Math.max(0, Math.min(scroll.contentContainerStyle.paddingLeft + scroll.contentContainerStyle.paddingRight, scroll.contentOffset.x - dx));
  scroll.onScrollBeginDrag();
  scroll.onScroll(scrollOffset(x));
  scroll.onScrollEndDrag(scrollOffset(x));
  scroll.onMomentumScrollEnd(scrollOffset(x));
}

function hourStripControls(ui) {
  const strip = ui.nodes().find(node => node.props.testID === 'weather-hour-strip');
  const gesture = strip.props.simultaneousWith;
  const end = 1180;
  strip.props.onLayout({ nativeEvent: { layout: { width: 320 } } });
  strip.props.onContentSizeChange(1500, 72);
  return {
    strip, gesture, end,
    scrollTo(x) { strip.props.onScroll(scrollOffset(x)); },
    start(numberOfTouches = 1) {
      if (numberOfTouches === 1) gesture.onBegin({ absoluteX: 200, absoluteY: 100 });
      gesture.onTouchesDown({ numberOfTouches });
    },
    release(dx = -80, dy = 0, canceled = false) {
      gesture.onDeactivate({ absoluteX: 200 + dx, absoluteY: 100 + dy, translationX: 0, translationY: 0, canceled });
    },
  };
}

for (const platform of ['ios', 'android']) {
  test(`${platform} the forecast hour strip shares midnight data and turns to 00:00 only on a further swipe from the end`, async t => {
    const midnight = Date.parse('2026-11-06T00:00:00+09:00');
    const weather = forecast(undefined, i => i === 15);
    weather.points = [{ time: midnight - HOUR, details: { air_temperature: 17, apparent_air_temperature: 16 } },
      { time: midnight, details: { air_temperature: 13, apparent_air_temperature: 10 } }];
    const ui = screenHarness('src/features/weather/weather-forecast-screen.tsx', { exportName: 'WeatherForecastScreen', platform,
      props: { cache: cache(weather), now: start, region: '新宿区', onBack() {} } });
    t.after(() => ui.unmount());
    const hour = prefix => ui.nodes().find(node => node.props.accessibilityRole === 'button' && node.props.accessibilityLabel?.startsWith(prefix));
    const plot = metric => ui.nodes().find(node => node.props.testID === 'weather-plot-' + metric).props.accessibilityValue.text;
    const atEnd = () => { const c = hourStripControls(ui); c.scrollTo(c.end); return c; };
    const controls = hourStripControls(ui);
    const moves = [];
    controls.strip.props.ref.current = { scrollTo: value => moves.push(value) };
    const closingLabel = hour('24:00').props.accessibilityLabel;
    assert.match(closingLabel, /24:00、雨、13度/u);
    await ui.press(closingLabel);
    hour('24:00').props.onLayout({ nativeEvent: { layout: { x: 1440, width: 60 } } });
    assert.deepEqual(moves.at(-1), { x: controls.end, animated: false }, 'revealing the time leaves earlier hours visible to the left');
    assert.equal(plot('air_temperature'), '24:00、13℃');
    assert.equal(plot('precipitationAmount'), '24:00、予報なし', 'the next day’s one-hour accumulation stays on the next day');
    await ui.press('体感温度');
    assert.match(hour('24:00').props.accessibilityLabel, /体感温度10度/u);
    assert.equal(plot('apparent_air_temperature'), '24:00、10℃');
    await ui.press(hour('23:00').props.accessibilityLabel);
    controls.scrollTo(100); controls.start(); controls.scrollTo(controls.end); controls.release(-310);
    controls.start(); controls.release(-12);
    controls.start(); controls.release(-40, 70);
    controls.start(); controls.release(90);
    controls.start(); controls.release(-90, 0, true);
    controls.start(); controls.start(2); controls.release(-90);
    await ui.flush();
    assert.match(ui.text(), /11月5日（木）の天気/u);
    assert.equal(plot('apparent_air_temperature'), '23:00、16℃');
    controls.start(); controls.release(); controls.release();
    await ui.flush();
    assert.match(ui.text(), /11月6日（金）の天気/u);
    assert.equal(hour('00:00').props.accessibilityState.selected, true);
    assert.equal(hour('00:00').props.accessibilityLabel, '00:00、雨、体感温度10度');
    assert.equal(plot('precipitationAmount'), '00:00〜01:00、1 mm');

    const action = hour('24:00').props;
    assert.ok(action.accessibilityActions.some(item => item.name === 'nextDay'));
    action.onAccessibilityAction({ nativeEvent: { actionName: 'nextDay' } });
    await ui.flush();
    assert.match(ui.text(), /11月7日（土）の天気/u);
    assert.equal(hour('00:00').props.accessibilityState.selected, true);
    const lastDay = detailedForecastDaysAt(cache(weather), start).days.at(-1).date;
    await ui.press(hour('11月' + Number(lastDay.slice(-2)) + '日').props.accessibilityLabel);
    const last = atEnd();
    assert.equal(last.gesture.enabled, false);
    assert.equal(hour('24:00'), undefined, 'no reading exists at the far boundary of this forecast');
    last.start(); last.release(); await ui.flush();
    assert.match(last.strip.props.accessibilityLabel, new RegExp('11月' + Number(lastDay.slice(-2)) + '日'));
    assert.match(ui.text(), new RegExp('11月' + Number(lastDay.slice(-2)) + '日.*の天気'));
  });
}

test('weather swipes turn one day from a forecast panel while keeping it at the same reading position', async t => {
  let nativeX;
  const ui = screenHarness('src/features/weather/weather-forecast-screen.tsx', { exportName: 'WeatherForecastScreen', platform: 'ios',
    nativeScrollOffset: () => nativeX, props: { cache: cache(), now: start, region: '新宿区', onBack: () => { backs++; } } });
  t.after(() => ui.unmount());
  let backs = 0;
  const node = id => ui.nodes().find(row => row.props.testID === id);
  const vertical = ui.nodes().find(row => row.type === 'ScrollView' && row.props.onScrollBeginDrag);
  const panel = () => dayScroll(ui, 'precipitationAmount');
  const layoutAt = (id, y, height = 40) => node(id).props.onLayout({ nativeEvent: { layout: { x: 0, y, width: 300, height } } });
  const jumps = [];
  vertical.props.ref.current = { scrollTo: options => jumps.push(options) };
  layoutAt('home-forecast-details', 20);
  layoutAt('weather-day-content', 60);
  layoutAt('weather-day-section-days', 0, 80);
  layoutAt('weather-day-section-precipitationAmount', 350);
  vertical.props.onScroll({ nativeEvent: { contentOffset: { x: 0, y: 445 } } });
  await ui.flush();
  assert.match(ui.text(), /11月5日（木）の天気/u);
  assert.equal(panel().horizontal, true);
  assert.equal(panel().directionalLockEnabled, true);
  assert.equal(panel().bounces, false);
  assert.equal(panel().contentContainerStyle.paddingLeft, 0, 'the first day cannot scroll toward the past');
  const pin = () => node('weather-swipe-precipitationAmount').children[0].props.style[1].transform[0].translateX;
  const visibleShift = x => {
    nativeX = x;
    ui.render();
    return pin() + panel().contentOffset.x - x;
  };
  assert.equal(visibleShift(0), 0);
  assert.equal(visibleShift(56), 0, 'the old chart stays fully visible even at the largest native scroll offset');
  nativeX = undefined;
  const centerings = [];
  panel().ref.current = { scrollTo: position => centerings.push(position) };
  panel().onContentSizeChange();
  assert.deepEqual(centerings, [{ x: 0, animated: false }]);
  dragDay(panel(), 120);
  dragDay(panel(), -14);
  assert.deepEqual(centerings.at(-1), { x: 0, animated: false }, 'a short drag recenters the panel');
  panel().onScrollEndDrag(scrollOffset(0, 140));
  await ui.flush();
  assert.match(ui.text(), /11月5日（木）の天気/u, 'edge, vertical and short drags do not change days');
  dragDay(panel(), -120);
  await ui.flush();
  layoutAt('weather-day-section-precipitationAmount', 290);
  assert.deepEqual(jumps, [{ y: 385, animated: false }]);
  assert.match(ui.text(), /11月6日（金）の天気/u);
  assert.match(node('weather-plot-precipitationAmount').props.accessibilityValue.text, /^09:00〜10:00、/u);
  for (const strip of [node('weather-hour-strip'), node('weather-date-strip')]) {
    assert.equal(strip.props.horizontal, true);
    assert.ok(!ui.nodes().some(row => row.type === 'ScrollView' && row.props.testID?.startsWith('weather-swipe-')
      && ui.nodes(row.children).includes(strip)), 'the horizontal lists have no day-swipe recognizer');
  }
  assert.equal(panel().contentOffset.x, panel().contentContainerStyle.paddingLeft);
  assert.equal(pin(), 0, 'an interior date starts with its native scroll offset already centered');
  assert.equal(visibleShift(0), 0, 'a backward drag does not expose an empty gutter');
  panel().onScroll(scrollOffset(0));
  await new Promise(resolve => setTimeout(resolve, 160));
  await ui.flush();
  assert.match(ui.text(), /11月5日（木）の天気/u, 'wheel scrolling without touch-drag events also turns the day');
  assert.equal(backs, 0);
  await ui.press('ホームに戻る');
  assert.equal(backs, 1);
});

test('weather detail slides only for a selected new date, in its direction, and respects reduced motion', async t => {
  const snapshot = forecast();
  snapshot.points = Array.from({ length: 72 }, (_, hour) => ({ time: start + hour * HOUR, details: { air_temperature: 17 } }));
  for (const reduced of [false, true]) {
    const transitions = [];
    const offset = { value: 0, get() { return this.value; }, set(value) { this.value = value; } };
    const ui = screenHarness('src/features/weather/weather-forecast-screen.tsx', {
      exportName: 'WeatherForecastScreen', effectDependencies: true, effect: callback => callback(), layoutEffect: callback => callback(),
      props: { cache: cache(snapshot), now: start, region: '新宿区', onBack() {} },
      mocks: { 'react-native-reanimated': {
        __esModule: true, default: { View: 'AnimatedView' }, ReduceMotion: { System: 'system' },
        useSharedValue: () => offset, useAnimatedStyle: read => read(), useReducedMotion: () => reduced,
        useAnimatedRef: () => ({ current: null }), useScrollOffset: (_ref, initial) => initial,
        Easing: { cubic: x => x ** 3, out: ease => x => 1 - ease(1 - x) },
        withTiming(to, options) {
          transitions.push([offset.get(), to, options.reduceMotion]);
          assert.ok(options.duration <= 170 && options.easing(0.5) > 0.5, 'one short easing curve slows as the new day settles');
          return to;
        },
      } },
    });
    t.after(() => ui.unmount());
    const node = id => ui.nodes().find(row => row.props.testID === id);
    const tapDay = async prefix => {
      const label = ui.nodes().find(row => row.props.accessibilityLabel?.startsWith(prefix))?.props.accessibilityLabel;
      assert.ok(label, 'The requested date is available.');
      await ui.press(label);
    };
    const swipe = async dx => {
      dragDay(dayScroll(ui, 'air_temperature'), dx);
      await ui.flush();
    };
    const hasTemperatureIcon = () => ui.nodes().some(row => row.type === 'SymbolView'
      && row.props.name?.ios === 'thermometer.medium' && row.props.name?.android === 'thermostat');
    assert.ok(hasTemperatureIcon());
    await swipe(120);
    await tapDay('11月5日');
    await ui.press('体感温度');
    assert.ok(hasTemperatureIcon(), 'The selected temperature metric retains the thermometer.');
    node('weather-plot-apparent_air_temperature').props.onAccessibilityAction({ nativeEvent: { actionName: 'increment' } });
    await ui.flush();
    assert.deepEqual(transitions, [], 'Mount, the first-day boundary, temperature, and time changes stay still.');
    await swipe(-120);
    await tapDay('11月7日');
    await tapDay('11月6日');
    await swipe(120);
    assert.deepEqual(transitions, reduced ? [] : [[16, 0, 'system'], [16, 0, 'system'], [-16, 0, 'system'], [-16, 0, 'system']]);
    if (!reduced) {
      offset.set(16);
      ui.render();
      const incoming = node('weather-day-section-air_temperature').props.style[1];
      assert.deepEqual(incoming, { transform: [{ translateX: 16 }], opacity: 0.84 });
      assert.deepEqual(node('weather-day-section-summary').props.style[1], incoming);
      assert.equal(node('weather-day-section-days').props.style[1], false, 'the date strip does not slide or fade');
      offset.set(0);
    }
    assert.match(node('weather-plot-apparent_air_temperature').props.accessibilityValue.text, /^10:00、/u);
    const hours = hourStripControls(ui);
    hours.scrollTo(hours.end); hours.start(); hours.release();
    await ui.flush();
    assert.match(ui.text(), /11月6日（金）の天気/u);
    assert.match(node('weather-plot-apparent_air_temperature').props.accessibilityValue.text, /^00:00、/u);
    assert.deepEqual(transitions.slice(4), reduced ? [] : [[16, 0, 'system']], 'advancing from the hour strip uses the same single forward animation');
  }
});

test('weather day swipes retain a selected clock time through missing readings and days', async t => {
  const at = (day, hour) => Date.parse(`2026-11-${day}T${hour}:00:00+09:00`);
  const observations = [[5, '09', 10], [5, '14', 18], [6, '12', 20], [6, '15', 21], [8, '14', 23]];
  const weather = { ...forecast(), points: observations.map(([day, hour, air_temperature]) => ({ time: at(`0${day}`, hour), details: { air_temperature } })),
    intervals: [{ start: at('06', '12'), end: at('06', '18'), symbol: 'partlycloudy_day', precipitationMm: null, precipitationProbability: null }] };
  const ui = screenHarness('src/features/weather/weather-forecast-screen.tsx', { exportName: 'WeatherForecastScreen', platform: 'ios',
    props: { cache: cache(weather), now: start, region: '新宿区', onBack() {} } });
  t.after(() => ui.unmount());
  const node = id => ui.nodes().find(row => row.props.testID === id);
  const temperature = () => node('weather-plot-air_temperature')?.props.accessibilityValue.text;
  const selectedHour = () => ui.nodes().find(row => row.props.accessibilityState?.selected && row.props.accessibilityLabel?.startsWith('14:00'));
  const swipe = async dx => {
    assert.equal(node('weather-date-strip').props.horizontal, true);
    assert.equal(dayScroll(ui, 'days'), undefined);
    const panel = dayScroll(ui, 'air_temperature') ?? dayScroll(ui, 'unavailable');
    dragDay(panel, dx);
    await ui.flush();
  };
  const tapDay = async date => {
    const button = ui.nodes().find(row => row.props.accessibilityRole === 'button' && row.props.accessibilityLabel?.startsWith(date));
    assert.ok(button, `Expected a date button for ${date}`);
    await ui.press(button.props.accessibilityLabel);
  };

  await ui.press('14:00、18度');
  assert.equal(temperature(), '14:00、18℃');
  await swipe(-120);
  assert.equal(temperature(), '14:00、予報なし');
  assert.equal(selectedHour()?.props.accessibilityLabel, '14:00、晴れ時々くもり、12:00〜18:00の予報');
  await swipe(-120);
  assert.match(ui.text(), /14:00の予報はありません/u);
  await swipe(-120);
  assert.equal(temperature(), '14:00、23℃');
  await swipe(120);
  await swipe(120);
  await swipe(120);
  assert.equal(temperature(), '14:00、18℃');

  await tapDay('11月6日');
  assert.equal(temperature(), '14:00、予報なし');
  assert.equal(selectedHour()?.props.accessibilityLabel, '14:00、晴れ時々くもり、12:00〜18:00の予報');
  await tapDay('11月8日');
  assert.equal(temperature(), '14:00、23℃');
  await swipe(120);
  assert.match(ui.text(), /14:00の予報はありません/u);
  await tapDay('11月5日');
  assert.equal(temperature(), '14:00、18℃');
});
function geometry(date, days) {
  return Array.from({ length: days }, (_, i) => {
    const d = addDays(date, i); const s = Date.parse(`${d}T00:00:00Z`);
    return { date: d, bounds: { start: s, end: s + 24 * HOUR }, allowed: [{ start: s + 9 * HOUR, end: s + 12 * HOUR }], holiday: true,
      heavyLimit: 2, normalLimit: 2 };
  });
}
function place(value, changes = {}) {
  return placeAdaptiveRounds({ today: '2026-11-05', now: start, tasks: [{ id: 'round', choreId: 'laundry', baseDate: '2026-11-10',
    periodDays: 8, minutes: 30, load: 'normal', fixedDaily: false, purpose: 'nextRound', weatherSensitive: true, ...changes }],
  days: geometry('2026-11-05', 12), busy: [], fixedLoads: [], holidaysConfigured: false, weatherForecast: value })[0];
}
test('adaptive weather placement evaluates actual work intervals and moves a wet-window laundry date while leaving indoor and fixed-daily work alone', () => {
  const value = forecast('2026-11-09', i => i >= 24 && i < 48);
  const outdoor = place(value); assert.notEqual(outdoor.recommendedDate, '2026-11-10'); assert.ok(outdoor.slot);
  const noWindow = place(value, { periodDays: 7 }); assert.notEqual(noWindow.recommendedDate, '2026-11-10'); assert.ok(noWindow.slot);
  assert.equal(place(value, { weatherSensitive: false }).recommendedDate, '2026-11-10');
  assert.equal(place(value, { fixedDaily: true, periodDays: 1 }).recommendedDate, '2026-11-10');
  const laterDry = place(forecast('2026-11-09', i => i === 33));
  assert.equal(laterDry.recommendedDate, '2026-11-10'); assert.equal(laterDry.slot.start, Date.parse('2026-11-10T10:00:00Z'));
  const allWet = place(forecast('2026-11-05', () => true, 12)); assert.equal(allWet.recommendedDate, '2026-11-10'); assert.equal(allWet.slot, null);
});
test('laundry checks the weather after washing for the full drying window and still reserves only the work time', () => {
  const light = { minutes: 240, allowsIndoor: false };
  const thick = { minutes: 360, allowsIndoor: false };
  const noonRain = forecast('2026-11-09', hour => hour === 36);
  const laterRain = forecast('2026-11-09', hour => hour === 38);
  assert.equal(place(noonRain).recommendedDate, '2026-11-10', 'the work-only window misses the rain');
  assert.notEqual(place(noonRain, { outdoorDrying: light }).recommendedDate, '2026-11-10');
  const lightPlan = place(laterRain, { outdoorDrying: light });
  assert.equal(lightPlan.recommendedDate, '2026-11-10');
  assert.equal(lightPlan.slot.end - lightPlan.slot.start, 30 * 60_000);
  assert.notEqual(place(laterRain, { outdoorDrying: thick }).recommendedDate, '2026-11-10');
  const rainDuringWork = place(forecast('2026-11-09', hour => hour === 33), { outdoorDrying: light });
  assert.equal(rainDuringWork.slot.end, Date.parse('2026-11-10T10:00:00Z'), 'start washing during the last part of a shower if the drying window is clear');
});

test('an opted-in holiday within a laundry window does not take precedence over drying conditions', () => {
  const task = { id: 'round', choreId: 'laundry', baseDate: '2026-11-10', periodDays: 8, minutes: 30,
    load: 'normal', fixedDaily: false, purpose: 'nextRound', weatherSensitive: true,
    outdoorDrying: { minutes: 240, allowsIndoor: true }, preferHolidayWithinWindow: true };
  const days = geometry('2026-11-05', 12).map(day => ({ ...day, holiday: day.date === '2026-11-11' }));
  const input = { days, tasks: [task], today: '2026-11-05', now: start, busy: [], fixedLoads: [], holidaysConfigured: true };
  const [dry] = placeAdaptiveRounds({ ...input, weatherForecast: forecast('2026-11-09') });
  assert.equal(dry.recommendedDate, '2026-11-11');
  const [rain] = placeAdaptiveRounds({ ...input,
    weatherForecast: forecast('2026-11-09', hour => hour >= 57 && hour <= 63) });
  assert.equal(rain.recommendedDate, '2026-11-10');
  assert.deepEqual(rain.displayedWindow, dry.displayedWindow);
});

test('nearby laundry recovery respects both calendar conflicts and rain throughout drying', () => {
  const weatherForecast = forecast('2026-11-05', hour => hour >= 72 && hour < 168, 12);
  const busy = [{ start: Date.parse('2026-11-12T09:00:00Z'), end: Date.parse('2026-11-12T12:00:00Z') }];
  const task = { id: 'round', choreId: 'laundry', baseDate: '2026-11-10', periodDays: 7, minutes: 30,
    load: 'normal', fixedDaily: false, purpose: 'nextRound', weatherSensitive: true, outdoorDrying: { minutes: 360, allowsIndoor: false } };
  const input = { days: geometry('2026-11-05', 12), today: '2026-11-05', now: start, busy, fixedLoads: [],
    holidaysConfigured: false, weatherForecast };
  assert.equal(placeAdaptiveRounds({ ...input, tasks: [task] })[0].slot, null);
  const [plan] = placeAdaptiveRounds({ ...input, tasks: [{ ...task, searchNearbyIfBlocked: true }] });
  assert.equal(plan.recommendedDate, '2026-11-13');
  assert.equal(plan.originalBaseDate, '2026-11-10');
  assert.equal(plan.displayedWindow, null);
  assert.equal(plan.slot.end - plan.slot.start, 30 * 60_000);
  assert.equal(adaptiveDryingSuitability(createMetWeatherEvaluator(weatherForecast), plan.slot, task.outdoorDrying), true);
});

test('drying tolerates missing forecasts without treating forecast rain as clear and permits the indoor option', () => {
  const outdoorDrying = { minutes: 240, allowsIndoor: false };
  const slot = { start: Date.parse('2026-11-10T09:00:00Z'), end: Date.parse('2026-11-10T09:30:00Z') };
  const withoutHour = value => ({ ...value, intervals: value.intervals.filter(row => row.start !== Date.parse('2026-11-10T11:00:00Z')) });
  assert.equal(adaptiveDryingSuitability(createMetWeatherEvaluator(withoutHour(forecast('2026-11-09'))), slot, outdoorDrying), null);
  assert.equal(adaptiveDryingSuitability(createMetWeatherEvaluator(withoutHour(forecast('2026-11-09', hour => hour === 36))), slot, outdoorDrying), false);
  const allWet = forecast('2026-11-05', () => true, 12);
  assert.equal(place(allWet, { outdoorDrying }).slot, null);
  assert.ok(place(allWet, { outdoorDrying: { ...outdoorDrying, allowsIndoor: true } }).slot);
  const definitions = createPersonalChoreDefinitions(repository.LOCAL_HOUSEHOLD_ID);
  const chore = id => definitions.find(row => row.personalRecipeId === id);
  assert.equal(personalLaundryDryingWindow(chore('liflow-catalog-6.007')).minutes, 240);
  assert.equal(personalLaundryDryingWindow(chore('liflow-catalog-6.021')).minutes, 360);
  assert.equal(personalLaundryDryingWindow(chore('liflow-catalog-6.011')), undefined);
  assert.equal(personalLaundryDryingWindow({ ...chore('liflow-catalog-6.007'), laundryDryingPreference: 'indoors' }), undefined);
});

test('weather gaps do not make a normal chore unplaceable and automatic weather changes preserve today tomorrow and overdue rounds', () => {
  const value = forecast('2026-11-05', () => true, 1);
  const unknown = place(value); assert.equal(unknown.recommendedDate, '2026-11-10'); assert.ok(unknown.slot);
  for (const date of ['2026-11-04', '2026-11-05', '2026-11-06']) {
    const previous = { id: 'round', originalBaseDate: date, placedBaseDate: date, recommendedDate: date, basicWindow: null, displayedWindow: null, slot: null, fallback: true };
    assert.deepEqual(place(value, { baseDate: date, previous, purpose: 'automatic' }), previous);
  }
  assert.equal(personalChoreUsesWeather({ personalRecipeId: 'liflow-catalog-6.007', personalSchedulingKind: 'seasonal' }), false);
  assert.equal(personalChoreUsesWeather({ personalRecipeId: 'liflow-catalog-6.007', laundryDryingPreference: 'indoors' }), false);
  assert.equal(personalChoreUsesWeather({ personalRecipeId: 'liflow-catalog-6.032' }), false, 'filter cleaning is indoor equipment work');
});
test('a Japanese forecast evaluates a Honolulu civil-day slot by its actual instants without relabelling either date', async () => {
  const { prepareAdaptivePlacementInput } = await import('../src/features/planner/adaptive-input.ts');
  const value = forecast('2026-11-09', i => i >= 24 && i < 36);
  const run = timeZone => {
    const input = prepareAdaptivePlacementInput({ from: '2026-11-09', through: '2026-11-11', timeZone,
      preferences: { restDays: [], heavyLimit: 2, normalLimit: 2, dayOverrides: [], allowedBands: Array.from({ length: 7 }, (_, n) => ({ weekday: n + 1, startMinute: 540, endMinute: 720 })) },
      events: [], exceptions: [], fingerprint: JSON.stringify });
    return placeAdaptiveRounds({ ...input, today: '2026-11-05', now: start, weatherForecast: value, fixedLoads: [],
      tasks: [{ id: 'round', choreId: 'laundry', baseDate: '2026-11-10', periodDays: 8, minutes: 30, load: 'normal', fixedDaily: false, purpose: 'nextRound', weatherSensitive: true }] })[0];
  };
  const own = run('Pacific/Honolulu'); assert.equal(own.recommendedDate, '2026-11-10');
  assert.equal(own.slot.start, Date.parse('2026-11-10T19:00:00Z'));
  assert.notEqual(run('Asia/Tokyo').recommendedDate, '2026-11-10');
});
test('mobile MET server provider coalesces conditional reads keeps cache through failures and rejects foreign region responses', async () => {
  let stamp = start; const old = cache(); let requests = 0; const inits = [];
  const provider = new MetServerForecastProvider({ baseUrl: 'https://weather.liflow.invalid', now: () => stamp,
    fetcher: async (_url, init) => { requests++; inits.push(init); return new Response(null, { status: 304 }); } });
  const values = await Promise.all(Array.from({ length: 50 }, () => provider.refresh(location, old)));
  assert.equal(requests, 1);
  for (const value of values) assert.deepEqual(value, old);
  assert.equal(inits[0].headers['If-None-Match'], `"${old.revision}"`);
  stamp += 60_000; await provider.refresh(location, old); assert.equal(requests, 1);
  const foreign = new MetServerForecastProvider({ baseUrl: 'https://weather.liflow.invalid', fetcher: async () => new Response(JSON.stringify({ ...old, regionId: 'foreign' })) });
  assert.deepEqual(await foreign.refresh(location, old), old);
  const closed = new MetServerForecastProvider({ baseUrl: 'http://weather.liflow.invalid', fetcher: async () => { throw new Error('should not run'); } });
  assert.deepEqual(await closed.refresh(location, old), old);
});
test('mobile weather deadline keeps saved data when HTTP ignores abort and prevents late JSON from replacing it', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: start });
  const old = cache(); let resolve; let jsonCalls = 0;
  const provider = new MetServerForecastProvider({ baseUrl: 'https://weather.liflow.invalid', fetcher: () => new Promise(done => { resolve = done; }) });
  const run = provider.refresh(location, old); await Promise.resolve(); t.mock.timers.tick(15_000);
  assert.deepEqual(await run, old);
  resolve({ status: 200, headers: new Headers(), json: async () => { jsonCalls++; return cache(); } });
  await new Promise(done => setImmediate(done)); assert.equal(jsonCalls, 0);
});
async function fixture(t, includeLaundry = true) {
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const h = createDatabase(); t.after(() => h.connection.close()); await repository.initializeLocalDatabase(h.database);
  const chores = createPersonalChoreDefinitions(repository.LOCAL_HOUSEHOLD_ID);
  const selected = chores.filter(chore => chore.id === 'liflow-catalog-6.001' || includeLaundry && chore.id === 'liflow-catalog-6.008');
  await repository.completeFirstSetup(h.database, { frequencyMode: 'balanced', restDays: [1, 2, 3, 4, 5, 6, 7], enabledChoreIds: selected.map(chore => chore.id), previousDates: {}, weatherLocation: location });
  return { ...h, snapshot: () => repository.loadPlannerSnapshot(h.database), plans: () => h.connection.prepare('SELECT * FROM personal_adaptive_plans ORDER BY chore_id,round_id,revision').all(),
    context: () => readPersonalAdaptiveContextInside(h.database, { householdId: repository.LOCAL_HOUSEHOLD_ID, memberId: repository.LOCAL_MEMBER_ID, now: new Date(), timeZone: 'Asia/Tokyo' }) };
}
test('home forecast uses the shortest current interval and never substitutes past or expired measurements', () => {
  const value = forecast();
  value.intervals = [
    { start, end: start + 6 * HOUR, precipitationMm: 2, precipitationProbability: 60, symbol: 'rain' },
    { start, end: start + HOUR, precipitationMm: 0, precipitationProbability: null, symbol: 'partlycloudy_day' },
    { start: start + 6 * HOUR, end: start + 7 * HOUR, precipitationMm: null, precipitationProbability: null, symbol: null },
    { start: start + 73 * HOUR, end: start + 74 * HOUR, precipitationMm: 0, precipitationProbability: 0, symbol: 'clearsky_day' },
  ];
  const cached = cache(value);
  assert.deepEqual(homeForecastAt(cached, start + 60_000), { forecast: { condition: '晴れ時々くもり', probability: null, night: false }, backdrop: 'overcast', next: start + HOUR });
  assert.deepEqual(homeForecastAt(cached, start + HOUR)?.forecast, { condition: '雨', probability: null, night: false });
  assert.equal(homeForecastAt(cached, start + 6 * HOUR)?.forecast, null);
  assert.equal(homeForecastAt(cached, start + 73 * HOUR), null);
});
test('the laundry rain notice uses the start of the hourly rain window in Japanese time', () => {
  const cached = cache(forecast('2026-11-05', index => index >= 6 && index < 8 || index === 15));
  assert.deepEqual(homeLaundryRainAt(cached, start + HOUR), { date: '2026-11-05', text: '15時ごろから雨予報', next: start + 6 * HOUR });
  assert.equal(homeLaundryRainAt(cached, start + 6 * HOUR), null, 'ongoing and tomorrow rain do not become a new rain start today');
  cached.metAvailable = false;
  cached.openMeteo = { regionId: cached.regionId, issued: start, checked: start, from: start, values: [],
    details: { issued: start, checked: start, from: start, length: 6,
      series: { precipitationMm: [0, 0, 0, 0, 0, 0.5] }, conditions: 'sssssr' } };
  assert.deepEqual(homeLaundryRainAt(cached, start + HOUR), { date: '2026-11-05', text: '13時ごろから雨予報', next: start + 4 * HOUR });
  assert.equal(homeLaundryRainAt(cached, start + 7 * HOUR), null, 'expired forecasts are not used');
});
test('home shows the rain time only for its scheduled, unfinished outdoor laundry', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: start + HOUR });
  const date = '2026-11-05';
  const h = createDatabase(); t.after(() => h.connection.close());
  await repository.initializeLocalDatabase(h.database);
  const base = await repository.loadPlannerSnapshot(h.database, date);
  const names = ['洗濯', '室内干しの洗濯', '洗濯機のお手入れ', 'シーツの洗濯', 'タオルの洗濯'];
  const chores = names.map((name, i) => ({ ...base.chores[0], id: `chore-${i}`, enabled: true, name,
    laundryDryingPreference: i === 1 ? 'indoors' : undefined }));
  const entries = chores.map((chore, i) => ({ id: `entry-${i}`, choreId: chore.id, householdId: chore.householdId,
    suggestedDate: i === 4 ? addDays(date, 1) : date, cycleBaseDate: date, windowStart: date, windowEnd: addDays(date, 1),
    assignedMemberIds: [], status: 'inWindow' }));
  const snapshot = { ...base, today: date, chores, scheduleEntries: entries, completions: [{ id: 'done', choreId: chores[3].id,
    scheduleEntryId: entries[3].id, householdId: chores[3].householdId, outcome: 'completed', scheduledDate: date, completedLocalDate: date,
    completedAt: new Date(start).toISOString() }], settings: { ...base.settings, setupCompleted: true, weatherLocation: location } };
  publishRegionalWeatherCache(h.database, cache(forecast(date, index => index === 6)));
  const screen = screenHarness('src/app/(tabs)/index.tsx', { database: h.database, snapshot: () => snapshot, mocks: {
    'expo-sqlite/kv-store': { __esModule: true, default: { getItemSync: key => key === 'liflow.home.show-weather.v1' ? 'week' : null } },
  } });
  t.after(() => screen.unmount());
  const notice = '15時ごろから雨予報';
  assert.equal(screen.text().split(notice).length - 1, 1);
  assert.ok(screen.button('洗濯の説明を開く').props.accessibilityHint.includes(notice));
  for (const name of names.slice(1)) assert.ok(!screen.button(name + 'の説明を開く').props.accessibilityHint.includes(notice));
});
test('home weather decoration uses current forecast periods and stops when they expire', () => {
  const now = Date.parse('2026-11-05T21:00:00+09:00');
  const value = forecast();
  value.generatedAt = new Date(now).toISOString();
  value.intervals = [
    { start: now, end: now + HOUR, precipitationMm: 0, precipitationProbability: null, symbol: 'clearsky_night' },
    { start: now + HOUR, end: now + 2 * HOUR, precipitationMm: 2, precipitationProbability: null, symbol: 'rain' },
  ];
  const cached = cache(value, now);
  const daily = { date: '2026-11-05', code: '140010', name: '東部', icon: '302', text: '雨のち晴れ' };
  cached.jma = { office: '140000', weekly: null, short: { issued: now, temperature: [], rain: [], weather: [daily] } };
  assert.equal(homeForecastAt(cached, now).backdrop, 'clear-night');
  assert.equal(homeForecastAt(cached, now).forecast.night, true);
  assert.equal(homeForecastAt(cached, now).next, now + HOUR);
  assert.equal(homeForecastAt(cached, now + HOUR).backdrop, 'rain');
  assert.equal(homeForecastAt(cached, now + 2 * HOUR).backdrop, null);
  cached.jma.short.periods = [{ start: now, end: now + 3 * HOUR, code: '140010', name: '東部', condition: 'くもり' }];
  assert.equal(homeForecastAt(cached, now).backdrop, 'overcast');
  assert.equal(homeForecastAt(cached, now + 2 * HOUR).next, now + 3 * HOUR);
  assert.equal(homeForecastAt(cached, now + 4 * 24 * HOUR), null);
});
test('home forecast details preserve provider periods and distinguish unavailable results from zero rain', () => {
  const now = Date.parse('2026-11-05T12:45:00Z');
  const earlier = now - 45 * 60_000;
  const value = forecast();
  value.intervals = [
    { start: earlier - HOUR, end: earlier + 5 * HOUR, precipitationMm: 2, precipitationProbability: 70, symbol: 'rain' },
    { start: earlier, end: earlier + HOUR, precipitationMm: 0, precipitationProbability: null, symbol: 'clearsky_night' },
    { start: earlier + HOUR, end: earlier + 7 * HOUR, precipitationMm: 2, precipitationProbability: null, symbol: null },
    { start: earlier + 7 * HOUR, end: earlier + 8 * HOUR, precipitationMm: null, precipitationProbability: null, symbol: null },
  ];
  const cached = cache(value, now);
  cached.forecast.generatedAt = new Date(now).toISOString();
  assert.deepEqual(homeForecastDetailsAt(cached, '2026-11-05', now), [
    { start: earlier, end: earlier + HOUR, condition: '晴れ', amount: 0, probability: null, night: true },
    { start: earlier + HOUR, end: earlier + 7 * HOUR, condition: null, amount: 2, probability: null, night: false },
  ]);
  assert.deepEqual(homeForecastDetailsAt(cached, '2026-11-05', now + 73 * HOUR), []);
});
test('weekly home forecast uses Japanese dates and preserves gaps at local noon', () => {
  const now = Date.parse('2026-11-05T15:05:00Z');
  const value = forecast('2026-11-05', index => index === 27);
  const gap = Date.parse('2026-11-08T03:00:00Z');
  value.intervals = value.intervals.filter(interval => interval.start !== gap);
  value.intervals.unshift({ start: start + 24 * HOUR, end: start + 30 * HOUR, symbol: 'snow', precipitationMm: null, precipitationProbability: null });
  const result = homeWeeklyForecastAt(cache(value), now);
  assert.equal(result.days.length, 7);
  assert.deepEqual(result.days[0], { date: '2026-11-06', condition: '雨' });
  assert.deepEqual(result.days[2], { date: '2026-11-08', condition: null });
  assert.deepEqual(result.days[6], { date: '2026-11-12', condition: null });
  assert.equal(result.next, Date.parse('2026-11-06T15:00:00Z'));
  assert.equal(homeWeeklyForecastAt(cache(value), start + 73 * HOUR), null);
});
test('the forecast date picker is for choosing days and the home preview keeps available chances', t => {
  const days = [
    { date: '2026-11-05', condition: '晴れ' },
    { date: '2026-11-06', condition: 'くもり', probability: 0 },
    { date: '2026-11-07', condition: '雨', probability: 50 },
  ];
  const home = screenHarness('src/features/weather/home-forecast-row.tsx', { exportName: 'ForecastDays', props: { days } });
  t.after(() => home.unmount());
  assert.equal(home.nodes().filter(node => node.type === 'Text' && node.props.children === '0%').length, 1);
  assert.equal(home.nodes().filter(node => node.type === 'Text' && node.props.children === '50%').length, 1);
  const selected = [];
  const detail = screenHarness('src/features/weather/home-forecast-row.tsx', { exportName: 'ForecastDays',
    props: { days, onSelect: day => selected.push(day) } });
  t.after(() => detail.unmount());
  assert.doesNotMatch(detail.text(), /[%％]/u);
  const rainDay = detail.nodes().find(node => node.props.accessibilityLabel === '11月7日（土）、雨');
  assert.ok(rainDay);
  rainDay.props.onPress();
  assert.deepEqual(selected, ['2026-11-07']);
});
test('the home forecast preference can retrieve weather without laundry and leaves adaptive plans unchanged', async t => {
  const h = await fixture(t, false);
  const before = await h.snapshot(); const plans = h.plans();
  const value = cache(); const published = [];
  const unsubscribe = subscribeRegionalWeatherCache(h.database, row => published.push(row.revision)); t.after(unsubscribe);
  let requests = 0;
  const provider = { refresh: async () => { requests++; return value; } };
  const clock = () => new Date(start);
  await repository.applyRegionalWeatherToPlannerSnapshot(h.database, before, () => true, provider, clock);
  assert.equal(requests, 0);
  await repository.applyRegionalWeatherToPlannerSnapshot(h.database, before, () => true, provider, clock, true);
  assert.equal(requests, 1);
  assert.deepEqual(published, [value.revision]);
  assert.deepEqual(h.plans(), plans);
  assert.deepEqual(await readRegionalWeatherInside(h.database, location.municipalityId), value);
});
test('an actual provider failure keeps stale cache unavailable, then a successful retry refreshes adaptive planning input', async t => {
  const h = await fixture(t); const before = await h.snapshot(); const originalPlans = h.plans();
  const stale = cache(forecast(), start - 73 * HOUR);
  await h.database.withTransactionAsync(async () => { assert.equal(await saveRegionalWeatherInside(h.database, stale), true); });
  let requests = 0; let requestHeaders; let stamp = start;
  const refreshed = cache(forecast('2026-11-05', () => true, 7), start);
  const provider = new MetServerForecastProvider({ baseUrl: 'https://weather.liflow.invalid', now: () => stamp,
    fetcher: async (_url, init) => {
      requests++; requestHeaders = init.headers;
      if (requests === 1) throw new Error('synthetic transport failure');
      return new Response(JSON.stringify(refreshed), { status: 200, headers: { 'Content-Type': 'application/json' } });
    } });
  const writesBeforeRefresh = h.writes.length;
  const afterFailure = await repository.applyRegionalWeatherToPlannerSnapshot(h.database, before, () => true, provider, () => new Date(start));
  assert.equal(requests, 1, 'the focused test must exercise the real mobile provider request path');
  assert.equal(requestHeaders['If-None-Match'], `"${stale.revision}"`);
  assert.equal(afterFailure.weatherOutcome, 'unavailable');
  assert.deepEqual(afterFailure.scheduleEntries, before.scheduleEntries, 'an unusable stale forecast must not move saved dates');
  assert.deepEqual(h.plans(), originalPlans, 'a failed provider refresh must not replan adaptive occurrences');
  assert.deepEqual(await readRegionalWeatherInside(h.database, location.municipalityId), stale,
    'the provider failure must preserve the last persisted cache');
  assert.equal(h.writes.length, writesBeforeRefresh, 'retaining an unchanged stale cache must not write or trigger a plan update');

  const sourceBeforeRetry = (await h.context()).sourceRevision;
  stamp += 60_000; t.mock.timers.setTime(stamp);
  const afterRetry = await repository.applyRegionalWeatherToPlannerSnapshot(h.database, afterFailure, () => true, provider, () => new Date(stamp));
  assert.equal(requests, 2, 'the provider must retry after its one-minute failure backoff');
  assert.notEqual(afterRetry.weatherOutcome, 'unavailable');
  assert.equal((await readRegionalWeatherInside(h.database, location.municipalityId)).revision, refreshed.revision);
  const recoveredContext = await h.context();
  assert.notEqual(recoveredContext.sourceRevision, sourceBeforeRetry, 'the fresh forecast must enter adaptive planning input');
  assert.ok(recoveredContext.prepareGeometry().weatherForecast, 'the recovered forecast must reach repository planning geometry');
  assert.equal(afterRetry.completions.length, 0);
  assert.ok(h.plans().length >= originalPlans.length);
});
for (const failure of ['empty', 'missing-range', 'all-null']) test(`an HTTP-success ${failure} forecast recovers through the real provider optimizer and repository after the short retry TTL`, async t => {
  const h = await fixture(t); const before = await h.snapshot(); const original = h.plans(); let calls = 0;
  const valid = cache(); const broken = failure === 'empty' ? {} : structuredClone(valid);
  if (failure === 'missing-range') delete broken.forecast.from;
  if (failure === 'all-null') for (const row of broken.forecast.intervals) {
    row.precipitationMm = null;
    row.precipitationProbability = null;
    row.symbol = null;
  }
  if (failure === 'all-null') broken.revision = weatherCacheRevision(broken);
  const provider = new MetServerForecastProvider({ baseUrl: 'https://weather.liflow.invalid', fetcher: async () => {
    calls++; return new Response(JSON.stringify(calls === 1 ? broken : cache(valid.forecast, Date.now())));
  } });
  const first = await repository.applyRegionalWeatherToPlannerSnapshot(h.database, before, () => true, provider);
  assert.equal(first.weatherOutcome, 'unavailable'); assert.equal(calls, 1); assert.deepEqual(h.plans(), original);
  t.mock.timers.setTime(start + 59_999);
  await repository.applyRegionalWeatherToPlannerSnapshot(h.database, first, () => true, provider);
  assert.equal(calls, 1);
  t.mock.timers.setTime(start + 60_000);
  const resumed = await repository.applyRegionalWeatherToPlannerSnapshot(h.database, first, () => true, provider);
  assert.equal(calls, 2); assert.notEqual(resumed.weatherOutcome, 'unavailable'); assert.equal(resumed.completions.length, 0);
  assert.equal((await readRegionalWeatherInside(h.database, location.municipalityId)).forecast.intervals[0].precipitationMm, 0);
});
test('real repository atomically stores regional cache with adaptive plans and ignores metadata-only refresh and expired weather as replanning causes', async t => {
  const h = await fixture(t); const before = await h.snapshot(); const value = cache();
  const result = await repository.applyRegionalWeatherToPlannerSnapshot(h.database, before, () => true, { refresh: async () => value });
  assert.ok(result); assert.equal((await readRegionalWeatherInside(h.database, location.municipalityId)).revision, value.revision);
  assert.equal(result.completions.length, 0); const saved = h.plans(); const context = await h.context(); const source = context.sourceRevision;
  assert.ok(context.prepareGeometry().weatherForecast);
  assert.ok(result.scheduleEntries.every(row => before.scheduleEntries.some(prior => prior.id === row.id)));
  const checked = cache(value.forecast, start + 1); t.mock.timers.setTime(start + 1);
  await repository.applyRegionalWeatherToPlannerSnapshot(h.database, result, () => true, { refresh: async () => checked });
  assert.deepEqual(h.plans(), saved); assert.equal((await h.context()).sourceRevision, source);
  // Passage of time and lost freshness alone do not rewrite a pending plan.
  t.mock.timers.setTime(start + 80 * HOUR); const staleBefore = await h.snapshot(); const stalePlans = h.plans();
  const stale = await repository.applyRegionalWeatherToPlannerSnapshot(h.database, staleBefore, () => true, { refresh: async () => checked });
  assert.equal(stale.weatherOutcome, 'unavailable');
  assert.deepEqual(h.plans(), stalePlans);
  assert.equal((await h.context()).prepareGeometry().weatherForecast, undefined);
});
test('late regional cache result cannot overwrite a new completion or write forecasts for an obsolete displayed snapshot', async t => {
  const h = await fixture(t); const before = await h.snapshot(); let finish;
  const run = repository.applyRegionalWeatherToPlannerSnapshot(h.database, before, () => true, { refresh: () => new Promise(resolve => { finish = resolve; }) });
  while (!finish) await new Promise(resolve => setImmediate(resolve));
  const entry = before.scheduleEntries[0]; assert.ok(await repository.completeChoreWithReceipt(h.database, entry));
  const plans = h.plans(); finish(cache()); assert.equal(await run, null); assert.deepEqual(h.plans(), plans);
  assert.equal(await readRegionalWeatherInside(h.database, location.municipalityId), null);
  assert.equal((await h.snapshot()).completions.length, 1);
});
test('a regional-cache plus plan write failure rolls back the cache and retained plans together and ordinary reads never contact a weather server', async t => {
  const h = await fixture(t); const before = await h.snapshot(); const plans = h.plans();
  const run = h.database.runAsync;
  h.database.runAsync = async (sql, ...args) => {
    if (sql.startsWith('INSERT INTO personal_adaptive_inputs')) throw new Error('disk full');
    return run(sql, ...args);
  };
  await assert.rejects(repository.applyRegionalWeatherToPlannerSnapshot(h.database, before, () => true, { refresh: async () => cache() }), /disk full/u);
  h.database.runAsync = run;
  assert.equal(await readRegionalWeatherInside(h.database, location.municipalityId), null);
  assert.deepEqual(h.plans(), plans);
  let calls = 0; const fetcher = globalThis.fetch; globalThis.fetch = async () => { calls++; throw new Error('display must stay offline'); };
  try { await h.snapshot(); await h.context(); assert.equal(calls, 0); } finally { globalThis.fetch = fetcher; }
  await h.database.withTransactionAsync(async () => {
    assert.equal(await saveRegionalWeatherInside(h.database, cache()), true);
    assert.equal(await saveRegionalWeatherInside(h.database, cache()), false);
  });
});

test('a late weather response crosses the configured owners midnight without relying on the devices unchanged civil day', async t => {
  const { bindAdaptiveOwnerReader } = await import('../src/platform/storage/adaptive-owner-inputs.ts');
  const h = await fixture(t);
  const own = { schemaVersion: 1, ownerUserId: 'owner', revision: 1, timeZone: 'Pacific/Honolulu', restDays: [1, 2, 3, 4, 5, 6, 7],
    loadLimits: { heavyDailyLimit: 2, normalDailyLimit: 2 }, allowedBands: [] };
  const stop = bindAdaptiveOwnerReader(h.database, async () => ({ ownerUserId: 'owner', preferences: own, common: null, assertCurrent() {} }));
  t.after(stop);
  const before = await h.snapshot(); assert.equal(before.today, '2026-11-04'); assert.equal(before.timeZone, 'Pacific/Honolulu');
  let finish;
  const pending = repository.applyRegionalWeatherToPlannerSnapshot(h.database, before, () => true, { refresh: () => new Promise(resolve => { finish = resolve; }) });
  while (!finish) await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.setTime(start + 10 * HOUR); finish(cache());
  assert.equal(await pending, null); assert.equal(await readRegionalWeatherInside(h.database, location.municipalityId), null);
});

test('detailed MET measurements survive transport and preserve the period and the unavailable fields', async () => {
  const data = parseDetailedMetForecast({ properties: { meta: { updated_at: new Date(start).toISOString(),
    units: { air_temperature: 'celsius', wind_speed: 'm/s', relative_humidity: '%' } },
    timeseries: [{ time: new Date(start).toISOString(), data: {
      instant: { details: { air_temperature: -2, wind_speed: 0, relative_humidity: 102, unexpected_key: 10 } },
      next_1_hours: { summary: { symbol_code: 'snow' }, details: { precipitation_amount: 0 } },
      next_6_hours: { summary: { symbol_code: 'snow' }, details: { air_temperature_min: -3, probability_of_thunder: 2 } }
    } }]
  } });
  const provider = new MetServerForecastProvider({ baseUrl: 'https://weather.test', now: () => start,
    fetcher: async () => Response.json(cache(data)) });
  const downloaded = await provider.refresh(location, null);
  const [reading] = weatherDetailsAt(downloaded, '2026-11-05', start);
  assert.deepEqual(reading.details, { air_temperature: -2, wind_speed: 0 });
  assert.equal(reading.intervals[0].precipitationProbability, null);
  assert.equal(reading.intervals[0].precipitationMm, 0);
  assert.deepEqual(reading.intervals[1].details, { air_temperature_min: -3, probability_of_thunder: 2 });
  const { details: _, ...legacy } = data.intervals[1];
  assert.deepEqual(weatherPlanningIntervals(downloaded.forecast), [data.intervals[0], legacy]);
  assert.equal(reading.intervals[1].end - reading.intervals[1].start, 6 * HOUR);
  const series = metricSeries([reading]);
  assert.deepEqual(series.get('precipitationAmount'), [{ time: start, end: start + HOUR, value: 0 }]);
  assert.deepEqual(series.get('probability_of_thunder'), [{ time: start, end: start + 6 * HOUR, value: 2 }]);
  assert.equal(series.has('relative_humidity'), false);
  const coarseRain = { time: start, end: start + 12 * HOUR, value: 3 };
  const localRain = { time: start + 4 * HOUR, end: start + 5 * HOUR, value: 0.1 };
  const overlapping = [coarseRain, localRain];
  assert.deepEqual(metricChartSamples(overlapping), [localRain]);
  assert.equal(metricSampleAt(overlapping, start + 4 * HOUR), localRain);
  assert.equal(metricSampleAt(overlapping, start + 2 * HOUR), coarseRain);
  const [nearCurrent] = weatherDetailsAt(downloaded, '2026-11-05', start + 15 * 60_000);
  assert.equal(nearCurrent.details.air_temperature, -2);
});

test('official short-range weather and probability take priority without modifying MET planning data', () => {
  const now = Date.parse('2026-11-05T09:00:00+09:00');
  const today = now - 9 * HOUR;
  const cached = cache();
  cached.forecast.intervals = [0, 1, 2].map(day => ({
    start: today + (day * 24 + 6) * HOUR, end: today + (day * 24 + 18) * HOUR,
    symbol: 'rain', precipitationMm: 1, precipitationProbability: 99,
  }));
  cached.jma = {
    office: '140000',
    short: {
      issued: now - HOUR,
      weather: ['2026-11-05', '2026-11-06', '2026-11-07'].map(date =>
        ({ date, code: '140010', name: '東部', text: '晴れ', icon: '100' })),
      rain: [{ start: today + 6 * HOUR, end: today + 12 * HOUR, code: '140010', name: '東部', probability: 0 }],
      temperature: [],
    },
    weekly: {
      issued: now - 16 * HOUR, weather: [], temperature: [],
      rain: [{ start: today + 2 * 24 * HOUR, end: today + 3 * 24 * HOUR, code: '140000', name: '神奈川県', probability: 60 }],
    },
  };
  assert.deepEqual(homeWeeklyForecastAt(cached, now).days.slice(0, 3), [
    { date: '2026-11-05', condition: '晴れ' },
    { date: '2026-11-06', condition: '晴れ' },
    { date: '2026-11-07', condition: '雨', probability: 60 },
  ]);
  assert.equal(homeForecastAt(cached, now).forecast.probability, 0);
  const periods = weatherDetailsAt(cached, '2026-11-07', now).flatMap(reading => reading.intervals);
  assert.deepEqual(periods.filter(period => period.precipitationProbability !== null)
    .map(({ start, end, precipitationProbability }) => [start, end, precipitationProbability]), [[today + 48 * HOUR, today + 72 * HOUR, 60]]);
  assert.equal(cached.forecast.intervals[0].precipitationProbability, 99);
});

test('home wakes at the next short rain period and at Japanese midnight with only official forecasts', () => {
  const noon = start + 3 * HOUR;
  const midnight = start + 15 * HOUR;
  const cached = { ...cache(), metAvailable: false };
  const area = { code: '140010', name: '東部' };
  cached.jma = { office: '140000',
    short: { issued: start, temperature: [], weather: [{ ...area, date: '2026-11-06', text: '雨', icon: '300' }],
      rain: [{ ...area, start: noon, end: noon + 6 * HOUR, probability: 0 }] },
    weekly: { issued: start, temperature: [], weather: [],
      rain: [{ ...area, start: midnight - 24 * HOUR, end: midnight, probability: 80 }] } };
  const before = homeForecastAt(cached, noon - 1);
  assert.equal(before.forecast.probability, 80);
  assert.equal(before.next, noon);
  const during = homeForecastAt(cached, before.next);
  assert.equal(during.forecast.probability, 0);
  assert.equal(during.next, noon + 6 * HOUR);
  cached.jma.weekly = null;
  const evening = homeForecastAt(cached, during.next);
  assert.equal(evening.forecast, null);
  assert.equal(evening.next, midnight);
  assert.equal(homeForecastAt(cached, evening.next).forecast.condition, '雨');
});

test('temperature axes use readable steps and do not exaggerate constant or tiny changes', () => {
  assert.deepEqual(temperatureAxis(6.9, 19.3).ticks, [20, 15, 10, 5]);
  assert.deepEqual(temperatureAxis(-5.1, 2.2).ticks, [5, 0, -5, -10]);
  assert.deepEqual(temperatureAxis(12, 12.1).ticks, [14, 12, 10]);
  assert.deepEqual(temperatureAxis(14, 14).ticks, [16, 14, 12]);
});

test('a forecast line can end at the next real midnight without including the next day in period totals', () => {
  const now = start;
  const midnight = Date.parse('2026-11-06T00:00:00+09:00');
  const weather = cache(forecast(), now);
  weather.forecast.points = [
    { time: midnight - HOUR, details: { air_temperature: 12, wind_from_direction: 90 } },
    { time: midnight, details: { air_temperature: 11, wind_speed: 3, wind_from_direction: 180 } },
  ];
  const hours = weatherDetailsAt(weather, '2026-11-05', now);
  assert.ok(hours.every(reading => reading.time < midnight));
  const withClose = weatherDetailsAt(weather, '2026-11-05', now, { includeClosingPoint: true });
  const closingPoint = withClose.at(-1);
  assert.equal(closingPoint.time, midnight);
  assert.deepEqual(closingPoint.intervals, []);
  const chart = metricSeries(hours, closingPoint);
  assert.deepEqual(chart.get('air_temperature').slice(-2), [{ time: midnight - HOUR, value: 12 }, { time: midnight, value: 11 }]);
  assert.equal(chart.has('wind_speed'), false);
  assert.equal(chart.get('wind_from_direction').at(-1).time, midnight - HOUR);
  assert.deepEqual(chart.get('precipitationAmount'), metricSeries(hours).get('precipitationAmount'));
  weather.forecast.points.pop();
  assert.ok(weatherDetailsAt(weather, '2026-11-05', now, { includeClosingPoint: true }).every(reading => reading.time < midnight));
});

test('the selected-day rain summary keeps a daily value and distinguishes it from the maximum of remaining forecast periods', () => {
  const date = '2026-11-05';
  const midnight = Date.parse(`${date}T00:00:00+09:00`);
  const now = midnight + 8 * HOUR;
  const period = (from, through, value) => ({ time: midnight + from * HOUR, end: midnight + through * HOUR, value });
  const short = [period(0, 6, 90), period(6, 12, 0), period(12, 18, 20)];
  const supplemental = [period(9, 12, 80), period(12, 15, 60)];
  const series = new Map([['precipitationProbability', short], ['openMeteoProbability', supplemental]]);
  assert.deepEqual(forecastRainSummary(series, date, now), { probability: 20, peak: true });
  series.set('precipitationProbability', [...short, period(0, 24, 0)]);
  assert.deepEqual(forecastRainSummary(series, date, now), { probability: 0, peak: false });
  series.delete('precipitationProbability');
  assert.deepEqual(forecastRainSummary(series, date, now), { probability: 80, peak: true });
  assert.equal(forecastRainSummary(series, date, midnight + 16 * HOUR), undefined);
});

test('the forecast uses common seven-day scales with zero as the rain and wind baseline', () => {
  const date = '2026-11-05';
  const midnight = Date.parse(`${date}T00:00:00+09:00`);
  const period = (time, hours, value) => ({ time, end: time + hours * HOUR, value });
  const tomorrow = midnight + 24 * HOUR;
  const axes = forecastMetricAxes([
    { date, series: new Map([
      ['air_temperature', [{ time: midnight, value: -3.2 }]],
      ['precipitationAmount', [period(midnight, 1, 0), period(midnight, 6, 80)]],
      ['precipitationProbability', [period(midnight, 6, 30)]],
      ['wind_speed', [{ time: midnight, value: 5 }]],
    ]) },
    { date: '2026-11-06', series: new Map([
      ['air_temperature', [{ time: tomorrow, value: 14.1 }]],
      ['precipitationAmount', [period(tomorrow, 6, 6.4)]],
      ['precipitationProbability', [period(tomorrow, 24, 90)]],
      ['openMeteoProbability', [period(tomorrow, 3, 20)]],
      ['wind_speed', [{ ...period(tomorrow, 3, 10), upper: 14 }]],
    ]) },
  ]);
  assert.deepEqual(axes.get('air_temperature').ticks, [15, 10, 5, 0, -5]);
  assert.deepEqual(axes.get('precipitationAmount').ticks, [8, 6, 4, 2, 0]);
  assert.deepEqual(axes.get('openMeteoProbability'), axes.get('precipitationProbability'));
  assert.deepEqual(axes.get('precipitationProbability').ticks, [100, 75, 50, 25, 0]);
  assert.deepEqual(axes.get('wind_speed').ticks, [20, 15, 10, 5, 0]);
  assert.equal(forecastMetricAxes([{ date, series: new Map([
    ['precipitationAmount', [period(midnight, 1, 0)]],
  ]) }]).get('precipitationAmount').bottom, 0);
  assert.equal(forecastMetricAxes([{ date, series: new Map([
    ['precipitationProbability', [period(midnight, 24, 90)]],
  ]) }]).has('precipitationProbability'), false);
});

test('either source can fill a missing daily field but a partial forecast is not a daily extreme', () => {
  const now = start;
  const tomorrow = Date.parse('2026-11-06T00:00:00+09:00');
  const later = tomorrow + 24 * HOUR;
  const interval = (time, hours, symbol, details) => ({ start: time, end: time + hours * HOUR,
    precipitationProbability: null, precipitationMm: null, symbol, details });
  const cached = cache();
  cached.forecast.intervals = [0, 6, 12, 18].map(offset => interval(tomorrow + offset * HOUR, 6, 'rain',
    { air_temperature_min: offset === 0 ? 0 : 5, air_temperature_max: 15 }));
  cached.forecast.intervals.push(interval(later, 6, null, { air_temperature_max: 18 }));
  cached.jma = { office: '140000', short: {
    issued: now - HOUR, weather: [], rain: [], temperature: [{ date: '2026-11-06', name: '横浜', kind: 'max', value: 17 }],
  }, weekly: {
    issued: now - HOUR, rain: [], weather: [{ date: '2026-11-07', code: '140000', name: '神奈川県', icon: '100', text: '晴れ' }],
    temperature: [{ date: '2026-11-07', name: '横浜', kind: 'max', value: 20 }, { date: '2026-11-07', name: '横浜', kind: 'min', value: 2 }],
  } };
  assert.deepEqual(dailyWeatherAt(cached, '2026-11-06', now), { condition: '雨', text: '雨', high: 17, low: 0 });
  assert.deepEqual(dailyWeatherAt(cached, '2026-11-07', now), { condition: '晴れ', text: '晴れ', high: 20, low: 2 });
  assert.equal(homeWeeklyForecastAt(cached, now).days[2].condition, '晴れ');
  assert.equal(metricSeries(weatherDetailsAt(cached, '2026-11-07', now)).has('air_temperature'), false);
});

test('elapsed forecasts survive refresh during the same Japanese day and disappear after midnight', () => {
  const day = Date.parse('2026-11-05T00:00:00+09:00');
  const nextDay = day + 24 * HOUR;
  const now = day + 15 * HOUR;
  const stamps = [day - HOUR, day, day + 6 * HOUR, day + 12 * HOUR, day + 18 * HOUR, nextDay];
  const make = (times, stamp) => parseDetailedMetForecast({ properties: {
    meta: { updated_at: new Date(stamp).toISOString() }, timeseries: times.map(time => ({ time: new Date(time).toISOString(), data: {
      instant: { details: { air_temperature: 13 } }, next_1_hours: { summary: { symbol_code: 'rain' }, details: { precipitation_amount: 2 } },
    } })),
  } });
  const refreshed = retainMetForecastDay(make(stamps.slice(3), now), make(stamps, day), now);
  assert.equal(validDetailedMetForecast(refreshed), true);
  const cached = cache(refreshed, now);
  const slot = offset => ({ start: day + offset * HOUR, end: day + (offset + 6) * HOUR, probability: 0, code: '140010', name: '東部' });
  const short = { issued: now, weather: [], temperature: [], rain: [slot(12), slot(18), slot(24)] };
  cached.jma = { office: '140000', short: retainJmaForecastDay(short, { ...short, issued: day, rain: [slot(-6), slot(0), slot(6), slot(12)] }, now), weekly: null };
  const readings = weatherDetailsAt(cached, '2026-11-05', now);
  assert.deepEqual(readings.map(row => row.time), stamps.slice(1, -1));
  assert.deepEqual(metricSeries(readings).get('precipitationProbability').map(row => row.time), stamps.slice(1, -1));
  assert.deepEqual(weatherDetailsAt(cached, '2026-11-05', nextDay), []);
  assert.deepEqual(retainMetForecastDay(refreshed, null, nextDay).points.map(row => row.time), [nextDay]);
  assert.deepEqual(retainJmaForecastDay(cached.jma.short, null, nextDay).rain, [slot(24)]);
});

test('local three-hour forecasts fill measurement gaps without replacing exact MET readings or inventing wind speeds', () => {
  const now = start;
  const cached = cache();
  cached.forecast.points = [{ time: now, details: { air_temperature: 0, wind_speed: 0, wind_from_direction: 270 } }];
  const period = { code: '140010', name: '東部', start: now, end: now + 3 * HOUR, condition: '晴れ', direction: 0, windRange: [20, null] };
  cached.jma = selectJmaForecast({ office: '140000', weekly: null, short: { issued: now, weather: [], rain: [], temperature: [],
    periods: [period, { ...period, code: '140020' }, { ...period, start: now + 3 * HOUR, end: now + 6 * HOUR, direction: undefined, windRange: [3, 5] }], points: [
      { time: now, name: '横浜', value: 10 }, { time: now + 3 * HOUR, name: '横浜', value: 9 },
      { time: now + 6 * HOUR, name: '小田原', value: 29 },
    ],
  } }, '140000', '140010', '横浜市');
  assert.ok(cached.jma);
  assert.equal(cached.jma.short.periods.length, 2);
  const series = metricSeries(weatherDetailsAt(cached, '2026-11-05', now));
  assert.deepEqual(series.get('air_temperature'), [{ time: now, value: 0 }, { time: now + 3 * HOUR, value: 9 }]);
  const wind = series.get('wind_speed');
  assert.deepEqual(metricSampleAt(wind, now), { time: now, value: 0 });
  assert.equal(metricValue('wind_speed', metricSampleAt(wind, now + HOUR)), '20 m/s以上');
  assert.equal(metricValue('wind_speed', metricSampleAt(wind, now + 3 * HOUR)), '3〜5 m/s');
  assert.equal(metricSampleAt(wind, now + 6 * HOUR), undefined);
  assert.equal(series.has('wind_speed_range'), false);
  assert.deepEqual(windRangeBands(metricChartSamples(wind)).map(({ start, end, upper }) => [start, end, upper]), [
    [now + HOUR, now + 3 * HOUR, null], [now + 3 * HOUR, now + 6 * HOUR, 5],
  ]);
  assert.equal(metricSampleAt(series.get('wind_from_direction'), now).value, 270);
  assert.equal(metricSampleAt(series.get('wind_from_direction'), now + HOUR).value, 0);
  assert.equal(metricSampleAt(series.get('wind_from_direction'), now + 3 * HOUR), undefined);
});

test('expiry of one weather feed leaves the other feed available for display', () => {
  const now = start + 73 * HOUR;
  const date = '2026-11-08';
  const issued = now - HOUR;
  const cached = cache();
  cached.jma = { office: '140000', weekly: null, short: {
    issued, rain: [], temperature: [], weather: [{ date, icon: '300', text: '雨', code: '140010', name: '東部' }],
    points: [{ time: now, name: '横浜', value: 14 }],
  } };
  assert.equal(homeForecastAt(cached, now).forecast.condition, '雨');
  assert.equal(homeForecastAt(cached, now).next, Date.parse('2026-11-09T00:00:00+09:00'));
  assert.equal(dailyWeatherAt(cached, date, now).condition, '雨');
  assert.deepEqual(weatherDetailsAt(cached, date, now).map(row => row.details), [{ air_temperature: 14 }]);
  cached.jma.short.issued = now - 25 * HOUR;
  assert.equal(homeForecastAt(cached, now), null);
  assert.deepEqual(weatherDetailsAt(cached, date, now), []);
});

test('Open-Meteo supplies actual three-hour windows only on days without official rain probability', () => {
  const now = start;
  const date = '2026-11-05';
  const cached = cache();
  cached.openMeteo = { regionId: cached.regionId, issued: now - 3 * HOUR, checked: now, from: now, values: [0, null, 23] };
  const forecastAt = at => metricSeries(weatherDetailsAt(cached, date, at));
  assert.deepEqual(forecastAt(now).get('openMeteoProbability'), [
    { time: now, end: now + 3 * HOUR, value: 0 }, { time: now + 6 * HOUR, end: now + 9 * HOUR, value: 23 },
  ]);
  assert.equal(forecastAt(now + 6 * HOUR).has('openMeteoProbability'), false);
  cached.jma = { office: '130000', weekly: null, short: { issued: now, weather: [], temperature: [],
    rain: [{ code: '130010', name: '東京地方', start: now + 3 * HOUR, end: now + 9 * HOUR, probability: 0 }],
  } };
  assert.equal(forecastAt(now).has('openMeteoProbability'), false);
  assert.equal(forecastAt(now).get('precipitationProbability')[0].value, 0);
});

test('the Supabase transport only reads the additional source when the primary probability forecast has a gap', async () => {
  const now = start;
  const day = 24 * HOUR;
  const today = Date.parse('2026-11-05T00:00:00+09:00');
  const yokohama = municipalityWeatherLocation(searchJapaneseMunicipalities('横浜市')[0], '横浜市');
  const fixture = { ...cache(), regionId: yokohama.municipalityId };
  const request = async complete => {
    const called = [];
    const forecast = new MetServerForecastProvider({ supabaseUrl: 'https://abcdefghijklmnopqrst.supabase.co', now: () => now,
      fetcher: async url => {
        const path = new URL(url).pathname;
        called.push(path);
        if (path.includes('/met/')) return Response.json(fixture);
        if (path.endsWith('140000-weekly.json')) return Response.json({ issued: now, weather: [], temperature: [],
          rain: Array.from({ length: 7 }, (_, i) => ({ code: '140000', name: '神奈川県', start: today + i * day,
            end: today + (i + 1) * day, probability: 0 })).slice(complete ? 0 : 1),
        });
        if (path.includes('/open-meteo/')) return Response.json({ regionId: fixture.regionId, issued: now - 3 * HOUR, checked: now, from: now, values: [15] });
        return new Response(null, { status: 404 });
      } });
    const value = await forecast.refresh(yokohama, null);
    return { usedSupplement: called.some(path => path.includes('/open-meteo/')), value };
  };
  assert.equal((await request(true)).usedSupplement, false);
  const gap = await request(false);
  assert.equal(gap.usedSupplement, true);
  assert.deepEqual(gap.value.openMeteo.values, [15]);
  assert.deepEqual(gap.value.forecast.intervals, fixture.forecast.intervals);
});

test('long-range weather fills missing hourly fields and closes the temperature line with next midnight', () => {
  const now = start;
  const date = '2026-11-09';
  const midnight = Date.parse(`${date}T00:00:00+09:00`);
  const base = Date.parse('2026-11-05T00:00:00+09:00');
  const time = midnight + 14 * HOUR;
  const metTime = midnight + 15 * HOUR;
  const weather = cache(forecast('2026-11-05', () => false, 3), now);
  weather.forecast.points = [{ time: metTime, details: { air_temperature: 19, relative_humidity: 50 } }];
  weather.forecast.through = new Date(metTime).toISOString();
  weather.openMeteo = { regionId: weather.regionId, issued: now, checked: now, from: now, values: [],
    details: { issued: now, checked: now, from: base, length: 193, series: {
      air_temperature: Array(193).fill(15), relative_humidity: Array(193).fill(60),
      apparent_air_temperature: Array(193).fill(11), wind_from_direction: Array(193).fill(90),
      precipitationMm: Array(193).fill(0),
    } } };
  const chart = weatherDetailsAt(weather, date, now, { includeClosingPoint: true });
  const closing = chart.at(-1);
  assert.equal(closing.time, midnight + 24 * HOUR);
  assert.deepEqual(closing.intervals, []);
  const series = metricSeries(chart.slice(0, -1), closing);
  assert.equal(series.get('air_temperature').at(-1).time, midnight + 24 * HOUR);
  const temperatureRuns = weatherLineRuns(series.get('air_temperature'), chart.map(row => row.time));
  assert.equal(temperatureRuns.length, 1);
  assert.equal(temperatureRuns[0].length, 25);
  assert.equal(temperatureRuns[0][15].value, 19);
  const hourly = weatherDetailsAt(weather, date, now, { includeClosingPoint: true, preferHourlyTemperature: true });
  assert.equal(hourly.length, 25);
  assert.ok(hourly.every(row => row.details?.air_temperature === 15));
  assert.equal(hourly.find(row => row.time === metTime).details.relative_humidity, 50);
  const hourlySeries = metricSeries(hourly.slice(0, -1), hourly.at(-1)).get('air_temperature');
  hourlySeries[14].value = 25.2;
  hourlySeries.at(-1).value = 29;
  assert.deepEqual(forecastTemperatureSummary(hourlySeries, date), { high: 25.2, low: 15 });
  const index = (midnight - base) / HOUR;
  weather.openMeteo.details.series.air_temperature[index + 8] = null;
  const partial = weatherDetailsAt(weather, date, now, { includeClosingPoint: true, preferHourlyTemperature: true });
  assert.equal(partial.find(row => row.time === metTime).details.air_temperature, 19);
  const partialSeries = metricSeries(partial).get('air_temperature');
  assert.equal(forecastTemperatureSummary(partialSeries, date), undefined);
  const partialRuns = weatherLineRuns(partialSeries, partial.map(row => row.time));
  assert.deepEqual(partialRuns.map(run => [run[0].time, run.at(-1).time]), [
    [midnight, midnight + 7 * HOUR], [midnight + 9 * HOUR, midnight + 24 * HOUR],
  ]);
  weather.openMeteo.details.series.air_temperature[index + 8] = 15;
  assert.equal(metricSampleAt(series.get('air_temperature'), time).value, 15);
  assert.equal(metricSampleAt(series.get('relative_humidity'), time).value, 60);
  assert.equal(metricSampleAt(series.get('apparent_air_temperature'), time).value, 11);
  assert.equal(metricSampleAt(series.get('wind_from_direction'), time).value, 90);
  assert.equal(metricSampleAt(series.get('air_temperature'), metTime).value, 19);
  assert.equal(metricSampleAt(series.get('relative_humidity'), metTime).value, 50);
  assert.equal(metricSampleAt(series.get('apparent_air_temperature'), metTime).value, 11);
  assert.equal(metricSampleAt(series.get('precipitationAmount'), time).value, 0);
  assert.equal(series.get('precipitationAmount').length, 24);
  assert.equal(dailyWeatherAt(weather, date, now).high, 15);
  assert.equal(weatherDetailsAt(weather, date, now + 6 * HOUR).some(row => row.time === time), false);
});

test('the detailed forecast requests the supplemental measurements independently of official rain', async () => {
  const now = start;
  let clock = now;
  const midnight = Date.parse('2026-11-05T00:00:00+09:00');
  const yokohama = municipalityWeatherLocation(searchJapaneseMunicipalities('横浜市')[0], '横浜市');
  const met = { ...cache(), regionId: yokohama.municipalityId };
  const rain = { issued: now, weather: [], temperature: [],
    rain: Array.from({ length: 7 }, (_, i) => ({ code: '140000', name: '神奈川県', start: midnight + i * 24 * HOUR,
      end: midnight + (i + 1) * 24 * HOUR, probability: 0 })) };
  const checked = now + 1_000;
  const detail = { regionId: met.regionId, issued: now, checked, from: now, values: [],
    details: { issued: now, checked, from: midnight, length: 193, series: { air_temperature: Array(193).fill(7) } } };
  const expired = { ...detail, issued: now - 8 * HOUR, checked: now - 7 * HOUR,
    details: { ...detail.details, issued: now - 8 * HOUR, checked: now - 7 * HOUR } };
  const attempted = [];
  const provider = new MetServerForecastProvider({ supabaseUrl: 'https://abcdefghijklmnopqrst.supabase.co', now: () => clock,
    fetcher: async url => {
      const path = new URL(url);
      if (path.pathname.includes('/met/')) return Response.json(met);
      if (path.pathname.endsWith('140000-weekly.json')) return Response.json(rain);
      if (path.searchParams.get('source') === 'open-meteo') {
        attempted.push(path.search);
        clock = checked;
        return Response.json(detail);
      }
      if (path.pathname.includes('/open-meteo/')) return Response.json(expired);
      return new Response(null, { status: 404 });
    } });
  assert.equal((await provider.refresh(yokohama, null)).openMeteo, undefined);
  const result = await provider.refresh(yokohama, null, true);
  assert.deepEqual(attempted, [`?region=${met.regionId}&source=open-meteo&details=1&rain=0`]);
  assert.deepEqual(result.openMeteo.details, detail.details);
  result.openMeteo.details.series.air_temperature[0] = -90;
  const repeated = await provider.refresh(yokohama, null, true);
  assert.equal(repeated.openMeteo.details.series.air_temperature[0], 7);
  assert.deepEqual(weatherPlanningIntervals(repeated.forecast), weatherPlanningIntervals(met.forecast));
});

test('weather uses real one-hour precipitation over overlapping six-hour totals and preserves missing hours', () => {
  const date = '2026-11-05';
  const midnight = Date.parse(`${date}T00:00:00+09:00`);
  const weather = cache(forecast(date, () => false, 3), start);
  weather.forecast.intervals = [
    { start: midnight, end: midnight + 6 * HOUR, precipitationMm: 30, precipitationProbability: 80, symbol: 'rain' },
    { start: midnight + 2 * HOUR, end: midnight + 3 * HOUR, precipitationMm: 2, precipitationProbability: 5, symbol: 'rain' },
  ];
  weather.openMeteo = { regionId: weather.regionId, issued: start, checked: start, from: start, values: [],
    details: { issued: start, checked: start, from: midnight, length: 25,
      series: { precipitationMm: Array.from({ length: 25 }, (_, i) => i === 1 ? 0 : i === 3 ? 8 : i === 24 ? 1 : null) } } };
  const reads = weatherDetailsAt(weather, date, start, { hourlyPresentation: true });
  const samples = hourlyForecastSeries(metricSeries(reads));
  assert.deepEqual(samples.get('precipitationAmount').map(sample => [sample.time, sample.end, sample.value]), [
    [midnight, midnight + HOUR, 0], [midnight + 2 * HOUR, midnight + 3 * HOUR, 2],
    [midnight + 23 * HOUR, midnight + 24 * HOUR, 1],
  ]);
  assert.equal(metricSampleAt(samples.get('precipitationAmount'), midnight + HOUR), undefined);
  assert.equal(samples.get('precipitationProbability')[0].value, 5);
  assert.equal(metricSampleAt(metricSeries(weatherDetailsAt(weather, date, start)).get('precipitationAmount'), midnight + HOUR).value, 30);
});


test('weather detail reaches the sixteenth supplied day and switches temperature at the same hour on a single scale', async t => {
  const first = Date.parse('2026-11-05T00:00:00+09:00');
  const length = forecastDetailDays * 24 + 1;
  const lastDay = '2026-11-20';
  const temperature = Array(length).fill(16);
  const apparent = Array(length).fill(8);
  apparent[15 * 24 + 10] = null;
  const snapshot = splitOpenMeteoDetails({ from: first, issued: start, checked: start, length,
    series: { air_temperature: temperature, apparent_air_temperature: apparent } });
  assert.equal(snapshot.length, 193);
  assert.equal(snapshot.later.length, 192);
  assert.equal(validOpenMeteoDetails(snapshot), true);
  const { later, ...legacy } = snapshot;
  assert.equal(validOpenMeteoDetails(legacy), true);
  assert.equal(validOpenMeteoDetails({ ...snapshot, later: { ...later, length: 193 } }), false);
  const weather = cache();
  weather.openMeteo = { regionId: weather.regionId, issued: start, checked: start, from: start, values: [], details: snapshot };
  assert.equal(homeWeeklyForecastAt(weather, start).days.length, 7);
  assert.deepEqual(detailedForecastDaysAt(weather, start).days.map(day => day.date),
    Array.from({ length: 16 }, (_, i) => addDays('2026-11-05', i)));
  assert.deepEqual(dailyWeatherAt(weather, lastDay, start), { condition: null, text: null, high: 16, low: 16 });
  const alternateLength = length + 12;
  const extended = splitOpenMeteoDetails({ from: first, issued: start, checked: start, length: alternateLength,
    conditions: 'p'.repeat(alternateLength), series: { air_temperature: Array(alternateLength).fill(16) } });
  assert.ok(validOpenMeteoDetails(extended), 'the next civil day exists only when actual hours follow its midnight');
  const extendedWeather = { ...weather, openMeteo: { ...weather.openMeteo, details: extended } };
  assert.deepEqual(detailedForecastDaysAt(extendedWeather, start).days.at(-1), { date: '2026-11-21', condition: '晴れ時々くもり' });
  assert.equal(homeWeeklyForecastAt(extendedWeather, start).days.length, 7);
  assert.equal(dailyWeatherAt(extendedWeather, '2026-11-21', start).condition, '晴れ時々くもり');
  const legacyCache = { ...weather, openMeteo: { ...weather.openMeteo, details: legacy } };
  assert.ok(detailedForecastDaysAt(legacyCache, start).days.length < 16);
  assert.equal(detailedForecastDaysAt(weather, start + 6 * HOUR).days.some(day => day.date === lastDay), false);
  for (const platform of ['ios', 'android']) {
    const ui = screenHarness('src/features/weather/weather-forecast-screen.tsx', { exportName: 'WeatherForecastScreen', platform,
      effectDependencies: true, effect: callback => callback(),
      props: { cache: weather, now: start, region: '新宿区', onBack() {} } });
    t.after(() => ui.unmount());
    const node = id => ui.nodes().find(row => row.props.testID === id);
    const strip = node('weather-date-strip');
    assert.equal(strip.props.horizontal, true);
    assert.match(ui.text(), /11月5日（木）の天気/u);
    const moves = [];
    strip.props.ref.current = { scrollTo: value => moves.push(value.x) };
    strip.props.onLayout({ nativeEvent: { layout: { width: 320 } } });
    const lastDate = ui.nodes().find(row => row.props.accessibilityLabel?.startsWith('11月20日'));
    assert.ok(lastDate);
    await ui.press(lastDate.props.accessibilityLabel);
    assert.match(ui.text(), /11月20日（金）の天気/u);
    assert.ok(moves.some(x => x > 0));
    const closing = ui.button('24:00、16度');
    assert.equal(closing.props.accessibilityActions, undefined, 'a real boundary value on the final day has no next-day action');
    await ui.press('24:00、16度');
    assert.equal(node('weather-plot-air_temperature').props.accessibilityValue.text, '24:00、16℃');
    assert.equal(hourStripControls(ui).gesture.enabled, false);
    await ui.press('09:00、16度');
    const air = node('weather-plot-air_temperature');
    assert.equal(air.props.accessibilityValue.text, '09:00、16℃');
    const tickText = metric => ui.nodes().filter(row => row.props.testID === 'weather-tick-' + metric).map(row => row.props.children);
    const scale = tickText('air_temperature');
    await ui.press('体感温度');
    assert.equal(node('weather-plot-air_temperature'), undefined);
    assert.equal(node('weather-plot-apparent_air_temperature').props.accessibilityValue.text, '09:00、8℃');
    assert.deepEqual(tickText('apparent_air_temperature'), scale);
    await ui.press('10:00、予報なし');
    assert.equal(node('weather-plot-apparent_air_temperature').props.accessibilityValue.text, '10:00、予報なし');
    await ui.press('気温');
    assert.equal(node('weather-plot-air_temperature').props.accessibilityValue.text, '10:00、16℃');
  }
});


test('unusually large supplemental forecasts preserve the original cache and as many complete later hours as the slot allows', () => {
  const first = Date.parse('2026-11-05T00:00:00+09:00');
  const details = splitOpenMeteoDetails({ from: first, issued: start, checked: start, length: 385,
    series: { air_temperature: Array(385).fill(-19.9), relative_humidity: Array(385).fill(98.6) } });
  const snapshot = { regionId: location.municipalityId, issued: start, checked: start, from: start, values: [], details };
  const bytes = value => Buffer.byteLength(JSON.stringify(value));
  assert.equal(fitOpenMeteoSnapshot(snapshot, bytes(snapshot)), snapshot);
  const limit = bytes(snapshot) - 120;
  const fitted = fitOpenMeteoSnapshot(snapshot, limit);
  assert.ok(bytes(fitted) <= limit && fitted.details.later.length < details.later.length);
  assert.ok(validOpenMeteoRain(fitted, location.municipalityId));
  assert.deepEqual(fitted.details.series, details.series);
  const next = fitted.details.later.length + 1;
  assert.ok(bytes({ ...snapshot, details: { ...details, later: { length: next,
    series: Object.fromEntries(Object.entries(details.later.series).map(([name, values]) => [name, values.slice(0, next)])) } } }) > limit);
});

test('home calendar and details share a committed regional forecast while one local read is pending', async () => {
  const first = cache();
  const next = cache(forecast('2026-11-05', () => true), start + HOUR);
  let finish, reads = 0;
  const database = { getFirstAsync() {
    reads++;
    return new Promise(resolve => { finish = value => resolve({ cache_json: JSON.stringify(value) }); });
  } };
  const a = readRegionalWeatherForDisplay(database, first.regionId);
  const b = readRegionalWeatherForDisplay(database, first.regionId);
  assert.equal(reads, 1);
  finish(first);
  assert.deepEqual(await a, first);
  assert.equal(await b, peekRegionalWeather(database, first.regionId));
  assert.equal(peekRegionalWeather(database, 'another-region'), null);
  assert.equal(peekRegionalWeather({}, first.regionId), null);
  const reading = readRegionalWeatherForDisplay(database, first.regionId);
  assert.equal(reads, 2, 'a later visit still checks SQLite for writes from another connection');
  publishRegionalWeatherCache(database, next);
  assert.equal(peekRegionalWeather(database, first.regionId), next);
  finish(first);
  assert.equal(await reading, next, 'a stale read cannot replace a more recent published forecast');
});

test('an incomplete weather symbol gives contained numeric rain evidence without changing the last available laundry slot', () => {
  const baseline = forecast('2026-11-10', () => false, 1);
  const midnight = Date.parse('2026-11-10T00:00:00Z'), at = h => midnight + h * HOUR;
  const withAmount = (from, hours, mm) => ({ start: at(from), end: at(from + hours),
    precipitationMm: mm, precipitationProbability: 80, symbol: null });
  const report = { ...baseline, intervals: [
    ...baseline.intervals.filter(row => row.start !== at(17) && row.start !== at(10)), withAmount(10, 1, null),
  ] };
  const task = { id: 'r', choreId: 'wash', baseDate: '2026-11-10', periodDays: 7, minutes: 30, load: 'normal',
    fixedDaily: false, purpose: 'nextRound', searchNearbyIfBlocked: true, weatherSensitive: true, outdoorDrying: { minutes: 360, allowsIndoor: false } };
  const run = (value, finishes = 360, busy = []) => placeAdaptiveRounds({ tasks: [{...task, outdoorDrying: { minutes: finishes, allowsIndoor: false }}],
    days: geometry('2026-11-10', 1).map(day => ({ ...day, allowed: [{start: at(8), end: at(8.5)}, {start: at(14), end: at(14.5)}] })),
    busy, fixedLoads: [], today: '2026-11-05', now: start, holidaysConfigured: false, weatherForecast: value })[0];
  const plus = interval => ({...report, intervals: [...report.intervals, interval]});
  assert.equal(run(report).slot.start, at(8));
  assert.equal(run(plus(withAmount(6, 6, 4))).slot.start, at(8));
  assert.equal(run(plus(withAmount(4, 12, 4))).slot.start, at(8));
  const contained = plus(withAmount(8.5, 6, 4));
  assert.equal(run(contained).slot.start, at(14));
  assert.equal(run(contained, 240).slot.start, at(8));
  assert.equal(run(contained, 360, [{start: at(14), end: at(14.5)}]).slot.start, at(8));
  assert.equal(createMetWeatherEvaluator(report, true).containsUnclassifiedRain, undefined);
  assert.equal(createMetWeatherEvaluator(contained).containsUnclassifiedRain, undefined);
  const index = createMetWeatherEvaluator(contained, true);
  assert.equal(index.containsUnclassifiedRain(at(8.5), at(14.5)), true);
  assert.equal(index.containsUnclassifiedRain(at(8.5), at(12.5)), false);
  const onlyNumericRain = { ...baseline, intervals: baseline.intervals.map(row => ({ ...row, precipitationMm: 2, symbol: null })) };
  assert.equal(run(onlyNumericRain).slot.start, at(8));
  assert.equal(run(forecast('2026-11-10', () => true, 1)).slot, null);
});
