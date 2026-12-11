import { useState } from "react";
import { useTr } from "../../i18n/text";
import { Cpu } from "lucide-react";
import { useStore } from "../../store";
import { useTranslation } from "react-i18next";
import { groupLabel, type ClientCpu } from "../../types";
import { GROUP_DEFAULTS_KEY, cpuDefaultsFor } from "../../utils/groupDefaults";
import {
  CPU_BACKGROUND_ONLY_FIELD,
  CPU_CAP_PRESETS_CORES,
  CPU_CAP_SETTING,
  CPU_CORES_FIELD,
  CPU_ECO_FIELD,
  CPU_ECO_SETTING,
  CPU_PRIORITY_SETTING,
  cpuOptionsChoice,
  fieldsWithCpuOption,
  parseCoreChoice,
  type CoreChoice,
  type CpuOptionsChoice,
  parseCpuCapCores,
  cpuControlChoice,
  fieldsWithCpuControl,
  parseCpuPriority,
  type CpuControlChoice,
  type CpuControlValue,
  type CpuPriority,
} from "../../utils/cpuControl";
import { ChipMenu, type ChipMenuOption } from "./ChipMenu";
import { CpuControlFields } from "../cpu/CpuControlFields";
import { capText, coreText, defaultPriorityOf, hardLimitWarning, priorityText, useCpuInfo, type Translate } from "../cpu/cpuShared";

/**
 * Controle de CPU (commands/cpu_control.rs): o chip de cada linha da lista
 * "Em jogo", o da barra de lote e o cartão da página Session. Grátis nas duas
 * builds desde 05/12/2026 (era PRO).
 *
 * Prioridade por peso (Alta / Normal / Baixa): um cliente só cede CPU quando
 * ela falta. Teto rígido (em núcleos): para alt parada (AFK) — a conta que
 * anda pode atrasar e teleportar para os outros jogadores, o mesmo que o dono
 * viu em 11/10/2026 com o fundo desacelerado. No cartão da página Session são
 * dois controles separados, como o limite de memória: "Priority" e "CPU limit
 * per client" (o teto padrão de todas, `Optimization.CpuCapCores`); cada conta
 * muda os dois no mesmo menu da lista "Em jogo".
 *
 * Desde 05/12/2026 (pedido do dono, para cobrir o que a referência tem): modo de
 * eficiência (EcoQoS), núcleos (só E-cores / só P-cores, em processador
 * híbrido) e "Only in the background" (o gerente que segue o foco: a janela em
 * uso roda sem os limites, as outras ficam com eles). Tudo desligado por
 * padrão, por conta (campos) com padrão de todas (`[Optimization]`).
 */


/** As opções do menu. `choice` `null` = lote (nenhuma marcada). */
function cpuOptions(
  choice: CpuControlChoice | null,
  defaultPriority: CpuPriority,
  defaultCap: number | null,
  t: Translate,
  lang: string
): ChipMenuOption[] {
  const cap = choice?.capCores ?? null;
  const own = choice?.ownPriority ?? null;
  const customCap = cap !== null && !CPU_CAP_PRESETS_CORES.includes(cap) ? cap : null;
  return [
    {
      value: "default",
      label: t("Default ({{priority}})", {
        priority:
          defaultCap !== null
            ? t("limited to {{limit}}", { limit: capText(defaultCap, t, lang) })
            : priorityText(defaultPriority, t),
      }),
      checked: choice !== null && cap === null && own === null,
    },
    ...(["high", "normal", "low"] as const).map((p) => ({
      value: `priority:${p}`,
      label: priorityText(p, t),
      checked: choice !== null && cap === null && own === p,
    })),
    ...CPU_CAP_PRESETS_CORES.map((cores, index) => ({
      value: `cap:${cores}`,
      label: t("Hard limit: {{limit}} (AFK only)", { limit: capText(cores, t, lang) }),
      checked: cap === cores,
      separated: index === 0,
    })),
    ...(customCap !== null
      ? [{ value: `cap:${customCap}`, label: t("Hard limit: {{limit}} (AFK only)", { limit: capText(customCap, t, lang) }), checked: true }]
      : []),
  ];
}

function onOff(on: boolean, t: Translate): string {
  return on ? t("On") : t("Off");
}

