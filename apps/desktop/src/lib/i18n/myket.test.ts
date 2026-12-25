import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  localizeMyketMarkup,
  localizeNoticeCopy,
  myketPersianPlugin,
} from '../../../myket-persian';
import { uiCount, uiText } from './ui-text';

afterEach(() => vi.unstubAllEnvs());

describe('Myket Persian build localization', () => {
  it('translates only static UI text and approved accessibility attributes', () => {
    const result = localizeMyketMarkup(
      '<button class="Copy" aria-label="Copy the device ID">Copy</button><p>{host.name}</p>',
    );
    expect(result).toContain('class="Copy"');
    expect(result).toContain('aria-label="رونوشت شناسه دستگاه"');
    expect(result).toContain('>رونوشت</button>');
    expect(result).toContain('{host.name}');
  });

  it('does not transform Svelte files for other Android distributions', () => {
    const plugin = myketPersianPlugin(false);
    expect(plugin.transform('<p>Settings</p>', '/src/Settings.svelte')).toBeNull();
  });

  it('skips virtual style requests and does not bundle updates for Myket', () => {
    const plugin = myketPersianPlugin(true);
    expect(plugin.transform('.x { color: red }', '/src/Page.svelte?svelte&type=style')).toBeNull();
    const source = "if (yes) void import('../components/UpdatePanel.svelte');";
    const result = plugin.transform(source, '/src/mobile/AboutPage.svelte');
    expect(result?.code).not.toContain("import('../components/UpdatePanel.svelte')");
  });

  it('localizes notice catalogue copy without touching notice values', () => {
    const source = `const COPY: Record<NoticeKey, Copy> = {\n  'clipboard.copy-failed': { title: 'Could not copy', description: detail },\n};`;
    const result = localizeNoticeCopy(source);
    expect(result).toContain("title: 'رونوشت انجام نشد'");
    expect(result).toContain('description: detail');
  });

  it('localizes dynamic summaries only when the Myket build is selected', () => {
    expect(uiText('Settings')).toBe('Settings');
    vi.stubEnv('VITE_TERMRU_DISTRIBUTION', 'myket');
    expect(uiText('Settings')).toBe('تنظیمات');
    expect(uiCount(2, 'host')).toBe('۲ میزبان');
  });
});
