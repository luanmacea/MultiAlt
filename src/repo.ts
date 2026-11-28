/**
 * Onde este projeto mora.
 *
 * Um lugar só, porque já esteve em seis: o app foi bifurcado de
 * `niccsprojects/Roblox-Account-Manager` e continuava apontando para lá no
 * botão do repositório, nos links do diálogo de atualização, na documentação do
 * Nexus e — o pior — no updater, que anunciava a versão **do outro projeto** e
 * a instalaria por cima desta. Com o endereço espalhado em literais, cada um
 * era corrigido num dia diferente.
 *
 * **Versão paga (13/11/2026): é o repositório público.** O código da versão
 * paga mora num repositório privado, mas os instaladores e as notas de versão
 * saem no público (`luanmacea/MultiAlt`). Tudo que o app ou quem usa abre —
 * botão do GitHub, formulários de bug/ideia, "What's new", manifesto do
 * updater da build grátis — aponta para o público: o privado responde 404 a
 * quem não é dono (em 12/11 tudo foi para lá, e o "What's new" parou de
 * carregar). A build PRO se atualiza pelo servidor de licenças, não pelo GitHub.
 *
 * O lado Rust tem o seu próprio (`commands/services.rs`, `commands/updater.rs`);
 * [repoOwnership.test.ts](./repoOwnership.test.ts) varre os dois lados.
 */
export const REPO_SLUG = "luanmacea/MultiAlt";

export const REPO_URL = `https://github.com/${REPO_SLUG}`;

/** Base da API usada para ler as notas de uma release. */
export const REPO_API_URL = `https://api.github.com/repos/${REPO_SLUG}`;
