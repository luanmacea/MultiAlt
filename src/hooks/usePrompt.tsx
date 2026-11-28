import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { Button } from "../components/ui/Button";
import { Dialog } from "../components/ui/Dialog";
import { useTr } from "../i18n/text";
import { useEscapeStack } from "./useEscapeStack";

/** Opções do `prompt`: limite de caracteres (com contador) e campo em bolinhas. */
export interface PromptOptions {
  maxLength?: number;
  masked?: boolean;
}

/** Opções do `confirm`. Estes três já chegam traduzidos por quem chama. */
export interface ConfirmOptions {
  confirmLabel?: string;
  details?: string[];
  note?: string;
}

/** Opções do `confirmWithOptOut`. Os rótulos chegam como chave em inglês. */
interface OptOutOptions {
  destructive?: boolean;
  optOutLabel?: string;
  confirmLabel?: string;
  cancelLabel?: string;
}

interface OptOutAnswer {
  confirmed: boolean;
  dontShowAgain: boolean;
}

type Question =
  | { kind: "text"; message: string; initial: string; options: PromptOptions; settle: (v: string | null) => void }
  | { kind: "yesno"; message: string; destructive: boolean; options: ConfirmOptions; settle: (v: boolean) => void }
  | { kind: "optout"; message: string; options: OptOutOptions; settle: (v: OptOutAnswer) => void };

interface Pending {
  question: Question;
  id: number;
}

interface Asker {
  ask: (question: Question) => void;
}

const AskerContext = createContext<Asker | null>(null);

/** Quanto dura a animação de saída antes de a promessa resolver. */
const EXIT_MS = 100;

/** Entrega o valor de "cancelar" de cada tipo de pergunta. */
function settleAsCancelled(question: Question) {
  if (question.kind === "text") question.settle(null);
  else if (question.kind === "yesno") question.settle(false);
  else question.settle({ confirmed: false, dontShowAgain: false });
}

export function PromptProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<Pending | null>(null);
  const [leaving, setLeaving] = useState(false);
  const current = useRef<Pending | null>(null);
  // Resposta já escolhida, esperando o fim da animação de saída.
  const queuedAnswer = useRef<(() => void) | null>(null);
  const exitTimer = useRef<number | null>(null);
  const counter = useRef(0);

  const deliverQueued = useCallback(() => {
    if (exitTimer.current !== null) {
      window.clearTimeout(exitTimer.current);
      exitTimer.current = null;
    }
    const run = queuedAnswer.current;
    queuedAnswer.current = null;
    run?.();
  }, []);

  const ask = useCallback(
    (question: Question) => {
      // Uma pergunta por vez. Se outra pedir a vez, a anterior sem resposta é
      // resolvida como cancelada (a promessa dela não fica pendurada); a que já
      // respondeu e está saindo resolve agora com a própria resposta.
      if (queuedAnswer.current) deliverQueued();
      else if (current.current) settleAsCancelled(current.current.question);
      counter.current += 1;
      const next: Pending = { question, id: counter.current };
      current.current = next;
      setPending(next);
      setLeaving(false);
    },
    [deliverQueued]
  );

  const finish = useCallback((deliver: () => void) => {
    const answered = current.current;
    if (!answered || queuedAnswer.current) return;
    queuedAnswer.current = () => {
      if (current.current === answered) current.current = null;
      deliver();
    };
    setLeaving(true);
    exitTimer.current = window.setTimeout(() => {
      exitTimer.current = null;
      const run = queuedAnswer.current;
      queuedAnswer.current = null;
      run?.();
      if (current.current === null) {
        setPending(null);
        setLeaving(false);
      }
    }, EXIT_MS);
  }, []);

  useEffect(
    () => () => {
      if (exitTimer.current !== null) window.clearTimeout(exitTimer.current);
    },
    []
  );

  const asker = useMemo<Asker>(() => ({ ask }), [ask]);

  return (
    <AskerContext.Provider value={asker}>
      {children}
      {pending ? <QuestionDialog key={pending.id} question={pending.question} leaving={leaving} finish={finish} /> : null}
    </AskerContext.Provider>
  );
}

