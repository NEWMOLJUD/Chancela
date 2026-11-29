// The part of Node's built-in SQLite that the tests use (see `sso.test.ts`).
// The app itself never imports it: it reaches its database through `deps`.
declare module "node:sqlite" {
  export class DatabaseSync {
    constructor(path: string);
    exec(sql: string): void;
    prepare(sql: string): { all(...params: (string | number | null | ArrayBuffer)[]): Record<string, unknown>[] };
  }
}
