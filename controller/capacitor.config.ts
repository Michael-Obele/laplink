import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.laplink.app',
  appName: 'Laplink',
  webDir: 'build',
  android: {
    // HTTPS only: the agent base in the wrapped app must be an HTTPS URL
    // (for example Tailscale Serve). Mixed content stays off.
    allowMixedContent: false
  }
  // No server.url: the WebView loads the bundled build. The agent base URL
  // comes from app settings (localStorage laplink_base), see README.
};

export default config;
