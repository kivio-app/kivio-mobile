const build = Number(process.env.KIVIO_BUILD || 20)
if (!Number.isSafeInteger(build) || build <= 0) throw new Error('Invalid build number')
// Preserve exact marketing version strings for historical builds 1..19; build 20+ reads package.json.
const LEGACY_BUILD_VERSIONS = {
  1: '0.1.0',
  2: '0.2.0',
  3: '1.0.0',
  4: '1.0.1',
  5: '1.0.2',
  6: '1.0.3',
  7: '1.0.4',
  8: '1.0.4',
  9: '1.0.5',
  10: '1.0.5',
  11: '1.0.5',
  12: '1.0.5',
  13: '1.0.6',
  14: '1.0.7',
  15: '1.0.8',
  16: '1.0.9',
  17: '1.0.10',
  18: '1.0.11',
  19: '1.0.12',
}
const version = LEGACY_BUILD_VERSIONS[build] || require('./package.json').version
const apns = process.env.KIVIO_APNS_ENVIRONMENT
if (apns && !['development', 'production'].includes(apns)) throw new Error('Invalid APNs environment')
const appGroup = 'group.app.kivio.mobile'
const phoneBuild = process.env.KIVIO_PHONE_BUILD === '1'
module.exports = {
  name: 'Kivio',
  slug: 'kivio-mobile',
  version,
  scheme: phoneBuild ? ['kiviolocal', 'kiviomobile'] : 'kiviomobile',
  icon: './assets/icon.png',
  orientation: 'default',
  userInterfaceStyle: 'automatic',
  android: {
    package: phoneBuild ? 'app.kivio.mobile.local' : 'app.kivio.mobile',
    versionCode: build,
    allowBackup: false,
    softwareKeyboardLayoutMode: 'resize',
    permissions: ['android.permission.POST_NOTIFICATIONS', 'android.permission.RECORD_AUDIO'],
    blockedPermissions: [
      'android.permission.SYSTEM_ALERT_WINDOW',
      'android.permission.READ_EXTERNAL_STORAGE',
      'android.permission.WRITE_EXTERNAL_STORAGE',
      'android.permission.READ_MEDIA_IMAGES',
      'android.permission.READ_MEDIA_VIDEO',
      'android.permission.READ_MEDIA_AUDIO',
    ],
  },
  ios: {
    bundleIdentifier: 'app.kivio.mobile',
    buildNumber: String(build),
    supportsTablet: true,
    entitlements: {
      'com.apple.security.application-groups': [appGroup],
      ...(apns ? { 'aps-environment': apns } : {}),
    },
    infoPlist: {
      KivioAppGroup: appGroup,
      NSRemindersFullAccessUsageDescription: '在你点按保存后，向系统提醒事项写入指定的任务和提醒时间。Kivio 不读取已有提醒内容。',
      KivioReturnScheme: 'kiviomobile',
      ...(apns ? { KivioAPNsEnvironment: apns } : {}),
      NSLocalNetworkUsageDescription: '连接你选择的本地 Kivio 电脑，读取项目并继续对话。',
      NSSpeechRecognitionUsageDescription: '将语音在设备上转为可编辑的草稿。',
      NSMicrophoneUsageDescription: '听写对话草稿，确认后才会发给电脑。',
      NSSupportsLiveActivities: true,
      CADisableMinimumFrameDurationOnPhone: true,
      UIRequiresFullScreen: false,
      UIApplicationSupportsIndirectInputEvents: true,
    },
  },
  plugins: [
    ['expo-camera', { cameraPermission: '扫描 Kivio 配对码或为对话拍照。', recordAudioAndroid: false }],
    [
      'expo-image-picker',
      { photosPermission: '为正在编辑的对话选择照片。', cameraPermission: '为对话拍照。' },
    ],
    'expo-localization',
    [
      'expo-build-properties',
      {
        android: {
          usesCleartextTraffic: false,
          compileSdkVersion: 37,
          targetSdkVersion: 36,
          buildToolsVersion: '37.0.0',
        },
      },
    ],
    './scripts/withAndroid',
    './scripts/withApple',
  ],
}
