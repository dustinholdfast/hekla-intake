import { canonicalGame, CONDITIONS, GAMES } from "./sets.ts";

export const KATIA_MAX_ROWS = 500;
export const KATIA_MAX_CSV = 256_000;
export const KATIA_FIELDS = ["game", "set", "number", "name", "finish", "condition", "language", "location", "quantity", "costUsd"] as const;
const REQUIRED = KATIA_FIELDS.filter(key => key !== "name" && key !== "costUsd");
export class KatiaInputError extends Error {}

export type KatiaRow = {
  key: string; game: string; set: string; number: string; name: string; finish: string; condition: string;
  language: string; location: string; quantity: number; costCents: number | null;
};

const field = (value: unknown, label: string, max: number, required = true) => {
  const s = typeof value === "string" ? value.trim().normalize("NFC") : "";
  if ((required && !s) || s.length > max || /[\u0000-\u001f\u007f]/.test(s)) throw new KatiaInputError(`${label} must be ${required ? "nonblank and " : ""}at most ${max} characters, without line breaks.`);
  return s;
};

function parseRow(value: unknown): KatiaRow {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new KatiaInputError("Expected a card row.");
  const r = value as Record<string, unknown>;
  const game = canonicalGame(field(r.game, "Game", 60));
  if (!game || !GAMES.some(g => g === game)) throw new KatiaInputError("Choose a supported Hekla game.");
  const set = field(r.set, "Set", 50);
  const number = field(r.number, "Collector number", 40);
  const name = field(r.name, "Card name", 120, false);
  const finish = field(r.finish, "Finish", 50);
  const condition = field(r.condition, "Condition", 4).toUpperCase();
  if (!CONDITIONS.some(c => c === condition)) throw new KatiaInputError("Condition must be NM, LP, MP, HP, or DMG.");
  const language = field(r.language, "Language", 30);
  const location = field(r.location, "Location", 80);
  const qty = typeof r.quantity === "number" || typeof r.quantity === "string" ? String(r.quantity).trim() : "";
  if (!/^\d{1,6}$/.test(qty)) throw new KatiaInputError("Count must be a whole number from 0 to 999999.");
  const cost = r.costUsd == null ? "" : typeof r.costUsd === "string" || typeof r.costUsd === "number" ? String(r.costUsd).trim() : "invalid";
  if (cost && !/^\d{1,6}(?:\.\d{1,2})?$/.test(cost)) throw new KatiaInputError("Unit cost must be blank or a non-negative USD amount with up to two decimals.");
  const key = JSON.stringify([game, set, number, finish, condition, language, location].map(s => s.toLowerCase()));
  return { key, game, set, number, name, finish, condition, language, location, quantity: Number(qty), costCents: cost ? Math.round(Number(cost) * 100) : null };
}

export function katiaRows(input: unknown): KatiaRow[] {
  if (!Array.isArray(input) || input.length < 1 || input.length > KATIA_MAX_ROWS) throw new KatiaInputError(`Provide 1 to ${KATIA_MAX_ROWS} card rows.`);
  const seen = new Map<string, number>();
  return input.map((raw, i) => {
    try {
      const row = parseRow(raw);
      const previous = seen.get(row.key);
      if (previous != null) throw new KatiaInputError(`Same printing and location as card row ${previous}. Combine them into one absolute count.`);
      seen.set(row.key, i + 1);
      return row;
    } catch (error) {
      if (error instanceof KatiaInputError) throw new KatiaInputError(`Card row ${i + 1}: ${error.message}`);
      throw error;
    }
  });
}

// CSV supports UTF-8 BOM, CRLF, quoted commas and escaped quotes. Values with newlines
// are parsed correctly, then rejected by field validation to keep storage labels single-line.
export function katiaCsv(input: unknown): unknown[] {
  if (typeof input !== "string" || !input.trim() || input.length > KATIA_MAX_CSV) throw new KatiaInputError("Choose a nonempty CSV under 250 KiB.");
  const data = input.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false, closed = false;
  const endCell = () => { row.push(cell); cell = ""; closed = false; };
  const endRow = () => {
    endCell();
    if (row.some(v => v.trim())) rows.push(row);
    if (rows.length > KATIA_MAX_ROWS + 1) throw new KatiaInputError(`CSV supports at most ${KATIA_MAX_ROWS} card rows per batch.`);
    row = [];
  };
  for (let i = 0; i < data.length; i++) {
    const ch = data[i];
    if (quoted) {
      if (ch === '"' && data[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') { quoted = false; closed = true; }
      else cell += ch;
    } else if (ch === ",") endCell();
    else if (ch === "\r" || ch === "\n") { if (ch === "\r" && data[i + 1] === "\n") i++; endRow(); }
    else if (ch === '"' && !cell && !closed) quoted = true;
    else if (closed || ch === '"') throw new KatiaInputError("A CSV field has invalid quotation marks.");
    else cell += ch;
  }
  if (quoted) throw new KatiaInputError("A CSV field is missing its closing quote.");
  endRow();
  const [first, ...cards] = rows;
  const header = first?.map(h => h.trim().toLowerCase()) ?? [];
  if (new Set(header).size !== header.length || REQUIRED.some(key => !header.includes(key.toLowerCase()))
    || header.some(h => !KATIA_FIELDS.some(k => k.toLowerCase() === h))) {
    throw new KatiaInputError("Use the Katia CSV template headers. Do not include marketplace columns.");
  }
  return cards.map((c, i) => {
    if (c.length !== header.length) throw new KatiaInputError(`Card row ${i + 1}: Column count does not match the header.`);
    return Object.fromEntries(KATIA_FIELDS.map(key => [key, c[header.indexOf(key.toLowerCase())]]));
  });
}
