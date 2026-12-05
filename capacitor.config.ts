import { CapacitorConfig } from '@capacitor/cli';
const config: CapacitorConfig = {
  appId: 'com.yaseeni.crm',
  appName: 'Yaseeni CRM',
  webDir: 'public',
  server: {
    url: 'https://wa.yaseenis.com',
    cleartext: false,
    androidScheme: 'https'
  },
  plugins: {
    SplashScreen: { launchShowDuration: 1200, backgroundColor: '#0b141a' }
  }
};
export default config;
