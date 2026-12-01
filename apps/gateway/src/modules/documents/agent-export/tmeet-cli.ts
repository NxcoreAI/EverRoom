import { spawn } from "node:child_process";

/**
 * 网关侧 tmeet（腾讯会议 CLI）执行器。与 lark-cli 的差异（tmeet v1.1.0 实测）：
 * - 成功：stdout 输出 JSON（`--format json`），无 ok/data 信封——按命令不同可能
 *   是对象或数组，调用方自行取形。
 * - 失败：stderr 纯文本 `Error: <message>` + exit 1（非 JSON 信封）。
 * - 配置目录由 TMEET_CLI_CONFIG_DIR 指定（桌面注入，与授权侧同一目录），token
 *   由 CLI 自己加密落盘；本执行器不采集任何 token/secret。
 */
export interface TmeetCliConfig {
  executable: string;
  /** 与桌面授权侧一致的配置目录；缺省落到 CLI 默认 ~/.tmeet。 */
  configDirectory?: string | null;
}

export class TmeetCliError extends Error {
  readonly kind: "environment" | "auth_required" | "permission_missing" | "quota" | "timeout" | "cli";
  readonly detail: string;

  constructor(kind: TmeetCliError["kind"], detail: string) {
    super(`[tmeet:${kind}] ${detail}`);
    this.kind = kind;
    this.detail = detail;
  }
}

const OUTPUT_LIMIT = 16 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 120_000;

export interface TmeetRunResult {
  data: unknown;
}

export function runTmeetCli(
  config: TmeetCliConfig,
  arguments_: string[],
  options: { timeoutMs?: number } = {},
): Promise<TmeetRunResult> {
  return runTmeetCliRaw(config, arguments_, options).then(({ stdout }) => ({
    data: stdout.trim() ? safeParse(stdout) : null,
  }));
}

export interface TmeetRawRunResult {
  stdout: string;
  stderr: string;
}

/** 不解析 JSON，返回原始 stdout/stderr（auth status 等非 JSON 输出的命令用）。 */
export function runTmeetCliRaw(
  config: TmeetCliConfig,
  arguments_: string[],
  options: { timeoutMs?: number } = {},
): Promise<TmeetRawRunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(config.executable, [...arguments_, "--format", "json"], {
      env: {
        ...process.env,
        NO_COLOR: "1",
        ...(config.configDirectory ? { TMEET_CLI_CONFIG_DIR: config.configDirectory } : {}),
      },
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let bytes = 0;
    let settled = false;

    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve({ stdout, stderr });
    };

    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      finish(new TmeetCliError("timeout", `tmeet 命令超时：${arguments_.slice(0, 3).join(" ")}`));
    }, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);

    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      bytes += Buffer.byteLength(chunk);
      if (bytes > OUTPUT_LIMIT) {
        child.kill("SIGTERM");
        finish(new TmeetCliError("cli", "tmeet 输出超过上限"));
        return;
      }
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk: string) => {
      bytes += Buffer.byteLength(chunk);
      if (bytes > OUTPUT_LIMIT) {
        child.kill("SIGTERM");
        finish(new TmeetCliError("cli", "tmeet 输出超过上限"));
        return;
      }
      stderr += chunk;
    });
    child.once("error", (error) => {
      finish(new TmeetCliError("environment", `无法启动 tmeet（${String(error.message)}）`));
    });
    child.once("close", (code) => {
      if (code === 0) {
        finish();
        return;
      }
      finish(tmeetErrorFromText(stderr.trim() || stdout.trim(), code));
    });
  });
}

function safeParse(stdout: string): unknown {
  const trimmed = stdout.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return null;
  }
}

export interface TmeetAuthStatus {
  userAuthorized: boolean;
  userName: string | null;
}

/**
 * `tmeet auth status` 的防御性解析。实测（v1.1.0）`--format json` 对 auth status
 * 无效，**永远输出纯文本**：未登录 `Not logged in. Please use 'tmeet auth login'…`，
 * 已登录 `Logged in\n  OpenId:  cli_x\n  UserName:  张三\n  AccessToken:  valid (…)`。
 * 与桌面 TmeetAuthRunner.parseTmeetAuthStatus 同判定（两处共用同一组真实样本测试）：
 * 显式 Logged in 标记 > JSON 对象 > "not logged in" 文案 > 其余按未授权。
 */
export async function tmeetAuthStatus(config: TmeetCliConfig): Promise<TmeetAuthStatus> {
  let outcome: TmeetRawRunResult;
  try {
    outcome = await runTmeetCliRaw(config, ["auth", "status"], { timeoutMs: 15_000 });
  } catch (error) {
    // exit≠0（配置目录为空等）：按未授权处理，而不是连接器故障。
    if (error instanceof TmeetCliError) {
      return { userAuthorized: false, userName: null };
    }
    throw error;
  }
  const stdout = outcome.stdout.trim();
  if (!stdout.startsWith("{")) {
    return parsePlainTextAuthStatus(stdout);
  }
  const parsed = safeParse(stdout);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { userAuthorized: false, userName: null };
  }
  const root = parsed as Record<string, unknown>;
  const data = root.data && typeof root.data === "object" && !Array.isArray(root.data)
    ? root.data as Record<string, unknown>
    : root;
  const explicit = [root.authorized, root.loggedIn, root.logged_in, data.authorized, data.loggedIn, data.logged_in]
    .find((value) => typeof value === "boolean") as boolean | undefined;
  const userName = [data.userName, data.user_name, data.username, data.nickname, data.name, data.displayName]
    .find((value) => typeof value === "string" && value.trim()) as string | undefined;
  return {
    userAuthorized: explicit ?? (userName !== undefined),
    userName: userName?.trim() ?? null,
  };
}

/** 纯文本 auth status：`Logged in` + `UserName:  张三`（兼容多空格 / 全角冒号）。 */
function parsePlainTextAuthStatus(text: string): TmeetAuthStatus {
  if (/^logged in\b/im.test(text)) {
    const match = /^\s*UserName\s*[:：]\s*(.+?)\s*$/im.exec(text);
    return { userAuthorized: true, userName: match?.[1]?.trim() || null };
  }
  return { userAuthorized: false, userName: null };
}

/** stderr 纯文本错误 → 分类。未登录 / 配置为空是最常见形态。 */
export function tmeetErrorFromText(text: string, code: number | null): TmeetCliError {
  const firstLine = text.split("\n").map((line) => line.trim()).find(Boolean) ?? "";
  const message = firstLine.replace(/^Error:\s*/i, "") || `tmeet 退出码 ${String(code)}`;
  if (/not logged in|user config is empty|auth login|unauthori[sz]ed|token.*(expired|invalid)|no.*credential/i.test(message)) {
    return new TmeetCliError("auth_required", message);
  }
  // 使用次数按天计（个人版 10 次/天，顶配 80 次/天）：用完要停下，别当普通错误重试。
  if (/500246|使用次数已达上限|次数已用完|usage (limit|quota)/i.test(message)) {
    return new TmeetCliError("quota", message);
  }
  if (/permission|forbidden|no permission|access denied/i.test(message)) {
    return new TmeetCliError("permission_missing", message);
  }
  if (/timed out|timeout/i.test(message)) {
    return new TmeetCliError("timeout", message);
  }
  return new TmeetCliError("cli", message);
}

/** 防御性取对象；非对象返回空对象。 */
export function objectOf(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** 防御性取字符串 / 有限数值转字符串；空白视为 null。 */
export function textOf(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed || null;
  }
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}
