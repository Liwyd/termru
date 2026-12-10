import { mount } from 'svelte';
// Self-hosted fonts (SIL OFL): the CSP is `font-src 'self'`, so no font may
// come from a remote URL. Vite copies them into the bundle. Geist and Geist
// Mono are the interface and the terminal default (`fonts.css`); IBM Plex Mono
// stays bundled because it is a font the user can choose in Preferences (the
// Latin subsets only: the interface is English).
import './fonts.css';
import '@fontsource/ibm-plex-mono/latin-400.css';
import '@fontsource/ibm-plex-mono/latin-500.css';
import '@fontsource/ibm-plex-mono/latin-ext-400.css';
import '@fontsource/ibm-plex-mono/latin-ext-500.css';
import '@xterm/xterm/css/xterm.css';
import { isAndroidShell } from './lib/platform';
import './app.css';
// The tokens and the terminal palettes branch on the shell. It has to be set
// before the first paint, or a frame of desktop colours would flash on Android.
document.documentElement.dataset.shell = isAndroidShell() ? 'android' : 'desktop';
// Build the touch shell only for the Android Tauri target. Keep the desktop
// shell and its platform-specific commands out of the Android bundle. The
// condition stays inline: Vite folds the build-time constant and drops the
// unreached shell, and the Play bundle check requires the desktop updater
// commands to be absent.
const { default: App } =
  import.meta.env.TAURI_ENV_PLATFORM === 'android'
    ? await import('./lib/mobile/MobileApp.svelte')
    : await import('./App.svelte');

const app = mount(App, {
  target: document.getElementById('app') as HTMLElement,
});

export default app;
