import { parse } from 'svelte/compiler';
import fa from './src/lib/i18n/fa.json' with { type: 'json' };

const ATTRIBUTE_NAMES = new Set(['aria-label', 'aria-description', 'placeholder', 'title']);

/** Compile-time localization of static Svelte UI copy. Expressions are left alone. */
export function localizeMyketMarkup(source: string): string {
  const ast = parse(source);
  const edits: { start: number; end: number; value: string }[] = [];

  function addText(node: { start: number; end: number; data: string }): void {
    const raw = source.slice(node.start, node.end);
    const leading = raw.match(/^\s*/)?.[0] ?? '';
    const trailing = raw.match(/\s*$/)?.[0] ?? '';
    const body = raw.slice(leading.length, raw.length - trailing.length || undefined);
    const key = body.replace(/\s+/g, ' ').trim();
    const translated = fa[key as keyof typeof fa];
    if (translated && translated !== key) {
      edits.push({ start: node.start, end: node.end, value: `${leading}${translated}${trailing}` });
    }
  }

  function visit(value: unknown): void {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      for (const entry of value) visit(entry);
      return;
    }
    const node = value as Record<string, unknown>;
    if (
      node.type === 'Text' &&
      typeof node.start === 'number' &&
      typeof node.end === 'number' &&
      typeof node.data === 'string'
    ) {
      addText(node as { start: number; end: number; data: string });
      return;
    }
    if (node.type === 'Attribute') {
      if (ATTRIBUTE_NAMES.has(String(node.name))) {
        const parts = node.value;
        if (Array.isArray(parts) && parts.length === 1) {
          const part = parts[0] as Record<string, unknown>;
          if (
            part.type === 'Text' &&
            typeof part.start === 'number' &&
            typeof part.end === 'number'
          ) {
            addText(part as { start: number; end: number; data: string });
          }
        }
      }
      return;
    }
    for (const child of Object.values(node)) visit(child);
  }

  visit(ast.html);
  for (const edit of edits.sort((a, b) => b.start - a.start)) {
    source = source.slice(0, edit.start) + edit.value + source.slice(edit.end);
  }
  return source;
}

/** Translate literal notice copy in its allow-listed catalogue only. */
export function localizeNoticeCopy(source: string): string {
  const start = source.indexOf('const COPY: Record<NoticeKey, Copy> = {');
  if (start < 0) return source;
  const end = source.indexOf('\n};', start);
  if (end < 0) return source;
  const prefix = source.slice(0, start);
  const body = source.slice(start, end);
  const suffix = source.slice(end);
  const translated = body.replace(
    /(['"])((?:\\.|(?!\1)[^\\])*)\1/g,
    (literal, quote: string, raw: string) => {
      const value = raw.replace(/\\'/g, "'").replace(/\\"/g, '"').replace(/\\n/g, '\n');
      const result = fa[value as keyof typeof fa];
      return result ? `${quote}${result.replaceAll(quote, `\\${quote}`)}${quote}` : literal;
    },
  );
  return prefix + translated + suffix;
}

export function myketPersianPlugin(enabled: boolean) {
  return {
    name: 'termru-myket-persian-static-ui',
    enforce: 'pre' as const,
    transform(source: string, id: string) {
      if (!enabled) return null;
      if (id.includes('?')) return null;
      const file = id.split('?')[0] ?? '';
      if (file.endsWith('.svelte')) {
        source = source
          .replace("import('../stores/updates.svelte')", 'Promise.resolve(null as never)')
          .replace("import('../components/UpdatePanel.svelte')", 'Promise.resolve(null as never)');
        return { code: localizeMyketMarkup(source), map: null };
      }
      if (file.endsWith('/notify.svelte.ts'))
        return { code: localizeNoticeCopy(source), map: null };
      return null;
    },
  };
}
