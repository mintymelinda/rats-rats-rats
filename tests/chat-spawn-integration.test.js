import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import { resolveChatSpawnEvents } from "../src/chat-spawn-events.js";
import { createGifScheduler } from "../public/gif-scheduler.js";

test("one Twitch chat message reaches the browser scheduler as every mapped GIF in message order", async (t) => {
  const mappings = [
    { keyword: "mindyfRatNes", normalizedKeyword: "mindyfratnes", path: "/assets/rat-nes.gif", exists: true, durationMs: 8000, scale: 2, yOffsetPx: 0, flip: false, moonratText: "MOONRAT" },
    { keyword: "mindyfRatDos", normalizedKeyword: "mindyfratdos", path: "/assets/rat-dos.gif", exists: true, durationMs: 8000, scale: 2, yOffsetPx: 80, flip: false, moonratText: "MOONRAT" },
    { keyword: "mindyfRatSnes", normalizedKeyword: "mindyfratsnes", path: "/assets/rat-snes.gif", exists: true, durationMs: 8000, scale: 2, yOffsetPx: 160, flip: false, moonratText: "MOONRAT" },
  ];
  const emoteRegistry = { get: () => null, resolve: async () => null };
  const events = await resolveChatSpawnEvents({
    message: "mindyfRatSnes mindyfDog mindyfRatNes mindyfRatDos mindyfCow",
    tags: { emotes: "" },
    username: "viewer",
    mappings,
    emoteRegistry,
    queueIntervalMs: 500,
    random: () => 0.5,
  });

  assert.deepEqual(events.map(({ keyword }) => keyword), [
    "mindyfRatSnes",
    "mindyfRatNes",
    "mindyfRatDos",
  ]);

  const server = http.createServer();
  const webSockets = new WebSocketServer({ server });
  const spawned = [];
  const completions = [];
  const timers = [];
  const scheduler = createGifScheduler({
    setTimer(callback, delay) {
      const timer = { callback, delay };
      timers.push(timer);
      return timer;
    },
    spawnRegularGif(gif, complete) {
      spawned.push(gif.keyword);
      completions.push(complete);
    },
    spawnMoonwalkGif() {
      assert.fail("This input should not start a MOONRAT stage");
    },
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const client = new WebSocket(`ws://127.0.0.1:${address.port}`);
  let received = 0;
  let resolveAllReceived;
  const allReceived = new Promise((resolve) => { resolveAllReceived = resolve; });
  client.on("message", (data) => {
    const payload = JSON.parse(data.toString());
    if (payload.type === "spawn") {
      scheduler.enqueue(payload);
      received += 1;
      if (received === events.length) resolveAllReceived();
    }
  });
  t.after(async () => {
    client.close();
    await new Promise((resolve) => webSockets.close(resolve));
    await new Promise((resolve) => server.close(resolve));
  });
  await new Promise((resolve, reject) => {
    client.once("open", resolve);
    client.once("error", reject);
  });

  for (const event of events) {
    for (const peer of webSockets.clients) peer.send(JSON.stringify(event));
  }

  await allReceived;
  assert.deepEqual(spawned, ["mindyfRatSnes"]);
  assert.equal(timers.length, 1);
  assert.equal(timers[0].delay, 500);

  timers[0].callback();
  assert.deepEqual(spawned, ["mindyfRatSnes", "mindyfRatNes"]);
  assert.equal(timers[1].delay, 500);

  timers[1].callback();
  assert.deepEqual(spawned, ["mindyfRatSnes", "mindyfRatNes", "mindyfRatDos"]);
  assert.equal(timers[2].delay, 500);

  assert.equal(scheduler.activeRegularCount, 3);
  completions[0]();
  completions[1]();
  completions[2]();
  assert.equal(scheduler.activeRegularCount, 0);
});


test("eight identical cow emotes resume in FIFO order after a fifth-position MOONCOW", async () => {
  const mapping = {
    keyword: "mindyfCow",
    normalizedKeyword: "mindyfcow",
    path: "/assets/cow.gif",
    exists: true,
    durationMs: 8000,
    scale: 2,
    yOffsetPx: 0,
    flip: false,
    moonratText: "MOONCOW",
  };
  const rolls = [0.5, 0.5, 0.5, 0.5, 0, 0.5, 0.5, 0.5];
  let rollIndex = 0;
  const events = await resolveChatSpawnEvents({
    message: "mindyfCow ".repeat(8).trim(),
    tags: { emotes: "" },
    username: "viewer",
    mappings: [mapping],
    emoteRegistry: { get: () => null, resolve: async () => null },
    queueIntervalMs: 500,
    random: () => rolls[rollIndex++],
  });

  assert.equal(events.length, 8);
  assert.deepEqual(events.map((event) => event.moonwalk), [
    false, false, false, false, true, false, false, false,
  ]);
  assert.equal(rollIndex, 8);

  const calls = [];
  const timers = [];
  const regularCompletions = [];
  const regularReady = [];
  const moonratCompletions = [];
  const scheduler = createGifScheduler({
    setTimer(callback, delay) {
      const timer = { callback, delay };
      timers.push(timer);
      return timer;
    },
    spawnRegularGif(gif, onDisplayComplete, onSpawnReady) {
      calls.push(`regular:${regularCompletions.length + 1}`);
      regularCompletions.push(onDisplayComplete);
      regularReady.push(onSpawnReady);
      assert.equal(gif.keyword, "mindyfCow");
    },
    spawnMoonwalkGif(gif, onDisplayComplete) {
      calls.push(`moonrat:${gif.keyword}`);
      moonratCompletions.push(onDisplayComplete);
      assert.equal(gif.moonratText, "MOONCOW");
    },
  });

  // A burst from one chat message must start one regular GIF, then wait for
  // its load/measurement callback before arming the next measured interval.
  for (const event of events) scheduler.enqueue(event);
  assert.deepEqual(calls, ["regular:1"]);
  assert.equal(scheduler.queuedCount, 7);

  // Start cows one through four at the measured cadence. The fifth event is
  // the MOONCOW barrier and must wait for those four traversals to complete.
  for (let index = 0; index < 4; index += 1) {
    regularReady[index](500);
    assert.equal(timers[index].delay, 500);
    timers[index].callback();
  }
  assert.deepEqual(calls, ["regular:1", "regular:2", "regular:3", "regular:4"]);
  assert.equal(scheduler.queuedCount, 4);
  assert.equal(scheduler.activeRegularCount, 4);

  for (const complete of regularCompletions.slice(0, 4)) complete();
  assert.deepEqual(calls, [
    "regular:1", "regular:2", "regular:3", "regular:4", "moonrat:mindyfCow",
  ]);
  assert.equal(scheduler.moonratStageActive, true);
  assert.equal(scheduler.queuedCount, 3);

  // Once the MOONCOW has completed its exclusive traversal, all three
  // remaining cows must resume in their original order.
  moonratCompletions[0]();
  assert.equal(calls.at(-1), "regular:5");
  for (let index = 4; index < 7; index += 1) {
    regularReady[index](500);
    timers[index].callback();
  }

  assert.deepEqual(calls, [
    "regular:1", "regular:2", "regular:3", "regular:4", "moonrat:mindyfCow",
    "regular:5", "regular:6", "regular:7",
  ]);
  assert.equal(scheduler.queuedCount, 0);
  assert.equal(scheduler.moonratStageActive, false);

  for (const complete of regularCompletions.slice(4)) complete();
  assert.equal(scheduler.activeRegularCount, 0);
});
