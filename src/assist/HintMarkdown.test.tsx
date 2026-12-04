import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { HintMarkdown, parseMarkdownBlocks } from './HintMarkdown';

const render = (markdown: string) => renderToStaticMarkup(<HintMarkdown markdown={markdown} />);

describe('HintMarkdown', () => {
  it('splits paragraphs, lists, fences, and display math', () => {
    const blocks = parseMarkdownBlocks(
      ['First line', 'continues here.', '', '- one', '- two', '', '```ts', 'const a = 1;', '```', '$$', 'u = k_p e', '$$'].join('\n'),
    );
    expect(blocks).toEqual([
      { kind: 'paragraph', text: 'First line continues here.' },
      { kind: 'list', items: ['one', 'two'] },
      { kind: 'code', code: 'const a = 1;' },
      { kind: 'math', tex: 'u = k_p e' },
    ]);
  });

  it('renders inline formatting and math', () => {
    const html = render('Try **raising** *kd* in `createPidController` so $u = k_p e$ settles.');
    expect(html).toContain('<strong>raising</strong>');
    expect(html).toContain('<em>kd</em>');
    expect(html).toContain('<code>createPidController</code>');
    expect(html).toContain('class="katex"');
  });

  it('does not treat dollars inside code or prices as math', () => {
    const html = render('Use `cost = $5` and it costs $5 or $10 total.');
    expect(html).toContain('<code>cost = $5</code>');
    expect(html).not.toContain('katex');
  });

  it('never injects HTML from the hint text', () => {
    const html = render('<img src=x onerror=alert(1)> **<b>bold</b>**\n\n```\n<script>alert(1)</script>\n```');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<b>');
    expect(html).toContain('&lt;img');
  });

  it('keeps KaTeX from running commands that could inject links or HTML', () => {
    const html = render('$\\href{javascript:alert(1)}{x}$ $\\htmlId{a}{b}$');
    // KaTeX refuses both commands; the source only survives as text in its MathML annotation.
    expect(html).not.toContain('href=');
    expect(html).not.toContain('id="a"');
  });
});
