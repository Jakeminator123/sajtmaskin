import { getRuntimeEnvironment } from "@/lib/config";
import { getOpenClawSurfaceStatus } from "@/lib/openclaw/status";

export function isRosaAlinaTextAvailable(): boolean {
  return getRuntimeEnvironment() !== "production" && getOpenClawSurfaceStatus().surfaceEnabled;
}
