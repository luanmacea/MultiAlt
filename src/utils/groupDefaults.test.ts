import { describe, expect, it } from "vitest";
import {
  GD_FIELDS,
  defaultsForGroup,
  fieldsWithoutOwn,
  parseGroupDefaults,
  renameGroupInDefaults,
  resolveGroupFields,
  settingSource,
  withGroupDefaults,
  cpuDefaultsFor,
  memoryDefaultFor,
  reconnectDefaultFor,
} from "./groupDefaults";

describe("group defaults (mirror of group_defaults.rs)", () => {
  it("an account without values takes every group default", () => {
    const out = resolveGroupFields(
      { Note: "x" },
      { [GD_FIELDS.maxFps]: "60", [GD_FIELDS.graphics]: "3", [GD_FIELDS.memoryLimit]: "2048", [GD_FIELDS.autoReconnect]: "true", [GD_FIELDS.cpuPriority]: "low" }
    );
    expect(out).toMatchObject({
      Note: "x",
      [GD_FIELDS.maxFps]: "60",
      [GD_FIELDS.graphics]: "3",
      [GD_FIELDS.enabled]: "true",
      [GD_FIELDS.memoryLimit]: "2048",
      [GD_FIELDS.autoReconnect]: "true",
      [GD_FIELDS.cpuPriority]: "low",
    });
  });

  it("the account's own value beats the group, and the rest comes from the group", () => {
    const fields = { [GD_FIELDS.enabled]: "true", [GD_FIELDS.maxFps]: "144", [GD_FIELDS.memoryLimit]: "0", [GD_FIELDS.autoReconnect]: "false" };
    const defaults = { [GD_FIELDS.maxFps]: "60", [GD_FIELDS.graphics]: "2", [GD_FIELDS.memoryLimit]: "2048", [GD_FIELDS.autoReconnect]: "true" };
    const out = resolveGroupFields(fields, defaults);
    expect(out[GD_FIELDS.maxFps]).toBe("144");
    expect(out[GD_FIELDS.graphics]).toBe("2");
    expect(out[GD_FIELDS.memoryLimit]).toBe("0");
    expect(out[GD_FIELDS.autoReconnect]).toBe("false");
    expect(settingSource("fps", fields, defaults)).toBe("account");
    expect(settingSource("graphics", fields, defaults)).toBe("group");
    expect(settingSource("cpu", fields, defaults)).toBe("global");
  });

  it("switched-off launch exceptions are not own values and do not come back", () => {
    const fields = { [GD_FIELDS.enabled]: "false", [GD_FIELDS.maxFps]: "144", ClientOverrideFullscreen: "true" };
    const out = resolveGroupFields(fields, { [GD_FIELDS.maxFps]: "60" });
    expect(out[GD_FIELDS.maxFps]).toBe("60");
    expect(out[GD_FIELDS.enabled]).toBe("true");
    expect(out.ClientOverrideFullscreen).toBeUndefined();
    expect(settingSource("fps", fields, { [GD_FIELDS.maxFps]: "60" })).toBe("group");
  });

  it("junk values fall through to the next level", () => {
    const out = resolveGroupFields({ [GD_FIELDS.autoReconnect]: "maybe" }, { [GD_FIELDS.autoReconnect]: "true", [GD_FIELDS.maxFps]: "fast" });
    expect(out[GD_FIELDS.autoReconnect]).toBe("true");
    expect(out[GD_FIELDS.maxFps]).toBeUndefined();
    expect(out[GD_FIELDS.enabled]).toBeUndefined();
  });

  it("fast flags and CPU come as pairs", () => {
    const flags = { [GD_FIELDS.fastFlagsMode]: "custom", [GD_FIELDS.fastFlags]: '{"FFlagA":true}' };
    const out = resolveGroupFields({ [GD_FIELDS.enabled]: "true", [GD_FIELDS.fastFlagsMode]: "custom" }, flags);
    expect(out[GD_FIELDS.fastFlags]).toBe('{"FFlagA":true}');
    const cpu = resolveGroupFields({ [GD_FIELDS.cpuPriority]: "high" }, { [GD_FIELDS.cpuCap]: "0.5", [GD_FIELDS.cpuPriority]: "low" });
    expect(cpu[GD_FIELDS.cpuPriority]).toBe("high");
    expect(cpu[GD_FIELDS.cpuCap]).toBeUndefined();
  });

  it("parses only known fields, normalizes the Default group and survives junk", () => {
    const map = parseGroupDefaults('{"Farm":{"ClientOverrideMaxFPS":" 30 ","RobloxVersion":"x"},"":{"MemoryLimit":"1024"},"E":{}}');
    expect(map).toEqual({ Farm: { ClientOverrideMaxFPS: "30" }, Default: { MemoryLimit: "1024" } });
    expect(parseGroupDefaults("{oops")).toEqual({});
    expect(parseGroupDefaults("[1]")).toEqual({});
    expect(defaultsForGroup('{"Default":{"MemoryLimit":"1"}}', "")).toEqual({ MemoryLimit: "1" });
  });

  it("writes one group without touching the others, and an empty edit removes it", () => {
    const raw = withGroupDefaults('{"A":{"MemoryLimit":"1024"}}', "B", { MemoryLimit: "2048", Password: "nope", AutoReconnect: " " });
    expect(JSON.parse(raw)).toEqual({ A: { MemoryLimit: "1024" }, B: { MemoryLimit: "2048" } });
    expect(JSON.parse(withGroupDefaults(raw, "A", {}))).toEqual({ B: { MemoryLimit: "2048" } });
  });

  it("renaming moves the defaults; a merge keeps the destination", () => {
    const raw = '{"A":{"MemoryLimit":"1024"},"B":{"MemoryLimit":"4096"}}';
    expect(JSON.parse(renameGroupInDefaults(raw, "A", "C")!)).toEqual({ B: { MemoryLimit: "4096" }, C: { MemoryLimit: "1024" } });
    expect(JSON.parse(renameGroupInDefaults(raw, "A", "B")!)).toEqual({ B: { MemoryLimit: "4096" } });
    expect(renameGroupInDefaults(raw, "Z", "Y")).toBeNull();
  });

  it("using the group value removes only that setting's own fields", () => {
    const fields = { [GD_FIELDS.enabled]: "true", [GD_FIELDS.maxFps]: "144", [GD_FIELDS.cpuPriority]: "high", [GD_FIELDS.cpuCap]: "1", Note: "n" };
    expect(fieldsWithoutOwn(fields, "cpu")).toEqual({ [GD_FIELDS.enabled]: "true", [GD_FIELDS.maxFps]: "144", Note: "n" });
    expect(fieldsWithoutOwn(fields, "fps")).not.toHaveProperty(GD_FIELDS.maxFps);
  });

  it("the Session defaults come from the group when it has one, else from the global setting", () => {
    const raw = '{"Farm":{"MemoryLimit":"2048","AutoReconnect":"true","CpuCapCores":"0.5"},"Junk":{"MemoryLimit":"lots"}}';
    expect(memoryDefaultFor(raw, "Farm", "1024")).toEqual({ raw: "2048", fromGroup: true });
    expect(memoryDefaultFor(raw, "Junk", "1024")).toEqual({ raw: "1024", fromGroup: false });
    expect(reconnectDefaultFor(raw, "Farm", false)).toEqual({ value: true, fromGroup: true });
    expect(reconnectDefaultFor(raw, "Other", false)).toEqual({ value: false, fromGroup: false });
    // CPU em par: o teto do grupo vale e o teto global não entra junto.
    expect(cpuDefaultsFor(raw, "Farm", "low", "2")).toEqual({ priorityRaw: "low", capRaw: "0.5", fromGroup: true });
    expect(cpuDefaultsFor('{"G":{"CpuPriority":"high"}}', "G", "low", "2")).toEqual({
      priorityRaw: "high",
      capRaw: undefined,
      fromGroup: true,
    });
    expect(cpuDefaultsFor(raw, "Other", "low", "2")).toEqual({ priorityRaw: "low", capRaw: "2", fromGroup: false });
  });
});
