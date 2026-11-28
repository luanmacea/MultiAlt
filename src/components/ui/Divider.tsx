import { useFieldLayout } from "./fieldLayout";

/** Fio entre blocos de controles. Na página Settings usa o desenho `set-divider`. */
export function Divider() {
  const settings = useFieldLayout() === "settings";
  return <div role="separator" className={settings ? "set-divider" : "my-3 h-px bg-[var(--hairline)]"} />;
}
