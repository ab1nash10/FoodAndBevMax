// A release build may speak plain http to this phone's localhost only: the USB build reaches the
// PC's dev services through `adb reverse` (lib/server.ts). Every other address stays https-only.
// (It also replaces the debug build's allow-all, so a debug build reaches Metro over USB, not Wi-Fi.)
const fs = require('fs');
const path = require('path');
const { withAndroidManifest, withDangerousMod } = require('expo/config-plugins');

const NETWORK_SECURITY = `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
  <domain-config cleartextTrafficPermitted="true">
    <domain includeSubdomains="false">localhost</domain>
    <domain includeSubdomains="false">127.0.0.1</domain>
  </domain-config>
</network-security-config>
`;

module.exports = function localhostHttp(config) {
  const withFile = withDangerousMod(config, [
    'android',
    (modConfig) => {
      const folder = path.join(modConfig.modRequest.platformProjectRoot, 'app/src/main/res/xml');
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, 'network_security_config.xml'), NETWORK_SECURITY);
      return modConfig;
    },
  ]);

  return withAndroidManifest(withFile, (modConfig) => {
    modConfig.modResults.manifest.application[0].$['android:networkSecurityConfig'] =
      '@xml/network_security_config';
    return modConfig;
  });
};
