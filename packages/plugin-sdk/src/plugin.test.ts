import { expect, test } from "bun:test";
import { writeDelivery } from "./plugin";

test("writeDelivery: the server's word when it acknowledges writes, else what `connected` says", () => {
  expect(writeDelivery({ delivery: "sending", connected: true })).toBe("sending");
  expect(writeDelivery({ delivery: "offline", connected: true })).toBe("offline");
  expect(writeDelivery({ delivery: "received", connected: false })).toBe("received");
  // older engines and servers: connected means received
  expect(writeDelivery({ connected: true })).toBe("received");
  expect(writeDelivery({ connected: false })).toBe("sending");
  expect(writeDelivery({})).toBe("received");
});
