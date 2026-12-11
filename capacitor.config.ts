import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.editeasygame.app',
  appName: 'Edit EasyGame',
  webDir: 'dist',
  plugins: {
    SystemBars: {
      // Same as the default, plus it gives the page the real status/navigation bar heights
      // as CSS variables (used by --app-safe-top / --app-safe-bottom in index.css).
      insetsHandling: 'css',
    },
  },
};

export default config;
