import { useId } from "react";
import { Cpu } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useTr } from "../../i18n/text";
import { useStore } from "../../store";
import {
  CPU_BACKGROUND_ONLY_SETTING,
  CPU_CAP_PRESETS_CORES,
  CPU_CAP_SETTING,
  CPU_CORES_SETTING,
  CPU_ECO_SETTING,
  CPU_PRIORITY_SETTING,
  capShareOfMachine,
  cpuOptionsChoice,
  parseCoreChoice,
  parseCpuCapCores,
} from "../../utils/cpuControl";
import { SettingRow, SettingsNote } from "../settings/settingsLayout";
import { SettingsGroup } from "../settings/SettingsGroup";
import { SessionCardHead } from "../session/SessionCardHead";
import { InfoTip } from "../afk-mode/AfkShell";
import { capText, coreText, defaultPriorityOf, hardLimitWarning, priorityText, useCpuInfo } from "./cpuShared";

/**
 * Os padrões de CPU de todas as contas (commands/cpu_control.rs), num
 * componente só (06/12/2026, lote de referência): o cartão da
 * página Session (`layout="card"`, o `CpuControlCard` de sempre), Settings ›
 * Performance (`layout="settings"`) e a aba de configurações da sessão da
 * Frente A usam este, sem cópia da lógica.
 *
 * Lê `store.settings` e grava por `store.updateSetting` com as **mesmas**
 * chaves do cartão de antes (`utils/cpuControl.ts`): prioridade
 * (`Optimization.CpuPriority`), teto em núcleos (`Optimization.CpuCapCores`),
 * modo de eficiência, núcleos e "só no fundo". Cada conta continua mudando os
 * seus no chip da lista "Em jogo".
 */

interface CpuNote {
  text: string | null;
  testId?: string;
  muted?: boolean;
}

interface CpuField {
  id: string;
  label: string;
  ariaLabel: string;
  value: string;
  options: Array<{ value: string; label: string }>;
  onChange: (value: string) => void;
  disabled?: boolean;
  testId?: string;
  notes: CpuNote[];
}

function useCpuFields(): { intro: string; fields: CpuField[]; gpuNote: string } {
  const t = useTr();
  const lang = useTranslation().i18n.language;
  const store = useStore();
  const info = useCpuInfo();
  const threads = typeof info?.logicalThreads === "number" ? info.logicalThreads : null;
  const hybrid = info?.hybrid === true;
  const extras = cpuOptionsChoice(undefined, store.settings?.[CPU_ECO_SETTING.section]);
  const saveToggle = (key: string, on: boolean) => void store.updateSetting(CPU_ECO_SETTING.section, key, on ? "on" : "");
  const priority = defaultPriorityOf(store.settings);
  const cap = parseCpuCapCores(store.settings?.[CPU_CAP_SETTING.section]?.[CPU_CAP_SETTING.key]);
  const customCap = cap !== null && !CPU_CAP_PRESETS_CORES.includes(cap) ? cap : null;
  const share =
    cap !== null && threads ? (Math.round(capShareOfMachine(cap, threads) * 10) / 10).toLocaleString(lang) : null;
  const onOff = [
    { value: "off", label: t("Off") },
    { value: "on", label: t("On") },
  ];

  const capNotes: CpuNote[] = [{ text: hardLimitWarning(t), testId: "cpu-hard-limit-warning" }];
  if (share !== null && cap !== null) {
    capNotes.push({
      text: t("{{limit}} is {{share}}% of this PC's CPU ({{count}} logical processors).", {
        limit: capText(cap, t, lang),
        share,
        count: threads ?? 0,
      }),
      testId: "cpu-limit-share",
      muted: true,
    });
  }

  const fields: CpuField[] = [
    {
      id: "priority",
      label: t("Priority"),
      ariaLabel: t("CPU priority for every client"),
      value: priority,
      options: (["high", "normal", "low"] as const).map((p) => ({ value: p, label: priorityText(p, t) })),
      onChange: (value) => void store.updateSetting(CPU_PRIORITY_SETTING.section, CPU_PRIORITY_SETTING.key, value),
      notes: [
        { text: t("When the PC runs out of CPU, High clients get it first and Low ones wait. With CPU to spare, nobody slows down.") },
      ],
    },
    {
      id: "cap",
      label: t("CPU limit per client"),
      ariaLabel: t("CPU limit for every client"),
      value: cap === null ? "none" : String(cap),
      options: [
        { value: "none", label: t("No limit") },
        ...CPU_CAP_PRESETS_CORES.map((cores) => ({ value: String(cores), label: capText(cores, t, lang) })),
        ...(customCap !== null ? [{ value: String(customCap), label: capText(customCap, t, lang) }] : []),
      ],
      onChange: (value) => {
        const cores = value === "none" ? null : parseCpuCapCores(value);
        void store.updateSetting(CPU_CAP_SETTING.section, CPU_CAP_SETTING.key, cores === null ? "" : String(cores));
      },
      notes: capNotes,
    },
    {
      id: "eco",
      label: t("Efficiency mode"),
      ariaLabel: t("Efficiency mode for every client"),
      value: extras.defaultEco ? "on" : "off",
      options: onOff,
      onChange: (value) => saveToggle(CPU_ECO_SETTING.key, value === "on"),
      testId: "cpu-eco-default",
      notes: [
        {
          text: t(
            "Windows runs the client slower and cooler (EcoQoS). Like the hard limit, an account that moves may lag and teleport for other players."
          ),
        },
      ],
    },
    {
      id: "cores",
      label: t("Cores"),
      ariaLabel: t("Cores for every client"),
      value: hybrid ? extras.defaultCores : "all",
      options: (["all", "efficiency", "performance"] as const).map((c) => ({ value: c, label: coreText(c, t) })),
      disabled: !hybrid,
      onChange: (value) => {
        const choice = parseCoreChoice(value) ?? "all";
        void store.updateSetting(CPU_CORES_SETTING.section, CPU_CORES_SETTING.key, choice === "all" ? "" : choice);
      },
      testId: "cpu-cores-default",
      notes: [
        {
          testId: "cpu-cores-text",
          text:
            info === null
              ? null
              : hybrid
                ? t(
                    "This PC has {{performance}} performance and {{efficiency}} efficiency threads. Keeping alts on the efficiency cores leaves the performance cores for the account you play.",
                    { performance: info.performanceThreads ?? 0, efficiency: info.efficiencyThreads ?? 0 }
                  )
                : t("This PC has one kind of core, so the core choice changes nothing here."),
        },
      ],
    },
    {
      id: "background",
      label: t("Only in the background"),
      ariaLabel: t("Only limit clients in the background"),
      value: extras.defaultBackgroundOnly ? "on" : "off",
      options: onOff,
      onChange: (value) => saveToggle(CPU_BACKGROUND_ONLY_SETTING.key, value === "on"),
      testId: "cpu-background-only-default",
      notes: [
        {
          text: t(
            "The window you are playing runs without the hard limit, efficiency mode or core choice; the others keep them. A switch takes a few seconds, and a window goes back to its limits 10 seconds after you leave it."
          ),
        },
      ],
    },
  ];

  return {
    intro: t("Only windows MultiAlt opened; each account can change both in the In game list."),
    fields,
    gpuNote: t(
      "There is no GPU limit: Windows has no safe way to cap one program's graphics card use. Lower the account's FPS to lower its GPU use."
    ),
  };
}

