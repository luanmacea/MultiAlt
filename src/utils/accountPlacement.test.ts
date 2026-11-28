import { describe, expect, it } from "vitest";
import { placeAccountsOrder } from "./accountPlacement";

type A = { UserID: number; Group?: string };
const a = (UserID: number, Group = ""): A => ({ UserID, Group });

// Ordem da lista inteira: Main 1,2,3 · Default 4,5 · Alts 6,7,8 (intercalados de propósito: 9 é Main no fim).
const LIST: A[] = [a(1, "Main"), a(2, "Main"), a(4), a(3, "Main"), a(5), a(6, "Alts"), a(7, "Alts"), a(8, "Alts"), a(9, "Main")];
const ids = (list: A[]) => list.map((x) => x.UserID);

describe("placeAccountsOrder — onde as contas soltas caem", () => {
  it("reordena dentro do grupo, para a frente e para trás", () => {
    expect(ids(placeAccountsOrder(LIST, [6], "Alts", 8).next)).toEqual([1, 2, 4, 3, 5, 7, 6, 8, 9]);
    expect(ids(placeAccountsOrder(LIST, [8], "Alts", 6).next)).toEqual([1, 2, 4, 3, 5, 8, 6, 7, 9]);
  });

  it("sem conta de referência, vai para o fim do grupo (depois da última dele na lista inteira)", () => {
    const r = placeAccountsOrder(LIST, [1], "Main", null);
    expect(ids(r.next)).toEqual([2, 4, 3, 5, 6, 7, 8, 9, 1]);
    expect(r.regrouped).toEqual([]);
  });

  it("mover para outro grupo troca o grupo e diz quem trocou", () => {
    const r = placeAccountsOrder(LIST, [4], "Alts", 7);
    expect(ids(r.next)).toEqual([1, 2, 3, 5, 6, 4, 7, 8, 9]);
    expect(r.next.find((x) => x.UserID === 4)?.Group).toBe("Alts");
    expect(r.regrouped).toEqual([4]);
    expect(r.changed).toBe(true);
  });

  it("várias contas vão juntas, na ordem dada, e as espalhadas se juntam", () => {
    const r = placeAccountsOrder(LIST, [9, 5, 1], "Alts", 7);
    expect(ids(r.next)).toEqual([2, 4, 3, 6, 9, 5, 1, 7, 8]);
    expect(r.regrouped).toEqual([9, 5, 1]);
    expect(r.next.filter((x) => [9, 5, 1].includes(x.UserID)).every((x) => x.Group === "Alts")).toBe(true);
  });

  it("para um grupo fechado (sem referência) vai para o fim dele", () => {
    const r = placeAccountsOrder(LIST, [2, 4], "Alts", null);
    expect(ids(r.next)).toEqual([1, 3, 5, 6, 7, 8, 2, 4, 9]);
    expect(r.regrouped).toEqual([2, 4]);
  });

  it("o grupo Default aceita conta vinda de um grupo com nome", () => {
    const r = placeAccountsOrder(LIST, [6], "Default", 5);
    expect(ids(r.next)).toEqual([1, 2, 4, 3, 6, 5, 7, 8, 9]);
    expect(r.next.find((x) => x.UserID === 6)?.Group).toBe("Default");
  });

  it("conta já no grupo (Group vazio = Default) não conta como troca de grupo", () => {
    const r = placeAccountsOrder(LIST, [5], "Default", 4);
    expect(r.regrouped).toEqual([]);
    expect(ids(r.next)).toEqual([1, 2, 5, 4, 3, 6, 7, 8, 9]);
  });

  it("lista sem cabeçalhos (grupo null) só reordena e mantém o grupo de cada uma", () => {
    const r = placeAccountsOrder(LIST, [6], null, 1);
    expect(ids(r.next)).toEqual([6, 1, 2, 4, 3, 5, 7, 8, 9]);
    expect(r.regrouped).toEqual([]);
    expect(r.next[0].Group).toBe("Alts");
    expect(ids(placeAccountsOrder(LIST, [1], null, null).next)).toEqual([2, 4, 3, 5, 6, 7, 8, 9, 1]);
  });

  it("soltar onde já estava não muda nada (não há o que gravar)", () => {
    const r = placeAccountsOrder(LIST, [7], "Alts", 8);
    expect(r.changed).toBe(false);
    expect(ids(r.next)).toEqual(ids(LIST));
    expect(placeAccountsOrder(LIST, [], "Alts", 8).changed).toBe(false);
  });

  it("referência de outro grupo cai no fim do grupo de destino", () => {
    expect(ids(placeAccountsOrder(LIST, [4], "Alts", 2).next)).toEqual([1, 2, 3, 5, 6, 7, 8, 4, 9]);
  });

  it("ignora conta que não existe mais e repetida", () => {
    const r = placeAccountsOrder(LIST, [777, 6, 6], "Alts", 8);
    expect(ids(r.next)).toEqual([1, 2, 4, 3, 5, 7, 6, 8, 9]);
  });

  it("grupo que só tem as que estão indo fica no lugar da primeira", () => {
    const solo: A[] = [a(1), a(2, "X"), a(3, "X"), a(4)];
    expect(ids(placeAccountsOrder(solo, [3, 2], "X", null).next)).toEqual([1, 3, 2, 4]);
  });

  it("não perde nem duplica conta nenhuma", () => {
    const r = placeAccountsOrder(LIST, [8, 1, 4], "Main", 3);
    expect([...ids(r.next)].sort((x, y) => x - y)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });
});
