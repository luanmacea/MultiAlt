import { useEffect, useMemo, useRef, useState } from "react";
import { formatAfkPoint, readAfkPoint, type AfkPoint } from "../../../afkClickPoint";
import { AFK_PREVIEW_WIDTH } from "../../../windowSnapshot";
import { Select } from "../../ui/Select";
import type { ClicksController } from "../clicks/useClicksController";
import { DraggableMarker, SnapshotStage } from "./SnapshotStage";
import { useWindowSnapshot } from "./useWindowSnapshot";

/**
 * A pré-visualização do ponto do clique no AFK clicks (grátis, sem selo —
 * pedido do dono, 21/11/2026): a foto da janela da conta escolhida com o
 * ponto em cima. Arrastar o ponto grava o mesmo dado que o Marcar: o ponto
 * próprio da conta, se ela tem um, senão o padrão. Com ponto próprio, o
 * padrão aparece tracejado, só para referência.
 *
 * Mexer no ponto padrão segue a mesma trava do Marcar (não com o modo
 * ligado); o próprio da conta muda a qualquer hora, como no cartão dela.
 */
export function ClickPreview({ ctl }: { ctl: ClicksController }) {
  const { t, store } = ctl;
  const overlayRef = useRef<HTMLDivElement>(null);
  const open = store.launchedByProgram;
  // As contas da lista do modo; as de cliente aberto primeiro.
  const choices = useMemo(
    () => [...ctl.candidates].sort((a, b) => Number(open.has(b.UserID)) - Number(open.has(a.UserID))),
    [ctl.candidates, open]
  );
  const [picked, setPicked] = useState<number | null>(null);
  const userId = picked !== null && choices.some((a) => a.UserID === picked) ? picked : choices[0]?.UserID ?? null;
  useEffect(() => {
    if (picked !== null && !choices.some((a) => a.UserID === picked)) setPicked(null);
  }, [picked, choices]);

  const hasClient = userId !== null && open.has(userId);
  const snapshot = useWindowSnapshot(hasClient ? userId : null, AFK_PREVIEW_WIDTH);
  const account = userId !== null ? store.accounts.find((a) => a.UserID === userId) : undefined;
  const name = userId !== null ? ctl.accountName(userId) : "";
  const own = readAfkPoint(account?.Fields);
  const defaultPoint = ctl.effectivePoint;
  const point: AfkPoint = own ?? defaultPoint;

  const empty =
    userId === null
      ? t("Open an account with the app to see its window here.")
      : t("{{name}} has no Roblox client open right now.", { name });

  function commit(next: AfkPoint) {
    if (userId === null) return;
    void ctl.setPointFor(own ? userId : "default", next).catch(() => {});
  }

  return (
    <div className="space-y-2" data-testid="afk-click-preview">
      {choices.length > 0 ? (
        <Select
          value={userId !== null ? String(userId) : ""}
          options={choices.map((a) => ({
            value: String(a.UserID),
            label: open.has(a.UserID) ? ctl.accountName(a.UserID) : `${ctl.accountName(a.UserID)} · ${t("closed")}`,
          }))}
          ariaLabel={t("Account to preview")}
          onChange={(v) => setPicked(Number(v))}
          className="w-full"
        />
      ) : null}
      <SnapshotStage
        title={name}
        snapshot={snapshot}
        onRefresh={() => void snapshot.refresh()}
        overlayRef={overlayRef}
        empty={empty}
        testId="afk-click-preview-stage"
      >
        {own ? (
          <DraggableMarker
            point={defaultPoint}
            overlayRef={overlayRef}
            dashed
            className="snap-marker-dot"
            testId="afk-preview-default-point"
            label={t("Default point: {{point}}", { point: formatAfkPoint(defaultPoint) })}
          />
        ) : null}
        <DraggableMarker
          point={point}
          overlayRef={overlayRef}
          className="snap-marker-dot"
          testId="afk-preview-point"
          disabled={own ? ctl.capture !== null : ctl.configDisabled || ctl.capture !== null}
          label={
            own
              ? t("Click point for {{name}}: {{point}}. Drag it or use the arrow keys to move it.", {
                  name,
                  point: formatAfkPoint(point),
                })
              : t("Click point for all accounts: {{point}}. Drag it or use the arrow keys to move it.", {
                  point: formatAfkPoint(point),
                })
          }
          onCommit={commit}
        />
      </SnapshotStage>
      {snapshot.status === "ready" ? (
        <div className="afk-row-hint !mt-0">
          {own
            ? t("This account has its own point. The dashed one is the default for the others.")
            : ctl.configDisabled
              ? t("Turn AFK mode off to move the point for all accounts.")
              : t("Drag the point to where the click should land.")}
        </div>
      ) : null}
    </div>
  );
}
