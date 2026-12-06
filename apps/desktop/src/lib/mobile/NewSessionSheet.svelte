<script lang="ts">
  import BottomSheet from '../components/BottomSheet.svelte';
  import { overlaysSettled } from '../overlay-history';
  import { connectFlow } from '../stores/connect.svelte';
  import { sessions } from '../stores/sessions.svelte';
  import type { Host } from '../types';
  import HostPicker from './HostPicker.svelte';
  import { sessionUi } from './session-ui.svelte';

  /**
   * "New session": pick a host (it connects, asking for what it needs) or open
   * a shell on this phone. The session screen opens by itself when the new
   * tab appears (`MobileApp`), so the sheet only starts the session.
   */
  function close(): void {
    sessionUi.creating = false;
  }

  async function then(action: () => unknown): Promise<void> {
    close();
    await overlaysSettled();
    await action();
  }
</script>

<BottomSheet
  open={sessionUi.creating}
  onclose={close}
  title="New session"
  description="Pick a host, or open a shell on this phone."
  closeButton
>
  <HostPicker
    onpick={(host: Host) => void then(() => connectFlow.request(host))}
    onshell={() => void then(() => sessions.openLocal())}
  />
</BottomSheet>
