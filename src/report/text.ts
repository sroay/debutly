/**
 * What a page, an agent or the network said, as plain text on one line of the report: a "<!--"
 * would hide what follows it, and a "|" split a table's row.
 */
export const plain = (text: string) => text.replace(/\s+/g, " ").trim().replace(/[\\<|`]/g, "\\$&");

/** The same, keeping its paragraphs. */
export const plainParagraphs = (text: string) => text.split(/\n{2,}/).map(plain).filter(Boolean).join("\n\n");
