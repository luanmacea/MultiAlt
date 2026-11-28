import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * O app foi bifurcado de `niccsprojects/Roblox-Account-Manager` e nasceu com a
 * identidade do autor original: `identifier` = `com.niccdevs.…`. Sem um
 * `publisher` declarado, o Tauri tira o nome do fabricante do segundo segmento
 * do identificador — e foi assim que a v0.1.0-beta saiu com
 * `CompanyName: niccdevs` nas propriedades do arquivo e no instalador.
 *
 * Estes campos são o que o usuário lê antes de instalar (e o que um dia vai ter
 * de casar com o certificado de assinatura), então ficam travados aqui.
 *
 * ⚠️ Não confundir com o `niccdevs` do [crypto.rs](../src-tauri/src/data/crypto.rs):
 * aquele é o cabeçalho do formato do `AccountData.json` e mudá-lo torna
 * ilegíveis as contas já gravadas.
 */
const CONFIG = path.resolve(__dirname, "..", "src-tauri", "tauri.conf.json");
const config = JSON.parse(readFileSync(CONFIG, "utf8"));

describe("identidade do app no instalador", () => {
  it("não carrega o nome do autor original", () => {
    expect(config.identifier).not.toMatch(/niccdev/i);
    expect(JSON.stringify(config.bundle ?? {})).not.toMatch(/niccdev/i);
  });

  it("declara o fornecedor explicitamente", () => {
    // Deixar em branco devolve o problema: o Tauri volta a derivar o nome do
    // fabricante do identificador.
    expect(config.bundle?.publisher).toBeTruthy();
  });

  it("usa o identificador deste projeto", () => {
    expect(config.identifier).toBe("com.luanmacea.roblox-account-manager");
  });
});

/**
 * Troca de nome para MultiAlt (03/10/2026, docs/rebrand-multialt.md). O nome do
 * produto mudou, mas duas coisas que o Tauri deriva dele **não** podem mudar,
 * senão quem já instalou ganha uma segunda cópia em vez de uma atualização.
 */
describe("troca de nome sem quebrar quem já instalou", () => {
  it("o produto se chama MultiAlt", () => {
    expect(config.productName).toBe("MultiAlt");
  });

  it("o MSI mantém o código de atualização das versões Roblox Account Manager", () => {
    // Sem fixar, o Tauri calcula o código a partir do nome do produto — e um
    // código novo faz o MSI instalar ao lado da versão antiga.
    expect(config.bundle?.windows?.wix?.upgradeCode).toBe("ea97e4e5-4634-554b-8c91-822b0b369761");
  });

  it("a entrada de iniciar com o Windows mantém o nome antigo", () => {
    // O plugin de autostart usa o nome do produto como nome da entrada no
    // registro; com o nome novo, quem tem a opção ligada ficaria com duas.
    const lib = readFileSync(path.resolve(__dirname, "..", "src-tauri", "src", "lib.rs"), "utf8");
    expect(lib).toMatch(/\.app_name\("Roblox Account Manager"\)/);
  });
});

/**
 * Ícone em branco na barra de tarefas depois da atualização 0.1.9 → 0.1.10
 * (03/10/2026): o atalho do Menu Iniciar apontava para o `ProductIcon`, que o
 * Windows Installer guarda numa pasta com o código do produto — e o código
 * muda a cada versão. Como a atualização mantém os atalhos (para o ícone da
 * área de trabalho não mudar de lugar), o atalho ficava apontando para um
 * ícone apagado, e a barra de tarefas (que usa o atalho com o mesmo AppUserModel.ID)
 * mostrava o ícone genérico. O atalho tem de tirar o ícone do próprio executável.
 */
describe("atalho do Menu Iniciar sobrevive à atualização", () => {
  const wxs = readFileSync(path.resolve(__dirname, "..", "src-tauri", "wix-peruser.wxs"), "utf8");
  const startMenu = wxs.slice(wxs.indexOf('<Shortcut Id="ApplicationStartMenuShortcut"'));
  const shortcutTag = startMenu.slice(0, startMenu.indexOf(">"));

  it("não usa o ícone guardado por versão do instalador", () => {
    expect(shortcutTag).not.toMatch(/Icon="ProductIcon"/);
  });

  it("continua com o AppUserModel.ID do app", () => {
    expect(startMenu.slice(0, startMenu.indexOf("</Shortcut>"))).toMatch(/System\.AppUserModel\.ID/);
  });
});

/**
 * Auditoria de 19/11/2026, C-03: o app compara a versão escrita no manifesto e
 * a assinatura cobre só o arquivo. Com `AllowDowngrades="yes"` (o padrão do
 * Tauri), quem escrevesse no manifesto publicava "versão 99" apontando para um
 * MSI antigo, assinado de verdade, e o instalador punha a versão velha por cima
 * da nova. O MSI passa a recusar versão mais velha; a **mesma** versão continua
 * trocando de edição (grátis ↔ PRO, padrão ↔ completa), que é o que
 * `update_is_offered` oferece.
 */
describe("o instalador não aceita uma versão mais velha", () => {
  const wxs = readFileSync(path.resolve(__dirname, "..", "src-tauri", "wix-peruser.wxs"), "utf8");

  it("a configuração desliga o downgrade", () => {
    expect(config.bundle.windows.allowDowngrades).toBe(false);
  });

  it("o template leva a opção ao MSI e mantém a troca de edição na mesma versão", () => {
    const block = /\{\{#if allow_downgrades\}\}([\s\S]*?)\{\{else\}\}([\s\S]*?)\{\{\/if\}\}/.exec(wxs);
    expect(block, "o bloco allow_downgrades do template").not.toBeNull();
    const [, allowed, refused] = block!;
    expect(allowed).toMatch(/<MajorUpgrade[^>]*AllowDowngrades="yes"/);
    // O ramo que vale agora: recusa a versão mais velha com a mensagem do
    // instalador e trata a mesma versão como atualização (troca de edição).
    expect(refused).toMatch(/<MajorUpgrade[^>]*DowngradeErrorMessage=/);
    expect(refused).toMatch(/<MajorUpgrade[^>]*AllowSameVersionUpgrades="yes"/);
    expect(refused).not.toMatch(/AllowDowngrades/);
    // Um `MajorUpgrade` só, dentro do bloco.
    expect(wxs.match(/<MajorUpgrade/g)).toHaveLength(2);
  });
});

/**
 * Desinstalar pelas Configurações do Windows continua sendo o do MSI (os
 * dados ficam): a entrada que abriria a tela `--uninstall` está desenhada e
 * desligada até ser medida numa instalação de verdade
 * (docs/features/uninstall.md).
 */
describe("o instalador não abre a tela de desinstalação", () => {
  const wxs = readFileSync(path.resolve(__dirname, "..", "src-tauri", "wix-peruser.wxs"), "utf8");

  it("a entrada do MSI em Aplicativos continua visível e não roda o exe", () => {
    expect(wxs).not.toMatch(/ARPSYSTEMCOMPONENT/);
    expect(wxs).not.toMatch(/--uninstall/);
    expect(wxs).not.toMatch(/CurrentVersion\+Uninstall/);
  });
});
