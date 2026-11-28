import { useCallback, useState } from "react";
import { useStore } from "../../store";
import type { SettingWrite } from "../../utils/easySetup";
import {
  loadEasySetupUndo,
  mergeUndo,
  planApply,
  planUndo,
  saveEasySetupUndo,
  type EasySetupUndo,
  type FieldWrite,
} from "../../utils/easySetupUndo";

export type ApplyOutcome = { kind: "applied"; changes: number } | { kind: "undone"; kept: number } | null;

/**
 * Aplicar e desfazer pela store, um passo de cada vez (os mesmos caminhos da
 * tela de Settings e da Session). As duas builds usam: a grátis com as
 * configurações grátis, a PRO com o plano inteiro.
 */
export function useEasySetupApply() {
  const store = useStore();
  const [undo, setUndo] = useState<EasySetupUndo | null>(() => loadEasySetupUndo());
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<ApplyOutcome>(null);

  async function writeAccounts(updates: { userId: number; fields: Record<string, string> }[]) {
    for (const update of updates) {
      // A conta é relida da store na hora: só `Fields` muda; o resto (e a
      // credencial) segue como está, e o backend ainda o confere.
      const account = store.accounts.find((a) => a.UserID === update.userId);
      if (account) await store.updateAccount({ ...account, Fields: update.fields });
    }
  }

  const apply = useCallback(
    async (settingWrites: readonly SettingWrite[], fieldWrites: readonly FieldWrite[] = []) => {
      const plan = planApply(store.settings, store.accounts, settingWrites, fieldWrites);
      setBusy(true);
      try {
        for (const write of plan.settings) await store.updateSetting(write.section, write.key, write.value);
        await writeAccounts(plan.accounts);
        if (plan.changes > 0) {
          const merged = mergeUndo(loadEasySetupUndo(), plan.undo);
          saveEasySetupUndo(merged);
          setUndo(merged);
        }
        setOutcome({ kind: "applied", changes: plan.changes });
      } finally {
        setBusy(false);
      }
    },
    [store.settings, store.accounts]
  );

  const revert = useCallback(async () => {
    const saved = loadEasySetupUndo() ?? undo;
    if (!saved) return;
    const plan = planUndo(saved, store.settings, store.accounts);
    setBusy(true);
    try {
      for (const write of plan.settings) await store.updateSetting(write.section, write.key, write.value);
      await writeAccounts(plan.accounts);
      saveEasySetupUndo(null);
      setUndo(null);
      setOutcome({ kind: "undone", kept: plan.kept });
    } finally {
      setBusy(false);
    }
  }, [undo, store.settings, store.accounts]);

  return { undo, busy, outcome, apply, revert };
}

export type EasySetupApply = ReturnType<typeof useEasySetupApply>;
