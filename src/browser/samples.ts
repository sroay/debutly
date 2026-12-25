// Files an agent can attach where an app asks for one: a photo (for a post, an avatar, a logo)
// and a document (a CV, a brief). Made here rather than shipped, and made up: nothing real or
// personal is ever uploaded. Written once per process to the system's temp folder.
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import type { Browser } from "playwright";

export type SampleKind = "photo" | "document";

/** A square photo, large enough for social posts that refuse small images (1080 px). */
const PHOTO_PX = 1080;

let written: Promise<Record<SampleKind, string>> | undefined;

/** Paths to the sample files, written on first use. */
export function sampleFiles(): Promise<Record<SampleKind, string>> {
  written ??= (async () => {
    const dir = join(tmpdir(), "debutly-samples");
    await mkdir(dir, { recursive: true });
    const photo = join(dir, "sample-photo.png");
    const document = join(dir, "sample-cv.pdf");
    await writeFile(photo, png(PHOTO_PX, PHOTO_PX));
    await writeFile(document, pdf(SAMPLE_CV));
    return { photo, document };
  })();
  return written;
}

const LINE_CHARS = 88;
const PAGE_LINES = 45;
/** What the PDF's own font can show: WinAnsi, as good as Latin-1 once the typographic marks are plain. */
const plainMarks = (s: string) => s.replace(/[\u2010-\u2015\u2212]/g, "-").replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"').replace(/[\u2022\u25CF\u00B7]/g, "-").replace(/\u2026/g, "...").replace(/[\u00A0\t]/g, " ");

function wrapped(line: string): string[] {
  const out: string[] = [];
  let rest = line.trimEnd();
  while (rest.length > LINE_CHARS) {
    const at = rest.lastIndexOf(" ", LINE_CHARS);
    const cut = at > 0 ? at : LINE_CHARS;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut).trimStart();
  }
  return [...out, rest];
}

/** A PDF of what an agent wrote, such as its own CV; the browser sets the type for scripts the plain font lacks (Arabic). */
export async function writeDocument(text: string, browser?: Browser | null): Promise<string> {
  const said = plainMarks(text.replace(/\r\n?/g, "\n").trim());
  const dir = join(tmpdir(), "debutly-samples", createHash("sha256").update(said).digest("hex").slice(0, 12));
  await mkdir(dir, { recursive: true });
  const path = join(dir, "my-document.pdf");
  const byBrowser = /[^\n\x20-\x7E\u00A1-\u00FF]/.test(said) && browser ? await printed(said, browser).catch(() => undefined) : undefined;
  await writeFile(path, byBrowser ?? pdf(said.split("\n").flatMap(wrapped)));
  return path;
}

async function printed(text: string, browser: Browser): Promise<Buffer> {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.setContent(`<pre dir="auto" style="white-space:pre-wrap;font:12pt sans-serif">${text.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</pre>`);
    return await page.pdf({ format: "A4", margin: { top: "2cm", bottom: "2cm", left: "2cm", right: "2cm" } });
  } finally {
    await context.close();
  }
}

/** Which sample an upload field wants, from its `accept` attribute; a photo when it doesn't say. */
export function sampleFor(accept: string | null | undefined): SampleKind {
  const a = (accept ?? "").toLowerCase();
  if (!a || /image|\.png|\.jpe?g|\.gif|\.webp/.test(a)) return "photo";
  if (/pdf|word|document|text|\.docx?|\.txt|\.rtf/.test(a)) return "document";
  return "photo";
}

const SAMPLE_CV = [
  "Alex Sample - Curriculum Vitae",
  "alex.sample@example.com - London, UK",
  "",
  "Experience",
  "Marketing Coordinator, Example Ltd (2022 - present)",
  "- Ran weekly social campaigns and reported on their results",
  "Marketing Assistant, Sample & Co (2020 - 2022)",
  "- Wrote newsletters and kept the company blog up to date",
  "",
  "Education",
  "BA Business Studies, Example University (2017 - 2020)",
  "",
  "Skills",
  "Copywriting, Social media, Google Analytics, Canva, Excel",
];

// A gradient, so image checks that refuse blank pictures accept it.
function png(width: number, height: number): Buffer {
  const rows: Buffer[] = [];
  for (let y = 0; y < height; y++) {
    const row = Buffer.alloc(1 + width * 3);
    for (let x = 0; x < width; x++) {
      row[1 + x * 3] = Math.round((x / width) * 200) + 30;
      row[2 + x * 3] = Math.round((y / height) * 160) + 60;
      row[3 + x * 3] = 170;
    }
    rows.push(row);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8); // 8-bit RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function crc32(bytes: Buffer): number {
  let c = ~0;
  for (const b of bytes) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return ~c >>> 0;
}

// A PDF with real text, so apps that read a CV's text find some.
function pdf(lines: string[]): Buffer {
  const escape = (s: string) => s.replace(/[\\()]/g, (m) => `\\${m}`);
  const pages = Array.from({ length: Math.max(1, Math.ceil(lines.length / PAGE_LINES)) }, (_, i) => lines.slice(i * PAGE_LINES, (i + 1) * PAGE_LINES));
  // Objects 1 to 3 are the catalog, the list of pages and the font; then each page and its text.
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ")}] /Count ${pages.length} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    ...pages.flatMap((shown, i) => {
      const text = ["BT", "/F1 11 Tf", "16 TL", "56 780 Td", ...shown.map((l) => `(${escape(l)}) '`), "ET"].join("\n");
      return [
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${5 + i * 2} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`,
        `<< /Length ${Buffer.byteLength(text, "latin1")} >>\nstream\n${text}\nendstream`,
      ];
    }),
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out, "latin1"));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  out += offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}