/** As opções novas do menu da conta: modo de eficiência, núcleos e "só no fundo". */
function cpuExtraOptions(choice: CpuOptionsChoice | null, hybrid: boolean, t: Translate): ChipMenuOption[] {
  const eco = choice?.ownEco ?? null;
  const cores = choice?.ownCores ?? null;
  const bg = choice?.ownBackgroundOnly ?? null;
  const coreChoices: CoreChoice[] = hybrid ? ["all", "efficiency", "performance"] : ["all"];
  return [
    {
      value: "eco:default",
      label: t("Efficiency mode: default ({{state}})", { state: onOff(choice?.defaultEco ?? false, t) }),
      checked: choice !== null && eco === null,
      separated: true,
    },
    ...([true, false] as const).map((on) => ({
      value: `eco:${on ? "on" : "off"}`,
      label: t("Efficiency mode: {{state}}", { state: onOff(on, t) }),
      checked: eco === on,
    })),
    {
      value: "cores:default",
      label: t("Cores: default ({{cores}})", { cores: coreText(choice?.defaultCores ?? "all", t) }),
      checked: choice !== null && cores === null,
      separated: true,
    },
    ...coreChoices.map((c) => ({
      value: `cores:${c}`,
      label: t("Cores: {{cores}}", { cores: coreText(c, t) }),
      checked: cores === c,
    })),
    {
      value: "bg:default",
      label: t("Only in the background: default ({{state}})", { state: onOff(choice?.defaultBackgroundOnly ?? false, t) }),
      checked: choice !== null && bg === null,
      separated: true,
    },
    ...([true, false] as const).map((on) => ({
      value: `bg:${on ? "on" : "off"}`,
      label: t("Only in the background: {{state}}", { state: onOff(on, t) }),
      checked: bg === on,
    })),
  ];
}

type CpuExtraValue = { field: typeof CPU_ECO_FIELD | typeof CPU_CORES_FIELD | typeof CPU_BACKGROUND_ONLY_FIELD; value: string | null };

function parseExtraOption(raw: string): CpuExtraValue | null {
  const [kind, value] = raw.split(":");
  const field = kind === "eco" ? CPU_ECO_FIELD : kind === "cores" ? CPU_CORES_FIELD : kind === "bg" ? CPU_BACKGROUND_ONLY_FIELD : null;
  if (!field || value === undefined) return null;
  if (value === "default") return { field, value: null };
  if (field === CPU_CORES_FIELD) return parseCoreChoice(value) ? { field, value } : null;
  return value === "on" || value === "off" ? { field, value } : null;
}

function parseOption(raw: string): CpuControlValue | null {
  if (raw === "default") return { kind: "default" };
  if (raw.startsWith("priority:")) {
    const priority = parseCpuPriority(raw.slice("priority:".length));
    return priority ? { kind: "priority", priority } : null;
  }
  if (raw.startsWith("cap:")) {
    const cores = Number(raw.slice("cap:".length));
    return Number.isFinite(cores) && cores > 0 ? { kind: "cap", cores } : null;
  }
  return null;
}

