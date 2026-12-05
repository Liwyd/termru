<script lang="ts">
  import { moveEntries, runMove } from '../dock-entries';
  import { dockUi } from '../stores/dock-ui.svelte';
  import PopMenu from './PopMenu.svelte';

  /**
   * The menu that moves a tab or a pane without dragging it: Move… (a dialog
   * to choose the pane and the side), Move to new tab and Move to new window.
   * A right click on a tab or a pane header opens it, and so does the Menu key
   * or Shift+F10 on a tab; the More menu of the toolbar has the same entries
   * for the pane on screen.
   */
  const menu = $derived(dockUi.menu);
  const entries = $derived(menu ? moveEntries(menu.source) : []);
</script>

<PopMenu
  open={menu !== null}
  x={menu?.x ?? 0}
  y={menu?.y ?? 0}
  animate={menu?.animate ?? true}
  label="Move"
  items={entries}
  onchoose={(id) => {
    if (menu) runMove(id, menu.source);
  }}
  onclose={() => dockUi.closeMenu()}
/>
