/**
 * Did the quality gate refuse the code itself? A failed check counts only
 * when it is neither advisory nor our tooling's. The preview host marks its
 * tooling failures `repairable: false`, but a failed install only that way
 * when the disk is full. Its own install classification
 * (`classifyInstallFailure` in `preview-host/src/runtime/package-install.js`)
 * knows more: our timeout, the network, memory, a killed process and an
 * install that wrote nothing are ours too, so such an install row gives no
 * verdict on the code (samordnarens beslut 2026-12-14, review of #2246, N1).
 *
 * Pure and dependency-free, so the server-verify repair lane and the repair
 * route read a refusal the same way.
 */

export type ToolingInstallFailureKind =
  | "timeout"
  | "network"
  | "out_of_memory"
  | "killed_by_signal"
  | "no_output";

type GateResultRow = {
  check: string;
  passed: boolean;
  advisory?: boolean;
  repairable?: boolean;
  exitCode?: number | null;
  output?: string | null;
};

/**
 * The host's reason in its thrown install error, which is what reaches the
 * verify row: `<command> failed with exit code <n> (<reason>[ after <reason>])`.
 * The first reason is the attempt that decided the outcome.
 */
const HOST_INSTALL_REASON = /failed with exit code \S+ \(([a-z_]+)(?::[A-Za-z0-9]+)?(?: after [^)]*)?\)/;

/** `sh` reports a signal-killed npm as its own exit 128 + signal number. */
const SHELL_SIGNAL_EXIT_CODES = new Set([130, 134, 137, 139, 143]);

const TOOLING_REASONS = new Set<string>(["timeout", "network", "out_of_memory", "killed_by_signal", "no_output"]);

/**
 * The tooling kind of a failed `install` row, or null when the row is not an
 * install or the install failed on the code (a missing package, a version or
 * peer conflict, anything unrecognised). The host's reason decides when it is
 * there; otherwise the raw output is read in the host's order.
 */
export function toolingInstallFailureKind(result: GateResultRow): ToolingInstallFailureKind | null {
  if (result.check !== "install" || result.passed) return null;
  const text = typeof result.output === "string" ? result.output : "";
  const hostReason = HOST_INSTALL_REASON.exec(text)?.[1];
  if (hostReason) {
    return TOOLING_REASONS.has(hostReason) ? (hostReason as ToolingInstallFailureKind) : null;
  }
  const exitCode = typeof result.exitCode === "number" ? result.exitCode : null;
  // Same order as the host: our own timeout first (its text says «killed»),
  // a full disk is the host's `repairable: false` already, an explicit OOM
  // before the signal, and a missing package or a peer conflict before the
  // network (npm's 404 output carries the registry URL).
  if (exitCode === 124 || /\btimed out after \d+s and was killed\b/i.test(text)) return "timeout";
  if (/ENOSPC|no space left on device|insufficient space|still out of space/i.test(text)) return null;
  if (/heap out of memory|out of memory|oom-kill|Killed process/i.test(text)) return "out_of_memory";
  if (exitCode !== null && SHELL_SIGNAL_EXIT_CODES.has(exitCode)) return "killed_by_signal";
  if (/\bETARGET\b|\bE404\b|No matching version|is not in this registry/i.test(text)) return null;
  if (/ERESOLVE|unable to resolve dependency tree|peer dependency/i.test(text)) return null;
  if (
    /ETIMEDOUT|ENOTFOUND|ECONNRESET|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|EPIPE|ERR_SOCKET|EAI_AGAIN|socket hang up|npm error network/i.test(
      text,
    )
  ) {
    return "network";
  }
  if (!text.trim() || /No install output captured/i.test(text)) return "no_output";
  return null;
}

/** True when the gate ran and a failed check says the code is at fault. */
export function qualityGateRefusedCode(results: readonly GateResultRow[] | null | undefined): boolean {
  return (
    results?.some(
      (result) =>
        !result.passed &&
        result.advisory !== true &&
        result.repairable !== false &&
        toolingInstallFailureKind(result) === null,
    ) === true
  );
}

/**
 * D04: the gate failed, and only on our side. Every failed check is our
 * tooling's or configuration's (`repairable: false`) or an install that
 * failed on our tooling (`toolingInstallFailureKind`, SM-224). `installTooling`
 * says one of them is such an install, which the customer's code can bring
 * about (the reason the guard on our cost journals, PR E). Null when nothing failed or a failed
 * check says the code is at fault. One reading for the gate path
 * (`qualityGateStopVerdict`) and the server-verify repair lane (SM-226).
 */
export function gateFailedOnlyOnOurTooling(
  results: readonly GateResultRow[] | null | undefined,
): { installTooling: boolean } | null {
  const failing = results?.filter((result) => !result.passed) ?? [];
  if (failing.length === 0) return null;
  const installTooling = failing.filter((result) => toolingInstallFailureKind(result) !== null);
  if (!failing.every((result) => result.repairable === false || installTooling.includes(result))) return null;
  return { installTooling: installTooling.length > 0 };
}
