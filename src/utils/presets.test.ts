import { describe, expect, it } from "vitest";
import {
  favoriteTargets,
  formatNextRun,
  matchingTarget,
  newPresetDraft,
  presetAccountIds,
  presetDraftFromRunning,
  presetDayToJsDay,
  presetFieldProblem,
  presetProblem,
  vipJobFromLink,
} from "./presets";

const t = (text: string, options?: Record<string, unknown>) =>
  text.replace(/\{\{(\w+)\}\}/g, (_, key) => String(options?.[key] ?? ""));
const weekday = (jsDay: number) => ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][jsDay];

describe("presets — destino a partir dos favoritos", () => {
  it("each favorite becomes its public server plus one entry per saved VIP", () => {
    const options = favoriteTargets([
      {
        placeId: 10,
        name: "Blox Fruits",
        iconUrl: null,
        addedAt: 1,
        vipServers: [
          { id: "a", name: "Squad", link: "https://www.roblox.com/games/10/x?privateServerLinkCode=ABC123" },
          { id: "b", name: "Empty", link: "  " },
        ],
      },
    ]);
    expect(options).toEqual([
      { key: "10:public", placeId: 10, jobId: "", gameName: "Blox Fruits", vipName: null },
      // O link vira `vip:<código>`, a forma que a fila de várias contas entende.
      { key: "10:a", placeId: 10, jobId: "vip:ABC123", gameName: "Blox Fruits", vipName: "Squad" },
    ]);
    expect(matchingTarget(options, 10, "vip:ABC123")?.key).toBe("10:a");
    expect(matchingTarget(options, 10, "some-job")).toBeNull();
  });

  it("a vip: code stays as it is and a plain Job ID is not touched", () => {
    expect(vipJobFromLink("vip:XYZ")).toBe("vip:XYZ");
    expect(vipJobFromLink(" 1b2c-job ")).toBe("1b2c-job");
  });
});

describe("presets — rascunho e validação", () => {
  it("a new draft keeps each account once and starts without a schedule", () => {
    const draft = newPresetDraft([3, 1, 3], 42, " job ");
    expect(draft.userIds).toEqual([3, 1]);
    expect(draft.placeId).toBe(42);
    expect(draft.jobId).toBe("job");
    expect(draft.schedule).toBeNull();
    expect(draft.id).toBe("");
  });

  it("says what is missing, in the order the form reads", () => {
    const ok = { ...newPresetDraft([1], 42), name: "Farm" };
    expect(presetProblem(ok)).toBeNull();
    expect(presetProblem({ ...ok, name: " " })).toBe("Give the preset a name.");
    expect(presetProblem({ ...ok, userIds: [] })).toBe("Pick at least one account.");
    expect(presetProblem({ ...ok, placeId: 0 })).toBe("Pick a game (Place ID).");
    expect(
      presetProblem({
        ...ok,
        schedule: { openEnabled: true, openAt: "08:00", days: [], closeEnabled: false, closeAt: "18:00" },
      })
    ).toBe("Pick at least one day to open.");
  });
});

describe("presets — validação por campo", () => {
  const ok = { ...newPresetDraft([1], 42), name: "Farm" };
  const schedule = { openEnabled: false, openAt: "08:00", days: [0], closeEnabled: false, closeAt: "18:00" };

  it("points at the field that is wrong", () => {
    expect(presetFieldProblem(ok)).toBeNull();
    expect(presetFieldProblem({ ...ok, name: "" })?.field).toBe("name");
    expect(presetFieldProblem({ ...ok, userIds: [] })?.field).toBe("accounts");
    expect(presetFieldProblem({ ...ok, placeId: 0 })?.field).toBe("game");
    expect(presetFieldProblem({ ...ok, schedule: { ...schedule, openEnabled: true, days: [] } })?.field).toBe("schedule");
  });

  it("a typed Place ID that is not a number says it is invalid, not 'pick a game'", () => {
    expect(presetFieldProblem({ ...ok, placeId: 0 }, { placeText: "abc" })).toEqual({
      field: "game",
      message: "That Place ID is not valid.",
    });
    expect(presetFieldProblem({ ...ok, placeId: 0 }, { placeText: "  " })?.message).toBe("Pick a game (Place ID).");
  });

  it("accounts that left the app do not count: at least one still has to be here", () => {
    expect(presetFieldProblem({ ...ok, userIds: [99] }, { knownUserIds: [1, 2] })).toEqual({
      field: "accounts",
      message: "None of this preset's accounts are in the app anymore.",
    });
    expect(presetFieldProblem({ ...ok, userIds: [99, 2] }, { knownUserIds: [1, 2] })).toBeNull();
  });

  it("an empty or broken time is caught here, before the backend refuses it", () => {
    expect(presetFieldProblem({ ...ok, schedule: { ...schedule, openEnabled: true, openAt: "" } })).toEqual({
      field: "schedule",
      message: "Pick a time to open.",
    });
    expect(presetFieldProblem({ ...ok, schedule: { ...schedule, closeEnabled: true, closeAt: "25:00" } })).toEqual({
      field: "schedule",
      message: "Pick a time to close.",
    });
    // Desligado, o horário não importa.
    expect(presetFieldProblem({ ...ok, schedule: { ...schedule, openAt: "" } })).toBeNull();
  });
});

