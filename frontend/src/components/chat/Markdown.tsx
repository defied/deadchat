import { createContext, memo, useContext, useState } from 'react';
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter';
import { vscDarkPlus } from 'react-syntax-highlighter/dist/esm/styles/prism';
import { Check, Copy } from 'lucide-react';
import { MermaidBlock } from '../MermaidBlock';
import { MediaImage } from '../MediaImage';

// Agents reference generated media as [media:123] or ![alt](media:123).
const MEDIA_REF_RE = /!\[[^\]]*\]\(media:(\d+)\)|\[media:(\d+)\]/g;

/** Opens what a citation such as [case 12] or [file 4 p. 3] points at. Only set inside the UFO files tab. */
export type OpenCitation = (kind: 'case' | 'file', id: number, page?: number) => void;
export const CitationContext = createContext<OpenCitation | null>(null);

const CITE_RE = /\[(case|file|video) (\d+)(?:,? ?pp?\.? ?(\d+)(?: ?[-–] ?\d+)?)?\](?!\()/gi;

/** Turn citations into links, leaving code alone. */
export function linkCitations(text: string): string {
  return text
    .split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/)
    .map((part, i) => (i % 2 ? part : part.replace(CITE_RE, (m, kind: string, id: string, page?: string) => `[${m.slice(1, -1)}](ufo:${kind.toLowerCase() === 'case' ? 'case' : 'file'}/${id}${page ? `/${page}` : ''})`)))
    .join('');
}

export function CopyButton({ text, label }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      className="icon-btn"
      title={copied ? 'Copied' : label || 'Copy'}
      aria-label={label || 'Copy'}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          setTimeout(() => setCopied(false), 1400);
        } catch {
          /* clipboard unavailable (http) */
        }
      }}
    >
      {copied ? <Check size={13} /> : <Copy size={13} />}
    </button>
  );
}

function MarkdownText({ text }: { text: string }) {
  const open = useContext(CitationContext);
  return (
    <ReactMarkdown
      urlTransform={(u) => (open && u.startsWith('ufo:') ? u : defaultUrlTransform(u))}
      remarkPlugins={[remarkGfm]}
      components={{
        code({ className, children, ...props }) {
          const match = /language-([\w+-]+)/.exec(className || '');
          const code = String(children).replace(/\n$/, '');
          const isBlock = !!match || code.includes('\n');

          if (match?.[1] === 'mermaid') return <MermaidBlock code={code} />;
          if (!isBlock) return <code {...props}>{children}</code>;

          return (
            <div className="code-block">
              <div className="code-block-header">
                <span>{match?.[1] || 'text'}</span>
                <CopyButton text={code} label="Copy code" />
              </div>
              <SyntaxHighlighter
                style={vscDarkPlus}
                language={match?.[1] || 'text'}
                PreTag="div"
                customStyle={{ margin: 0, padding: 12, fontSize: 13, background: '#1e1e2e', fontFamily: 'var(--font-mono)' }}
              >
                {code}
              </SyntaxHighlighter>
            </div>
          );
        },
        // Code blocks render their own container; avoid nesting inside <pre>.
        pre({ children }) {
          return <>{children}</>;
        },
        a({ href, children }) {
          const cite = open && /^ufo:(case|file)\/(\d+)(?:\/(\d+))?$/.exec(href ?? '');
          if (cite)
            return (
              <button className="cite" onClick={() => open(cite[1] as 'case' | 'file', Number(cite[2]), cite[3] ? Number(cite[3]) : undefined)}>
                {children}
              </button>
            );
          return (
            <a href={href} target="_blank" rel="noopener noreferrer">
              {children}
            </a>
          );
        },
      }}
    >
      {open ? linkCitations(text) : text}
    </ReactMarkdown>
  );
}

/** Markdown with inline generated-media references. */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  const parts: Array<{ kind: 'md'; text: string } | { kind: 'media'; id: number }> = [];
  let last = 0;
  MEDIA_REF_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = MEDIA_REF_RE.exec(text)) !== null) {
    if (m.index > last) parts.push({ kind: 'md', text: text.slice(last, m.index) });
    parts.push({ kind: 'media', id: Number(m[1] ?? m[2]) });
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push({ kind: 'md', text: text.slice(last) });

  return (
    <div className="md">
      {parts.map((p, i) =>
        p.kind === 'md' ? <MarkdownText key={i} text={p.text} /> : <MediaImage key={i} mediaId={p.id} />,
      )}
    </div>
  );
});
