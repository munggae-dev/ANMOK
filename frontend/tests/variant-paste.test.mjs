// Run from frontend with node --experimental-strip-types --test tests/variant-paste.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { parseVariantPaste } from "../lib/variant-paste.ts";

test("two plain lines and spreadsheet cells", () => {
  for (const raw of ["무료 체험\n바로 할인", " 무료 체험\r\n바로 할인 \r\n", "무료 체험\t바로 할인\n"]) {
    assert.deepEqual(parseVariantPaste(raw), { a: "무료 체험", b: "바로 할인" });
  }
  assert.deepEqual(parseVariantPaste("A new product\nB-12 출시"), { a: "A new product", b: "B-12 출시" });
});

test("two paragraphs preserve internal formatting", () => {
  assert.deepEqual(parseVariantPaste("첫째 줄\n  10%  할인\n  \n\n둘째 안\r두 번째 줄"), {
    a: "첫째 줄\n  10%  할인",
    b: "둘째 안\n두 번째 줄",
  });
});

test("A and B labels identify the correct fields even in reversed order", () => {
  const expected = { a: "처음", b: "나중" };
  for (const raw of [
    "A: 처음\nB: 나중",
    "A안: 처음\nB안: 나중",
    "안 B 나중\n안 A 처음",
    "B안 - 나중\nA안 — 처음",
    "B. 나중\nA. 처음",
    "[A] 처음\n[b]：나중",
    "b - 나중\na - 처음",
    "B: 나중\tA: 처음",
    "A안\n처음\n\nB안\n나중",
  ]) assert.deepEqual(parseVariantPaste(raw), expected, raw);
});

test("labelled variants may include multiple paragraphs", () => {
  assert.deepEqual(parseVariantPaste("[B] 나중\n  부제\n\n추신\n[A]\n처음\n부제"), {
    a: "처음\n부제",
    b: "나중\n  부제\n\n추신",
  });
});

test("reject missing, duplicate, ambiguous or extra variants", () => {
  for (const raw of [
    "", "하나", "하나\n둘\n셋", "1\n\n2\n\n3", "1\t2\t3", "1\t2\t", "1\t2\n3", "\t2",
    "A: 하나\n둘", "A: 하나\nA: 둘", "A:\nB: 둘", "A: 하나\nB:", "A: 하나\nB: 둘\nC: 셋",
    "설명\nA: 하나\nB: 둘", "[A] 하나\n[B] 둘\n[A] 셋", "1\t2\n3\t4",
  ]) assert.equal(parseVariantPaste(raw), null, raw);
});