function FieldSelect({ field, className, id }: { field: CpuField; className: string; id?: string }) {
  return (
    <select
      id={id}
      aria-label={field.ariaLabel}
      value={field.value}
      disabled={field.disabled}
      onChange={(e) => field.onChange(e.target.value)}
      className={className}
      data-testid={field.testId}
    >
      {field.options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

export function CpuControlFields({ layout }: { layout: "card" | "settings" }) {
  const t = useTr();
  const idBase = useId();
  const { intro, fields, gpuNote } = useCpuFields();

  if (layout === "settings") {
    return (
      <SettingsGroup id="performance-cpu" title={t("CPU control")} description={intro}>
        <div data-testid="settings-cpu-control" className="contents">
          {fields.map((field) => (
            <SettingRow
              key={field.id}
              label={field.label}
              disabled={field.disabled}
              description={
                <>
                  {field.notes
                    .filter((note) => note.text !== null)
                    .map((note, i) => (
                      <span key={i} data-testid={note.testId} className={note.muted ? "block theme-muted" : "block"}>
                        {note.text}
                      </span>
                    ))}
                </>
              }
              control={<FieldSelect field={field} className="ui-field ui-field-sm" />}
            />
          ))}
          <SettingsNote>
            <span data-testid="cpu-gpu-note">{gpuNote}</span>
          </SettingsNote>
        </div>
      </SettingsGroup>
    );
  }

  // Cartão da sessão (dono, 07/12/2026: "texto demais"): os campos em duas
  // colunas e cada explicação atrás do (i) ao lado do nome — o mesmo texto que
  // Settings › Performance mostra por extenso. O leitor de tela lê a
  // explicação inteira pelo nome do botão.
  return (
    <section className="session-card" data-testid="session-cpu-control">
      <SessionCardHead
        icon={Cpu}
        title={t("CPU control")}
        action={<InfoTip text={`${intro} ${gpuNote}`} />}
      />
      <div className="session-field-grid" data-testid="cpu-field-grid">
        {fields.map((field) => {
          const notes = field.notes.flatMap((note) => (note.text ? [note.text] : []));
          return (
            <div key={field.id} className="session-field-cell" data-field={field.id}>
              <div className="session-field-head">
                <label htmlFor={`${idBase}-${field.id}`} className="session-field-label">
                  {field.label}
                </label>
                {notes.length > 0 ? <InfoTip text={notes.join(" ")} /> : null}
              </div>
              <FieldSelect
                field={field}
                id={`${idBase}-${field.id}`}
                className="ui-field ui-field-sm session-select session-field-select"
              />
            </div>
          );
        })}
      </div>
    </section>
  );
}
