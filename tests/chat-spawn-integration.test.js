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
  const readiness = [];
  const timers = [];
  const scheduler = createGifScheduler({
    setTimer(callback, delay) {
      const timer = { callback, delay };
      timers.push(timer);
      return timer;
    },
    spawnRegularGif(gif, complete, onSpawnReady) {
      spawned.push(gif.keyword);
      completions.push(complete);
      readiness.push(onSpawnReady);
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
  assert.equal(timers.length, 0);

  readiness[0](500);
  assert.equal(timers[0].delay, 500);
  timers[0].callback();
  assert.deepEqual(spawned, ["mindyfRatSnes", "mindyfRatNes"]);

  readiness[1](500);
  assert.equal(timers[1].delay, 500);
  timers[1].callback();
  assert.deepEqual(spawned, ["mindyfRatSnes", "mindyfRatNes", "mindyfRatDos"]);

  readiness[2](500);
  assert.equal(timers[2].delay, 500);

  assert.equal(scheduler.activeRegularCount, 3);
  completions[0]();
  completions[1]();
  completions[2]();
  assert.equal(scheduler.activeRegularCount, 0);
});


test("eight identical cows survive a natural MOON chance at every possible position", async () => {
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

  // The chance is rolled independently per occurrence. Exercise every possible
  // single-trigger position, rather than treating any ordinal as special.
  for (let moonIndex = 0; moonIndex < 8; moonIndex += 1) {
    const rolls = Array.from({ length: 8 }, (_, index) => index === moonIndex ? 0 : 0.5);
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

    assert.equal(events.length, 8, `all events emitted with MOON at position ${moonIndex + 1}`);
    assert.deepEqual(events.map((event) => event.moonwalk),
      rolls.map((roll) => roll < 0.01),
      `independent chance flags retained at position ${moonIndex + 1}`);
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
        calls.push(`cow:${gif.testOccurrence}`);
        regularCompletions.push(onDisplayComplete);
        regularReady.push(onSpawnReady);
      },
      spawnMoonwalkGif(gif, onDisplayComplete) {
        calls.push(`moon:${gif.testOccurrence}`);
        moonratCompletions.push(onDisplayComplete);
        assert.equal(gif.moonratText, "MOONCOW");
      },
    });

    for (const [index, event] of events.entries()) {
      scheduler.enqueue({ ...event, testOccurrence: index });
    }

    // Drive the regular cows before MOON using the real load -> spacing timer
    // lifecycle. The MOON event stays in its FIFO position behind them.
    for (let index = 0; index < moonIndex; index += 1) {
      assert.equal(regularReady.length, index + 1);
      regularReady[index](500);
      assert.equal(timers[index].delay, 500);
      timers[index].callback();
    }

    for (const complete of regularCompletions.slice(0, moonIndex)) complete();
    assert.deepEqual(calls.slice(0, moonIndex), 
      Array.from({ length: moonIndex }, (_, index) => `cow:${index}`));
    assert.deepEqual(calls[moonIndex], `moon:${moonIndex}`);
    assert.equal(scheduler.moonratStageActive, true);

    // The remaining cows must resume immediately after the MOON animation.
    moonratCompletions[0]();
    const followingCount = 7 - moonIndex;
    for (let index = 0; index < followingCount; index += 1) {
      const occurrence = moonIndex + 1 + index;
      assert.equal(calls.at(-1), `cow:${occurrence}`);
      regularReady[moonIndex + index](500);
      const timer = timers[moonIndex + index];
      assert.equal(timer.delay, 500);
      timer.callback();
    }

    assert.deepEqual(calls, [
      ...Array.from({ length: moonIndex }, (_, index) => `cow:${index}`),
      `moon:${moonIndex}`,
      ...Array.from({ length: 7 - moonIndex }, (_, index) => `cow:${moonIndex + index + 1}`),
    ]);
    assert.equal(scheduler.queuedCount, 0);
    assert.equal(scheduler.moonratStageActive, false);

    for (const complete of regularCompletions.slice(moonIndex, 7)) complete();
    assert.equal(scheduler.activeRegularCount, 0);
  }
});


test("multiple independent MOON rolls in one cow burst preserve every occurrence", async () => {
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
  const moonPositions = new Set([2, 5]);
  const rolls = Array.from({ length: 8 }, (_, index) => moonPositions.has(index) ? 0 : 0.5);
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
  assert.deepEqual(events.map((event) => event.moonwalk), rolls.map((roll) => roll < 0.01));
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
    spawnRegularGif(gif, complete, ready) {
      calls.push(`cow:${gif.testOccurrence}`);
      regularCompletions.push(complete);
      regularReady.push(ready);
    },
    spawnMoonwalkGif(gif, complete) {
      calls.push(`moon:${gif.testOccurrence}`);
      moonratCompletions.push(complete);
      assert.equal(gif.moonratText, "MOONCOW");
    },
  });

  for (const [index, event] of events.entries()) {
    scheduler.enqueue({ ...event, testOccurrence: index });
  }

  // Cows 0 and 1 traverse before the first MOON at position 2.
  for (let index = 0; index < 2; index += 1) {
    regularReady[index](500);
    timers[index].callback();
  }
  regularCompletions[0]();
  regularCompletions[1]();
  assert.equal(calls.at(-1), "moon:2");
  moonratCompletions[0]();

  // Cows 3 and 4 traverse before the second independent MOON at position 5.
  for (let index = 2; index < 4; index += 1) {
    regularReady[index](500);
    timers[index].callback();
  }
  regularCompletions[2]();
  regularCompletions[3]();
  assert.equal(calls.at(-1), "moon:5");
  moonratCompletions[1]();

  // The final two ordinary cows resume after the second MOON completes.
  for (let index = 4; index < 6; index += 1) {
    assert.equal(calls.at(-1), `cow:${index + 2}`);
    regularReady[index](500);
    timers[index].callback();
  }

  assert.deepEqual(calls, [
    "cow:0", "cow:1", "moon:2", "cow:3", "cow:4", "moon:5", "cow:6", "cow:7",
  ]);
  assert.equal(scheduler.queuedCount, 0);
  assert.equal(scheduler.moonratStageActive, false);
  for (const complete of regularCompletions) complete();
  assert.equal(scheduler.activeRegularCount, 0);
});
