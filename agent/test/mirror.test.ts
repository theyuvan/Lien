import { describe, expect, it } from "vitest";
import { joinChunks } from "../src/hedera/mirror.js";

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");
const chunk = (seq: number, text: string, number: number, total: number, start = "100.1") => ({
  sequence_number: seq,
  consensus_timestamp: `${seq}.0`,
  message: b64(text),
  chunk_info: { initial_transaction_id: { account_id: "0.0.1", transaction_valid_start: start, nonce: 0 }, number, total },
});

describe("HCS chunked messages", () => {
  it("joins chunks into one JSON message at the last chunk's sequence number", () => {
    const out = joinChunks([
      { sequence_number: 1, consensus_timestamp: "1.0", message: b64('{"kind":"a"}'), chunk_info: null },
      chunk(2, '{"kind":"decision","memo":"long ', 1, 2),
      chunk(3, 'memo"}', 2, 2),
      { sequence_number: 4, consensus_timestamp: "4.0", message: b64('{"kind":"b"}') },
    ]);
    expect(out.map((m) => m.sequence_number)).toEqual([1, 3, 4]);
    expect(out[1].json).toEqual({ kind: "decision", memo: "long memo" });
  });

  it("leaves out a chunked message that is not complete yet", () => {
    expect(joinChunks([chunk(7, '{"kind":', 1, 2, "200.5")])).toEqual([]);
  });
});
