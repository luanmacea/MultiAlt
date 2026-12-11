import { useId, useState } from "react";
import { ExternalLink, Eye, EyeOff, KeyRound, Play, Square } from "lucide-react";
import { useStore } from "../../store";
import { collectGroupNames } from "../../types";
import type { UseSettingsReturn } from "../../hooks/useSettings.ts";
import { useTr } from "../../i18n/text";
import { Button } from "../ui/Button";
import { NumberField } from "../ui/NumberField";
import { Select } from "../ui/Select";
import { TextField } from "../ui/TextField";
import { ResultText, SettingRow, SettingsCallout, SettingsPane, StatusLabel } from "./settingsLayout";
import {
  formatBalance,
  GENERATOR_ACCOUNT_TYPES,
  GENERATOR_DEFAULT_ACCOUNT_TYPE,
  GENERATOR_DEFAULT_ENDPOINT,
  GENERATOR_DEFAULT_GROUP,
  GENERATOR_DEFAULT_PROVIDER,
  GENERATOR_KEY_PLACEHOLDER,
  GENERATOR_MAX_ACCOUNTS,
  GENERATOR_MAX_DELAY_SECONDS,
  GENERATOR_PROVIDERS,
  useKeyTest,
} from "../dialogs/generatorOptions";
import { SettingsGroup } from "./SettingsGroup";

/**
 * A text setting stored trimmed while its field keeps what is being typed
 * (owner decision on spec Q7). A change made elsewhere (a reset) replaces the
 * field unless it only differs from it by outer spaces.
 */
function useTrimmedSetting(saved: string, save: (value: string) => void): [string, (raw: string) => void] {
  const [draft, setDraft] = useState(saved);
  const [seen, setSeen] = useState(saved);
  if (seen !== saved) {
    setSeen(saved);
    if (draft.trim() !== saved) setDraft(saved);
  }
  const change = (raw: string) => {
    setDraft(raw);
    if (raw.trim() !== saved) save(raw.trim());
  };
  return [draft, change];
}

/**
 * Settings › Advanced › Account Generator: the same INI keys as the "New
 * Accounts" dialog, edited through `useSettings`, plus a start/stop button.
 * Spec: docs/gpl-rewrite/specs/B10-generator.md §8.
 */
