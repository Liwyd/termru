/**
 * The one way an Android settings page changes a preference: a change is applied
 * to a copy of the preferences and saved at once, and when the store refuses it
 * what is really saved is shown again and a notice says why.
 */
import { notify } from './notify.svelte';
import { errorMessage } from './stores/hosts.svelte';
import { prefs } from './stores/prefs.svelte';
import type { Preferences } from './types';

export async function patchPrefs(change: (draft: Preferences) => void): Promise<void> {
  // The store holds a reactive proxy (it cannot be structured-cloned); the data is plain JSON.
  const next = JSON.parse(JSON.stringify(prefs.prefs)) as Preferences;
  change(next);
  try {
    await prefs.update(next);
  } catch (err) {
    await prefs.load();
    notify({ key: 'prefs.save-failed', values: { detail: errorMessage(err) } });
  }
}
