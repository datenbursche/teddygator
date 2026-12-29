import { expect, test } from "bun:test";
import { pdfOf } from "../src/web/paper.ts";

test("the PDF has an A4 page for each picture, and its table points to every object", async () => {
  const text = Buffer.from(await pdfOf([new Uint8Array([255, 216, 1]), new Uint8Array([255, 216, 2, 3])], 10, 14).arrayBuffer()).toString("latin1");
  expect(text.match(/\/MediaBox\[0 0 595\.276 841\.89\]/g)?.length).toBe(2);
  const at = Number(text.match(/startxref\n(\d+)/)![1]), rows = text.slice(at).match(/\d{10} 00000 n /g)!;
  expect(text.slice(at, at + 4)).toBe("xref"); expect(rows.length).toBe(8);
  rows.forEach((row, i) => expect(text.slice(Number(row.slice(0, 10))).startsWith(`${i + 1} 0 obj`)).toBe(true));
});
