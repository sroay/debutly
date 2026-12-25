import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { sampleFiles, sampleFor, writeDocument } from "../../src/browser/samples";

it("makes a real 1080 px PNG and a one-page PDF CV with text in it", async () => {
  const { photo, document } = await sampleFiles();
  const png = await readFile(photo);
  expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  expect(png.readUInt32BE(16)).toBe(1080); // IHDR width
  expect(png.readUInt32BE(20)).toBe(1080); // IHDR height
  const pdf = (await readFile(document)).toString("latin1");
  expect(pdf.startsWith("%PDF-1.4")).toBe(true);
  expect(pdf).toContain("(Alex Sample - Curriculum Vitae) '");
  // The cross-reference offsets point at each object, or readers reject the file.
  const offsets = [...pdf.matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
  expect(offsets).toHaveLength(5);
  offsets.forEach((o, i) => expect(pdf.slice(o).startsWith(`${i + 1} 0 obj\n`)).toBe(true));
});

it("picks the sample a field accepts", () => {
  expect(sampleFor("image/*")).toBe("photo");
  expect(sampleFor(".png,.jpg")).toBe("photo");
  expect(sampleFor("application/pdf")).toBe("document");
  expect(sampleFor(".pdf,.doc,.docx")).toBe("document");
  expect(sampleFor(null)).toBe("photo");
});

it("makes a PDF of what an agent wrote: wrapped, on as many pages as it takes, accents kept (2026-12-25)", async () => {
  const jobs = Array.from({ length: 60 }, (_, i) => `Job ${i + 1}`);
  const path = await writeDocument(["Zoë Müller – Curriculum Vitae", "Nurse (respiratory) ".repeat(8), ...jobs].join("\n"));
  const pdf = (await readFile(path)).toString("latin1");
  expect(pdf).toContain("(Zoë Müller - Curriculum Vitae) '");
  expect(pdf).toContain("Nurse \\(respiratory\\)");
  expect(pdf).toContain("(Job 60) '");
  expect(pdf).toContain("/Count 2");
  for (const [, line] of pdf.matchAll(/^\((.*)\) '$/gm)) expect(line.replace(/\\/g, "").length).toBeLessThanOrEqual(88);
  const offsets = [...pdf.matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
  expect(offsets).toHaveLength(7);
  offsets.forEach((o, i) => expect(pdf.slice(o).startsWith(`${i + 1} 0 obj\n`)).toBe(true));
});
