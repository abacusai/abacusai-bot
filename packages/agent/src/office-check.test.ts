import fs from "fs";
import os from "os";
import path from "path";
import zlib from "zlib";

import JSZip from "jszip";
import { afterAll, describe, expect, it } from "vitest";

import {
  checkDeliverableFile,
  checkOfficeFile,
  deliverableProblemLines,
  findTranslationSource,
} from "./office-check.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "office-check-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const zipFile = async (
  name: string,
  parts: Record<string, string>
): Promise<string> => {
  const zip = new JSZip();
  for (const [part, body] of Object.entries(parts)) zip.file(part, body);
  const file = path.join(dir, name);
  fs.writeFileSync(file, await zip.generateAsync({ type: "nodebuffer" }));
  return file;
};

const textFile = (name: string, body: string): string => {
  const file = path.join(dir, name);
  fs.writeFileSync(file, body);
  return file;
};

const fixture = (name: string): string =>
  path.join(import.meta.dirname, "__fixtures__", name);

/**
 * A blank PDF with its catalog, page tree and pages either as plain objects
 * behind an xref table, or deflated into one object stream behind an xref
 * stream (pdf-lib's default save, and many other producers').
 */
const pdfFile = (name: string, pages: number, packed: boolean): string => {
  const bodies = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${Array.from({ length: pages }, (_, i) => `${i + 3} 0 R`).join(" ")}] /Count ${pages} >>`,
    ...Array.from(
      { length: pages },
      () => "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>"
    ),
  ];
  const parts: Buffer[] = [Buffer.from("%PDF-1.7\n")];
  const offset = (): number => parts.reduce((n, b) => n + b.length, 0);
  const object = (num: number, dict: string, stream?: Buffer): number => {
    const at = offset();
    parts.push(Buffer.from(`${num} 0 obj\n${dict}\n`));
    if (stream)
      parts.push(Buffer.from("stream\n"), stream, Buffer.from("\nendstream\n"));
    parts.push(Buffer.from("endobj\n"));
    return at;
  };
  if (!packed) {
    const offsets = bodies.map((body, i) => object(i + 1, body));
    const xref = offset();
    parts.push(
      Buffer.from(
        `xref\n0 ${bodies.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}` +
          `trailer\n<< /Size ${bodies.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
      )
    );
  } else {
    const streamNum = bodies.length + 1;
    let index = "";
    let packedBodies = "";
    bodies.forEach((body, i) => {
      index += `${i + 1} ${packedBodies.length} `;
      packedBodies += `${body}\n`;
    });
    const data = zlib.deflateSync(Buffer.from(index + packedBodies));
    const streamAt = object(
      streamNum,
      `<< /Type /ObjStm /N ${bodies.length} /First ${index.length} /Filter /FlateDecode /Length ${data.length} >>`,
      data
    );
    const row = (type: number, a: number, b: number): Buffer => {
      const r = Buffer.alloc(7);
      r.writeUInt8(type, 0);
      r.writeUInt32BE(a, 1);
      r.writeUInt16BE(b, 5);
      return r;
    };
    const xrefAt = offset();
    const rows = zlib.deflateSync(
      Buffer.concat([
        row(0, 0, 65535),
        ...bodies.map((_, i) => row(2, streamNum, i)),
        row(1, streamAt, 0),
        row(1, xrefAt, 0),
      ])
    );
    object(
      streamNum + 1,
      `<< /Type /XRef /Size ${streamNum + 2} /W [1 4 2] /Root 1 0 R /Filter /FlateDecode /Length ${rows.length} >>`,
      rows
    );
    parts.push(Buffer.from(`startxref\n${xrefAt}\n%%EOF\n`));
  }
  const file = path.join(dir, name);
  fs.writeFileSync(file, Buffer.concat(parts));
  return file;
};

const workbook = (sheets: string[]): string =>
  `<workbook><sheets>${sheets.map((s, i) => `<sheet name="${s}" sheetId="${i + 1}"/>`).join("")}</sheets></workbook>`;

const sheet = (cells: string): string =>
  `<worksheet><sheetData><row r="1">${cells}</row></sheetData></worksheet>`;

