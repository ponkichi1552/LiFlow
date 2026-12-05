Pod::Spec.new do |s|
  s.name = 'LiFlowXWing'
  s.version = '1.0.0'
  s.summary = 'X-Wing encapsulation for encrypted LiFlow PDF uploads.'
  s.license = { :type => 'MIT' }
  s.author = 'LiFlow'
  s.homepage = 'https://github.com/ponkichi1552/LiFlow'
  s.source = { :git => 'https://github.com/ponkichi1552/LiFlow.git' }
  s.platforms = { :ios => '16.4' }
  s.swift_version = '5.9'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.dependency 'LiFlowEd25519', '1.0.0'
  s.source_files = 'ios/*.{swift,c,h}'
  s.public_header_files = 'ios/liflow_xwing.h'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'HEADER_SEARCH_PATHS' => '$(inherited) "${PODS_XCFRAMEWORKS_BUILD_DIR}/LiFlowEd25519/Headers"'
  }
end
