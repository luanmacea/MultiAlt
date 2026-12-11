import { useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import type { UseSettingsReturn } from "../../../hooks/useSettings";
import { useTr } from "../../../i18n/text";
import { FAST_FLAG_CONTROLS, readControl, writeControl, type FastFlagControl } from "../../../utils/fastFlagPresets";
import { NumberField } from "../../ui/NumberField";
import { Select } from "../../ui/Select";
import { TextAreaField } from "../../ui/TextAreaField";
import { TextField } from "../../ui/TextField";
import { Toggle } from "../../ui/Toggle";
import { SettingRow, SettingsCallout, SettingsChip, SettingsDangerZone, SettingsNote } from "../settingsLayout";
import { FastFlagPresetTiles } from "./FastFlagPresetTiles";
import { FastFlagAllowlistKeys, FastFlagsReadPreview, UnlistedFastFlagsWarning, fastFlagsJsonError } from "./FastFlagsJsonHints";
import { generalKey, optimizationKey, type OptimizationProfileId, type ProfileOption } from "./profileKeys";
import { QuickFps } from "./QuickFps";
import { useStore } from "../../../store";
import type { ProFeatureCode } from "../../../pro/catalog";
import { InfoTip } from "../../afk-mode/AfkShell";
import { ElsewhereLink } from "../settingsParts";
import { SettingsGroup } from "../SettingsGroup";

/*
 * Client profiles of Settings › Optimization (free in both builds): what the
 * official client gets before each launch, the Windows process policy, the
 * graphics FastFlags and the job object limits. Normal is the profile of every
 * launch; Auto Rejoin main/alt get their own only with separate profiles on.
 */

const FAST_FLAGS_EXAMPLE = '{\n  "DFFlagTextureQualityOverrideEnabled": true,\n  "DFIntTextureQualityOverride": 0\n}';
const CLIENT_SETTINGS_EXAMPLE = "D:\\Roblox\\ClientAppSettings.json";

const PRIORITY_CHOICES = [
  { value: "normal", label: "Normal" },
  { value: "below_normal", label: "Below Normal" },
  { value: "idle", label: "Idle" },
];

const MEMORY_PRIORITY_CHOICES = [
  { value: "normal", label: "Normal" },
  { value: "low", label: "Low" },
  { value: "very_low", label: "Very Low" },
];

const within = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** Picker row with its own label and description, the select on the right. */
function PickRow({
  label,
  description,
  value,
  options,
  disabled,
  onPick,
}: {
  label: string;
  description: string;
  value: string;
  options: Array<{ value: string; label: string }>;
  disabled: boolean;
  onPick: (value: string) => void;
}) {
  const t = useTr();
  return (
    <SettingRow
      label={t(label)}
      description={t(description)}
      disabled={disabled}
      control={<Select ariaLabel={label} value={value} options={options} disabled={disabled} onChange={onPick} />}
    />
  );
}

/** How many logical processors a share of the whole PC adds up to. */
function cpuShareHint(percent: number, t: ReturnType<typeof useTr>): string {
  const threads = typeof navigator !== "undefined" ? navigator.hardwareConcurrency : 0;
  if (!threads || !Number.isFinite(threads)) {
    return t("This is a percentage of the whole PC, not of one core. For a limit per client in cores, use CPU control above.");
  }
  const cores = Math.round(((percent * threads) / 100) * 10) / 10;
  return t(
    "{{percent}}% of the whole PC is {{cores}} of this PC's {{threads}} logical processors. A client uses far less than that, so a high percentage rarely limits anything. For a limit per client in cores, use CPU control above.",
    { percent, cores, threads }
  );
}

/** Uma escolha de FastFlag (qualidade de textura, anti-aliasing...); a Home de Settings também usa. */
export function FastFlagControlRow({
  control,
  json,
  onPick,
}: {
  control: FastFlagControl;
  json: string;
  onPick: (optionId: string) => void;
}) {
  const t = useTr();
  const current = readControl(json, control);
  const options = control.options.map((o) => ({ value: o.id, label: o.label }));
  if (current === "custom") options.push({ value: "custom", label: "Custom" });
  return (
    <div data-testid={`fastflag-control-${control.id}`}>
      <SettingRow
        label={
          <>
            {t(control.label)}
            <SettingsChip inline>{t(control.hint)}</SettingsChip>
          </>
        }
        description={t(control.description)}
        control={
          <Select
            ariaLabel={control.label}
            value={current}
            options={options}
            onChange={(id) => {
              if (id !== "custom") onPick(id);
            }}
          />
        }
      />
    </div>
  );
}

export function OptimizationProfileSection({
  s,
  profile,
  isWindows,
}: {
  s: UseSettingsReturn;
  profile: OptimizationProfileId;
  isWindows: boolean;
}) {
  const t = useTr();

  // Client file settings (General).
  const customClientSettings = s.get("General", generalKey(profile, "CustomClientSettings")).trim();
  const hasCustomFile = customClientSettings !== "";
  const unlockFps = s.getBool("General", generalKey(profile, "UnlockFPS"));
  const fpsApplies = unlockFps && !hasCustomFile;

  // Process policy, FastFlags and job limits (Optimization).
  const policyOn = s.getBool("Optimization", optimizationKey(profile, "EnableProcessPolicy"));
  const cpuCapOn = s.getBool("Optimization", optimizationKey(profile, "EnableJobCpuLimit"));
  const memoryCapOn = s.getBool("Optimization", optimizationKey(profile, "EnableJobMemoryLimit"));
  const cpuPercent = s.getNumber("Optimization", optimizationKey(profile, "JobCpuLimitPercent"), 25);

  const requiresPolicy = t("Turn on \"Tune the Roblox process on Windows\" first");

  return (
    <>
      <SettingsGroup id="performance-client" title={t("The official Roblox client")}>
      {/* FPS em um clique (grátis, RAM+ onda 5): liga o Unlock FPS com o teto. */}
      {!hasCustomFile && <QuickFps s={s} profile={profile} />}
      <Toggle
        label="Unlock FPS"
        description={
          hasCustomFile
            ? "Off while custom ClientAppSettings is in use"
            : "Lifts the client's frame cap to the Max FPS below by writing DFIntTaskSchedulerTargetFps before each launch."
        }
        disabled={hasCustomFile}
        checked={unlockFps}
        onChange={(v) => s.setBool("General", generalKey(profile, "UnlockFPS"), v)}
      />
      <NumberField
        label="Max FPS"
        description={fpsApplies ? undefined : "Requires Unlock FPS"}
        min={1}
        max={9999}
        disabled={!fpsApplies}
        value={s.getNumber("General", generalKey(profile, "MaxFPSValue"), 120)}
        onChange={(n) => s.setNumber("General", generalKey(profile, "MaxFPSValue"), within(Math.round(n), 1, 9999))}
      />
      <TextField
        label="Custom ClientSettings"
        description="Your own ClientAppSettings.json: the file is copied over the installed client's one at launch and takes over from Unlock FPS and the fast flags below."
        placeholder={CLIENT_SETTINGS_EXAMPLE}
        value={s.get("General", generalKey(profile, "CustomClientSettings"))}
        onChange={(v) => s.set("General", generalKey(profile, "CustomClientSettings"), v)}
      />
      <ClientVolumeFields s={s} profile={profile} />
      <ClientGraphicsFields s={s} profile={profile} />

      </SettingsGroup>

      {isWindows ? (
        <SettingsGroup
          id="performance-process"
          title={t("Windows process rules")}
          description={t("These are applied once the client process is found, before it finishes minimizing")}
        >
          <Toggle
            label="Tune the Roblox process on Windows"
            checked={policyOn}
            onChange={(v) => s.setBool("Optimization", optimizationKey(profile, "EnableProcessPolicy"), v)}
          />
          <NumberField
            label="Apply delay"
            description={policyOn ? "Waits this long after the Roblox process shows up before applying the policy to it." : requiresPolicy}
            suffix="ms"
            min={0}
            max={15000}
            disabled={!policyOn}
            value={s.getNumber("Optimization", optimizationKey(profile, "ProcessPolicyDelayMs"), 1500)}
            onChange={(n) =>
              s.setNumber("Optimization", optimizationKey(profile, "ProcessPolicyDelayMs"), within(Math.round(n), 0, 15000))
            }
          />
          <PickRow
            label="Priority Class"
            description={
              policyOn ? "Windows CPU scheduling priority for the Roblox process. Background Mode overrides this with Idle." : requiresPolicy
            }
            value={s.get("Optimization", optimizationKey(profile, "PriorityClass"), "normal")}
            options={PRIORITY_CHOICES}
            disabled={!policyOn}
            onPick={(v) => s.set("Optimization", optimizationKey(profile, "PriorityClass"), v)}
          />
          <Toggle
            label="Background Mode"
            description={policyOn ? "Forces Idle priority on every Roblox client of this profile, even the one in focus" : requiresPolicy}
            disabled={!policyOn}
            checked={s.getBool("Optimization", optimizationKey(profile, "BackgroundMode"))}
            onChange={(v) => s.setBool("Optimization", optimizationKey(profile, "BackgroundMode"), v)}
          />
          <Toggle
            label="EcoQoS"
            description={policyOn ? "Asks Windows to save power instead of chasing peak speed" : requiresPolicy}
            disabled={!policyOn}
            checked={s.getBool("Optimization", optimizationKey(profile, "EcoQos"))}
            onChange={(v) => s.setBool("Optimization", optimizationKey(profile, "EcoQos"), v)}
          />
          <Toggle
            label="Skip timer resolution requests"
            description={policyOn ? "Background Roblox clients ask Windows for fewer timer ticks" : requiresPolicy}
            disabled={!policyOn}
            checked={s.getBool("Optimization", optimizationKey(profile, "IgnoreTimerResolution"))}
            onChange={(v) => s.setBool("Optimization", optimizationKey(profile, "IgnoreTimerResolution"), v)}
          />
          <PickRow
            label="Memory Priority"
            description={
              policyOn
                ? "How readily Windows takes memory away from this client before other processes when RAM runs short."
                : requiresPolicy
            }
            value={s.get("Optimization", optimizationKey(profile, "MemoryPriority"), "normal")}
            options={MEMORY_PRIORITY_CHOICES}
            disabled={!policyOn}
            onPick={(v) => s.set("Optimization", optimizationKey(profile, "MemoryPriority"), v)}
          />
        </SettingsGroup>
      ) : null}

      <SettingsGroup
        id="performance-fastflags"
        title={t("Graphics (FastFlags)")}
        description={t(
          "Lighter graphics for this profile. Only the settings Roblox still reads are offered, and they take effect the next time an account opens."
        )}
      >
      <FastFlagsFields s={s} profile={profile} hasCustomFile={hasCustomFile} />
      </SettingsGroup>

      <SettingsGroup id="performance-limits" title={t("Limits per client")}>
      <SettingsDangerZone title={t("Experimental, use with care")} aside={<SettingsChip tone="danger">{t("advanced")}</SettingsChip>}>
        <SettingsCallout tone="amber">{t("Experimental: a Roblox update can make these stop working")}</SettingsCallout>
        <Toggle
          label="Cap CPU per client"
          description="Caps this Roblox process with a Windows job object. The percentage is of the whole PC; for a limit per client in cores, use CPU control above (recommended)."
          checked={cpuCapOn}
          onChange={(v) => s.setBool("Optimization", optimizationKey(profile, "EnableJobCpuLimit"), v)}
        />
        <NumberField
          label="CPU limit (% of the whole PC)"
          description={cpuCapOn ? cpuShareHint(cpuPercent, t) : "Turn on \"Cap CPU per client\" first"}
          suffix="%"
          min={5}
          max={100}
          disabled={!cpuCapOn}
          value={cpuPercent}
          onChange={(n) => s.setNumber("Optimization", optimizationKey(profile, "JobCpuLimitPercent"), within(Math.round(n), 5, 100))}
        />
        <Toggle
          label="Cap memory per client"
          description="Caps the per-process memory budget with a Windows job object. A client that reaches the cap can crash, because Roblox cannot get more memory. Session › Memory limit frees memory instead and is the safer choice."
          checked={memoryCapOn}
          onChange={(v) => s.setBool("Optimization", optimizationKey(profile, "EnableJobMemoryLimit"), v)}
        />
        <NumberField
          label="Memory cap per client"
          description={memoryCapOn ? undefined : "Turn on \"Cap memory per client\" first"}
          suffix="MB"
          min={256}
          max={32768}
          disabled={!memoryCapOn}
          value={s.getNumber("Optimization", optimizationKey(profile, "JobMemoryLimitMb"), 2048)}
          onChange={(n) =>
            s.setNumber("Optimization", optimizationKey(profile, "JobMemoryLimitMb"), within(Math.round(n), 256, 32768))
          }
        />
      </SettingsDangerZone>
      </SettingsGroup>
    </>
  );
}

export function OptimizationProfilesControls({
  s,
  isWindows,
  bottingEnabled,
  sharedProfile,
  profiles,
  activeProfileId,
  onSelectProfile,
}: {
  s: UseSettingsReturn;
  isWindows: boolean;
  bottingEnabled: boolean;
  sharedProfile: boolean;
  profiles: ProfileOption[];
  activeProfileId: OptimizationProfileId;
  onSelectProfile: (id: OptimizationProfileId) => void;
}) {
  const t = useTr();
  const store = useStore();
  const chips: ReactNode = (
    <>
      <SettingsChip tone="accent">{t("Takes effect at the next launch")}</SettingsChip>
      {isWindows ? null : <SettingsChip>{t("Windows only")}</SettingsChip>}
    </>
  );

  return (
    <SettingsGroup id="performance-profiles" title={t("Optimization Profiles")} aside={chips}>
      <SettingsNote>
        {isWindows
          ? t("These settings apply only to Roblox processes launched by MultiAlt")
          : t("These process rules exist only on Windows")}
      </SettingsNote>
      {isWindows ? (
        // Foi para Settings › Startup › Shutdown (06/12/2026): é o que acontece ao fechar.
        <ElsewhereLink
          title={t("Restoring Roblox settings")}
          description={t("Moved to Startup › Shutdown.")}
          action={t("Open Startup")}
          onNavigate={() => store.openSettingsSection("startup")}
        />
      ) : null}
      {bottingEnabled ? (
        <Toggle
          label="Main account and alts share the same client settings"
          description="While shared, the main account and alt profiles follow Normal"
          checked={sharedProfile}
          onChange={(v) => s.setBool("General", "BottingUseSharedClientProfile", v)}
        />
      ) : null}
      {profiles.length > 1 ? (
        <div className="set-sticky sticky">
          <span className="ui-label">{t("Optimization profile")}</span>
          <div role="radiogroup" aria-label={t("Optimization profile")} className="ui-seg">
            {profiles.map((p) => (
              <button
                key={p.id}
                type="button"
                role="radio"
                aria-checked={p.id === activeProfileId}
                className="ui-seg-item"
                onClick={() => onSelectProfile(p.id)}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </SettingsGroup>
  );
}

/**
 * Devolver as settings do Roblox quando nenhum jogo está aberto (ideia 21).
 * Grátis desde 28/11/2026 (antes PRO); uma chave só, para todos os perfis. O
 * backend anota o valor de antes da primeira mudança e devolve quando nenhum
 * Roblox está aberto (platform/windows/settings_restore.rs; lib.rs,
 * `settings_restore_enabled`). Mora em Settings › Startup › Shutdown desde
 * 06/12/2026 (era o grupo dos perfis de otimização). Só no Windows.
 */
export function RestoreRobloxSettingsRow({ s }: { s: UseSettingsReturn }) {
  return (
    <Toggle
      checked={s.getBool("General", "RestoreRobloxSettingsOnExit")}
      onChange={(v) => s.setBool("General", "RestoreRobloxSettingsOnExit", v)}
      label="Restore Roblox settings when no game is open"
      description="Puts back your own FPS, volume, graphics, window and FastFlags as soon as no Roblox is open, after you close the game or MultiAlt, so the game you open from the website is not left with them."
    />
  );
}

/** Grava uma escolha de FastFlag no JSON do perfil e liga as FastFlags dele (sem chave nova). */
export function pickFastFlagControl(
  s: UseSettingsReturn,
  profile: OptimizationProfileId,
  fastFlagsJson: string,
  control: FastFlagControl,
  optionId: string
) {
  s.set("Optimization", optimizationKey(profile, "FastFlagsJson"), writeControl(fastFlagsJson, control, optionId));
  s.setBool("Optimization", optimizationKey(profile, "EnableFastFlags"), true);
}

/**
 * Toggle with its explanation behind an (i), for the narrow Session settings
 * cards (owner, 07/12/2026: too much text). The (i) stays outside the switch
 * row: a button inside a `role="switch"` would be a control inside a control.
 */
export function CompactToggle({
  checked,
  onChange,
  label,
  info,
  disabled,
  proFeature,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  label: string;
  info: string;
  disabled?: boolean;
  proFeature?: ProFeatureCode;
}) {
  const t = useTr();
  return (
    <div className="session-toggle-row">
      <div className="min-w-0 flex-1">
        <Toggle checked={checked} onChange={onChange} label={label} disabled={disabled} proFeature={proFeature} />
      </div>
      <span className="session-toggle-info">
        <InfoTip text={t(info)} />
      </span>
    </div>
  );
}

/**
 * "Set the client volume" + the volume. The same fields in Settings ›
 * Performance and in the Session settings tab (`compact`): one setting, one
 * key, never a copy. Free in both builds.
 */
export function ClientVolumeFields({
  s,
  profile,
  compact = false,
}: {
  s: UseSettingsReturn;
  profile: OptimizationProfileId;
  compact?: boolean;
}) {
  const volumeOn = s.getBool("General", generalKey(profile, "OverrideClientVolume"));
  const onToggle = (v: boolean) => s.setBool("General", generalKey(profile, "OverrideClientVolume"), v);
  return (
    <>
      {compact ? (
        <CompactToggle
          label="Set the client volume"
          info="Uses this volume when Roblox opens"
          checked={volumeOn}
          onChange={onToggle}
        />
      ) : (
        <Toggle
          label="Set the client volume"
          description="Uses this volume when Roblox opens"
          checked={volumeOn}
          onChange={onToggle}
        />
      )}
      <NumberField
        label="Client Volume"
        description={volumeOn || compact ? undefined : "Turn on \"Set the client volume\" first"}
        suffix="%"
        min={0}
        max={100}
        disabled={!volumeOn}
        value={Math.round(s.getNumber("General", generalKey(profile, "ClientVolume"), 0.5) * 100)}
        onChange={(n) => s.setNumber("General", generalKey(profile, "ClientVolume"), within(Math.round(n), 0, 100) / 100)}
      />
    </>
  );
}

/** "Set the graphics level" + the level (1-10); same fields in Settings and the Session tab. */
export function ClientGraphicsFields({
  s,
  profile,
  compact = false,
}: {
  s: UseSettingsReturn;
  profile: OptimizationProfileId;
  compact?: boolean;
}) {
  const graphicsOn = s.getBool("General", generalKey(profile, "OverrideClientGraphics"));
  const onToggle = (v: boolean) => s.setBool("General", generalKey(profile, "OverrideClientGraphics"), v);
  return (
    <>
      {compact ? (
        <CompactToggle
          label="Set the graphics level"
          info="Opens with a fixed graphics quality"
          checked={graphicsOn}
          onChange={onToggle}
        />
      ) : (
        <Toggle
          label="Set the graphics level"
          description="Opens with a fixed graphics quality"
          checked={graphicsOn}
          onChange={onToggle}
        />
      )}
      <NumberField
        label="Graphics Level"
        description={graphicsOn || compact ? undefined : "Turn on \"Set the graphics level\" first"}
        min={1}
        max={10}
        disabled={!graphicsOn}
        value={s.getNumber("General", generalKey(profile, "ClientGraphicsLevel"), 10)}
        onChange={(n) => s.setNumber("General", generalKey(profile, "ClientGraphicsLevel"), within(Math.round(n), 1, 10))}
      />
    </>
  );
}

/**
 * The graphics FastFlags of a profile: switch, ready-made profiles, one menu
 * per flag and the JSON editor. THE editor, shared by Settings › Performance
 * and the Session settings tab (`compact`): it reads and writes
 * `Optimization.<profile>FastFlagsJson` straight through `s`, with no draft of
 * its own, so a half-typed or broken text is saved as typed, in one write, and
 * both places show the same string. The warnings stay visible with the editor
 * closed (a flag Roblox ignores is the "my settings never apply" case).
 */
export function FastFlagsFields({
  s,
  profile,
  hasCustomFile = false,
  compact = false,
}: {
  s: UseSettingsReturn;
  profile: OptimizationProfileId;
  hasCustomFile?: boolean;
  compact?: boolean;
}) {
  const t = useTr();
  const [editorOpen, setEditorOpen] = useState(false);
  const fastFlagsOn = s.getBool("Optimization", optimizationKey(profile, "EnableFastFlags"));
  const fastFlagsJson = s.get("Optimization", optimizationKey(profile, "FastFlagsJson"));
  const pickControl = (control: FastFlagControl, optionId: string) =>
    pickFastFlagControl(s, profile, fastFlagsJson, control, optionId);
  const jsonError = fastFlagsJsonError(fastFlagsJson, fastFlagsOn, t);
  const toggleInfo = hasCustomFile
    ? "With custom ClientSettings, this profile writes no FastFlags of its own"
    : "Only flags Roblox allows are kept";
  const presetsInfo = t(
    "Click + to add one to this profile. They only use flags Roblox still reads, take effect the next time an account opens, and you can change each one below."
  );
  return (
    <>
      {compact ? (
        <CompactToggle
          label="Use allowed FastFlags"
          info={toggleInfo}
          disabled={hasCustomFile}
          checked={fastFlagsOn}
          onChange={(v) => s.setBool("Optimization", optimizationKey(profile, "EnableFastFlags"), v)}
        />
      ) : (
        <Toggle
          label="Use allowed FastFlags"
          description={toggleInfo}
          disabled={hasCustomFile}
          checked={fastFlagsOn}
          onChange={(v) => s.setBool("Optimization", optimizationKey(profile, "EnableFastFlags"), v)}
        />
      )}
      <SettingRow
        label={
          compact ? (
            <span className="inline-flex items-center gap-1">
              {t("Ready-made profiles")}
              <InfoTip text={presetsInfo} />
            </span>
          ) : (
            t("Ready-made profiles")
          )
        }
        description={compact ? undefined : presetsInfo}
        below={
          <FastFlagPresetTiles
            s={s}
            profile={profile}
            fastFlagsJson={fastFlagsJson}
            fastFlagsEnabled={fastFlagsOn}
            disabled={hasCustomFile}
          />
        }
      />
      <SettingRow label={t("Or pick each one")} description={t("Automatic leaves it to Roblox.")} />
      <div className={compact ? "session-flag-grid" : undefined}>
        {FAST_FLAG_CONTROLS.map((control) => (
          <FastFlagControlRow
            key={control.id}
            control={control}
            json={fastFlagsJson}
            onPick={(optionId) => pickControl(control, optionId)}
          />
        ))}
      </div>
      <div data-testid="fastflags-warnings">
        {!editorOpen && jsonError ? (
          <p className="mb-2 text-[12.5px] font-medium text-[var(--status-launching-ink)]">{jsonError}</p>
        ) : null}
        <UnlistedFastFlagsWarning json={fastFlagsJson} />
        <FastFlagsReadPreview json={fastFlagsJson} />
      </div>
      <details className="set-details" open={editorOpen} onToggle={(e) => setEditorOpen(e.currentTarget.open)}>
        <summary className="set-disclosure-button">
          <ChevronRight size={15} strokeWidth={2} aria-hidden="true" className="set-disclosure-chevron" />
          {t("Edit the JSON by hand (advanced)")}
        </summary>
        <TextAreaField
          label="Allowed FastFlags (JSON)"
          rows={6}
          placeholder={FAST_FLAGS_EXAMPLE}
          disabled={!fastFlagsOn}
          error={jsonError}
          value={fastFlagsJson}
          onChange={(v) => s.set("Optimization", optimizationKey(profile, "FastFlagsJson"), v)}
        />
        <FastFlagAllowlistKeys />
      </details>
    </>
  );
}