/** Grava a escolha nos campos de cada conta, uma por vez (vale em ~2 s, sem reabrir). */
function useSaveCpuControl() {
  const store = useStore();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<null | string>(null);
  async function saveWith(userIds: number[], change: (fields: Record<string, string> | undefined) => Record<string, string>) {
    const targets = store.accounts.filter((a) => userIds.includes(a.UserID));
    if (targets.length === 0) return;
    setSaving(true);
    setError(null);
    try {
      for (const account of targets) {
        await store.updateAccount({ ...account, Fields: change(account.Fields) });
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }
  async function save(userIds: number[], value: CpuControlValue) {
    await saveWith(userIds, (fields) => fieldsWithCpuControl(fields, value));
  }
  async function saveExtra(userIds: number[], extra: CpuExtraValue) {
    await saveWith(userIds, (fields) => fieldsWithCpuOption(fields, extra.field, extra.value));
  }
  /** Uma opção do menu (prioridade/teto ou as novas). */
  function select(userIds: number[], raw: string) {
    const extra = parseExtraOption(raw);
    if (extra) return void saveExtra(userIds, extra);
    const value = parseOption(raw);
    if (value) void save(userIds, value);
  }
  return { select, saving, error };
}

/** O chip de uma conta na lista "Em jogo". */
export function CpuChip({
  userId,
  name,
  cpu,
  compact = false,
}: {
  userId: number;
  name: string;
  cpu: ClientCpu | undefined;
  /**
   * Linha da Session › Simplificada (07/12/2026): só aparece quando foge do
   * padrão (outra prioridade, outro teto, Eco, núcleos, ou o Windows recusou),
   * só o ícone (âmbar com teto, Eco ou recusa do Windows), o estado no tooltip
   * e no nome acessível. No padrão some: a conta muda pela barra de lote ao
   * marcar a linha.
   */
  compact?: boolean;
}) {
  const t = useTr();
  const lang = useTranslation().i18n.language;
  const store = useStore();
  const { select, saving, error } = useSaveCpuControl();
  const info = useCpuInfo();
  const account = store.accounts.find((a) => a.UserID === userId);
  if (!account) return null;
  const extras = cpuOptionsChoice(account.Fields, store.settings?.[CPU_ECO_SETTING.section]);
  // O padrão da conta: o do grupo dela (padrões por grupo), senão o global.
  const grouped = cpuDefaultsFor(
    store.settings?.General?.[GROUP_DEFAULTS_KEY],
    account.Group,
    store.settings?.[CPU_PRIORITY_SETTING.section]?.[CPU_PRIORITY_SETTING.key],
    store.settings?.[CPU_CAP_SETTING.section]?.[CPU_CAP_SETTING.key]
  );
  const choice = cpuControlChoice(account.Fields, grouped.priorityRaw, grouped.capRaw);
  const groupNote =
    grouped.fromGroup && choice.ownPriority === null && choice.capCores === null
      ? t("Following the defaults of group {{group}}.", { group: groupLabel(account.Group, t) })
      : null;
  const capCores = choice.effectiveCapCores;
  const capped = capCores !== null;
  const current = capped
    ? choice.capCores === null
      ? t("default, limited to {{limit}}", { limit: capText(capCores, t, lang) })
      : t("limited to {{limit}}", { limit: capText(capCores, t, lang) })
    : choice.ownPriority === null
      ? t("default, {{priority}}", { priority: priorityText(choice.priority, t) })
      : priorityText(choice.priority, t);
  const state = cpu?.failed
    ? t("Windows refused this CPU setting for this client; the Console says why.")
    : cpu?.pending
      ? t("Applies a few seconds after the client opens.")
      : cpu?.lifted
        ? t("This is the window in use: it runs without the limits until you switch.")
        : null;
  const extraParts = [
    extras.eco ? t("Eco") : null,
    extras.cores === "efficiency" && info?.hybrid ? t("E-cores") : null,
    extras.cores === "performance" && info?.hybrid ? t("P-cores") : null,
  ].filter(Boolean);
  const title = [
    capped
      ? hardLimitWarning(t)
      : t("CPU priority: when the PC runs out of CPU, High clients get it first and Low ones wait. With CPU to spare, nobody slows down."),
    state,
    groupNote,
    error,
  ]
    .filter(Boolean)
    .join(" ");
  // Foge do padrão quando o estado que vale não é o que o padrão daria: outro
  // teto (ou nenhum, com teto padrão), outra prioridade, Eco/núcleos, ou o
  // Windows recusou.
  const capDeviates = capCores !== choice.defaultCapCores;
  const priorityDeviates = !capped && choice.priority !== choice.defaultPriority;
  const deviates = capDeviates || priorityDeviates || extraParts.length > 0 || cpu?.failed === true;
  if (compact && !deviates) return null;
  // Na linha compacta o chip é só o ícone: o estado vai na frente do tooltip.
  const compactTitle = `${[current, ...extraParts].join(" · ")}. ${title}`;
  return (
    <ChipMenu
      ariaLabel={`${t("CPU for {{name}}", { name })}: ${current}`}
      title={compact ? compactTitle : title}
      menuLabel={t("CPU for {{name}}", { name })}
      options={[
        ...cpuOptions(choice, choice.defaultPriority, choice.defaultCapCores, t, lang),
        ...cpuExtraOptions(extras, info?.hybrid === true, t),
      ]}
      onSelect={(raw) => select([userId], raw)}
      disabled={saving}
      tone={capped || extras.eco || cpu?.failed ? "warn" : "default"}
      testId="cpu-chip"
    >
      <Cpu size={11} strokeWidth={1.75} aria-hidden="true" className={capped ? undefined : "theme-muted"} />
      {compact ? null : (
        <span className={choice.ownPriority === null && choice.capCores === null ? "theme-muted" : undefined}>
          {capped ? `≤ ${capText(capCores, t, lang)}` : priorityText(choice.priority, t)}
          {extraParts.length > 0 ? ` · ${extraParts.join(" · ")}` : ""}
        </span>
      )}
    </ChipMenu>
  );
}

/** O mesmo menu para as contas marcadas (barra de lote). */
export function CpuBulkChip({ userIds }: { userIds: number[] }) {
  const t = useTr();
  const lang = useTranslation().i18n.language;
  const store = useStore();
  const { select, saving } = useSaveCpuControl();
  const info = useCpuInfo();
  const count = userIds.length;
  const label = count === 1 ? t("CPU for 1 selected") : t("CPU for {{count}} selected", { count });
  return (
    <ChipMenu
      ariaLabel={label}
      title={hardLimitWarning(t)}
      menuLabel={label}
      options={[
        ...cpuOptions(
          null,
          defaultPriorityOf(store.settings),
          parseCpuCapCores(store.settings?.[CPU_CAP_SETTING.section]?.[CPU_CAP_SETTING.key]),
          t,
          lang
        ),
        ...cpuExtraOptions(null, info?.hybrid === true, t),
      ]}
      onSelect={(raw) => select(userIds, raw)}
      disabled={saving}
      testId="cpu-bulk-chip"
    >
      <Cpu size={11} strokeWidth={1.75} aria-hidden="true" />
      {t("CPU control")}
    </ChipMenu>
  );
}

/**
 * Cartão "CPU control" da página Session, em dois controles como o limite de
 * memória: "Priority" (`Optimization.CpuPriority`, quem fica com a CPU quando
 * ela falta) e "CPU limit per client" (`Optimization.CpuCapCores`, o teto
 * rígido em núcleos, com o aviso da AFK e quanto do PC ele é). Cada conta muda
 * os dois na lista "Em jogo".
 */
export function CpuControlCard() {
  // Desde 06/12/2026 o corpo mora em cpu/CpuControlFields.tsx, que Settings ›
  // Performance e a aba de configurações da sessão também usam.
  return <CpuControlFields layout="card" />;
}
