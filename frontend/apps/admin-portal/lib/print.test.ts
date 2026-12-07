import { describe, expect, it } from 'vitest';
import { escapeHtml, printDocument } from './print';

describe('print', () => {
  it('escapes markup in printed values', () => {
    expect(escapeHtml(`<b>"Tom" & 'Jerry'</b>`)).toBe(
      '&lt;b&gt;&quot;Tom&quot; &amp; &#39;Jerry&#39;&lt;/b&gt;',
    );
  });

  it('prints on whatever roll the printer has: 72 mm of print on 80 mm paper, 48 mm on 58 mm', () => {
    const receipt = printDocument('A<1>', '<p>x</p>');

    expect(receipt).toContain('<title>A&lt;1&gt;</title>');
    // "size: 80mm auto" is not CSS: Chrome and Edge dropped it and printed on Letter. The printer's
    // own paper sets the page; no page margin, so the slip sits in the width the head prints.
    expect(receipt).toContain('@page { margin: 0; }');
    expect(receipt).not.toMatch(/[{;\s]size\s*:/);
    expect(receipt).toMatch(/body \{[^}]*max-width: 72mm/);
    expect(receipt).toMatch(/@media \(max-width: 65mm\) \{\s*body \{[^}]*max-width: 48mm/);
    expect(printDocument('A', '', '@page { size: A4; }')).not.toContain('72mm');
  });
});