const docx = (text: string): string =>
  `<w:document><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`;

describe("checkOfficeFile", () => {
  it.each([
    {
      name: "a workbook whose formulas resolve",
      file: () =>
        zipFile("ok.xlsx", {
          "xl/workbook.xml": workbook(["Data", "Flujo de caja"]),
          "xl/worksheets/sheet1.xml": sheet(
            `<c r="A1"><f>SUM(Data!B1:B3)+'Flujo de caja'!C2</f><v>3</v></c>`
          ),
        }),
      broken: false,
      problems: [],
    },
    {
      name: "a workbook rebuilt from another one",
      file: () =>
        zipFile("links.xlsx", {
          "xl/workbook.xml": workbook(["FCE"]),
          "xl/worksheets/sheet1.xml": sheet(
            `<c r="A1"><f>INDEX('[1]CANT REAL'!$I$16:$I$27,1)</f></c><c r="A2"><f>#REF!+1</f></c><c r="A3"><f>Supuestos!B2</f></c><c r="A4" t="e"><v>#DIV/0!</v></c>`
          ),
        }),
      broken: false,
      problems: [
        /another workbook/,
        /contain #REF!/,
        /does not have: .*supuestos/,
        /error value/,
      ],
    },
    {
      name: "a document with blanks left",
      file: () =>
        zipFile("form.docx", {
          "word/document.xml": docx(
            "Student: ________ Group: ________ Answer: lorem ipsum"
          ),
        }),
      broken: false,
      problems: [/blank\(s\) or placeholder/],
    },
    {
      name: "a filled document",
      file: () =>
        zipFile("filled.docx", {
          "word/document.xml": docx(
            "Student: Petro Ivanenko, group CS-21. Answer: an absolute reference keeps its cell."
          ),
        }),
      broken: false,
      problems: [],
    },
    {
      name: "a renamed file that is not an Office zip",
      file: async () => textFile("fake.xlsx", "name,score\nA,1\n"),
      broken: true,
      problems: [/not a valid Office file/],
    },
    {
      name: "a PDF cut off before its end",
      file: async () =>
        textFile("cut.pdf", "%PDF-1.7\n1 0 obj << /Type /Page >> endobj\n"),
      broken: true,
      problems: [/not a complete PDF/],
    },
    {
      name: "a JSONL file with a broken line",
      file: async () => textFile("rows.jsonl", '{"id":"a"}\n{"id":\n'),
      broken: false,
      problems: [/not valid JSON/],
    },
  ])("$name", async ({ file, broken, problems }) => {
    const check = await checkOfficeFile(await file());
    expect(check?.broken).toBe(broken);
    expect(check?.problems).toHaveLength(problems.length);
    problems.forEach((pattern, i) =>
      expect(check?.problems[i]).toMatch(pattern)
    );
  });

  it("leaves other files alone", async () => {
    expect(await checkOfficeFile(textFile("app.js", "x"))).toBeNull();
  });
});

describe("a PDF's pages", () => {
  it.each([
    { name: "packed into object streams", pages: 3, packed: true },
    { name: "in a classic cross-reference table", pages: 3, packed: false },
    { name: "a long book, packed", pages: 318, packed: true },
  ])("counts them $name", async ({ pages, packed }) => {
    const check = await checkOfficeFile(
      pdfFile(`${pages}-${packed}.pdf`, pages, packed)
    );
    expect(check).toEqual({
      summary: `${pages} page(s)`,
      problems: [],
      broken: false,
    });
  });

  it("counts an owner-locked PDF that any viewer opens", async () => {
    const check = await checkOfficeFile(fixture("pdf/owner-locked.pdf"));
    expect(check).toEqual({
      summary: "3 page(s)",
      problems: [],
      broken: false,
    });
  });

  it("leaves a PDF that needs a password to the user", async () => {
    const check = await checkOfficeFile(fixture("pdf/password.pdf"));
    expect(check).toEqual({
      summary: "password-protected, pages not counted",
      problems: [],
      broken: false,
    });
  });

  it.each([
    {
      name: "a page tree with no pages",
      file: () => pdfFile("none.pdf", 0, true),
      problem: /no pages/,
    },
    {
      name: "a header and end marker around nothing",
      file: () => textFile("hollow.pdf", "%PDF-1.7\nnot a pdf\n%%EOF\n"),
      problem: /not a valid PDF/,
    },
  ])("refuses $name", async ({ file, problem }) => {
    const check = await checkOfficeFile(file());
    expect(check?.broken).toBe(true);
    expect(check?.problems.join(" ")).toMatch(problem);
  });
});

