import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export async function isAppRunning(processName: string): Promise<boolean> {
  try {
    await execFileAsync("pgrep", ["-x", processName]);
    return true;
  } catch {
    return false;
  }
}

export async function stopApp(appName: string, processName: string, timeoutMs = 15000): Promise<void> {
  await execFileAsync("osascript", ["-e", `tell application \"${appName}\" to quit`]);

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!(await isAppRunning(processName))) {
      return;
    }
    await sleep(300);
  }

  throw new Error(`${appName} did not stop within ${timeoutMs}ms`);
}

export async function startApp(appName: string, processName: string, timeoutMs = 15000): Promise<void> {
  await execFileAsync("open", ["-a", appName]);

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await isAppRunning(processName)) {
      return;
    }
    await sleep(300);
  }

  throw new Error(`${appName} did not start within ${timeoutMs}ms`);
}
