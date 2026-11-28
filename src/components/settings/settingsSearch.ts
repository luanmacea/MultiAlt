/**
 * Busca da página Settings (19/11/2026): acha uma opção pelo nome ou pelo que
 * ela faz.
 *
 * Não existe uma lista de opções mantida à mão: todas as seções ficam montadas
 * (escondidas) pelo `TabContent`, e cada opção já é uma linha `.set-row` com o
 * rótulo (`.set-row-label`) e a ajuda (`.set-row-hint`) traduzidos. O índice
 * sai dessa tela a cada busca — opção nova entra sozinha. Fica de fora só o que
 * não está desenhado (sub-opção que aparece depois de ligar outra).
 *
 * A comparação ignora caixa e acento, aceita o começo da palavra ("fech" acha
 * "fechar"), um trecho de 3+ letras no meio do texto (chinês e japonês não
 * separam palavras) e um erro de digitação em palavras de 5+ letras. Palavras
 * de 1–2 letras ("o", "de") não contam; numa frase longa, uma palavra em cada
 * três pode faltar, para quem descreve a opção com as próprias palavras.
 */

export interface SettingsSearchEntry {
  /** Id da seção (`data-settings-pane`). */
  tabId: string;
  /** Nome da seção, traduzido. */
  tab: string;
  /** Título do grupo dentro da seção (o `h3` acima da linha), se houver. */
  group: string;
  label: string;
  hint: string;
  /** O rótulo e a ajuda em inglês, quando o idioma da tela é outro. */
  english: string;
  /** Opção exclusiva do PRO (a linha tem o selo). */
  pro: boolean;
  /** A própria linha, para levar o foco até ela. */
  element: HTMLElement;
}

export interface SettingsSearchResult {
  entry: SettingsSearchEntry;
  score: number;
}

/** Minúsculas e sem acento: "Fechar sozinho" e "fechar SÓZINHO" comparam igual. */
export function normalizeSearchText(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase();
}

