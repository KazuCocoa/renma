import assert from "node:assert/strict";
import test from "node:test";
import { captureProcessOutput, captureStdout } from "./process-output.js";

test("stdout-only capture leaves stderr alone and restores stdout", async () => {
  const stdoutWrite = process.stdout.write;
  const stderrWrite = process.stderr.write;
  const result = await captureStdout(async () => {
    assert.equal(process.stderr.write, stderrWrite);
    process.stdout.write("first ");
    process.stdout.write(Buffer.from("second"));
    return 2;
  });
  assert.deepEqual(result, { code: 2, stdout: "first second" });
  assert.equal(process.stdout.write, stdoutWrite);
});

test("output capture restores both process streams after the action rejects", async () => {
  const stdoutWrite = process.stdout.write;
  const stderrWrite = process.stderr.write;
  const failure = new Error("test action failed");
  await assert.rejects(
    captureProcessOutput(async () => {
      process.stdout.write("partial output");
      process.stderr.write("partial error");
      await Promise.resolve();
      throw failure;
    }),
    (error) => error === failure,
  );
  assert.equal(process.stdout.write, stdoutWrite);
  assert.equal(process.stderr.write, stderrWrite);
});
