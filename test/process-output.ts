/** Capture one sequential test action and restore the original writer even on failure. */
export async function captureStdout(
  callback: () => Promise<number>,
): Promise<{ code: number; stdout: string }> {
  const stdoutWrite = process.stdout.write;
  let stdout = "";
  process.stdout.write = ((chunk: string | Uint8Array) => {
    stdout += chunk.toString();
    return true;
  }) as typeof process.stdout.write;
  try {
    return { code: await callback(), stdout };
  } finally {
    process.stdout.write = stdoutWrite;
  }
}

export async function captureProcessOutput(
  callback: () => Promise<number>,
): Promise<{ code: number; stdout: string; stderr: string }> {
  const stderrWrite = process.stderr.write;
  let stderr = "";
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderr += chunk.toString();
    return true;
  }) as typeof process.stderr.write;

  try {
    return { ...(await captureStdout(callback)), stderr };
  } finally {
    process.stderr.write = stderrWrite;
  }
}