function words(text: string): string[] {
  return normalizeSearchText(text)
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/** Palavras da busca que contam (sem "o", "de", "a"...). */
export function searchTokens(query: string): string[] {
  const all = words(query);
  const meaningful = all.filter((word) => word.length > 2 || /[^\p{Script=Latin}\p{N}]/u.test(word));
  return meaningful.length > 0 ? meaningful : all;
}

/** Distância de edição com teto: só interessa saber se é 0, 1 ou mais. */
function withinOneEdit(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i += 1;
      j += 1;
      continue;
    }
    edits += 1;
    if (edits > 1) return false;
    if (a.length > b.length) i += 1;
    else if (b.length > a.length) j += 1;
    else {
      i += 1;
      j += 1;
    }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

/**
 * Quanto uma palavra da busca casa com um texto: 3 começo de palavra, 2 trecho
 * no meio, 1 com um erro de digitação, 0 não casa.
 */
function tokenStrength(token: string, text: string, textWords: string[]): number {
  if (textWords.some((word) => word.startsWith(token))) return 3;
  if (token.length >= 3 && text.includes(token)) return 2;
  if (
    token.length >= 5 &&
    textWords.some(
      (word) => withinOneEdit(token, word) || (word.length > token.length && withinOneEdit(token, word.slice(0, token.length)))
    )
  ) {
    return 1;
  }
  return 0;
}

interface PreparedField {
  text: string;
  words: string[];
  weight: number;
}

function prepare(text: string, weight: number): PreparedField {
  const normalized = normalizeSearchText(text);
  return { text: normalized, words: words(text), weight };
}

/** As opções que casam com a busca, da mais provável para a menos. */
export function searchSettings(entries: SettingsSearchEntry[], query: string): SettingsSearchResult[] {
  const tokens = searchTokens(query);
  if (tokens.length === 0) return [];
  const allowedMisses = Math.floor(tokens.length / 3);
  const phrase = normalizeSearchText(query.trim());

  const results: SettingsSearchResult[] = [];
  entries.forEach((entry, order) => {
    // O nome pesa mais que o grupo e a seção, que pesam mais que a ajuda.
    const fields = [
      prepare(entry.label, 4),
      prepare(`${entry.group} ${entry.tab}`, 2),
      prepare(entry.hint, 1),
      prepare(entry.english, 1),
    ];
    let score = 0;
    let misses = 0;
    for (const token of tokens) {
      let best = 0;
      for (const field of fields) {
        best = Math.max(best, tokenStrength(token, field.text, field.words) * field.weight);
      }
      if (best === 0) misses += 1;
      score += best;
    }
    if (misses > allowedMisses) return;
    if (phrase.length >= 3 && fields[0].text.includes(phrase)) score += 20;
    // Desempate estável: a ordem da página.
    results.push({ entry, score: score - order / 10_000 });
  });
  return results.sort((a, b) => b.score - a.score);
}

/** Texto visível de um nó, sem o selo PRO e sem espaços sobrando. */
function visibleText(node: Element | null): string {
  if (!node) return "";
  const clone = node.cloneNode(true) as Element;
  clone.querySelectorAll('[data-testid="pro-badge"], .sr-only').forEach((el) => el.remove());
  // Selo dentro do rótulo ("your own risk") não pode grudar na palavra de antes.
  clone.querySelectorAll("*").forEach((el) => {
    el.before(" ");
    el.after(" ");
  });
  return (clone.textContent ?? "").replace(/\s+/g, " ").trim();
}

/**
 * Lê as opções das seções montadas em `root`. `tabLabel` traduz o id da seção;
 * `toEnglish` devolve o texto em inglês de uma frase da tela (ou "" se não souber).
 */
export function collectSettingsEntries(
  root: ParentNode,
  tabLabel: (tab: string) => string,
  toEnglish: (text: string) => string = () => ""
): SettingsSearchEntry[] {
  const entries: SettingsSearchEntry[] = [];
  root.querySelectorAll<HTMLElement>("[data-settings-pane]").forEach((pane) => {
    const tab = pane.dataset.settingsPane ?? "";
    const headings = Array.from(pane.querySelectorAll<HTMLElement>(".set-heading"));
    pane.querySelectorAll<HTMLElement>(".set-row").forEach((row) => {
      const label = visibleText(row.querySelector(".set-row-label"));
      if (!label) return;
      const hint = visibleText(row.querySelector(".set-row-hint"));
      // O grupo é o último título que vem antes da linha.
      let group = "";
      for (const heading of headings) {
        if (heading.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING) {
          group = visibleText(heading.querySelector(".set-heading-text") ?? heading);
        }
      }
      const english = [toEnglish(label), hint ? toEnglish(hint) : ""].filter(Boolean).join(" ");
      const pro = row.querySelector('[data-testid="pro-badge"]') !== null;
      entries.push({ tabId: tab, tab: tabLabel(tab), group, label, hint, english, pro, element: row });
    });
  });
  return entries;
}

/**
 * Pedaços do texto com o que casou com a busca marcado, para destacar no
 * resultado. Compara sem acento, mas devolve o texto como está na tela.
 */
export function highlightParts(text: string, query: string): { text: string; hit: boolean }[] {
  const tokens = searchTokens(query);
  if (tokens.length === 0 || !text) return [{ text, hit: false }];
  // Texto sem acento letra a letra, com o índice de volta para o original.
  let normalized = "";
  const origin: number[] = [];
  Array.from(text).forEach((char, index, chars) => {
    const offset = chars.slice(0, index).join("").length;
    for (const piece of normalizeSearchText(char)) {
      normalized += piece;
      origin.push(offset);
    }
  });
  const marks = new Array<boolean>(text.length).fill(false);
  for (const token of tokens) {
    let from = 0;
    for (;;) {
      const at = normalized.indexOf(token, from);
      if (at < 0) break;
      const start = origin[at];
      const end = at + token.length < origin.length ? origin[at + token.length] : text.length;
      for (let i = start; i < end; i += 1) marks[i] = true;
      from = at + token.length;
    }
  }
  const parts: { text: string; hit: boolean }[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const last = parts[parts.length - 1];
    if (last && last.hit === marks[i]) last.text += text[i];
    else parts.push({ text: text[i], hit: marks[i] });
  }
  return parts;
}
