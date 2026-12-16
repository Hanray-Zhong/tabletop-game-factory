import { describe, expect, it } from 'vitest';
import { createStringResolver, escapePlainText } from '../src/index.js';

describe('escapePlainText & StringResolver (Review Focus #5)', () => {
  it('escapes HTML meta-characters strictly in plain text output', () => {
    expect(escapePlainText(`<script title="a&b">'alert'</script>`)).toBe(
      '&lt;script title=&quot;a&amp;b&quot;&gt;&#39;alert&#39;&lt;/script&gt;',
    );
    expect(escapePlainText('Plain 100% safe text')).toBe('Plain 100% safe text');
  });

  it('interpolates {{KEY}}, escapes overrides/defaults, and degrades missing keys to [KEY]', () => {
    const resolver = createStringResolver(
      { CARD_01: 'Card 01', RES_A: 'Resource A' },
      { CARD_01: '<script>x</script>' },
    );

    expect(resolver.format('Play {{CARD_01}} for {{RES_A}} and {{MISSING}}')).toBe(
      'Play &lt;script&gt;x&lt;/script&gt; for Resource A and [MISSING]',
    );
    expect(resolver.resolve('CARD_01')).toBe('&lt;script&gt;x&lt;/script&gt;');
    expect(resolver.resolve('RES_A')).toBe('Resource A');
    expect(resolver.resolve('MISSING')).toBe('[MISSING]');
    expect(resolver.hasOverride('CARD_01')).toBe(true);
    expect(resolver.hasOverride('RES_A')).toBe(false);
  });

  it('guards against Object.prototype keys, XSS in unknown keys, and recursive template expansion', () => {
    const resolver = createStringResolver(
      { SAFE: 'A & B' },
      { RECURSIVE: '{{SAFE}} <b>bold</b>' },
    );

    expect(resolver.resolve('toString')).toBe('[toString]');
    expect(resolver.resolve('constructor')).toBe('[constructor]');
    expect(resolver.resolve('<img src=x>')).toBe('[&lt;img src=x&gt;]');
    expect(resolver.format('{{RECURSIVE}} | {{SAFE}}')).toBe(
      '{{SAFE}} &lt;b&gt;bold&lt;/b&gt; | A &amp; B',
    );
  });

  it('provides formatRaw for React JSX plain-text rendering without HTML entity double-escaping', () => {
    const resolver = createStringResolver(
      { ITEM: 'Default & Item', DESC: "Plain 'text'" },
      { ITEM: "Hero's <Blade> & Shield", RECURSIVE: '{{DESC}} <x>' },
    );

    expect(resolver.formatRaw('Equip {{ITEM}} + {{DESC}} / {{MISSING}}')).toBe(
      "Equip Hero's <Blade> & Shield + Plain 'text' / [MISSING]",
    );
    expect(resolver.format('Equip {{ITEM}}')).toBe(
      'Equip Hero&#39;s &lt;Blade&gt; &amp; Shield',
    );
    expect(resolver.formatRaw('{{toString}} {{constructor}} {{RECURSIVE}}')).toBe(
      '[toString] [constructor] {{DESC}} <x>',
    );
  });
});
