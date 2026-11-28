import { describe, expect, it } from "vitest";
import {
  resolveUpdaterFeatureChannel,
  getUpdaterSkipVersionKey,
  normalizeUpdaterFeatureChannel,
  normalizeUpdaterReleaseChannel,
  editionSwitchKind,
  installedProEdition,
  isFullEdition,
  isProEdition,
  normalizeAppEdition,
  APP_EDITIONS,
  UPDATER_RELEASE_CHANNEL,
} from "./updaterChannels";

describe("normalizeUpdaterReleaseChannel", () => {
  it("only recognizes 'stable', case-insensitively", () => {
    expect(normalizeUpdaterReleaseChannel("stable")).toBe("stable");
    expect(normalizeUpdaterReleaseChannel("STABLE")).toBe("stable");
  });

  it("defaults everything else to beta", () => {
    expect(normalizeUpdaterReleaseChannel("beta")).toBe("beta");
    expect(normalizeUpdaterReleaseChannel("nightly")).toBe("beta");
    expect(normalizeUpdaterReleaseChannel("")).toBe("beta");
    expect(normalizeUpdaterReleaseChannel(null)).toBe("beta");
    expect(normalizeUpdaterReleaseChannel(undefined)).toBe("beta");
    expect(normalizeUpdaterReleaseChannel(" stable ")).toBe("beta");
  });
});

describe("normalizeUpdaterFeatureChannel", () => {
  it("maps the nexus aliases", () => {
    expect(normalizeUpdaterFeatureChannel("nexus-ws")).toBe("nexus-ws");
    expect(normalizeUpdaterFeatureChannel("nexus")).toBe("nexus-ws");
    expect(normalizeUpdaterFeatureChannel("full")).toBe("nexus-ws");
    expect(normalizeUpdaterFeatureChannel("FULL")).toBe("nexus-ws");
  });

  it("defaults everything else to standard", () => {
    expect(normalizeUpdaterFeatureChannel("standard")).toBe("standard");
    expect(normalizeUpdaterFeatureChannel("whatever")).toBe("standard");
    expect(normalizeUpdaterFeatureChannel(null)).toBe("standard");
    expect(normalizeUpdaterFeatureChannel(undefined)).toBe("standard");
  });
});

describe("getUpdaterSkipVersionKey", () => {
  it("namespaces the skipped version per channel pair", () => {
    expect(getUpdaterSkipVersionKey("beta", "standard")).toBe("skipped-update-version:beta:standard");
    expect(getUpdaterSkipVersionKey("stable", "nexus-ws")).toBe(
      "skipped-update-version:stable:nexus-ws"
    );
    expect(getUpdaterSkipVersionKey("beta", "standard")).not.toBe(
      getUpdaterSkipVersionKey("beta", "nexus-ws")
    );
  });
});

/**
 * Pedido do dono (28/10/2026): quem instalou a completa atualizava para a
 * padrão sem saber, porque sem escolha nenhuma o canal caía em "standard".
 * Agora, sem escolha, vale a edição que está instalada.
 */
describe("resolveUpdaterFeatureChannel", () => {
  it("follows the installed edition until the user picks one", () => {
    expect(resolveUpdaterFeatureChannel(undefined, undefined, "nexus-ws")).toBe("nexus-ws");
    // O caso do dono: "standard" no INI de uma instalação antiga, sem escolha.
    expect(resolveUpdaterFeatureChannel("standard", undefined, "nexus-ws")).toBe("nexus-ws");
    expect(resolveUpdaterFeatureChannel("nexus-ws", "false", "standard")).toBe("standard");
  });

  it("keeps the edition the user picked", () => {
    expect(resolveUpdaterFeatureChannel("standard", "true", "nexus-ws")).toBe("standard");
    expect(resolveUpdaterFeatureChannel("full", "true", "standard")).toBe("nexus-ws");
  });
});

/**
 * Settings › Updates › Edition (pedido do dono, 14/11/2026): a troca entre as
 * edições grátis e o PRO, cada uma pelo caminho que já existe.
 */