describe("translated strings", () => {
  const source = [
    { id: "a1", text: "Has obtenido <color=#FFD700>{0}</color>." },
    { id: "a2", text: "Cazador de sombras del bosque" },
    { id: "a3", text: "Derrota a %d enemigos en la cueva oscura" },
    { id: "a4", text: "Te arrepentirás de esto, viajero" },
    { id: "a5", text: "Explora el Bosque de Ithren por completo" },
    { id: "a6", text: "Abre el cofre antiguo del templo" },
  ];
  const jsonl = (rows: Array<{ id: string; text: string }>): string =>
    rows.map((r) => JSON.stringify(r)).join("\n");

  it("passes a full translation, tags and all", async () => {
    const src = textFile("good-es.jsonl", jsonl(source));
    const out = textFile(
      "good-ar.jsonl",
      jsonl([
        { id: "a1", text: "حصلت على <color=#FFD700>{0}</color>." },
        { id: "a2", text: "صائد ظلال الغابة" },
        { id: "a3", text: "اهزم %d من الأعداء في الكهف المظلم" },
        { id: "a4", text: "ستندم على هذا أيها المسافر" },
        { id: "a5", text: "استكشف غابة إيثرين بالكامل" },
        { id: "a6", text: "افتح الصندوق القديم في المعبد" },
      ])
    );
    const check = await checkDeliverableFile(out, src);
    expect(check.problems).toEqual([]);
    expect(check.notes.join(" ")).toMatch(/compared with good-es\.jsonl/);
  });

  it("lists missing, untranslated, broken and shifted strings", async () => {
    const src = textFile("bad-es.jsonl", jsonl(source));
    const out = textFile(
      "bad-ar.jsonl",
      jsonl([
        { id: "a1", text: "حصلت على {0}." },
        { id: "a2", text: "Cazador de sombras del bosque" },
        { id: "a3", text: "اهزم الأعداء في الكهف المظلم %d" },
        { id: "a4", text: "ستندم" },
        { id: "a5", text: "استكشف غابة إيثرين بالكامل" },
      ])
    );
    const problems = (await checkDeliverableFile(out, src)).problems.join("\n");
    expect(problems).toMatch(/1 of 6 strings are missing \(a6\)/);
    expect(problems).toMatch(/1 strings changed a placeholder.*\(a1\)/);
    expect(problems).toMatch(
      /1 strings are still in the source language \(a2\)/
    );
    expect(problems).toMatch(/far shorter or longer.*a4/);
  });

  it("finds the source beside the file when none is named", () => {
    const sub = path.join(dir, "locales");
    fs.mkdirSync(sub);
    fs.writeFileSync(path.join(sub, "es.jsonl"), jsonl(source));
    fs.writeFileSync(
      path.join(sub, "ar.jsonl"),
      jsonl(source.map((r) => ({ id: r.id, text: `ترجمة ${r.id}` })))
    );
    // A backup of the translation is not its source.
    fs.writeFileSync(
      path.join(sub, "ar-backup.jsonl"),
      jsonl(source.map((r) => ({ id: r.id, text: `ترجمة ${r.id}` })))
    );
    expect(findTranslationSource(path.join(sub, "ar.jsonl"))).toBe(
      path.join(sub, "es.jsonl")
    );
  });
});

describe("deliverableProblemLines", () => {
  it("asks for a fix, and the second time for the plain truth", () => {
    expect(deliverableProblemLines([], false)).toEqual([]);
    expect(deliverableProblemLines(["x.xlsx: bad"], false)[1]).toMatch(
      /Fix them and present again/
    );
    expect(deliverableProblemLines(["x.xlsx: bad"], true)[1]).toMatch(
      /Do not try the same fix again/
    );
  });
});
