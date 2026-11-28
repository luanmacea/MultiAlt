import type { ReactNode } from "react";
import { ArrowRight } from "lucide-react";
import { Button } from "../ui/Button";
import { SettingRow } from "./settingsLayout";
import type { ProFeatureCode } from "../../pro/catalog";

/**
 * Peças comuns às seções que saíram de Settings › General (11/10/2026).
 *
 * Nada aqui grava setting: são o cartão com um botão de ação (checagem,
 * walkthrough, criptografia) e a linha que manda para a página onde um ajuste
 * mora de verdade.
 */

/** Plataforma pelo user agent, como a antiga aba General fazia (os testes trocam o UA). */
export function isWindowsUserAgent(): boolean {
  return typeof navigator !== "undefined" && navigator.userAgent.toLowerCase().includes("windows");
}

/** Cartão com título, uma frase e um botão. Os textos chegam já traduzidos (`t` no chamador, para o extrator achar a chave). */
export function ActionCard({
  title,
  description,
  action,
  onAction,
  disabled = false,
  children,
}: {
  title: string;
  description: ReactNode;
  action: string;
  onAction: () => void;
  disabled?: boolean;
  /** Conteúdo extra debaixo da linha (barra de progresso, erro). */
  children?: ReactNode;
}) {
  // Uma linha como as outras da seção (o cartão com borda virou painel dentro
  // de painel no redesign): texto à esquerda, o botão na coluna de controles.
  return (
    <SettingRow
      label={title}
      description={description}
      control={
        <Button size="sm" onClick={onAction} disabled={disabled}>
          {action}
        </Button>
      }
      below={children}
    />
  );
}

/**
 * Um ajuste que mora em outra página: o nome, uma frase com o estado e o botão
 * que leva até lá. Fica no lugar do controle duplicado: um controle editável por
 * chave, na tela em que o usuário está quando precisa dele. Textos já traduzidos.
 */
export function ElsewhereLink({
  title,
  description,
  action,
  onNavigate,
  proFeature,
}: {
  title: string;
  description: string;
  action: string;
  onNavigate: () => void;
  /** O ajuste é exclusivo do PRO: o selo vai ao lado do nome. */
  proFeature?: ProFeatureCode;
}) {
  const view = (
    <SettingRow
      proFeature={proFeature}
      label={title}
      description={description}
      control={
        <Button size="sm" variant="ghost" onClick={onNavigate}>
          {action}
          <ArrowRight size={13} strokeWidth={2} aria-hidden="true" />
        </Button>
      }
    />
  );
  return view;
}
