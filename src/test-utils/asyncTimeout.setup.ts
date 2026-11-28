/**
 * Teto das esperas do Testing Library (findBy*, waitFor) no check inteiro.
 *
 * O padrão é 1 s. Com o `bun run check` rodando ~400 arquivos em paralelo, a
 * primeira carga de uma página por lazy() ou um debounce de settings passava
 * de 1 s e o teste falhava sem bug nenhum (App › avatars, Settings › saving,
 * Discord alerts, 15/11/2026). 5 s só pesa quando o teste já ia falhar.
 */
import { configure } from "@testing-library/react";

configure({ asyncUtilTimeout: 5000 });
