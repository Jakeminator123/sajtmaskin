import { hostedAlina } from "@/lib/avatar/alina-hosted";
import { isRosaAlinaTextAvailable } from "@/lib/openclaw/alina-rosa-availability";

export async function demoAlinaAccess() {
  const voice = Boolean(hostedAlina());
  const text = isRosaAlinaTextAvailable();
  if (process.env.VERCEL_ENV === "production" || (!voice && !text)) return { voice: false, text: false };
  const { getAdminUserForPage } = await import("@/lib/auth/admin");
  const { ok } = await getAdminUserForPage();
  return { voice: ok && voice, text: ok && text };
}

export async function canTalkToDemoAlina() {
  return (await demoAlinaAccess()).voice;
}
