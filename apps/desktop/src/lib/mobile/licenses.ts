/**
 * The licenses that ship inside the APK (`assets/licenses`, bundled by
 * `build.gradle.kts`): Termru's own and the two font families. `MainActivity`
 * hands them to the page one file at a time (`TermruAssets.license`) and only
 * by these names. Outside the Android app there is no bridge: the page then
 * says the text is not available instead of showing nothing.
 */

export interface License {
  /** The file name inside `assets/licenses`. */
  file: 'LICENSE' | 'OFL-Geist.txt' | 'IBM-Plex-Mono-OFL.txt';
  title: string;
  kind: string;
}

export const LICENSES: readonly License[] = [
  { file: 'LICENSE', title: 'Termru', kind: 'Apache License 2.0' },
  { file: 'OFL-Geist.txt', title: 'Geist and Geist Mono', kind: 'SIL Open Font License 1.1' },
  { file: 'IBM-Plex-Mono-OFL.txt', title: 'IBM Plex Mono', kind: 'SIL Open Font License 1.1' },
];

interface AssetsBridge {
  license(name: string): string;
}

declare global {
  interface Window {
    TermruAssets?: AssetsBridge;
  }
}

/** The text of a license, or `null` when the app cannot read it. */
export function loadLicense(file: License['file']): string | null {
  try {
    const text = window.TermruAssets?.license(file);
    return typeof text === 'string' && text.length > 0 ? text : null;
  } catch {
    return null;
  }
}
