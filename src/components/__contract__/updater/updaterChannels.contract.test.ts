/**
 * B12 contract: the updater channel vocabulary on the front
 * (`src/updaterChannels.ts`) and the updater configuration the signature check
 * depends on (`src-tauri/tauri.conf.json`). See
 * docs/gpl-rewrite/specs/B12-updater.md, §3 and §4. Must keep passing after
 * the rewrite.
 */
import { describe, expect, expectTypeOf, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

import * as channels from "../../../updaterChannels";
import {
  APP_EDITIONS,
  UPDATER_RELEASE_CHANNEL,
  editionSwitchKind,
  getUpdaterSkipVersionKey,
  installedProEdition,
  isFullEdition,
  isProEdition,
  normalizeAppEdition,
  normalizeUpdaterFeatureChannel,
  normalizeUpdaterReleaseChannel,
  resolveUpdaterFeatureChannel,
  type AppEdition,
  type EditionSwitchKind,
  type ProEdition,
  type UpdaterFeatureChannel,
  type UpdaterReleaseChannel,
} from "../../../updaterChannels";

describe("updaterChannels — exported surface", () => {
  it("exports exactly the names other modules import", () => {
    expect(Object.keys(channels).sort()).toEqual(
      [
        "APP_EDITIONS",
        "UPDATER_RELEASE_CHANNEL",
        "editionSwitchKind",
        "getUpdaterSkipVersionKey",
        "installedProEdition",
        "isFullEdition",
        "isProEdition",
        "normalizeAppEdition",
        "normalizeUpdaterFeatureChannel",
        "normalizeUpdaterReleaseChannel",
        "resolveUpdaterFeatureChannel",
      ].sort()
    );
  });

  it("keeps the channel and edition types", () => {
    expectTypeOf<UpdaterReleaseChannel>().toEqualTypeOf<"beta" | "stable">();
    expectTypeOf<UpdaterFeatureChannel>().toEqualTypeOf<"standard" | "nexus-ws">();
    expectTypeOf<ProEdition>().toEqualTypeOf<"pro-standard" | "pro">();
    expectTypeOf<AppEdition>().toEqualTypeOf<"standard" | "nexus-ws" | "pro-standard" | "pro">();
    expectTypeOf<EditionSwitchKind>().toEqualTypeOf<
      "none" | "free-switch" | "upgrade-pro" | "pro-switch" | "downgrade-free"
    >();
  });
});

describe("release channel", () => {
  it("is always beta (the channel that also reads stable)", () => {
    expect(UPDATER_RELEASE_CHANNEL).toBe("beta");
  });

  it.each([
    ["stable", "stable"],
    ["STABLE", "stable"],
    ["Stable", "stable"],
    ["beta", "beta"],
    ["", "beta"],
    [null, "beta"],
    [undefined, "beta"],
    ["nightly", "beta"],
    [" stable", "beta"], // not trimmed
  ])("normalizeUpdaterReleaseChannel(%j) = %s", (input, expected) => {
    expect(normalizeUpdaterReleaseChannel(input as string | null | undefined)).toBe(expected);
  });
});

describe("feature channel (free editions)", () => {
  it.each([
    ["standard", "standard"],
    ["nexus-ws", "nexus-ws"],
    ["NEXUS-WS", "nexus-ws"],
    ["nexus", "nexus-ws"],
    ["Nexus", "nexus-ws"],
    ["full", "nexus-ws"],
    ["FULL", "nexus-ws"],
    ["", "standard"],
    [null, "standard"],
    [undefined, "standard"],
    ["whatever", "standard"],
    [" nexus-ws", "standard"], // not trimmed
    // A PRO edition never reaches the free channel vocabulary.
    ["pro", "standard"],
    ["pro-standard", "standard"],
    ["pro-full", "standard"],
  ])("normalizeUpdaterFeatureChannel(%j) = %s", (input, expected) => {
    expect(normalizeUpdaterFeatureChannel(input as string | null | undefined)).toBe(expected);
  });

  it("follows the installed edition until the person picks one on purpose", () => {
    // No choice mark: the INI value (left by an older install) is ignored.
    expect(resolveUpdaterFeatureChannel("standard", "", "nexus-ws")).toBe("nexus-ws");
    expect(resolveUpdaterFeatureChannel("nexus-ws", undefined, "standard")).toBe("standard");
    expect(resolveUpdaterFeatureChannel("nexus-ws", null, "standard")).toBe("standard");
    expect(resolveUpdaterFeatureChannel("nexus-ws", "false", "standard")).toBe("standard");
    // The mark is the exact string "true".
    expect(resolveUpdaterFeatureChannel("nexus-ws", "TRUE", "standard")).toBe("standard");
    expect(resolveUpdaterFeatureChannel("nexus-ws", "1", "standard")).toBe("standard");
  });

  it("keeps the edition picked on purpose, normalized", () => {
    expect(resolveUpdaterFeatureChannel("nexus-ws", "true", "standard")).toBe("nexus-ws");
    expect(resolveUpdaterFeatureChannel("standard", "true", "nexus-ws")).toBe("standard");
    expect(resolveUpdaterFeatureChannel("full", "true", "standard")).toBe("nexus-ws");
    expect(resolveUpdaterFeatureChannel("junk", "true", "nexus-ws")).toBe("standard");
  });

  it("an empty or blank choice falls back to the installed edition", () => {
    expect(resolveUpdaterFeatureChannel("", "true", "nexus-ws")).toBe("nexus-ws");
    expect(resolveUpdaterFeatureChannel("   ", "true", "nexus-ws")).toBe("nexus-ws");
    expect(resolveUpdaterFeatureChannel(null, "true", "nexus-ws")).toBe("nexus-ws");
    expect(resolveUpdaterFeatureChannel(undefined, "true", "standard")).toBe("standard");
  });

  it("the skipped version is stored per release and feature channel pair", () => {
    expect(getUpdaterSkipVersionKey("beta", "standard")).toBe("skipped-update-version:beta:standard");
    expect(getUpdaterSkipVersionKey("beta", "nexus-ws")).toBe("skipped-update-version:beta:nexus-ws");
    expect(getUpdaterSkipVersionKey("stable", "standard")).toBe("skipped-update-version:stable:standard");
    expect(getUpdaterSkipVersionKey("stable", "nexus-ws")).toBe("skipped-update-version:stable:nexus-ws");
  });
});

describe("the four editions", () => {
  it("are listed in the order of Settings › Updates › Edition", () => {
    expect(APP_EDITIONS).toEqual(["standard", "nexus-ws", "pro-standard", "pro"]);
  });

  it("know which are PRO and which carry Nexus and the Web Server", () => {
    expect(APP_EDITIONS.map(isProEdition)).toEqual([false, false, true, true]);
    expect(APP_EDITIONS.map(isFullEdition)).toEqual([false, true, false, true]);
  });

  it.each([
    ["pro", "pro"],
    ["PRO", "pro"],
    ["pro-standard", "pro-standard"],
    ["Pro-Standard", "pro-standard"],
    ["nexus-ws", "nexus-ws"],
    ["nexus", "nexus-ws"],
    ["full", "nexus-ws"],
    ["standard", "standard"],
    ["", "standard"],
    [null, "standard"],
    [undefined, "standard"],
    // Owner decision (D6, 15/11/2026): the front knows the same PRO aliases as
    // the backend's normalize_updater_feature_channel (canonical, §2.2).
    ["pro-full", "pro"],
    ["PRO-NEXUS-WS", "pro"],
    [" pro", "standard"], // not trimmed
  ])("normalizeAppEdition(%j) = %s", (input, expected) => {
    expect(normalizeAppEdition(input as string | null | undefined)).toBe(expected);
  });

  it("in the PRO build the installed edition is always a PRO one (complete until told otherwise)", () => {
    expect(installedProEdition("pro-standard")).toBe("pro-standard");
    expect(installedProEdition("pro")).toBe("pro");
    expect(installedProEdition("standard")).toBe("pro");
    expect(installedProEdition("nexus-ws")).toBe("pro");
  });

  it("picks the switch path for every pair", () => {
    const expected: Record<AppEdition, Record<AppEdition, EditionSwitchKind>> = {
      standard: { standard: "none", "nexus-ws": "free-switch", "pro-standard": "upgrade-pro", pro: "upgrade-pro" },
      "nexus-ws": { standard: "free-switch", "nexus-ws": "none", "pro-standard": "upgrade-pro", pro: "upgrade-pro" },
      "pro-standard": { standard: "downgrade-free", "nexus-ws": "downgrade-free", "pro-standard": "none", pro: "pro-switch" },
      pro: { standard: "downgrade-free", "nexus-ws": "downgrade-free", "pro-standard": "pro-switch", pro: "none" },
    };
    for (const installed of APP_EDITIONS) {
      for (const target of APP_EDITIONS) {
        expect({ installed, target, kind: editionSwitchKind(installed, target) }).toEqual({
          installed,
          target,
          kind: expected[installed][target],
        });
      }
    }
  });
});

/**
 * The signature check is done by the Tauri updater plugin against the public
 * key in tauri.conf.json; the app never sets a key of its own. Endpoints stay
 * empty there because the backend sets them per check (B12 spec §4, §5).
 */
describe("updater configuration the signature check depends on", () => {
  const conf = JSON.parse(
    readFileSync(path.resolve(__dirname, "../../../../src-tauri/tauri.conf.json"), "utf8")
  ) as {
    bundle: { createUpdaterArtifacts?: unknown };
    plugins: { updater: { pubkey: string; endpoints: unknown[]; windows?: { installMode?: string } } };
  };

  it("carries this project's minisign public key", () => {
    const decoded = Buffer.from(conf.plugins.updater.pubkey, "base64").toString("utf8");
    const [comment, key] = decoded.trim().split("\n");
    expect(comment).toBe("untrusted comment: minisign public key: AD1DD89E1B8A1055");
    expect(key).toMatch(/^RW[A-Za-z0-9+/]{54}$/);
  });

  it("has no static endpoint (the backend chooses one per check)", () => {
    expect(conf.plugins.updater.endpoints).toEqual([]);
  });

  it("installs quietly and publishes signed update artifacts", () => {
    expect(conf.plugins.updater.windows?.installMode).toBe("quiet");
    expect(conf.bundle.createUpdaterArtifacts).toBe(true);
  });
});