function QuestionDialog({
  question,
  leaving,
  finish,
}: {
  question: Question;
  leaving: boolean;
  finish: (deliver: () => void) => void;
}) {
  const t = useTr();
  const messageId = useId();
  const [text, setText] = useState(question.kind === "text" ? question.initial : "");
  const [optOut, setOptOut] = useState(false);
  const fieldRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);

  const cancel = () => finish(() => settleAsCancelled(question));
  const accept = () =>
    finish(() => {
      if (question.kind === "text") question.settle(text);
      else if (question.kind === "yesno") question.settle(true);
      else question.settle({ confirmed: true, dontShowAgain: optOut });
    });

  useEffect(() => {
    if (question.kind === "text") {
      fieldRef.current?.focus();
      fieldRef.current?.select();
    } else {
      confirmRef.current?.focus();
    }
  }, [question.kind]);

  // Escape com o foco em outro lugar também cancela, e só esta pergunta.
  useEscapeStack(!leaving, cancel);

  const answerKeys = (event: KeyboardEvent) => {
    if (event.key === "Enter") {
      event.preventDefault();
      accept();
    } else if (event.key === "Escape") {
      // Evento marcado: o diálogo de trás (pilha de Escape) não fecha junto.
      event.preventDefault();
      cancel();
    }
  };

  const message = t(question.message);
  const isText = question.kind === "text";
  const messageLine = (
    <p id={messageId} className="prm-message whitespace-pre-line">
      {message}
    </p>
  );

  let body: ReactNode;
  let acceptLabel: string;
  let cancelLabel = t("Cancel");
  let danger = false;

  if (question.kind === "text") {
    const limit = question.options.maxLength;
    acceptLabel = t("OK");
    body = (
      <div>
        {messageLine}
        <input
          ref={fieldRef}
          type="text"
          aria-label={message}
          value={text}
          maxLength={limit}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={answerKeys}
          className={`ui-field prm-field w-full ${question.options.masked ? "masked-input" : ""}`}
        />
        {limit !== undefined ? <div className="prm-counter">{`${text.length}/${limit}`}</div> : null}
      </div>
    );
  } else if (question.kind === "yesno") {
    const { details, note, confirmLabel } = question.options;
    danger = question.destructive;
    acceptLabel = confirmLabel ?? t("Confirm");
    body = (
      <div>
        {messageLine}
        {details && details.length > 0 ? (
          <ul className="prm-details">
            {details.map((line, index) => (
              <li key={`${index}:${line}`} title={line}>
                {line}
              </li>
            ))}
          </ul>
        ) : null}
        {note ? <p className="prm-note">{note}</p> : null}
      </div>
    );
  } else {
    const options = question.options;
    danger = Boolean(options.destructive);
    acceptLabel = t(options.confirmLabel ?? "Confirm");
    cancelLabel = t(options.cancelLabel ?? "Cancel");
    body = (
      <div>
        {messageLine}
        <label className="prm-optout">
          <input type="checkbox" checked={optOut} onChange={(e) => setOptOut(e.target.checked)} />
          {t(options.optOutLabel ?? "Don't show this again")}
        </label>
      </div>
    );
  }

  return (
    <Dialog
      role={isText ? "dialog" : "alertdialog"}
      ariaLabel={message}
      describedBy={isText ? undefined : messageId}
      size="sm"
      layer="prompt"
      closing={leaving}
      onClose={cancel}
      footer={
        <>
          <Button size="sm" variant="ghost" onClick={cancel}>
            {cancelLabel}
          </Button>
          <Button
            ref={isText ? undefined : confirmRef}
            size="sm"
            variant={danger ? "danger" : "brand"}
            onClick={accept}
            onKeyDown={isText ? undefined : answerKeys}
          >
            {acceptLabel}
          </Button>
        </>
      }
    >
      {body}
    </Dialog>
  );
}

/** `prompt(message, defaultValue?, options?)` → o texto (sem `trim`) ou `null`. */
export function usePrompt() {
  const asker = useContext(AskerContext);
  return useCallback(
    (message: string, defaultValue = "", options: PromptOptions = {}): Promise<string | null> => {
      if (!asker) return Promise.resolve(null);
      return new Promise((resolve) => asker.ask({ kind: "text", message, initial: defaultValue, options, settle: resolve }));
    },
    [asker]
  );
}

/** `confirm(message, destructive?, options?)` → `true` só ao confirmar. */
export function useConfirm() {
  const asker = useContext(AskerContext);
  return useCallback(
    (message: string, destructive = false, options: ConfirmOptions = {}): Promise<boolean> => {
      if (!asker) return Promise.resolve(false);
      return new Promise((resolve) => asker.ask({ kind: "yesno", message, destructive, options, settle: resolve }));
    },
    [asker]
  );
}

/** Confirmação com a caixa "não mostrar de novo" (só conta se confirmar). */
export function useConfirmWithOptOut() {
  const asker = useContext(AskerContext);
  return useCallback(
    (message: string, options: OptOutOptions = {}): Promise<OptOutAnswer> => {
      if (!asker) return Promise.resolve({ confirmed: false, dontShowAgain: false });
      return new Promise((resolve) => asker.ask({ kind: "optout", message, options, settle: resolve }));
    },
    [asker]
  );
}
