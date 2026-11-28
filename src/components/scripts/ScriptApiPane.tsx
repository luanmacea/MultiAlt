import { Copy, Search } from "lucide-react";
import { useTr } from "../../i18n/text";
import { Button } from "../ui/Button";
import { SectionLabel } from "../ui/SectionLabel";
import { SettingsPane } from "../settings/settingsLayout";

/**
 * Aba API: a referência do `ram.*` para quem escreve o script. O exemplo
 * copiável, os nomes dos comandos (clicar copia) e as regras de WebSocket e de
 * confiança. Leitura: títulos da página Settings e texto com medida de leitura.
 */
export function ScriptApiPane({
  trusted,
  onCopySnippet,
  search,
  onSearchChange,
  commands,
  onCopyCommand,
}: {
  trusted: boolean;
  onCopySnippet: () => void;
  search: string;
  onSearchChange: (value: string) => void;
  commands: string[];
  onCopyCommand: (command: string) => void;
}) {
  const t = useTr();
  return (
    <SettingsPane>
      <SectionLabel>Host API</SectionLabel>
      <p className="scr-doc-text">
        {t(
          "Use ram.invoke(command, args), ram.http.request(...), ram.ws.connect/send/on(...), ram.window.snapshot(), ram.settings.get/set(), ram.modal.confirm(), ram.ui.set()."
        )}
      </p>
      <div className="scr-doc-actions">
        <Button variant="secondary" size="sm" onClick={onCopySnippet}>
          <Copy size={13} strokeWidth={2} aria-hidden="true" />
          {t("Copy snippet")}
        </Button>
        <span>{trusted ? t("Trusted mode is enabled") : t("Trusted mode is disabled")}</span>
      </div>

      <SectionLabel>Commands</SectionLabel>
      <div className="scr-search mt-2 max-w-[420px]">
        <Search size={14} strokeWidth={1.9} aria-hidden="true" />
        <input
          value={search}
          onChange={(event) => onSearchChange(event.target.value)}
          placeholder={t("Search common command names")}
          aria-label={t("Search common command names")}
          className="ui-field ui-field-sm"
        />
      </div>
      <div className="scr-commands">
        {commands.map((command) => (
          <button key={command} type="button" title={command} onClick={() => onCopyCommand(command)} className="scr-command">
            {command}
          </button>
        ))}
        {commands.length === 0 && <div className="scr-commands-empty">{t("No matches")}</div>}
      </div>

      <SectionLabel>WebSocket helper</SectionLabel>
      <ul className="scr-doc-list">
        <li>{t("Connect with ram.ws.connect({ url, protocols? }).")}</li>
        <li>{t("Subscribe with ram.ws.on((evt) => ...).")}</li>
        <li>{t("Events: open, message, error, close.")}</li>
        <li>{t("Send data with ram.ws.send(connectionId, payload).")}</li>
        <li>{t("Close one or all connections with ram.ws.close(...).")}</li>
      </ul>

      <SectionLabel>Trust Mode</SectionLabel>
      <p className="scr-doc-text">
        {t(
          "Untrusted scripts keep read-only behavior. Trusted scripts can invoke commands, use HTTP/WebSocket, and write script-scoped settings."
        )}
      </p>
      <p className="scr-doc-text">
        {t(
          "HTTP requests block localhost/private-network targets. Only the \"Private Network (localhost/LAN)\" permission unblocks them — a script cannot unblock itself."
        )}
      </p>
      <p className="scr-doc-text">
        {t(
          "WebSocket connections follow the same rule: localhost/private-network targets need the \"Private Network (localhost/LAN)\" permission."
        )}
      </p>
    </SettingsPane>
  );
}
