import { isValidElement, memo, useMemo, useState, type ReactElement } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import "katex/dist/katex.min.css";
// 使用 common 子集（约 40 种常用语言）代替全量 highlight.js（190+ 语言），首屏体积更小。
import hljs from "highlight.js/lib/common";
import "highlight.js/styles/github-dark.css";

const REMARK_PLUGINS = [remarkGfm, remarkMath];
const REHYPE_PLUGINS = [rehypeKatex];
const MAX_AUTO_HIGHLIGHT_LENGTH = 20_000;

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function highlightCode(lang: string, code: string): string {
  try {
    if (lang && hljs.getLanguage(lang)) {
      return hljs.highlight(code, { language: lang }).value;
    }
    if (code.length <= MAX_AUTO_HIGHLIGHT_LENGTH && code.trim().length > 0) {
      return hljs.highlightAuto(code).value;
    }
    return escapeHtml(code);
  } catch {
    return escapeHtml(code);
  }
}

const CodeBlock = memo(function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);
  const html = useMemo(() => highlightCode(lang, code), [lang, code]);

  return (
    <div className="code-block">
      <div className="code-block-head">
        <span className="code-block-lang">{lang || "text"}</span>
        <button
          type="button"
          className="copy-btn"
          onClick={() => {
            void navigator.clipboard?.writeText(code);
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1200);
          }}
        >
          {copied ? "已复制" : "复制"}
        </button>
      </div>
      <pre className="code-block-pre">
        <code dangerouslySetInnerHTML={{ __html: html }} />
      </pre>
    </div>
  );
});

function extractTextFromChildren(node: unknown): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractTextFromChildren).join("");
  if (isValidElement(node)) {
    return extractTextFromChildren((node.props as { children?: unknown }).children);
  }
  return "";
}

// 模块级常量，避免每次渲染创建新的 components / plugins 对象。
const MARKDOWN_COMPONENTS = {
  pre({ children }: { children?: unknown }) {
    const child = Array.isArray(children) ? children[0] : children;
    if (isValidElement(child)) {
      const props = (child as ReactElement<{ className?: string; children?: unknown }>).props;
      const match = /language-([\w-]+)/.exec(props.className || "");
      const code = extractTextFromChildren(props.children).replace(/\n$/, "");
      return <CodeBlock lang={match ? match[1] : ""} code={code} />;
    }
    return <pre className="code-block-pre">{children as React.ReactNode}</pre>;
  },
  code({ node: _node, className, children, ...rest }: any) {
    return (
      <code className={className ? `inline-code ${className}` : "inline-code"} {...rest}>
        {children}
      </code>
    );
  },
  table({ node: _node, children, ...props }: any) {
    return (
      <div className="markdown-table-wrap">
        <table {...props}>{children}</table>
      </div>
    );
  },
  a({ node: _node, ...props }: any) {
    return <a {...props} target="_blank" rel="noreferrer noopener" />;
  },
};

function MarkdownImpl({ text }: { text: string }) {
  return (
    <div className="markdown">
      <ReactMarkdown
        remarkPlugins={REMARK_PLUGINS}
        rehypePlugins={REHYPE_PLUGINS}
        components={MARKDOWN_COMPONENTS}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}

export const Markdown = memo(MarkdownImpl);
