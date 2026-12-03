/* global __dirname */
const fs = require('node:fs');
const path = require('node:path');

const intentPath = path.join(
  __dirname,
  '../node_modules/expo-widgets/ios/Widgets/AppIntent.swift',
);

if (fs.existsSync(intentPath)) {
  const source = fs.readFileSync(intentPath, 'utf8');
  const interactionIntent = /(struct WidgetUserInteraction: AppIntent \{[^@]*?static var isDiscoverable: Bool = false)(?:\r?\n  static var openAppWhenRun: Bool = (?:true|false))?/;
  if (!interactionIntent.test(source)) {
    throw new Error(`Could not find WidgetUserInteraction AppIntent in ${intentPath}`);
  }

  // The native journal saves a widget tap even if the app process has not started.
  const updated = source.replace(interactionIntent, '$1\n  static var openAppWhenRun: Bool = false');
  if (updated !== source) fs.writeFileSync(intentPath, updated);
}

// Glance supplies the real available height for each orientation.
const peekPath = path.join(__dirname,
  '../node_modules/expo-widgets/android/src/main/java/expo/modules/widgets/ExpoWidgetsPeekWidget.kt');
if (fs.existsSync(peekPath)) {
  const source = fs.readFileSync(peekPath, 'utf8');
  const environment = /val environment = getWidgetEnvironment\(appContext\)(?: \+ \("contentHeight" to size\.height\.value\.toDouble\(\)\))?(?: \+ \("contentWidth" to size\.width\.value\.toDouble\(\)\))?/;
  if (!environment.test(source)) throw new Error(`Could not find widget rendering environment in ${peekPath}`);
  const updated = source.replace(environment,
    'val environment = getWidgetEnvironment(appContext) + ("contentHeight" to size.height.value.toDouble()) + ("contentWidth" to size.width.value.toDouble())');
  if (updated !== source) fs.writeFileSync(peekPath, updated);
}

// Give the chore card a direct launcher action, including when it only asks the user to update or verify access.
// Completion buttons keep their own native targets and journal the accepted occurrence.
const treePath = path.join(__dirname,
  '../node_modules/expo-widgets/android/src/main/java/expo/modules/widgets/ExpoWidgetEmittableTree.kt');
if (fs.existsSync(treePath)) {
  const source = fs.readFileSync(treePath, 'utf8');
  const root = /(return EmittableColumn\(\)\.also \{ root ->\n)(?:    if \(source is InteractionSource\.Widget && source\.name == "NextChoreWidget"\) \{\n[\s\S]*?^    \}\n)?(    root\.children \+= toPeekNodes\(converterContext, source\))/m;
  const withHomeAction = `return EmittableColumn().also { root ->
    if (source is InteractionSource.Widget && source.name == "NextChoreWidget") {
      root.modifier = GlanceModifier.fillMaxSize()
        .background(ImageProvider(R.drawable.liflow_chore_widget_surface), contentScale = ContentScale.FillBounds)
      val main = context.packageManager.getLaunchIntentForPackage(context.packageName)?.component
      if (main != null) {
        val home = android.content.Intent(android.content.Intent.ACTION_VIEW, android.net.Uri.parse("houseworkplanner:///"))
          .setComponent(main)
          .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK or android.content.Intent.FLAG_ACTIVITY_CLEAR_TOP or android.content.Intent.FLAG_ACTIVITY_SINGLE_TOP)
        root.modifier = root.modifier
          .clickable(androidx.glance.appwidget.action.actionStartActivity(home))
      }
    }
    root.children += toPeekNodes(converterContext, source)`;
  if (!root.test(source)) throw new Error(`Could not find Android widget root in ${treePath}`);
  let updated = source.replace(root, withHomeAction);
  const button = '  val modifier = props.buttonModifier(converterContext)';
  const withAccessibilityLabel = `  val description = props.label?.takeIf {
    source is InteractionSource.Widget && source.name == "NextChoreWidget" && props.target?.startsWith("complete:") == true
  }
  val buttonModifier = props.buttonModifier(converterContext)
  val modifier = if (description == null) buttonModifier else buttonModifier.semantics { contentDescription = description }`;
  if (!updated.includes(withAccessibilityLabel)) {
    if (!updated.includes(button)) throw new Error(`Could not find Android widget button in ${treePath}`);
    updated = updated.replace(button, withAccessibilityLabel);
  }
  if (updated !== source) fs.writeFileSync(treePath, updated);

  // Draw the card as a resource on every supported launcher. Glance cornerRadius only clips on API 31+.
  const resources = path.join(path.dirname(treePath), '../../../../res');
  const palette = require('../src/components/planner-color-values.js');
  const squarePath = 'M5.25,2 L12.75,2 Q16,2 16,5.25 L16,12.75 Q16,16 12.75,16 L5.25,16 Q2,16 2,12.75 L2,5.25 Q2,2 5.25,2 Z';
  const drawable = paths => `<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="18dp" android:height="18dp" android:viewportWidth="18" android:viewportHeight="18">
  ${paths}
</vector>
`;
  const writeResource = (folder, name, value) => {
    const destination = path.join(resources, folder, `${name}.xml`);
    if (!fs.existsSync(destination) || fs.readFileSync(destination, 'utf8') !== value) {
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.writeFileSync(destination, value);
    }
  };
  for (const [folder, scheme] of [['drawable', 'light'], ['drawable-night', 'dark']]) {
    const shape = `<shape xmlns:android="http://schemas.android.com/apk/res/android" android:shape="rectangle">
  <solid android:color="${palette.surface[scheme]}" />
  <stroke android:width="1dp" android:color="${palette.border[scheme]}" />
  <corners android:radius="20dp" />
</shape>
`;
    writeResource(folder, 'liflow_chore_widget_surface', shape);
    writeResource(folder, 'liflow_chore_widget_summary', `<shape xmlns:android="http://schemas.android.com/apk/res/android" android:shape="rectangle">
  <solid android:color="${palette.accentSoft[scheme]}" />
  <corners android:radius="10dp" />
</shape>
`);
    writeResource(folder, 'liflow_chore_widget_check', drawable(
      `<path android:pathData="${squarePath}" android:strokeWidth="1.5" android:strokeColor="${palette.muted[scheme]}" />`,
    ));
    writeResource(folder, 'liflow_chore_widget_done', drawable(`<path android:pathData="${squarePath}" android:fillColor="${palette.accent[scheme]}" />
  <path android:pathData="M5.5,9 L8,11.5 L12.5,6.5" android:strokeColor="${palette.accentInk[scheme]}"
      android:strokeWidth="1.5" android:strokeLineCap="round" android:strokeLineJoin="round" />`));
  }
  // The widget runtime looks up the icons by name.
  writeResource('raw', 'liflow_chore_widget_keep', `<resources xmlns:tools="http://schemas.android.com/tools"
    tools:keep="@drawable/liflow_chore_widget_check,@drawable/liflow_chore_widget_done,@drawable/liflow_chore_widget_summary" />
`);
}
