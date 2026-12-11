import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { useTr } from "../../i18n/text";
import { ProBadge } from "../../pro/ProBadge";
import type { ProFeatureCode } from "../../pro/catalog";

/**
 * Subgrupo de uma seção da página Settings que abre e fecha (item 15 do lote
 * "lote de referência", 06/12/2026).
 *
 * O corpo fica **sempre montado** (só ganha `hidden`): a busca da página lê as
 * linhas `.set-row` da tela, inclusive as de grupos fechados, e o
 * `openSettingsGroup` abre o grupo antes de rolar até a linha achada.
 *
 * O cabeçalho mantém as classes `set-heading`/`set-heading-text`: é delas que
 * a busca tira o nome do grupo de cada linha.
 *
 * O que fica fechado vai para o `localStorage` (`ram_settings_groups`): é
 * conveniência de tela, como a barra lateral recolhida (docs/architecture.md,
 * "Exceções à regra"). Armazenamento bloqueado = tudo aberto.
 */

const STORAGE_KEY = "ram_settings_groups";
/** Evento que abre um grupo (e os de fora dele) sem passar pelo React. */
export const SETTINGS_GROUP_OPEN_EVENT = "settings-group-open";

function readClosed(): Set<string> {
  try {
    const raw = window.localStorage?.getItem(STORAGE_KEY);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    return new Set(Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

function writeClosed(id: string, closed: boolean) {
  try {
    const all = readClosed();
    if (closed) all.add(id);
    else all.delete(id);
    window.localStorage?.setItem(STORAGE_KEY, JSON.stringify([...all]));
  } catch {
    // Armazenamento bloqueado: o grupo só não lembra o estado.
  }
}

/** Abre todos os grupos que contêm `row` (do mais de fora ao mais de dentro). */
export function openSettingsGroup(root: HTMLElement, row: HTMLElement): void {
  let node: HTMLElement | null = row.parentElement;
  while (node) {
    if (node.classList.contains("set-group")) {
      node.setAttribute("data-open", "true");
      node.dispatchEvent(new CustomEvent(SETTINGS_GROUP_OPEN_EVENT));
    }
    if (node === root) break;
    node = node.parentElement;
  }
}

export function SettingsGroup({
  id,
  title,
  description,
  aside,
  proFeature,
  defaultOpen = true,
  children,
}: {
  /** Estável, kebab-case, único na página (`<seção>-<assunto>`). */
  id: string;
  /** Já traduzido (`t` no chamador, para o extrator achar a chave). */
  title: string;
  description?: string;
  aside?: ReactNode;
  proFeature?: ProFeatureCode;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const t = useTr();
  const bodyId = `set-group-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const [open, setOpen] = useState(() => {
    const closed = readClosed();
    return closed.has(id) ? false : defaultOpen;
  });
  const sectionRef = useRef<HTMLElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [rowCount, setRowCount] = useState(0);

  const toggle = useCallback(() => {
    setOpen((was) => {
      writeClosed(id, was);
      return !was;
    });
  }, [id]);

  // A busca abre o grupo por evento (o grupo pode estar em outra seção montada).
  useEffect(() => {
    const el = sectionRef.current;
    if (!el) return;
    const onOpen = () => {
      setOpen(true);
      writeClosed(id, false);
    };
    el.addEventListener(SETTINGS_GROUP_OPEN_EVENT, onOpen);
    return () => el.removeEventListener(SETTINGS_GROUP_OPEN_EVENT, onOpen);
  }, [id]);

  // Quantas opções o grupo tem: aparece no cabeçalho fechado.
  useLayoutEffect(() => {
    const count = bodyRef.current?.querySelectorAll(".set-row").length ?? 0;
    setRowCount((prev) => (prev === count ? prev : count));
  });

  return (
    <section ref={sectionRef} className="set-group" data-settings-group={id} data-open={open ? "true" : undefined}>
      <h3 className="set-heading set-group-heading">
        <button
          type="button"
          className="set-group-toggle"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={toggle}
        >
          <ChevronRight size={14} strokeWidth={2.2} aria-hidden="true" className="set-group-chevron" />
          <span className="set-heading-text">{title}</span>
          {proFeature ? <ProBadge feature={proFeature} className="shrink-0" /> : null}
          {!open && rowCount > 0 ? (
            <span className="set-group-count">{rowCount === 1 ? t("1 option") : t("{{count}} options", { count: rowCount })}</span>
          ) : null}
        </button>
        {aside ? <span className="set-heading-aside">{aside}</span> : null}
      </h3>
      {description && open ? <p className="set-heading-hint">{description}</p> : null}
      <div ref={bodyRef} id={bodyId} className="set-group-body" hidden={!open}>
        {children}
      </div>
    </section>
  );
}