describe("presets — próximo horário", () => {
  const monday = new Date(2026, 9, 12, 7, 0).getTime();

  it("today, tomorrow, or the weekday name", () => {
    expect(formatNextRun(new Date(2026, 9, 12, 8, 5).getTime(), monday, t, weekday)).toBe("Today 08:05");
    expect(formatNextRun(new Date(2026, 9, 13, 8, 0).getTime(), monday, t, weekday)).toBe("Tomorrow 08:00");
    expect(formatNextRun(new Date(2026, 9, 16, 18, 30).getTime(), monday, t, weekday)).toBe("Fri 18:30");
  });

  it("the backend's day (0 = Monday) maps to the JS day (0 = Sunday)", () => {
    expect(presetDayToJsDay(0)).toBe(1);
    expect(presetDayToJsDay(6)).toBe(0);
  });
});

describe("presets — preset de grupo (ideia 42)", () => {
  const accounts = [
    { UserID: 5, Group: "Alts" },
    { UserID: 2, Group: "Main" },
    { UserID: 9, Group: "Alts" },
    { UserID: 4, Group: "" },
  ];
  const base = { ...newPresetDraft([2, 99]), name: "Farm", placeId: 1 };

  it("a group preset takes whoever is in the group now, in list order", () => {
    expect(presetAccountIds({ ...base, group: "Alts" }, accounts)).toEqual([5, 9]);
    // Sem grupo na conta = "Default", como a lista agrupa.
    expect(presetAccountIds({ ...base, group: "Default" }, accounts)).toEqual([4]);
    expect(presetAccountIds({ ...base, group: "alts" }, accounts)).toEqual([]);
  });

  it("a fixed preset keeps its accounts still in the app, in its order", () => {
    expect(presetAccountIds(base, accounts)).toEqual([2]);
    expect(presetAccountIds({ ...base, group: null }, accounts)).toEqual([2]);
  });

  it("a group preset needs a group with accounts, not a fixed list", () => {
    const grouped = { ...base, userIds: [], group: "Alts" };
    expect(presetFieldProblem(grouped, { accounts })).toBeNull();
    expect(presetFieldProblem({ ...grouped, group: "  " }, { accounts })).toEqual({
      field: "accounts",
      message: "Pick a group.",
    });
    expect(presetFieldProblem({ ...grouped, group: "Gone" }, { accounts })).toEqual({
      field: "accounts",
      message: "That group has no accounts.",
    });
  });
});

/** Ideia 81 (02/12/2026): salvar o que está rodando como preset, para remontar a sessão num clique. */
describe("presetDraftFromRunning", () => {
  it("takes the game with the most accounts and leaves the others counted", () => {
    const { draft, elsewhere } = presetDraftFromRunning([
      { userId: 1, placeId: 100 },
      { userId: 2, placeId: 200 },
      { userId: 3, placeId: 200 },
      { userId: 4, placeId: 0 },
      { userId: 3, placeId: 200 },
    ]);
    expect(draft).toMatchObject({ id: "", userIds: [2, 3], placeId: 200, jobId: "", group: null });
    expect(elsewhere).toBe(1);
  });

  it("gives nothing when no account is in a game", () => {
    expect(presetDraftFromRunning([])).toEqual({ draft: null, elsewhere: 0 });
    expect(presetDraftFromRunning([{ userId: 1, placeId: 0 }])).toEqual({ draft: null, elsewhere: 0 });
  });
});
