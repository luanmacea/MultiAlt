import { describe, expect, it } from "vitest";
import { anonymizeLog, filterLines, fromRing, mergeRing, type RingLine } from "./logView";

function ring(seq: number, partial: Partial<RingLine> = {}): RingLine {
  return { seq, tsMs: seq * 1000, userId: 1001, level: "info", step: "launch", message: `line ${seq}`, ...partial };
}

describe("log viewer — lines from the backend ring", () => {
  it("keeps the seq as the id and falls back to info for an unknown level", () => {
    const line = fromRing(ring(7, { level: "weird", key: "Client started (PID {{pid}})", params: { pid: 1 } }));
    expect(line).toMatchObject({ id: 7, level: "info", ts: 7000, key: "Client started (PID {{pid}})", params: { pid: 1 } });
    expect(fromRing(ring(8, { key: null })).key).toBeUndefined();
  });

  it("keeps a debug line as debug instead of folding it into info", () => {
    expect(fromRing({ seq: 1, tsMs: 0, userId: null, level: "debug", step: "memory", message: "x" }).level).toBe("debug");
  });

  it("merges new lines without repeating any and keeps only the newest when over the cap", () => {
    const first = mergeRing([], [ring(1), ring(2)], 10);
    const again = mergeRing(first, [ring(2), ring(3)], 10);
    expect(again.map((l) => l.id)).toEqual([1, 2, 3]);
    expect(mergeRing(again, [ring(4), ring(5)], 3).map((l) => l.id)).toEqual([3, 4, 5]);
  });
});

describe("log viewer — search", () => {
  const lines = [
    { step: "launch", name: "alpha", text: "Client started (PID 4242)" },
    { step: "watcher", name: "beta", text: "Client closed by the Watcher" },
    { step: "relogin", name: "Ação", text: "Sessão capturada" },
  ];
  const textOf = (l: (typeof lines)[number]) => l;

  it("matches every word in any order, in the step, the name or the text", () => {
    expect(filterLines(lines, "client", textOf)).toHaveLength(2);
    expect(filterLines(lines, "watcher BETA", textOf)).toEqual([lines[1]]);
    expect(filterLines(lines, "4242 alpha", textOf)).toEqual([lines[0]]);
    expect(filterLines(lines, "nothing-like-this", textOf)).toEqual([]);
  });

  it("ignores accents and an empty query shows everything", () => {
    expect(filterLines(lines, "acao sessao", textOf)).toEqual([lines[2]]);
    expect(filterLines(lines, "   ", textOf)).toBe(lines);
  });
});

