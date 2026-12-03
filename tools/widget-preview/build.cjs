/* global __dirname */
const { execFileSync } = require('node:child_process');
const { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const { homedir, tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { samples, sizes } = require('./fixtures.cjs');
const palette = require('../../src/components/planner-color-values.js');

const root = resolve(__dirname, '../..');
const destination = resolve(process.argv[2] ?? join(homedir(), 'Applications', 'LiFlow Widget Preview.app'));
const expoWidgets = join(root, 'src/platform/widgets');
const androidWidgets = join(root, 'modules/liflow-calendar-widget/android/src/main/java/expo/modules/liflowcalendarwidget');
const bundleId = 'com.liflow.widget-preview';

function run(command, args) {
  return execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
}

function compileExpoWidgets() {
  const requireExpo = createRequire(require.resolve('expo/package.json'));
  const { transformSync } = requireExpo('@babel/core');
  const { widgetsPlugin } = requireExpo('babel-preset-expo/build/plugins/widgets-plugin.js');
  const sources = {
    androidChores: ['NextChoreWidget', 'android'],
    iosChores: ['NextChoreWidget', 'ios'],
    iosCalendar: ['TodayCalendarWidget', 'ios'],
  };
  return Object.entries(sources).map(([key, [name, os]]) => {
    const filename = join(expoWidgets, `${name}.${os}.tsx`);
    const { ast } = transformSync(readFileSync(filename, 'utf8'), {
      filename, babelrc: false, configFile: false, ast: true, code: false,
      plugins: [
        ['@babel/plugin-transform-typescript', { isTSX: true }],
        ['@babel/plugin-transform-react-jsx', { runtime: 'automatic' }],
        widgetsPlugin,
      ],
    });
    const layout = ast.program.body.flatMap(node => node.declarations ?? []).find(node => node.id.name === name)?.init;
    if (layout?.type !== 'TemplateLiteral' || layout.quasis.length !== 1 || layout.quasis[0].value.cooked == null) {
      throw new Error(`Widget layout could not be extracted from ${filename}`);
    }
    return `${key}: (${layout.quasis[0].value.cooked})`;
  }).join(',\n');
}

function findJsonJar() {
  if (process.env.LIFLOW_PREVIEW_JSON_JAR) return process.env.LIFLOW_PREVIEW_JSON_JAR;
  const cache = join(process.env.GRADLE_USER_HOME ?? join(homedir(), '.gradle'), 'caches/modules-2/files-2.1/org.json/json');
  if (existsSync(cache)) {
    const jars = readdirSync(cache, { recursive: true })
      .filter(file => /\/json-\d+\.jar$/u.test(file)).sort();
    if (jars.length) return join(cache, jars.at(-1));
  }
  throw new Error('Set LIFLOW_PREVIEW_JSON_JAR to an org.json JSON-java jar.');
}

function renderAndroidCalendar(working, resources) {
  const studio = process.env.LIFLOW_PREVIEW_ANDROID_STUDIO ?? '/Applications/Android Studio.app';
  const compiler = process.env.LIFLOW_PREVIEW_KOTLINC ?? join(studio, 'Contents/plugins/Kotlin/kotlinc/bin/kotlinc');
  const java = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, 'bin/java') : 'java';
  const json = findJsonJar();
  const provider = readFileSync(join(androidWidgets, 'CalendarWidgetProvider.kt'), 'utf8');
  const format = provider.match(/^internal enum class CalendarWidgetFormat \{[\s\S]*?^\}/mu);
  if (!format) throw new Error('CalendarWidgetFormat could not be extracted.');
  const formatFile = join(working, 'CalendarWidgetFormat.kt');
  writeFileSync(formatFile, `package expo.modules.liflowcalendarwidget\nimport android.util.SizeF\n${format[0]}\n`);
  const dataFile = join(working, 'calendar.json');
  writeFileSync(dataFile, JSON.stringify({ samples: samples.calendar, sizes }));
  const bridge = join(__dirname, 'android');
  const sources = readdirSync(bridge).filter(name => name.endsWith('.kt')).map(name => join(bridge, name));
  const jar = join(working, 'preview.jar');
  run(compiler, ['-nowarn', '-classpath', json, '-include-runtime', '-d', jar, ...sources, formatFile,
    join(androidWidgets, 'CalendarWidgetAxis.kt'), join(androidWidgets, 'CalendarWidgetView.kt')]);
  const output = join(resources, 'calendar');
  mkdirSync(output);
  run(java, ['-Djava.awt.headless=true', '-cp', `${jar}:${json}`, 'expo.modules.liflowcalendarwidget.RenderKt', dataFile, output]);
}

function main() {
  if (process.platform !== 'darwin') throw new Error('The preview app builds on macOS.');
  if (!destination.endsWith('.app')) throw new Error('The output path must end in .app.');
  if (existsSync(destination) && run('/usr/libexec/PlistBuddy', ['-c', 'Print CFBundleIdentifier', join(destination, 'Contents/Info.plist')]) !== bundleId) {
    throw new Error(`The output path is used by another app: ${destination}`);
  }
  const working = mkdtempSync(join(tmpdir(), 'liflow-widget-preview-'));
  try {
    const contents = join(working, 'LiFlow Widget Preview.app/Contents');
    const resources = join(contents, 'Resources');
    const binary = join(contents, 'MacOS/WidgetPreview');
    mkdirSync(join(contents, 'MacOS'), { recursive: true });
    mkdirSync(resources);
    for (const file of ['index.html', 'preview.css', 'preview.js']) copyFileSync(join(__dirname, file), join(resources, file));
    const data = { samples, sizes, palette };
    writeFileSync(join(resources, 'layouts.js'), `(() => {
const { previewData, _jsx, _jsxs, _Fragment, Box, Button, Column, Row, Text, HStack, Image, Link, Overlay, Rectangle, Spacer, ProgressView,
  LinearProgressIndicator, progressViewStyle, tint,
  VStack, ZStack, background, border, buttonStyle, containerBackground, fillMaxWidth, font, height, width,
  foregroundStyle, lineLimit, padding, paddingAll, accessibilityHidden, accessibilityLabel, contentShape, cornerRadius,
  fixedSize, frame, layoutPriority, offset, opacity, privacySensitive, strikethrough, widgetURL, shapes } = globalThis.widgetPreviewGlobals;
Object.assign(previewData, ${JSON.stringify(data)}, { layouts: {
${compileExpoWidgets()}
} });
})();\n`);
    renderAndroidCalendar(working, resources);
    copyFileSync(join(__dirname, 'Info.plist'), join(contents, 'Info.plist'));
    run('xcrun', ['swiftc', '-O', '-module-cache-path', join(working, 'swift-cache'), join(__dirname, 'WidgetPreview.swift'), '-o', binary]);
    const sourceApp = resolve(contents, '..');
    run('/usr/bin/codesign', ['--force', '--sign', '-', sourceApp]);
    mkdirSync(resolve(destination, '..'), { recursive: true });
    run('/usr/bin/ditto', [sourceApp, destination]);
    console.log(destination);
  } finally {
    rmSync(working, { recursive: true, force: true });
  }
}

main();
