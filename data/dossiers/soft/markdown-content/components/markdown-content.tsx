"use client";

import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

interface MarkdownContentProps {
  /** Markdown source. Raw HTML inside it is dropped, never rendered. */
  content: string;
  className?: string;
}

const isExternal = (href: string | undefined) => !!href && /^https?:\/\//i.test(href);

/**
 * react-markdown does not render raw HTML unless `rehype-raw` is added; this
 * wrapper deliberately never adds it and also sets `skipHtml`. Elements use
 * theme tokens so no typography plugin is needed.
 */
export function MarkdownContent({ content, className }: MarkdownContentProps) {
  return (
    <div className={`space-y-4 text-foreground leading-7 ${className ?? ""}`.trim()}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        components={{
          // The page owns the single h1; markdown headings start at h2.
          h1: ({ node: _node, ...props }) => (
            <h2 className="mt-8 text-3xl font-semibold tracking-tight" {...props} />
          ),
          h2: ({ node: _node, ...props }) => (
            <h2 className="mt-8 text-2xl font-semibold tracking-tight" {...props} />
          ),
          h3: ({ node: _node, ...props }) => (
            <h3 className="mt-6 text-xl font-semibold" {...props} />
          ),
          h4: ({ node: _node, ...props }) => (
            <h4 className="mt-4 text-lg font-medium" {...props} />
          ),
          p: ({ node: _node, ...props }) => <p {...props} />,
          a: ({ node: _node, href, ...props }) => (
            <a
              href={href}
              className="text-primary underline underline-offset-4 hover:no-underline"
              {...(isExternal(href) ? { target: "_blank", rel: "noopener noreferrer" } : {})}
              {...props}
            />
          ),
          ul: ({ node: _node, ...props }) => <ul className="list-disc space-y-1 pl-6" {...props} />,
          ol: ({ node: _node, ...props }) => <ol className="list-decimal space-y-1 pl-6" {...props} />,
          blockquote: ({ node: _node, ...props }) => (
            <blockquote className="border-l-4 border-border pl-4 text-muted-foreground" {...props} />
          ),
          code: ({ node: _node, ...props }) => (
            <code className="rounded bg-muted px-1.5 py-0.5 text-sm" {...props} />
          ),
          pre: ({ node: _node, ...props }) => (
            <pre className="overflow-x-auto rounded-md bg-muted p-4 text-sm" {...props} />
          ),
          hr: ({ node: _node, ...props }) => <hr className="my-8 border-border" {...props} />,
          img: ({ node: _node, alt, ...props }) => (
            // eslint-disable-next-line @next/next/no-img-element
            <img alt={alt ?? ""} loading="lazy" className="h-auto max-w-full rounded-md" {...props} />
          ),
          table: ({ node: _node, ...props }) => (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-sm" {...props} />
            </div>
          ),
          th: ({ node: _node, ...props }) => (
            <th className="border-b border-border px-3 py-2 font-medium" {...props} />
          ),
          td: ({ node: _node, ...props }) => (
            <td className="border-b border-border px-3 py-2" {...props} />
          ),
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
