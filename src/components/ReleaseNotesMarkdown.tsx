import { useMemo, type ReactNode } from "react";
import { AlertTriangle, Info } from "lucide-react";
import { REPO_URL } from "../repo";

/**
 * Desenho das notas de release (janela de atualização e página "What's new").
 *
 * Não é um markdown completo: é o pedaço do markdown do GitHub que o workflow
 * de release escreve (títulos, listas, avisos `[!WARNING]`/`[!NOTE]`, linhas
 * `Rótulo: valor`, a fileira de avatares dos contribuidores). Regras em
 * docs/gpl-rewrite/specs/B12-updater.md, §6; os casos ficam presos no golden
 * de `__contract__/updater`.
 *
 * Todo link abre fora do app (`_blank`, sem referrer).
 */

// ---- formatação dentro da linha --------------------------------------------

const LINK_CLASS = "text-sky-300 underline underline-offset-2 break-all hover:text-sky-200";
const CODE_CLASS = "rounded bg-white/10 px-1 py-px font-mono text-[0.85em]";

function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className={LINK_CLASS}>
      {children}
    </a>
  );
}

const ESCAPABLE = /\\([\\`*_{}[\]()#+\-.!])/g;

/** Pontuação que fecha a frase e não faz parte de um endereço solto. */
const TRAILING_PUNCTUATION = new Set([")", ",", ".", ";", "!", "?"]);

function trimBareUrl(raw: string): string {
  let url = raw;
  while (url.length > 0) {
    const last = url[url.length - 1];
    if (!TRAILING_PUNCTUATION.has(last)) break;
    if (last === ")") {
      const opens = url.split("(").length - 1;
      const closes = url.split(")").length - 1;
      if (closes <= opens) break;
    }
    url = url.slice(0, -1);
  }
  return url;
}

const isWordChar = (ch: string | undefined) => ch !== undefined && /[\p{L}\p{N}]/u.test(ch);

type InlineMatch = { length: number; node: (key: string) => ReactNode };
type InlineRule = (text: string, at: number) => InlineMatch | null;

function sticky(pattern: RegExp, text: string, at: number): RegExpExecArray | null {
  pattern.lastIndex = at;
  return pattern.exec(text);
}

/** `_` só marca ênfase fora de palavras: `snake_case_name` fica como está (D3). */
function underscoreFlanked(text: string, at: number, length: number, marker: number): boolean {
  return !isWordChar(text[at - 1]) && !isWordChar(text[at + length]) && length > marker * 2;
}

// A ordem é a da spec: em cada posição vence a primeira que casa.
const INLINE_RULES: InlineRule[] = [
  (text, at) => {
    const m = sticky(/`([^`\n]+)`/y, text, at);
    return m && { length: m[0].length, node: (k) => <code key={k} className={CODE_CLASS}>{m[1]}</code> };
  },
  (text, at) => {
    const m = sticky(/\*\*([^*_]+)\*\*|__([^*_]+)__/y, text, at);
    if (!m) return null;
    if (m[2] !== undefined && !underscoreFlanked(text, at, m[0].length, 2)) return null;
    return { length: m[0].length, node: (k) => <strong key={k}>{m[1] ?? m[2]}</strong> };
  },
  (text, at) => {
    const m = sticky(/\*([^*]+)\*|_([^_]+)_/y, text, at);
    if (!m) return null;
    if (m[2] !== undefined && !underscoreFlanked(text, at, m[0].length, 1)) return null;
    return { length: m[0].length, node: (k) => <em key={k}>{m[1] ?? m[2]}</em> };
  },
  (text, at) => {
    const m = sticky(/\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)/y, text, at);
    return m && { length: m[0].length, node: (k) => <ExternalLink key={k} href={m[2]}>{m[1]}</ExternalLink> };
  },
  (text, at) => {
    const m = sticky(/<(https?:\/\/[^\s>]+)>/y, text, at);
    return m && { length: m[0].length, node: (k) => <ExternalLink key={k} href={m[1]}>{m[1]}</ExternalLink> };
  },
  (text, at) => {
    const m = sticky(/https?:\/\/[^\s<]+/y, text, at);
    if (!m) return null;
    const url = trimBareUrl(m[0]);
    if (url.length <= "https://".length) return null;
    return { length: url.length, node: (k) => <ExternalLink key={k} href={url}>{url}</ExternalLink> };
  },
  (text, at) => {
    const m = sticky(/@([A-Za-z0-9-]{1,39})/y, text, at);
    return (
      m && {
        length: m[0].length,
        node: (k) => <ExternalLink key={k} href={`https://github.com/${m[1]}`}>{m[0]}</ExternalLink>,
      }
    );
  },
  (text, at) => {
    const m = sticky(/#(\d+)/y, text, at);
    return m && { length: m[0].length, node: (k) => <ExternalLink key={k} href={`${REPO_URL}/pull/${m[1]}`}>{m[0]}</ExternalLink> };
  },
];

function renderInline(text: string, keyPrefix = "i"): ReactNode[] {
  const out: ReactNode[] = [];
  let plain = "";
  const flushPlain = () => {
    if (plain) out.push(plain.replace(ESCAPABLE, "$1"));
    plain = "";
  };
  let at = 0;
  while (at < text.length) {
    let hit: InlineMatch | null = null;
    for (const rule of INLINE_RULES) {
      hit = rule(text, at);
      if (hit) break;
    }
    if (hit) {
      flushPlain();
      out.push(hit.node(`${keyPrefix}-${out.length}`));
      at += hit.length;
    } else {
      plain += text[at];
      at += 1;
    }
  }
  flushPlain();
  return out;
}

// ---- reconhecimento das linhas ----------------------------------------------

const FENCE = /^\s*(`{3,}|~{3,})\s*([A-Za-z0-9_-]+)?\s*$/;
const HEADING = /^(#{1,6})\s+(.+)$/;
/** Título do bloco "o que virou grátis" (`NOW_FREE_TITLES` de .github/scripts/release-kind.mjs). */
const NOW_FREE_HEADING = /\bnow (also in the )?free\b/i;
const RULE = /^[-*_]{3,}\s*$/;
const BULLET = /^([ \t]*)\\?[-*+]\s+(\S.*)$/;
const NUMBERED = /^([ \t]*)\d+[.)]\s+(\S.*)$/;
const METADATA = /^(\p{L}[\p{L} ]{1,40}):\s+(\S.*)$/u;
const CALLOUT_HEAD = /^\[!([A-Za-z]+)\]\s*$/;
const SHORT_SHA = /^[0-9a-fA-F]{6,40}$/;
/** Linha que começa com uma tag de abrir ou de fechar (D3: `</details>` também). */
const HTML_LINE = /^\s*<\/?[A-Za-z][A-Za-z0-9-]*(\s[^>]*)?\/?>/;
const TASK_PREFIX = /^\[[ xX]\] /;

const isBlank = (line: string) => line.trim() === "";

type Avatar = { href: string; src: string; label: string };

/** Endereço `https:` sem usuário, senha nem porta, ou `null`. */
function plainHttps(raw: string): URL | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
  return url;
}

/**
 * A fileira de avatares vem do texto da release (auditoria A-03, 19/11/2026):
 * a imagem só do GitHub (`avatars.githubusercontent.com` ou o `github.com/<login>.png`)
 * e o link só para `github.com`. Fora disso o avatar vira texto puro.
 */
function isGitHubAvatarSrc(raw: string): boolean {
  const url = plainHttps(raw);
  if (!url) return false;
  if (url.hostname === "avatars.githubusercontent.com") return true;
  return url.hostname === "github.com" && /^\/[A-Za-z0-9-]+\.png$/.test(url.pathname);
}

function isGitHubLink(raw: string): boolean {
  return plainHttps(raw)?.hostname === "github.com";
}

function avatarsOf(line: string): Avatar[] {
  const found: Avatar[] = [];
  for (const anchor of line.matchAll(/<a\s([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const href = /\bhref\s*=\s*(["'])(.*?)\1/i.exec(anchor[1])?.[2];
    const img = /<img\s([^>]*?)\/?>/i.exec(anchor[2])?.[1];
    const src = img ? /\bsrc\s*=\s*(["'])(.*?)\1/i.exec(img)?.[2] : undefined;
    if (!href || !src) continue;
    const alt = /\balt\s*=\s*(["'])(.*?)\1/i.exec(img ?? "")?.[2];
    const lastPart = href.split("/").filter(Boolean).pop();
    found.push({ href, src, label: alt || (lastPart ? `@${lastPart}` : "@contributor") });
  }
  return found;
}

function indentLevel(prefix: string): number {
  const spaces = prefix.replace(/\t/g, "  ").length;
  return Math.min(4, Math.floor(spaces / 2));
}

/** Linha que abre um bloco próprio (corta parágrafos e o aviso sem conteúdo). */
function startsBlock(line: string): boolean {
  return (
    FENCE.test(line) ||
    line.startsWith(">") ||
    HEADING.test(line) ||
    RULE.test(line) ||
    BULLET.test(line) ||
    NUMBERED.test(line) ||
    METADATA.test(line) ||
    avatarsOf(line).length > 0
  );
}

const endsParagraph = (line: string) => isBlank(line) || startsBlock(line) || HTML_LINE.test(line);

/** Junta linhas aparadas num parágrafo só. */
const joinLines = (lines: string[]) => lines.map((l) => l.trim()).join(" ");

/** Linhas de uma citação em parágrafos (vazias separam). */
function paragraphsOf(lines: string[]): string[] {
  const groups: string[] = [];
  let current: string[] = [];
  for (const line of lines) {
    if (isBlank(line)) {
      if (current.length) groups.push(joinLines(current));
      current = [];
    } else {
      current.push(line);
    }
  }
  if (current.length) groups.push(joinLines(current));
  return groups;
}

// ---- blocos -----------------------------------------------------------------

const CALLOUT_STYLE: Record<string, { label: string; box: string; icon: ReactNode }> = {
  WARNING: {
    label: "Warning",
    box: "border-amber-400/40 bg-amber-400/10 text-amber-100",
    icon: <AlertTriangle size={14} aria-hidden="true" />,
  },
  NOTE: {
    label: "Note",
    box: "border-sky-400/40 bg-sky-400/10 text-sky-100",
    icon: <Info size={14} aria-hidden="true" />,
  },
};

function Paragraphs({ items, keyPrefix }: { items: string[]; keyPrefix: string }) {
  return (
    <>
      {items.map((text, i) => (
        <p key={i} className="my-1 leading-relaxed">
          {renderInline(text, `${keyPrefix}-${i}`)}
        </p>
      ))}
    </>
  );
}

const HEADING_CLASS = [
  "",
  "mt-3 mb-2 text-lg font-bold",
  "mt-3 mb-2 border-b border-white/10 pb-1 text-sm font-semibold",
  "mt-2 mb-1 text-sm font-semibold",
];

/**
 * Os nós das notas, um por bloco, cada um com `key` própria. Texto vazio (ou
 * só espaços) não gera nada.
 */
export function renderReleaseNotes(src: string): ReactNode[] {
  const lines = src.split(/\r?\n/);
  const nodes: ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const raw = lines[i];
    const line = raw.trimEnd();
    const key = `b${nodes.length}-${i}`;

    if (isBlank(line)) {
      i += 1;
      continue;
    }

    // 1. Bloco de código cercado (sem fechamento, vai até o fim).
    const fence = FENCE.exec(line);
    if (fence) {
      const marker = fence[1];
      const body: string[] = [];
      i += 1;
      while (i < lines.length && lines[i].trim() !== marker) {
        body.push(lines[i]);
        i += 1;
      }
      i += 1;
      const code = body.join("\n");
      if (code.trim() !== "") {
        nodes.push(
          <div key={key} className="my-2 overflow-hidden rounded-md border border-white/10 bg-black/30">
            {fence[2] && (
              <div className="border-b border-white/10 px-3 py-1 font-mono text-[11px] text-white/50">
                {fence[2].toLowerCase()}
              </div>
            )}
            <pre className="overflow-x-auto px-3 py-2 text-xs">
              <code className="font-mono">{code}</code>
            </pre>
          </div>
        );
      }
      continue;
    }

    // 2. Citação, ou aviso `[!TIPO]`.
    if (line.startsWith(">")) {
      const quoted: string[] = [];
      while (i < lines.length && lines[i].trimEnd().startsWith(">")) {
        quoted.push(lines[i].trimEnd().replace(/^>\s?/, ""));
        i += 1;
      }
      const head = CALLOUT_HEAD.exec(quoted[0] ?? "");
      const content = head ? quoted.slice(1) : quoted;
      let paragraphs = paragraphsOf(content);
      if (head && paragraphs.length === 0) {
        // Aviso sem nada dentro: o texto logo abaixo é dele.
        const borrowed: string[] = [];
        while (i < lines.length && !endsParagraph(lines[i].trimEnd())) {
          borrowed.push(lines[i]);
          i += 1;
        }
        if (borrowed.length) paragraphs = [joinLines(borrowed)];
      }
      const style = head ? CALLOUT_STYLE[head[1].toUpperCase()] : undefined;
      if (style) {
        nodes.push(
          <div key={key} className={`my-2 rounded-md border px-3 py-2 ${style.box}`}>
            <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide">
              {style.icon}
              <span>{style.label}</span>
            </div>
            <Paragraphs items={paragraphs} keyPrefix={key} />
          </div>
        );
      } else if (paragraphs.length) {
        nodes.push(
          <blockquote key={key} className="my-2 border-s-2 border-white/20 ps-3 text-white/70">
            <Paragraphs items={paragraphs} keyPrefix={key} />
          </blockquote>
        );
      }
      continue;
    }

    // 3. Título.
    const heading = HEADING.exec(line);
    if (heading && NOW_FREE_HEADING.test(heading[2])) {
      // "Now free" (03/12/2026): o título e a lista logo abaixo numa caixa em
      // destaque. A lista acaba na primeira linha que não é item.
      i += 1;
      while (i < lines.length && isBlank(lines[i].trimEnd())) i += 1;
      const items: ReactNode[] = [];
      while (i < lines.length) {
        const item = BULLET.exec(lines[i].trimEnd());
        if (!item) break;
        items.push(
          <li key={items.length} className="my-0.5">
            {renderInline(item[2], `${key}-${items.length}`)}
          </li>
        );
        i += 1;
      }
      nodes.push(
        <div
          key={key}
          data-testid="now-free-block"
          className="my-2 rounded-md border border-emerald-400/40 bg-emerald-500/10 px-3 py-2"
        >
          <div className="text-sm font-bold text-emerald-200">{renderInline(heading[2].trim(), key)}</div>
          {items.length > 0 && <ul className="mt-1 list-disc ps-5">{items}</ul>}
        </div>
      );
      continue;
    }
    if (heading) {
      const level = Math.min(heading[1].length, 3);
      nodes.push(
        <div key={key} className={HEADING_CLASS[level]}>
          {renderInline(heading[2].trim(), key)}
        </div>
      );
      i += 1;
      continue;
    }

    // 4. Linha divisória.
    if (RULE.test(line)) {
      nodes.push(<hr key={key} className="my-3 border-white/10" />);
      i += 1;
      continue;
    }

    // 5 e 6. Listas.
    const listPattern = BULLET.test(line) ? BULLET : NUMBERED.test(line) ? NUMBERED : null;
    if (listPattern) {
      const items: ReactNode[] = [];
      while (i < lines.length) {
        const item = listPattern.exec(lines[i].trimEnd());
        if (!item) break;
        const level = indentLevel(item[1]);
        const text = item[2].replace(TASK_PREFIX, "");
        items.push(
          <li key={items.length} style={level > 0 ? { marginLeft: level * 10 } : undefined} className="my-0.5">
            {renderInline(text, `${key}-${items.length}`)}
          </li>
        );
        i += 1;
      }
      nodes.push(
        listPattern === BULLET ? (
          <ul key={key} className="my-1 list-disc ps-5">
            {items}
          </ul>
        ) : (
          <ol key={key} className="my-1 list-decimal ps-5">
            {items}
          </ol>
        )
      );
      continue;
    }

    // 7. `Rótulo: valor`.
    const meta = METADATA.exec(line);
    if (meta) {
      const value = meta[2];
      const asCode = meta[1].toLowerCase() === "release commit" && SHORT_SHA.test(value);
      nodes.push(
        <p key={key} className="my-1 leading-relaxed">
          <span className="font-semibold">{meta[1]}</span>
          {": "}
          {asCode ? <code className={CODE_CLASS}>{value}</code> : renderInline(value, key)}
        </p>
      );
      i += 1;
      continue;
    }

    // 8. Fileira de avatares.
    const avatars = avatarsOf(line);
    if (avatars.length) {
      nodes.push(
        <div key={key} className="my-2 flex flex-wrap gap-1.5">
          {avatars.map((a, n) =>
            isGitHubLink(a.href) && isGitHubAvatarSrc(a.src) ? (
              <a key={n} href={a.href} target="_blank" rel="noreferrer" title={a.label}>
                <img src={a.src} alt={a.label} className="h-7 w-7 rounded-full" />
              </a>
            ) : (
              <span key={n}>{a.label}</span>
            ),
          )}
        </div>
      );
      i += 1;
      continue;
    }

    // 9. Linha de HTML: fora.
    if (HTML_LINE.test(line)) {
      i += 1;
      continue;
    }

    // 10. Parágrafo.
    const collected = [line];
    i += 1;
    while (i < lines.length && !endsParagraph(lines[i].trimEnd())) {
      collected.push(lines[i]);
      i += 1;
    }
    nodes.push(
      <p key={key} className="my-1 leading-relaxed">
        {renderInline(joinLines(collected), key)}
      </p>
    );
  }

  return nodes;
}

/** As notas num `<div>`; só redesenha quando o texto muda. */
export function ReleaseNotesMarkdown({ source, className }: { source: string; className?: string }) {
  const nodes = useMemo(() => renderReleaseNotes(source), [source]);
  return <div className={className}>{nodes}</div>;
}