export function GeneratorTab({ s }: { s: UseSettingsReturn }) {
  const t = useTr();
  const store = useStore();
  const groupListId = useId();
  const [showKey, setShowKey] = useState(false);
  const [acting, setActing] = useState(false);
  const keyTest = useKeyTest();

  const status = store.generatorStatus;
  const running = status?.active === true;
  const generated = status?.totalGenerated ?? 0;

  const provider = s.get("Generator", "Provider") || GENERATOR_DEFAULT_PROVIDER;
  const endpoint = s.get("BloxGen", "Endpoint", GENERATOR_DEFAULT_ENDPOINT);
  const apiKey = s.get("BloxGen", "ApiKey");
  const accountType = s.get("BloxGen", "AccountType") || GENERATOR_DEFAULT_ACCOUNT_TYPE;
  const group = s.get("Generator", "TargetGroup", GENERATOR_DEFAULT_GROUP);
  const hasKey = apiKey.trim() !== "";
  const [endpointField, changeEndpoint] = useTrimmedSetting(endpoint, (value) => s.set("BloxGen", "Endpoint", value));
  const [groupField, changeGroup] = useTrimmedSetting(group, (value) => s.set("Generator", "TargetGroup", value));

  const stateText = running ? t("Running") : t("Idle");
  const stateLine = generated > 0 ? `${stateText} · ${t("{{count}} generated", { count: generated })}` : stateText;

  const toggle = async () => {
    if (acting) return;
    if (!running && !hasKey) {
      keyTest.fail(t("Type an API key first"));
      return;
    }
    setActing(true);
    try {
      if (running) {
        await store.stopGenerator();
      } else {
        await store.startGenerator({
          provider,
          endpoint,
          apiKey,
          accountType,
          extraDelaySeconds: s.getNumber("Generator", "ExtraDelaySeconds", 1),
          targetGroup: group,
          maxAccounts: s.getNumber("Generator", "MaxAccounts", 0),
        });
      }
    } catch {
      // The store already shows the error.
    } finally {
      setActing(false);
    }
  };

  const toggleLabel = running ? t("Stop") : t("Start");
  const testDescription = keyTest.outcome ? (
    <ResultText ok={keyTest.outcome.ok}>
      {keyTest.outcome.ok
        ? t("The key works — balance {{balance}}", { balance: formatBalance(keyTest.outcome.balance) })
        : keyTest.outcome.message}
    </ResultText>
  ) : (
    t("Checks the key and shows your balance")
  );

  const view = (
    <SettingsPane>
      <SettingsCallout tone="amber">
        <p>
          {t(
            "BloxGen is a paid service run by someone else, not part of this app: you buy credit on their site, paste the API key below, and the accounts come from them. Check the API key shows the credit left."
          )}
        </p>
        <p className="set-callout-sub">
          {t(
            "Free alternative: Create Accounts fills Roblox's own signup form for you — you solve the CAPTCHA and confirm, and nothing is charged."
          )}
        </p>
      </SettingsCallout>

      <SettingsGroup id="generator-account-generator" title={t("Service")}>
      <SettingRow
        label={<StatusLabel on={running}>{stateLine}</StatusLabel>}
        description={status?.lastError ? <ResultText ok={false}>{status.lastError}</ResultText> : undefined}
        control={
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" onClick={() => store.setGeneratorDialogOpen(true)}>
              <ExternalLink size={14} aria-hidden="true" />
              {t("Open the live view")}
            </Button>
            <Button
              size="sm"
              variant={running ? "danger" : "success"}
              aria-label={toggleLabel}
              disabled={acting}
              onClick={() => void toggle()}
            >
              {acting ? (
                "..."
              ) : (
                <>
                  {running ? <Square size={13} aria-hidden="true" /> : <Play size={13} aria-hidden="true" />}
                  {toggleLabel}
                </>
              )}
            </Button>
          </div>
        }
      />

      </SettingsGroup>
      <SettingsGroup id="generator-provider" title={t("Provider")}>
      <SettingRow
        label={t("Account Generator")}
        description={t("Gets new Roblox accounts from the provider and adds them for you")}
        control={
          <Select
            value={provider}
            options={GENERATOR_PROVIDERS}
            ariaLabel="Account Generator"
            onChange={(value) => s.set("Generator", "Provider", value)}
          />
        }
      />

      </SettingsGroup>
      <SettingsGroup id="generator-bloxgen" title={t("BloxGen")}>
      <TextField
        label="Endpoint"
        value={endpointField}
        placeholder={GENERATOR_DEFAULT_ENDPOINT}
        onChange={changeEndpoint}
      />
      <SettingRow
        label={t("API Key")}
        control={
          <div className="flex items-center gap-1.5">
            <input
              type={showKey ? "text" : "password"}
              aria-label={t("API Key")}
              value={apiKey}
              placeholder={GENERATOR_KEY_PLACEHOLDER}
              spellCheck={false}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              onChange={(event) => s.set("BloxGen", "ApiKey", event.target.value.trim())}
              className="ui-field ui-field-sm w-56 font-mono"
            />
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              aria-label={showKey ? t("Mask the API key") : t("Reveal the API key")}
              onClick={() => setShowKey((shown) => !shown)}
            >
              {showKey ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}
            </Button>
          </div>
        }
      />
      <SettingRow
        label={t("Account Type")}
        control={
          <Select
            value={accountType}
            options={GENERATOR_ACCOUNT_TYPES}
            ariaLabel="Account Type"
            onChange={(value) => s.set("BloxGen", "AccountType", value)}
          />
        }
      />
      <SettingRow
        label={t("Check the API key")}
        description={testDescription}
        control={
          <Button
            size="sm"
            aria-label={t("Check the API key")}
            disabled={!hasKey || keyTest.testing}
            onClick={() => void keyTest.run(provider, endpoint, apiKey)}
          >
            <KeyRound size={13} aria-hidden="true" />
            {keyTest.testing ? "..." : t("Test")}
          </Button>
        }
      />

      </SettingsGroup>
      <SettingsGroup id="generator-generation" title={t("Generation")}>
      <NumberField
        label="Extra wait after the cooldown"
        value={s.getNumber("Generator", "ExtraDelaySeconds", 1)}
        min={0}
        max={GENERATOR_MAX_DELAY_SECONDS}
        suffix="sec"
        onChange={(value) => s.setNumber("Generator", "ExtraDelaySeconds", value)}
      />
      <SettingRow
        label={t("Put in group")}
        control={
          <>
            <input
              type="text"
              list={groupListId}
              aria-label={t("Put in group")}
              value={groupField}
              placeholder={GENERATOR_DEFAULT_GROUP}
              onChange={(event) => changeGroup(event.target.value)}
              className="ui-field ui-field-sm w-56"
            />
            <datalist id={groupListId}>
              {collectGroupNames(store.accounts).map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          </>
        }
      />
      <NumberField
        label="Stop After"
        description="With Stop after at 0, it keeps going until you stop it"
        value={s.getNumber("Generator", "MaxAccounts", 0)}
        min={0}
        max={GENERATOR_MAX_ACCOUNTS}
        suffix="accounts"
        onChange={(value) => s.setNumber("Generator", "MaxAccounts", value)}
      />
      </SettingsGroup>
    </SettingsPane>
  );
  return view;
}
