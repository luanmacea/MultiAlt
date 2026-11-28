import { Loader2, Shirt } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { maskAccountName } from "../../utils/accountName";
import { useEffect, useState } from "react";
import { useConfirm } from "../../hooks/usePrompt";
import { useTr } from "../../i18n/text";
import { useStore } from "../../store";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";

/** O que `get_asset_details` devolve de cada item (só o que a tela usa). */
interface AssetDetails {
  Id: number;
  Name: string;
  IsForSale: boolean;
  PriceInRobux: number | null;
  ProductId: number | null;
  Creator?: { Id: number } | null;
}

interface MissingItem {
  details: AssetDetails;
  thumbnail: string | null;
}

interface PurchaseResult {
  purchased: boolean;
  errorMsg?: string | null;
}

/** Quanto dura a animação de saída antes de o pedido sair do store. */
const CLOSE_MS = 100;

/**
 * Itens que faltaram ao vestir um outfit (`store.missingAssets`, aberto pelos
 * utilitários da conta). Mostra cada item com preço e deixa comprar o que está
 * à venda. Comprar gasta Robux: só depois do "sim" da pessoa, e com o preço e
 * o vendedor que ela viu na tela (o backend recusa se mudarem).
 */
export function MissingAssetsDialog() {
  const store = useStore();
  const request = store.missingAssets;
  const [items, setItems] = useState<MissingItem[] | null>(null);
  const [buying, setBuying] = useState<number | null>(null);
  const [closing, setClosing] = useState(false);
  const askBeforeBuying = useConfirm();
  const t = useTr();

  useEffect(() => {
    if (!request) return;
    let current = true;
    setItems(null);
    setClosing(false);
    void (async () => {
      const { userId, assetIds } = request;
      let thumbnails: Map<number, string | null>;
      try {
        const found = await invoke<{ targetId: number; imageUrl: string | null }[]>("get_asset_thumbnails", {
          assetIds,
          size: "75x75",
          userId,
        });
        thumbnails = new Map(found.map((thumb) => [thumb.targetId, thumb.imageUrl]));
      } catch {
        if (current) setItems([]);
        return;
      }
      // Um item por vez, na ordem do pedido. Item que não carrega aparece pelo
      // id, fora de venda.
      const loaded: MissingItem[] = [];
      for (const assetId of assetIds) {
        let details: AssetDetails;
        try {
          details = await invoke<AssetDetails>("get_asset_details", { assetId, userId });
        } catch {
          details = { Id: assetId, Name: t("Asset {{id}}", { id: assetId }), IsForSale: false, PriceInRobux: null, ProductId: null };
        }
        loaded.push({ details, thumbnail: thumbnails.get(assetId) ?? null });
      }
      if (current) setItems(loaded);
    })();
    return () => {
      current = false;
    };
    // `t` muda a cada render; o pedido é o que dispara a busca.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request]);

  const close = () => {
    setClosing(true);
    window.setTimeout(() => store.setMissingAssets(null), CLOSE_MS);
  };

  useEscapeStack(Boolean(request), close);

  if (!request) return null;

  const buy = async (item: AssetDetails) => {
    const price = item.PriceInRobux;
    if (!item.ProductId || price === null || price === undefined) return;
    const yes = await askBeforeBuying(t('Spend R$ {{price}} on "{{name}}"?', { name: item.Name, price }));
    if (!yes) return;
    setBuying(item.Id);
    try {
      const result = await invoke<PurchaseResult>("purchase_product", {
        userId: request.userId,
        productId: item.ProductId,
        expectedPrice: price,
        expectedSellerId: item.Creator?.Id,
      });
      if (result.purchased) store.addToast(t("Purchased {{name}}", { name: item.Name }));
      else store.addToast(result.errorMsg || t("Purchase failed"));
    } catch (error) {
      store.addToast(t("Error: {{error}}", { error: String(error) }));
    } finally {
      setBuying(null);
    }
  };

  const shownName = maskAccountName(request.username, store.hideUsernames, store.hiddenNameLetters);

  let body;
  if (items === null) {
    body = <p className="py-6 text-center text-[13px] text-[var(--ink-muted)]">{t("Getting the item details...")}</p>;
  } else if (items.length === 0) {
    body = <p className="py-6 text-center text-[13px] text-[var(--ink-muted)]">{t("Nothing is missing")}</p>;
  } else {
    body = (
      <ul className="space-y-2">
        {items.map(({ details, thumbnail }) => {
          const forSale = details.IsForSale && Boolean(details.ProductId);
          const busy = buying === details.Id;
          return (
            <li key={details.Id} className="flex items-center gap-3 rounded-[var(--radius-md)] px-2 py-1.5">
              {thumbnail ? (
                <img src={thumbnail} alt="" className="h-10 w-10 shrink-0 rounded-[var(--radius-sm)] object-cover" />
              ) : (
                <span className="h-10 w-10 shrink-0 rounded-[var(--radius-sm)] bg-[var(--surface-sunken)]" aria-hidden="true" />
              )}
              <div className="min-w-0 flex-1">
                <div className="truncate text-[13px] font-medium text-[var(--ink)]" title={details.Name}>
                  {details.Name}
                </div>
                <div className="text-[12px] text-[var(--ink-muted)]">
                  {details.IsForSale && details.PriceInRobux !== null ? `R$ ${details.PriceInRobux}` : t("Not on sale")}
                </div>
              </div>
              {forSale ? (
                <Button size="sm" variant="brand" disabled={busy} aria-busy={busy || undefined} onClick={() => void buy(details)}>
                  {busy ? <Loader2 size={12} className="animate-spin" aria-hidden="true" /> : null}
                  {t("Buy")}
                </Button>
              ) : null}
            </li>
          );
        })}
      </ul>
    );
  }

  return (
    <Dialog
      title={t("Items {{username}} does not own", { username: shownName })}
      icon={<Shirt size={16} />}
      size="md"
      maxHeight={440}
      onClose={close}
      closing={closing}
    >
      {body}
    </Dialog>
  );
}
