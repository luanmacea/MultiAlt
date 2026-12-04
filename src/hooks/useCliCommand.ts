import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef } from "react";
import { listen } from "@tauri-apps/api/event";
import { useStore } from "../store";
import { useTr } from "../i18n/text";
import { useJoinOnlineWarning as useOnlineJoinPrompt } from "./useJoinOnlineWarning";
import { presetAccountIds } from "../utils/presets";
import { findAccountForCli, findPresetForCli, type CliCommand } from "../utils/cliCommand";
import type { LaunchPresetView } from "../types";
import { looksLikeJoinLink, useJoinFromLink } from "./useJoinFromLink";
import { useConfirm } from "./usePrompt";

/** Um pedido que esperou as contas carregarem vale por este tempo. */
const PENDING_TTL_MS = 60_000;

/**
 * A linha de comando (`MultiAlt.exe --launch "<conta>" [--place <id>]` e
 * `--preset "<nome>"`, docs/features/command-line.md). O backend só entende e
 * entrega o pedido (evento `cli-command`, e `take_cli_command` para o que chegou
 * antes de a tela abrir); quem executa é este hook, pelo **fluxo normal da
 * tela** — o mesmo da bandeja: pergunta antes de entrar com uma conta que já
 * está num jogo, e o launch não é recusado à toa.
 *
 * Com o app recém-aberto as contas podem não ter carregado (vault com senha): o
 * pedido espera por elas, por até um minuto.
 */
export function useCliCommand() {
  const store = useStore();
  const t = useTr();
  const confirmJoinOnline = useOnlineJoinPrompt();
  const joinFromLink = useJoinFromLink();
  const confirm = useConfirm();
  const ref = useRef({ store, t, confirmJoinOnline, joinFromLink, confirm });
  ref.current = { store, t, confirmJoinOnline, joinFromLink, confirm };
  const pending = useRef<{ command: CliCommand; at: number } | null>(null);

  async function run(command: CliCommand): Promise<void> {
    const { store, t, confirmJoinOnline, joinFromLink, confirm } = ref.current;
    // App trancado por inatividade: nada da linha de comando roda atrás da tela de bloqueio (portão de dab5bbdb; o
    // backend já recusa, isto cobre o pedido que chegou antes de trancar).
    if (store.appLocked) {
      store.addToast(t("Unlock MultiAlt first"), "warn");
      return;
    }
    try {
      if (command.kind === "join") {
        // O mesmo filtro e a mesma pergunta do Ctrl+V: um atalho esquecido não abre N contas sem perguntar, e um link
        // que não é do Roblox nem chega ao backend.
        if (!looksLikeJoinLink(command.link)) {
          store.addToast(t("Could not join with this link: {{error}}", { error: t("not a Roblox join link") }), "warn");
          return;
        }
        // `--join <link>`: a conta do `--launch`, ou as selecionadas na tela.
        let userIds = store.selectedAccounts.map((a) => a.UserID);
        if (command.account) {
          const account = findAccountForCli(store.accounts, command.account);
          if (!account) {
            store.addToast(t("No account matches {{name}}", { name: command.account }), "warn");
            return;
          }
          userIds = [account.UserID];
        }
        if (userIds.length === 0) {
          store.addToast(t("Select the accounts first, then paste the link again."), "warn");
          return;
        }
        const ok = await confirm(t("Join this link with the {{count}} selected accounts?", { count: userIds.length }), false, {
          details: [command.link.trim().slice(0, 200)],
          confirmLabel: t("Join"),
        });
        if (!ok) return;
        await joinFromLink(command.link, userIds);
        return;
      }
      if (command.kind === "launch") {
        const account = findAccountForCli(store.accounts, command.account);
        if (!account) {
          store.addToast(t("No account matches {{name}}", { name: command.account }), "warn");
          return;
        }
        if (!(await confirmJoinOnline([account.UserID]))) return;
        await store.launchMultiple(
          [account.UserID],
          command.placeId ? { placeId: String(command.placeId) } : undefined
        );
        return;
      }
      const presets = await invoke<LaunchPresetView[]>("get_launch_presets").catch(() => [] as LaunchPresetView[]);
      const preset = findPresetForCli(presets, command.name);
      if (!preset) {
        store.addToast(t("No preset matches {{name}}", { name: command.name }), "warn");
        return;
      }
      if (presetAccountIds(preset, store.accounts).length === 0) {
        store.addToast(t("This preset has no accounts to launch"), "warn");
        return;
      }
      if (!(await confirmJoinOnline(presetAccountIds(preset, store.accounts)))) return;
      // Na build grátis o `launchPreset` da store abre a página Plans.
      const attempt = await store.launchPreset(preset);
      if (attempt === "started") {
        store.addToast(t("Preset {{name}} launched", { name: preset.name }), "success");
      }
    } catch (err) {
      store.addToast(String(err), "error");
    }
  }

  function accept(command: CliCommand) {
    if (ref.current.store.accounts.length === 0) {
      pending.current = { command, at: Date.now() };
      return;
    }
    pending.current = null;
    void run(command);
  }

  // O pedido que chegou antes de a tela abrir, e os que chegam com ela aberta.
  useEffect(() => {
    let cancelled = false;
    const unlisteners: Array<() => void> = [];
    void listen<CliCommand>("cli-command", (e) => {
      if (!e.payload) return;
      // O evento já trouxe o pedido: limpa a cópia que o backend guardou.
      void invoke("take_cli_command").catch(() => {});
      accept(e.payload);
    }).then((fn) => {
      if (cancelled) fn();
      else unlisteners.push(fn);
    });
    void invoke<CliCommand | null>("take_cli_command")
      .then((command) => {
        if (!cancelled && command) accept(command);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      unlisteners.forEach((fn) => fn());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // As contas chegaram: roda o que esperava por elas.
  const accountCount = store.accounts.length;
  useEffect(() => {
    const waiting = pending.current;
    if (!waiting || accountCount === 0) return;
    pending.current = null;
    if (Date.now() - waiting.at > PENDING_TTL_MS) return;
    void run(waiting.command);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountCount]);
}
