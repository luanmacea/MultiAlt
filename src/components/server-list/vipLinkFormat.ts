/**
 * O texto colado em "Private server link or VIP code" parece um link ou código VIP?
 *
 * O Rust (`extract_private_server_link_code` em `src-tauri/src/commands/launch_shared.rs`) lê o código de três
 * formas: `vip:<código>` (convenção do projeto), um link com `privateServerLinkCode=`/`linkCode=`/`code=`, e o
 * `code=` solto. Daqui aceitamos essas formas, qualquer link (o `validateLink` da Choose Game confere o resto) e um
 * código solto **com a cara de um código do Roblox**: só dígitos (8+), 32 hexadecimais (share code) ou GUID
 * (access code).
 *
 * Até 03/12/2026 qualquer palavra sem espaço contava como "código": "dadwad" era salvo e aparecia normal, com Join
 * e sem aviso. Não ser plausível nunca impede o Join (regra nº 1): no salvar a tela pede outro texto, e na lista o
 * link salvo ganha um aviso.
 */
export function isPlausibleVipLink(text: string): boolean {
  let value = text.trim();
  if (!value) return false;

  // `vip:` é escolha explícita da pessoa (Job ID VIP do projeto): basta um código sem espaço.
  const vipPrefix = value.match(/^vip:\s*/i);
  if (vipPrefix) {
    value = value.slice(vipPrefix[0].length);
    return value.length > 0 && !/\s/.test(value) && /[a-z0-9]/i.test(value);
  }
  if (/\s/.test(value)) return false;

  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return true;
  if (/^(www\.)?roblox\.com\//i.test(value)) return true;
  if (/^code=\S+/i.test(value)) return true;

  return /^\d{8,}$/.test(value) || /^[0-9a-f]{32}$/i.test(value) || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}