describe("editionSwitchKind", () => {
  it("does nothing when the edition picked is the one installed", () => {
    for (const edition of APP_EDITIONS) {
      expect(editionSwitchKind(edition, edition)).toBe("none");
    }
  });

  it("switches between the free editions through the updater", () => {
    expect(editionSwitchKind("standard", "nexus-ws")).toBe("free-switch");
    expect(editionSwitchKind("nexus-ws", "standard")).toBe("free-switch");
  });

  it("goes to either PRO edition through the PRO upgrade, from either free edition", () => {
    for (const free of ["standard", "nexus-ws"] as const) {
      expect(editionSwitchKind(free, "pro")).toBe("upgrade-pro");
      expect(editionSwitchKind(free, "pro-standard")).toBe("upgrade-pro");
    }
  });

  it("goes back from either PRO edition through the downgrade to free, to either free edition", () => {
    for (const pro of ["pro", "pro-standard"] as const) {
      expect(editionSwitchKind(pro, "standard")).toBe("downgrade-free");
      expect(editionSwitchKind(pro, "nexus-ws")).toBe("downgrade-free");
    }
  });

  /** 15/11/2026: o PRO também sai em duas edições, e dá para trocar entre elas. */
  it("switches between the two PRO editions through the PRO channel", () => {
    expect(editionSwitchKind("pro", "pro-standard")).toBe("pro-switch");
    expect(editionSwitchKind("pro-standard", "pro")).toBe("pro-switch");
  });

  it("covers every pair of the four editions", () => {
    expect(APP_EDITIONS).toEqual(["standard", "nexus-ws", "pro-standard", "pro"]);
    for (const from of APP_EDITIONS) {
      for (const to of APP_EDITIONS) {
        const kind = editionSwitchKind(from, to);
        expect(kind === "none").toBe(from === to);
      }
    }
  });
});

/**
 * Os nomes das edições (15/11/2026). `pro` é a PRO completa (full,pro): é o
 * canal que toda build PRO instalada até aqui consulta, e ela é completa.
 */
describe("the four editions", () => {
  it("knows which are PRO and which carry Nexus and the Web Server", () => {
    expect(APP_EDITIONS.filter(isProEdition)).toEqual(["pro-standard", "pro"]);
    expect(APP_EDITIONS.filter(isFullEdition)).toEqual(["nexus-ws", "pro"]);
  });

  it("normalizes what the backend reports, keeping the PRO editions", () => {
    expect(normalizeAppEdition("pro")).toBe("pro");
    expect(normalizeAppEdition("PRO-STANDARD")).toBe("pro-standard");
    expect(normalizeAppEdition("nexus-ws")).toBe("nexus-ws");
    expect(normalizeAppEdition("full")).toBe("nexus-ws");
    expect(normalizeAppEdition("")).toBe("standard");
    expect(normalizeAppEdition(undefined)).toBe("standard");
  });

  it("in the PRO build, the installed edition is always a PRO one", () => {
    expect(installedProEdition("pro-standard")).toBe("pro-standard");
    expect(installedProEdition("pro")).toBe("pro");
    // Antes de o backend responder (o store começa em uma grátis): a completa,
    // a única PRO que existia até 15/11/2026.
    expect(installedProEdition("standard")).toBe("pro");
    expect(installedProEdition("nexus-ws")).toBe("pro");
  });

  it("never lets a PRO edition into the free updater channel", () => {
    expect(normalizeUpdaterFeatureChannel("pro")).toBe("standard");
    expect(normalizeUpdaterFeatureChannel("pro-standard")).toBe("standard");
  });
});

describe("UPDATER_RELEASE_CHANNEL", () => {
  // Sem Beta × Stable na tela, quem tinha escolhido stable ficaria preso nele.
  // O beta também lê o stable (fica com a mais nova).
  it("is beta, the channel that also reads stable", () => {
    expect(UPDATER_RELEASE_CHANNEL).toBe("beta");
  });
});
