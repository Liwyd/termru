/// <reference types="vite/client" />

interface ImportMetaEnv {
  /**
   * Where this build is distributed. `play` is the Google Play build: it does
   * not download or install updates itself (Play's policy), so everything that
   * checks for, downloads or installs an update is left out of it, and
   * Settings > About says updates arrive through Google Play. Unset (or any
   * other value) is the self-distributed build with the in-app updater.
   */
  readonly VITE_TERMRU_DISTRIBUTION?: string;
}
