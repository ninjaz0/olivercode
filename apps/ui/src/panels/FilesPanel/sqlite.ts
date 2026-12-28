import init from "sql.js/dist/sql-asm.js";
import { limit } from "./archive.ts";
import type { Grid } from "./grid.ts";
import { t } from "./text.ts";

function identifier(name: string) {
  limit(!!name && name.length <= 256 && !name.includes("\0"));
  return `"${name.replaceAll('"', '""')}"`;
}
export async function sqlite(file: Blob) {
  limit(file.size <= 32 * 1024 * 1024);
  if ((await file.slice(0, 16).text()) !== "SQLite format 3\0") throw new Error("invalid");
  const { Database } = await init();
  // This is an isolated memory copy. No engine connection, user SQL, extensions or sidecars.
  const db = new Database(new Uint8Array(await file.arrayBuffer()));
  db.run("PRAGMA trusted_schema=OFF;PRAGMA query_only=ON;PRAGMA hard_heap_limit=67108864;");
  function rows(sql: string, max: number) {
    const stmt = db.prepare(sql);
    const values: string[][] = [];
    try {
      while (stmt.step()) {
        limit(values.length < max);
        values.push(stmt.get().map((v) => String(v ?? "NULL")));
      }
    } finally {
      stmt.free();
    }
    return values;
  }
  const sheets = rows(
    "SELECT name FROM pragma_table_list WHERE schema='main' AND type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name LIMIT 101",
    100,
  ).map(([name]) => ({ name: name ?? "" }));
  if (!sheets.length) throw new Error("empty");
  async function sheet(index: number): Promise<Grid> {
    const table = identifier(sheets[index]?.name ?? "");
    const fields = rows(`PRAGMA main.table_info(${table})`, 50).map((r) => r[1] ?? "");
    const columns = fields.map((field) => {
      const name = identifier(field);
      return `CASE WHEN typeof(${name})='blob' THEN '[BLOB ' || length(${name}) || ' B]' WHEN length(${name})>4096 THEN substr(${name},1,4096)||'…' ELSE CAST(${name} AS TEXT) END`;
    });
    const source = ` FROM main.${table} NOT INDEXED`;
    const count = Number(rows(`SELECT count(*)${source}`, 1)[0]?.[0]);
    limit(fields.length > 0 && count < 500000);
    let offset = -1,
      cache: string[][] = [];
    return {
      summary: { sheets, sheet: index, rows: count + 1, columns: fields.length, note: t.snapshot },
      merges: [],
      row(r) {
        if (r === 0) return fields;
        if (r < offset || r >= offset + cache.length) {
          offset = r;
          cache = rows(`SELECT ${columns.join(",")}${source} LIMIT 32 OFFSET ${r - 1}`, 32);
        }
        return cache[r - offset] ?? [];
      },
    };
  }
  return { first: 0, sheet };
}
