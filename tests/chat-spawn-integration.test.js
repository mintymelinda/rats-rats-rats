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


test("arbitrary repeated-cow burst lengths preserve every occurrence across MOON interruptions", async () => {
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

  async function assertBurstSurvivesMoonPositions(cowCount, moonPositions) {
    const rolls = Array.from(
      { length: cowCount },
      (_, index) => moonPositions.has(index) ? 0 : 0.5,
    );
    let rollIndex = 0;
    const events = await resolveChatSpawnEvents({
      message: "mindyfCow ".repeat(cowCount).trim(),
      tags: { emotes: "" },
      username: "viewer",
      mappings: [mapping],
      emoteRegistry: { get: () => null, resolve: async () => null },
      queueIntervalMs: 500,
      random: () => rolls[rollIndex++],
    });

    assert.equal(events.length, cowCount, `all ${cowCount} spawn events must be generated`);
    assert.deepEqual(
      events.map((event) => event.moonwalk),
      rolls.map((roll) => roll < 0.01),
      `one independent chance per occurrence for a burst of ${cowCount}`,
    );
    assert.equal(rollIndex, cowCount);

    const calls = [];
    const timers = [];
    const regulars = [];
    const moons = [];
    const scheduler = createGifScheduler({
      setTimer(callback, delay) {
        const timer = { callback, delay };
        timers.push(timer);
        return timer;
      },
      spawnRegularGif(gif, complete, ready) {
        calls.push(`cow:${gif.testOccurrence}`);
        regulars.push({ complete, ready, occurrence: gif.testOccurrence, completed: false });
      },
      spawnMoonwalkGif(gif, complete) {
        calls.push(`moon:${gif.testOccurrence}`);
        moons.push({ complete, occurrence: gif.testOccurrence });
        assert.equal(gif.moonratText, "MOONCOW");
      },
    });

    for (const [index, event] of events.entries()) {
      scheduler.enqueue({ ...event, testOccurrence: index });
    }

    let regularTimerIndex = 0;
    let moonIndex = 0;
    let completedRegularCount = 0;

    for (let occurrence = 0; occurrence < cowCount; occurrence += 1) {
      if (moonPositions.has(occurrence)) {
        // A MOON at the head of the queue waits until every preceding regular
        // cow finishes. Finish that segment; its last completion starts MOON.
        for (let index = completedRegularCount; index < regulars.length; index += 1) {
          regulars[index].complete();
          regulars[index].completed = true;
        }
        completedRegularCount = regulars.length;

        assert.ok(moons[moonIndex], `MOON at occurrence ${occurrence} must start`);
        assert.equal(moons[moonIndex].occurrence, occurrence);
        assert.equal(scheduler.moonratStageActive, true);
        moons[moonIndex].complete();
        moonIndex += 1;
      } else {
        // Each regular cow must load, establish measured spacing, and let the
        // cadence timer release exactly the next FIFO item.
        const regular = regulars.find((entry) => entry.occurrence === occurrence);
        assert.ok(regular, `regular cow at occurrence ${occurrence} must start`);
        regular.ready(500);
        assert.equal(timers[regularTimerIndex].delay, 500);
        timers[regularTimerIndex].callback();
        regularTimerIndex += 1;
      }
    }

    // Any regular cows after the final MOON have also been spawned in FIFO order.
    for (let index = completedRegularCount; index < regulars.length; index += 1) {
      regulars[index].complete();
      regulars[index].completed = true;
    }

    const expectedCalls = events.map((event, index) => (
      event.moonwalk ? `moon:${index}` : `cow:${index}`
    ));
    assert.deepEqual(calls, expectedCalls, `all ${cowCount} occurrences retain FIFO order`);
    assert.equal(moons.length, moonPositions.size);
    assert.equal(scheduler.queuedCount, 0);
    assert.equal(scheduler.activeRegularCount, 0);
    assert.equal(scheduler.moonratStageActive, false);
  }

  // Test every possible single MOON position for every burst length from 1
  // through 32. This validates N as a variable, not a fixed eight-emote case.
  for (let cowCount = 1; cowCount <= 32; cowCount += 1) {
    for (let moonPosition = 0; moonPosition < cowCount; moonPosition += 1) {
      await assertBurstSurvivesMoonPositions(cowCount, new Set([moonPosition]));
    }

    // Also exercise multiple independent chance wins in the same burst,
    // including adjacent MOON events and a MOON on the first/last occurrence.
    const multipleMoonPositions = new Set(
      Array.from({ length: cowCount }, (_, index) => index).filter(
        (index) => index === 0 || index === cowCount - 1 || index % 3 === 1,
      ),
    );
    if (multipleMoonPositions.size > 1) {
      await assertBurstSurvivesMoonPositions(cowCount, multipleMoonPositions);
    }
  }
});
