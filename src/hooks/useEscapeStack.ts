import { useEffect, useRef, useSyncExternalStore } from "react";

/**
 * Pilha LIFO de quem responde ao `Escape`.
 *
 * O app tinha 26 handlers de `Escape` espalhados por 23 arquivos, cada um num
 * `window`/`document.addEventListener` próprio, e **nenhum** interrompia a
 * propagação. Consequência: um Escape com um diálogo aberto sobre a Choose Game
 * fechava os dois (e a Choose Game era sempre a primeira a registrar, então
 * ganhava), e na lista de contas o Escape limpava a seleção junto com o menu de
 * contexto.
 *
 * Aqui existe **um** listener. Quem monta depois fica no topo — que é exatamente
 * a ordem visual: popover sobre diálogo sobre tela — e só o topo recebe o
 * Escape. A ordem de registro deixa de importar.
 */
interface EscapeEntry {
  fire: () => void;
  ignoreFromFields: boolean;
  closesOnBack: boolean;
  closesOnNavigate: boolean;
}

const stack: EscapeEntry[] = [];
let listening = false;
/** Quem quer saber quando algo abre/fecha por cima (ver `useEscapeStackDepth`). */
const depthListeners = new Set<() => void>();

function notifyDepth() {
  for (const listener of depthListeners) listener();
}

function isField(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  return target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT";
}

function onKeyDown(event: KeyboardEvent) {
  if (event.key !== "Escape") return;
  // Quem está mais perto do alvo trata primeiro e marca com `preventDefault()`
  // (é o que `usePrompt` faz): nesse caso o Escape já foi consumido, e o diálogo
  // atrás não pode fechar no mesmo evento.
  if (event.defaultPrevented) return;
  const top = stack[stack.length - 1];
  if (!top) return;
  if (top.ignoreFromFields && isField(event.target)) return;
  event.preventDefault();
  top.fire();
}

/**
 * O botão Voltar do mouse (e Alt+Esquerda) fecha o que está aberto por cima
 * exatamente como o Escape fecharia — ver `useMouseNavigation`. Só o **topo**
 * conta: se ele é a base de uma tela (`closesOnBack: false` — a casca da página,
 * a seleção da lista de contas), não há nada "por cima", e quem age é o
 * histórico de páginas. Devolve `true` quando fechou alguma coisa.
 */
export function fireEscapeForBack(): boolean {
  const top = stack[stack.length - 1];
  if (!top || !top.closesOnBack) return false;
  top.fire();
  return true;
}

/**
 * Ir para outra página por um caminho do próprio app (hoje, o `openUpgradeDialog`
 * que leva à página Plans): o que está aberto por cima da tela — diálogo,
 * popover, menu, tutorial — fecha exatamente como o Escape fecharia, de cima
 * para baixo, senão a página nova abriria escondida atrás dele. Quem precisa
 * perguntar antes de fechar (editor de preset com mudança não salva) pergunta,
 * como no Escape. A base de uma tela (`closesOnBack: false`) e quem sai sozinho
 * com a troca de página (`closesOnNavigate: false`, a Choose Game) ficam.
 */
export function closeOverlaysForNavigation() {
  const open = stack.filter((entry) => entry.closesOnNavigate).reverse();
  for (const entry of open) entry.fire();
}

function ensureListening() {
  if (listening) return;
  window.addEventListener("keydown", onKeyDown);
  listening = true;
}

/**
 * @param active quando `false`, não entra na pilha (um popover fechado não pode
 *   roubar o Escape do diálogo que o contém).
 * @param onEscape o que fazer — fechar, cancelar, limpar seleção.
 * @param options `ignoreFromFields` deixa o Escape digitado dentro de um campo
 *   passar direto, para não fechar a tela inteira enquanto alguém edita um valor.
 *   `closesOnBack: false` marca a base de uma tela (sair da página, limpar a
 *   seleção): o botão Voltar do mouse não a dispara e anda no histórico de
 *   páginas no lugar (ver `fireEscapeForBack`). `closesOnNavigate` (padrão:
 *   igual a `closesOnBack`) diz se fecha quando o app leva a outra página (ver
 *   `closeOverlaysForNavigation`).
 */
export function useEscapeStack(
  active: boolean,
  onEscape: () => void,
  options: { ignoreFromFields?: boolean; closesOnBack?: boolean; closesOnNavigate?: boolean } = {}
) {
  const onEscapeRef = useRef(onEscape);
  const ignoreFromFields = options.ignoreFromFields ?? false;
  const closesOnBack = options.closesOnBack ?? true;
  const closesOnNavigate = options.closesOnNavigate ?? closesOnBack;

  useEffect(() => {
    onEscapeRef.current = onEscape;
  }, [onEscape]);

  useEffect(() => {
    if (!active) return;
    const entry: EscapeEntry = {
      fire: () => onEscapeRef.current(),
      ignoreFromFields,
      closesOnBack,
      closesOnNavigate,
    };
    stack.push(entry);
    ensureListening();
    notifyDepth();
    return () => {
      const index = stack.indexOf(entry);
      if (index >= 0) stack.splice(index, 1);
      notifyDepth();
    };
  }, [active, ignoreFromFields, closesOnBack, closesOnNavigate]);
}

/** Só para teste: quantos estão na pilha agora (pega entrada pendurada). */
export function escapeStackDepth(): number {
  return stack.length;
}

/**
 * Quantos estão na pilha agora, ao vivo. Todo diálogo e popover entra na pilha
 * ao abrir (`useModalClose`), então "a pilha cresceu desde que eu montei" quer
 * dizer "tem algo aberto por cima de mim". É o que esconde a janela nativa da
 * aba Webview, que ficaria por cima de qualquer diálogo do app.
 */
export function useEscapeStackDepth(): number {
  return useSyncExternalStore(
    (listener) => {
      depthListeners.add(listener);
      return () => depthListeners.delete(listener);
    },
    () => stack.length
  );
}
