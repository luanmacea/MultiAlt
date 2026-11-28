import { useId, useState } from "react";
import { ChevronDown } from "lucide-react";
import { useTr } from "../../i18n/text";
import type { ProFeatureCode } from "../../pro/catalog";
import { ProBadge } from "../../pro/ProBadge";
const COLLAPSED_KEY_PREFIX = "multialt.sidebarSection.collapsed.";

/** Recolhida da última vez? Só conveniência de quem olha: sem storage, abre. */
function readCollapsed(id: string): boolean {
  try {
    return window.localStorage.getItem(COLLAPSED_KEY_PREFIX + id) === "1";
  } catch {
    return false;
  }
}

function writeCollapsed(id: string, collapsed: boolean): void {
  try {
    if (collapsed) window.localStorage.setItem(COLLAPSED_KEY_PREFIX + id, "1");
    else window.localStorage.removeItem(COLLAPSED_KEY_PREFIX + id);
  } catch {
    // Sem storage (janela privada, cota): a escolha vale até trocar de tela.
  }
}

/**
 * Seção do painel da conta. O título é o mesmo cabeçalho dos grupos da tela de
 * contas (maiúsculas, fio até a borda, estilo categoria do Discord); o desenho
 * mora em index.css (`.acct-sec*`). Com `collapseId`, o título vira um botão que
 * recolhe a seção, e a escolha fica lembrada neste navegador (`localStorage`).
 * `hint` é a frase curta embaixo do título.
 */
export function SidebarSection({
  title,
  children,
  collapseId,
  hint,
  proFeature,
}: {
  title: string;
  children: React.ReactNode;
  collapseId?: string;
  hint?: string;
  /** Seção exclusiva do PRO: o selo vai ao lado do título. */
  proFeature?: ProFeatureCode;
}) {
  const t = useTr();
  const contentId = useId();
  const [collapsed, setCollapsed] = useState(() => (collapseId ? readCollapsed(collapseId) : false));
  const hintNode = hint ? <p className="acct-sec-hint">{hint}</p> : null;

  if (!collapseId) {
    return (
      <section className="acct-sec" data-sidebar-section={title}>
        <h3 className="acct-sec-head">
          <span className="acct-sec-title">{t(title)}</span>
          {proFeature ? <ProBadge feature={proFeature} /> : null}
          <span aria-hidden="true" className="acct-sec-rule" />
        </h3>
        {hintNode}
        {children}
      </section>
    );
  }

  function toggle() {
    const next = !collapsed;
    setCollapsed(next);
    writeCollapsed(collapseId!, next);
  }

  return (
    <section className="acct-sec" data-sidebar-section={title}>
      <h3 className="acct-sec-head-wrap">
        <button
          type="button"
          onClick={toggle}
          aria-expanded={collapsed ? false : true}
          aria-controls={collapsed ? undefined : contentId}
          className="acct-sec-head acct-sec-toggle"
        >
          <span className="acct-sec-title">{t(title)}</span>
          {proFeature ? <ProBadge feature={proFeature} /> : null}
          <span aria-hidden="true" className="acct-sec-rule" />
          <ChevronDown
            size={14}
            strokeWidth={2}
            aria-hidden="true"
            className={`acct-sec-chevron ${collapsed ? "-rotate-90" : ""}`}
          />
        </button>
      </h3>
      {!collapsed && (
        <div id={contentId} className="acct-sec-body">
          {hintNode}
          {children}
        </div>
      )}
    </section>
  );
}
