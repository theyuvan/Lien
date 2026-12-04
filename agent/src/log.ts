const ts = () => new Date().toISOString();
const fmt = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x)));

export const log = {
  info: (msg: string, data?: unknown) => console.log(`${ts()} INFO  ${msg}${data === undefined ? "" : " " + fmt(data)}`),
  warn: (msg: string, data?: unknown) => console.warn(`${ts()} WARN  ${msg}${data === undefined ? "" : " " + fmt(data)}`),
  error: (msg: string, data?: unknown) =>
    console.error(`${ts()} ERROR ${msg}${data === undefined ? "" : " " + (data instanceof Error ? data.stack ?? data.message : fmt(data))}`),
};
