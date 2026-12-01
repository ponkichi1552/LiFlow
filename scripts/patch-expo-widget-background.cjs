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
  const environment = /val environment = getWidgetEnvironment\(appContext\)(?: \+ \("contentHeight" to size\.height\.value\.toDouble\(\)\))?/;
  if (!environment.test(source)) throw new Error(`Could not find widget rendering environment in ${peekPath}`);
  const updated = source.replace(environment,
    'val environment = getWidgetEnvironment(appContext) + ("contentHeight" to size.height.value.toDouble())');
  if (updated !== source) fs.writeFileSync(peekPath, updated);
}
