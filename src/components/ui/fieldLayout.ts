import { createContext, useContext } from "react";

/**
 * Como os controles de configuração (Toggle, NumberField, TextField,
 * TextAreaField, SectionLabel, Divider) se desenham.
 *
 * - `inline` (padrão): o desenho compacto de sempre, para diálogos e painéis.
 * - `settings`: a linha da página Settings — texto à esquerda, controle numa
 *   coluna à direita, fio entre linhas, seção com título (ver
 *   components/settings/settingsLayout.tsx). Quem liga é o `SettingsPane` de
 *   cada seção; o comportamento e os nomes acessíveis são os mesmos nos dois.
 */
export type FieldLayout = "inline" | "settings";

export const FieldLayoutContext = createContext<FieldLayout>("inline");

export function useFieldLayout(): FieldLayout {
  return useContext(FieldLayoutContext);
}
