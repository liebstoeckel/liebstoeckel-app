import { expect, test } from "bun:test";
import { LIVE_CLOSE, LIVE_PROTOCOL as CLIENT_PROTOCOL } from "@liebstoeckel/engine";
import { ACKS_SINCE, CLOSE, LIVE_PROTOCOL, ackNotice } from "./placement/protocol";
import { parseNotice } from "@liebstoeckel/engine/live/protocol";

// The engine keeps its own copy of the live contract (it cannot import this
// package, which depends on it); the two must never drift apart.
test("the browser client's close codes are the servers'", () => {
  expect(LIVE_CLOSE).toEqual(CLOSE);
});

test("the browser client speaks a protocol the servers accept", () => {
  expect(CLIENT_PROTOCOL).toBeGreaterThanOrEqual(LIVE_PROTOCOL.min);
  expect(CLIENT_PROTOCOL).toBeLessThanOrEqual(LIVE_PROTOCOL.max);
});

test("both ends agree on acks: the servers speak the version that brings them, the client asks for it", () => {
  expect(LIVE_PROTOCOL.max).toBeGreaterThanOrEqual(ACKS_SINCE);
  expect(CLIENT_PROTOCOL).toBeGreaterThanOrEqual(ACKS_SINCE);
});

test("the browser client reads every ack the servers send", () => {
  expect(parseNotice(JSON.stringify({ t: "acks" }))).toEqual({ t: "acks" });
  for (const outcome of ["applied", "refused"] as const) {
    const ack = ackNotice(5, outcome);
    expect(parseNotice(JSON.stringify(ack))).toEqual(ack);
  }
  expect(ackNotice(5, "dropped")).toBeNull();
});
