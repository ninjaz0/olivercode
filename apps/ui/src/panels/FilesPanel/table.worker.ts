import { serve } from "../../render/session.ts";
import { csv } from "./csv.ts";
import { type Grid, page, type Query, type Result } from "./grid.ts";
import { workbook } from "./xlsx.ts";

let grid: Grid | undefined;
let book: Awaited<ReturnType<typeof workbook>> | undefined;
serve(async (query: Query): Promise<Result> => {
  if (query.kind === "open") {
    if (/\.[ct]sv$/i.test(query.path)) {
      grid = csv(new Uint8Array(await query.file.arrayBuffer()), query.path, query.delimiter);
      return grid.summary;
    }
    book = /\.(sqlite|db|sqlite3)$/i.test(query.path)
      ? await (await import("./sqlite.ts")).sqlite(query.file)
      : await workbook(query.file);
    grid = await book.sheet(book.first);
    return grid.summary;
  }
  if (query.kind === "sheet" && book) {
    grid = undefined;
    grid = await book.sheet(query.index);
    return grid.summary;
  }
  if (query.kind === "cells" && grid) return page(grid, query.range, query.copy);
  throw new Error("invalid");
});
