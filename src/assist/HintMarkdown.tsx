import katex from 'katex';
import 'katex/dist/katex.min.css';
import { Fragment, type ReactNode } from 'react';

/**
 * Renders the hint markdown subset: paragraphs, **bold**, *italic*, `code`, "- " bullet lists,
 * ``` fences, and $inline$ / $$display$$ math.
 *
 * Hints can come from Claude reading a player's code, so everything is rendered as text nodes.
 * The only HTML injected is KaTeX's own output, with `trust: false`.
 */
export function HintMarkdown({ markdown, className }: { markdown: string; className?: string }) {
  return <div className={className ?? 'assist-markdown'}>{parseBlocks(markdown)}</div>;
}

type Block =
  | { kind: 'paragraph'; text: string }
  | { kind: 'list'; items: string[] }
  | { kind: 'code'; code: string }
  | { kind: 'math'; tex: string };

export function parseMarkdownBlocks(markdown: string): Block[] {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  let list: string[] | undefined;

  const flush = () => {
    if (paragraph.length > 0) blocks.push({ kind: 'paragraph', text: paragraph.join(' ') });
    paragraph = [];
    if (list) blocks.push({ kind: 'list', items: list });
    list = undefined;
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const trimmed = line.trim();

    if (trimmed.startsWith('```')) {
      flush();
      const code: string[] = [];
      index += 1;
      while (index < lines.length && !lines[index].trim().startsWith('```')) code.push(lines[index++]);
      blocks.push({ kind: 'code', code: code.join('\n') });
      continue;
    }

    if (trimmed.startsWith('$$')) {
      flush();
      const rest = trimmed.slice(2);
      const closing = rest.indexOf('$$');
      if (closing >= 0) {
        blocks.push({ kind: 'math', tex: rest.slice(0, closing).trim() });
        const after = rest.slice(closing + 2).trim();
        if (after) paragraph.push(after);
        continue;
      }
      const tex: string[] = rest ? [rest] : [];
      index += 1;
      while (index < lines.length && !lines[index].includes('$$')) tex.push(lines[index++]);
      if (index < lines.length) {
        const last = lines[index];
        const before = last.slice(0, last.indexOf('$$'));
        if (before.trim()) tex.push(before);
      }
      blocks.push({ kind: 'math', tex: tex.join('\n').trim() });
      continue;
    }

    if (!trimmed) {
      flush();
      continue;
    }

    const bullet = /^\s*[-*]\s+(.*)$/.exec(line);
    if (bullet && !/^\s*\*\*/.test(line)) {
      if (paragraph.length > 0) {
        blocks.push({ kind: 'paragraph', text: paragraph.join(' ') });
        paragraph = [];
      }
      list ??= [];
      list.push(bullet[1]);
      continue;
    }

    if (list && /^\s{2,}\S/.test(line)) {
      // A wrapped continuation of the previous bullet.
      list[list.length - 1] += ` ${trimmed}`;
      continue;
    }

    if (list) {
      blocks.push({ kind: 'list', items: list });
      list = undefined;
    }
    paragraph.push(trimmed);
  }
  flush();
  return blocks;
}

function parseBlocks(markdown: string): ReactNode[] {
  return parseMarkdownBlocks(markdown).map((block, index) => {
    switch (block.kind) {
      case 'paragraph':
        return <p key={index}>{renderInline(block.text)}</p>;
      case 'list':
        return (
          <ul key={index}>
            {block.items.map((item, itemIndex) => (
              <li key={itemIndex}>{renderInline(item)}</li>
            ))}
          </ul>
        );
      case 'code':
        return (
          <pre key={index} className="assist-code">
            <code>{block.code}</code>
          </pre>
        );
      case 'math':
        return <MathTex key={index} tex={block.tex} display />;
    }
  });
}

// Earliest match wins; at the same position the order below decides: code, display math, math, bold, italic.
const INLINE_PATTERN =
  /`([^`]+)`|\$\$([^$]+?)\$\$|\$([^\s$](?:[^$\n]*[^\s$])?)\$|\*\*(.+?)\*\*|\*([^*\s](?:[^*]*[^*\s])?)\*/g;

export function renderInline(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let last = 0;
  let key = 0;
  const pattern = new RegExp(INLINE_PATTERN.source, 'g');
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    if (match.index > last) nodes.push(text.slice(last, match.index));
    const [, code, displayTex, tex, bold, italic] = match;
    if (code !== undefined) nodes.push(<code key={key++}>{code}</code>);
    else if (displayTex !== undefined) nodes.push(<MathTex key={key++} tex={displayTex} display />);
    else if (tex !== undefined) nodes.push(<MathTex key={key++} tex={tex} />);
    else if (bold !== undefined) nodes.push(<strong key={key++}>{renderInline(bold)}</strong>);
    else if (italic !== undefined) nodes.push(<em key={key++}>{renderInline(italic)}</em>);
    last = match.index + match[0].length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes.map((node, index) => (typeof node === 'string' ? <Fragment key={`t${index}`}>{node}</Fragment> : node));
}

function MathTex({ tex, display = false }: { tex: string; display?: boolean }) {
  let html: string;
  try {
    html = katex.renderToString(tex, { throwOnError: false, trust: false, displayMode: display, strict: 'ignore' });
  } catch {
    return <code>{tex}</code>;
  }
  const Tag = display ? 'div' : 'span';
  return <Tag className={display ? 'assist-math-display' : 'assist-math'} dangerouslySetInnerHTML={{ __html: html }} />;
}
