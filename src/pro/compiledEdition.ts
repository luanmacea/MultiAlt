/**
 * O exe instalado é a build PRO? Identidade da build, fixa na compilação.
 *
 * Vem da constante `__MULTIALT_PRO__` (vite.config.ts, a partir de
 * `MULTIALT_PRO=1`), que anda junto com a feature `pro` do Cargo. Na build
 * grátis ela é `false` **em tempo de compilação**: todo `if (PRO_COMPILED)`
 * vira código morto e o Vite descarta o que estiver atrás dele (canário em
 * scripts/pro-canary.ts).
 *
 * Diferença para o `IS_PRO_BUILD` (./edition.ts): este diz o que está
 * instalado — o portão da licença, a linha da licença e a da edição em
 * Settings › Updates usam este. O `IS_PRO_BUILD` diz se as funções PRO estão
 * ligadas nesta tela, e fica falso no modo grátis da build PRO (licença não
 * conferida com o servidor; src/pro/gate/freeMode.ts).
 */
declare const __MULTIALT_PRO__: boolean | undefined;

export const PRO_COMPILED: boolean = typeof __MULTIALT_PRO__ === "boolean" ? __MULTIALT_PRO__ : false;
