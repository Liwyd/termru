<script lang="ts">
  import { prefs } from '../stores/prefs.svelte';
  import { appearanceFromPrefs } from '../terminal/appearance';

  /**
   * A static specimen of the terminal with the preferences applied: the font,
   * its size, the line height, the cursor and the colours of the current
   * theme. It is not a terminal and moves nothing: the cursor does not blink
   * here even when the terminal's does (nothing in chrome animates the caret).
   */

  /** xterm's cell height is about 1.3 times the font size; the line height multiplies it. */
  const GLYPH_ROW = 1.3;

  const terminal = $derived(prefs.prefs.terminal);
  const colors = $derived(appearanceFromPrefs().theme.colors);
  const row = $derived(Math.round(terminal.font_size * GLYPH_ROW * terminal.line_height * 10) / 10);
</script>

<figure class="preview">
  <figcaption>Live appearance preview · no connection</figcaption>
  <div
    class="screen"
    aria-hidden="true"
    data-testid="preview-screen"
    style:font-family={terminal.font_family}
    style:font-size="{terminal.font_size}px"
    style:line-height="{row}px"
    style:--row="{row}px"
    style:background={colors.background}
    style:color={colors.foreground}
  >
    <div class="line">
      <span style:color={colors.cyan}>ops@atlas</span>
      <span style:color={colors.white}>~</span> $ ls /srv/atlas
    </div>
    <div class="line files">
      <span style:color={colors.blue}>current/</span>
      <span style:color={colors.blue}>releases/</span>
      <span style:color={colors.blue}>compose.yml</span>
    </div>
    <div class="line">
      <span style:color={colors.green}>√</span> Service ready · All checks passed
    </div>
    <div class="line">
      <span style:color={colors.cyan}>ops@atlas</span>
      <span style:color={colors.white}>~</span> $
      <span class="cursor {terminal.cursor_style}" style:background={colors.cursor}></span>
    </div>
  </div>
  <p class="sr-only">
    A sample of terminal text in {terminal.font_family} at {terminal.font_size} pixels, line height {terminal.line_height},
    with a {terminal.cursor_style} cursor.
  </p>
</figure>

<style>
  /* A pane, as in a session: the terminal colour, 12 px corners on Android and
     a trimmed 6 px panel on the desktop, no edge. */
  .preview {
    margin: 0;
    border-radius: var(--termru-radius-preview);
    background: var(--termru-terminal, var(--termru-raised));
    overflow: hidden;
  }

  figcaption {
    padding: var(--termru-space-12) var(--termru-space-16) 0;
    font-family: var(--termru-font-mono);
    font-size: var(--termru-text-meta-size);
    line-height: var(--termru-text-meta-lh);
    color: var(--termru-text-3);
    background: var(--termru-terminal, var(--termru-raised));
  }

  .screen {
    padding: var(--termru-space-8) var(--termru-space-16) var(--termru-space-16);
    overflow: hidden;
    white-space: nowrap;
  }

  .files {
    display: flex;
    gap: 2ch;
  }

  .cursor {
    display: inline-block;
    vertical-align: bottom;
  }

  .cursor.block {
    width: 1ch;
    height: calc(var(--row) * 0.8);
  }

  .cursor.bar {
    width: 2px;
    height: calc(var(--row) * 0.8);
  }

  .cursor.underline {
    width: 1ch;
    height: 2px;
    margin-bottom: calc(var(--row) * 0.12);
  }

  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
  }
</style>
