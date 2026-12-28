declare module "sql.js/dist/sql-asm.js" {
  type Value = string | number | Uint8Array | null;
  type Statement = { step(): boolean; get(): Value[]; free(): void };
  export default function init(): Promise<{
    Database: new (
      data: Uint8Array,
    ) => { run(sql: string): void; prepare(sql: string): Statement; close(): void };
  }>;
}