describe("log viewer — anonymised copy", () => {
  const time = (ts: number) => `t${ts}`;
  const accounts = [
    { userId: 123456789, names: ["alpha", "Alpha Main"] },
    { userId: 987654321, names: ["alpha2"] },
  ];

  it("turns each account into Account N, in the order it appears, and drops the user IDs", () => {
    const text = anonymizeLog(
      [
        { ts: 1, step: "launch", userId: 987654321, text: "alpha2 is joining" },
        { ts: 2, step: "relogin", userId: 123456789, text: "The session belongs to alpha2 (ID 987654321), not Alpha Main" },
        { ts: 3, step: "", userId: null, text: "Auto Rejoin started" },
      ],
      accounts,
      time
    );
    expect(text).toBe(
      [
        "t1 [launch] Account 1: Account 1 is joining",
        "t2 [relogin] Account 2: The session belongs to Account 1 (ID Account 1), not Account 2",
        "t3 —: Auto Rejoin started",
      ].join("\n")
    );
    expect(text).not.toMatch(/alpha|123456789|987654321/i);
  });

  it("hides e-mails, the Windows user folder, cookies, server IDs and IPs", () => {
    const text = anonymizeLog(
      [
        {
          ts: 1,
          step: "x",
          userId: null,
          text:
            "mail a***@x.com, file C:\\Users\\Luan\\AppData\\x.log, cookie _|WARNING:-DO-NOT-SHARE-THIS.--abc|_XYZ end, " +
            "job 0d6a5f2e-1b2c-4d3e-8f9a-0123456789ab, ip 128.116.1.2",
        },
      ],
      [],
      time
    );
    expect(text).toContain("mail [email],");
    expect(text).toContain("C:\\Users\\[user]\\AppData");
    expect(text).toContain("cookie [hidden] end");
    expect(text).toContain("job [server]");
    expect(text).toContain("ip [ip]");
    expect(text).not.toMatch(/Luan|XYZ|0d6a5f2e|128\.116/);
  });

  it("hides a Windows user folder with spaces and IPv6 addresses", () => {
    const text = anonymizeLog(
      [
        {
          ts: 1,
          step: "x",
          userId: null,
          text:
            "file C:\\Users\\John Smith\\AppData\\x.log, also C:/Users/Ana Maria Souza/Desktop, " +
            "Disconnect from 2001:db8:85a3::8a2e:370:7334|54626, full fe80:0:0:0:202:b3ff:fe1e:8329, at 19:37:42, path api::secure_dns",
        },
      ],
      [],
      time
    );
    expect(text).toContain("C:\\Users\\[user]\\AppData");
    expect(text).toContain("C:/Users/[user]/Desktop");
    expect(text).toContain("Disconnect from [ip]|54626");
    expect(text).toContain("full [ip],");
    // Hora e caminho de código não são IP.
    expect(text).toContain("at 19:37:42");
    expect(text).toContain("api::secure_dns");
    expect(text).not.toMatch(/John|Smith|Ana|Souza|2001|fe80/);
  });

  const scrubOne = (text: string, accs: { userId: number; names: string[] }[] = []) =>
    anonymizeLog([{ ts: 1, step: "x", userId: null, text }], accs, time);

  it("webhook_urls_and_license_keys_are_hidden", () => {
    const a = scrubOne("sent to https://discord.com/api/webhooks/123456789012345678/AbC-dEf_123 ok");
    expect(a).toContain("[webhook]");
    expect(a).not.toContain("AbC-dEf_123");
    expect(a).not.toContain("123456789012345678");
    const b = scrubOne("old https://discordapp.com/api/webhooks/987654321098765432/ZZtop-xy_9 end");
    expect(b).toContain("[webhook]");
    expect(b).not.toContain("ZZtop-xy_9");
    const c = scrubOne("licence MA-AB12-CD34-EF56-789B refused (also ma-ab12-cd34-ef56-789b)");
    expect(c).toContain("licence [key] refused");
    expect(c).not.toMatch(/AB12|ab12/);
  });

  it("bearer_csrf_and_auth_tickets_are_hidden", () => {
    const a = scrubOne("Authorization: Bearer eyJhbGciOi.abc.def");
    expect(a).toContain("Bearer [token]");
    expect(a).not.toContain("eyJhbGciOi");
    const b = scrubOne("x-csrf-token: 9f8e7d6c5b4a");
    expect(b).toContain("x-csrf-token: [token]");
    expect(b).not.toContain("9f8e7d6c5b4a");
    const ticket = "A1b2C3d4".repeat(9);
    const c = scrubOne(`RBX-Authentication-Ticket: ${ticket}`);
    expect(c).toContain("[token]");
    expect(c).not.toContain(ticket);
  });

  it("long_hex_or_base64_blobs_are_hidden", () => {
    const hex = "0123456789abcdef0123456789abcdef";
    const b64 = "QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVphYmNkZWZn+/==";
    const text = scrubOne(`hash ${hex} blob ${b64} PID 4242 place 1818 job 0d6a5f2e-1b2c-4d3e-8f9a-0123456789ab at 19:37:42`);
    expect(text).not.toContain(hex);
    expect(text).not.toContain("QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVph");
    expect(text).toContain("hash [token] blob [token]");
    expect(text).toContain("PID 4242");
    expect(text).toContain("place 1818");
    expect(text).toContain("job [server]");
    expect(text).toContain("at 19:37:42");
  });

  it("does not hide a long plain number or an ordinary long word", () => {
    const text = scrubOne("place 1234567890123456789012345678901234 and Optimization.MemoryTrimEveryMinutes");
    expect(text).toContain("1234567890123456789012345678901234");
    expect(text).toContain("Optimization.MemoryTrimEveryMinutes");
  });

  it("the_display_name_is_replaced_too", () => {
    const text = scrubOne("user1 aka Alias shown as Display Name", [{ userId: 555, names: ["user1", "Alias", "Display Name"] }]);
    expect(text).not.toMatch(/user1|Alias|Display Name/);
  });

  it("keeps words that only contain a short name", () => {
    const text = anonymizeLog([{ ts: 1, step: "x", userId: null, text: "alphabet soup" }], accounts, time);
    expect(text).toContain("alphabet soup");
  });
});
