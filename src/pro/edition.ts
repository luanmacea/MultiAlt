import { PRO_COMPILED } from "./compiledEdition";
type freeModeRemembered = any; const freeModeRemembered: any = undefined;

/**
 * As funções PRO estão ligadas nesta tela?
 *
 * Na build grátis é `false` **em tempo de compilação** (`PRO_COMPILED`, de
 * `__MULTIALT_PRO__`): todo `if (IS_PRO_BUILD)` vira código morto e o Vite
 * descarta as telas PRO — é o que garante que o código pago não vai para o
 * instalador público (ver o teste canário em scripts/pro-canary.ts e a spec
 * 2026-11-12-pro-licensing-design.md).
 *
 * Na build PRO é verdadeiro, menos no **modo grátis** (licença não conferida
 * com o servidor por mais de 2 dias; src/pro/gate/freeMode.ts): aí a página
 * carrega igual à grátis, com as funções PRO travadas. É lido uma vez, quando
 * o módulo carrega; trocar de modo recarrega a página. O que depende do exe
 * instalado (portão, edição, linha da licença) usa o `PRO_COMPILED`.
 */
export const IS_PRO_BUILD: boolean = PRO_COMPILED && !freeModeRemembered();
