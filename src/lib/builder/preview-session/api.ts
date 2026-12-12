import { engineChatBaseUrl } from "@/lib/api/engine-chats-path";
import type {
  PreviewHibernateApiJson,
  PreviewHeartbeatApiJson,
  PreviewStatusApiJson,
} from "@/lib/gen/preview/preview-contract";

/** Browser `fetch` mot preview-status; returnerar null vid natverksfel eller icke-ok svar. */
export async function fetchPreviewStatus(params: {
  chatId: string;
  versionId: string;
  previewSessionId?: string | null;
  signal?: AbortSignal;
}): Promise<PreviewStatusApiJson | null> {
  const q = new URLSearchParams({ versionId: params.versionId });
  if (params.previewSessionId?.trim()) {
    q.set("previewSessionId", params.previewSessionId.trim());
  }
  try {
    const res = await fetch(`${engineChatBaseUrl(params.chatId)}/preview-status?${q.toString()}`, {
      signal: params.signal,
    });
    const data = (await res.json()) as PreviewStatusApiJson;
    if (!res.ok || !data || data.ok !== true) return null;
    return data;
  } catch {
    return null;
  }
}

/**
 * Svar på ett heartbeat: HTTP-status (null vid nätverksfel) och parsad kropp
 * (null om den saknas). Statusen behövs för att glesa ut vid 429/503.
 */
export type PreviewHeartbeatResult = {
  status: number | null;
  data: PreviewHeartbeatApiJson | null;
};

/** Browser `fetch` mot preview-heartbeat; returnerar status och parsad kropp. */
export async function postPreviewHeartbeat(params: {
  chatId: string;
  versionId: string;
  previewSessionId: string;
  viewerId: string;
}): Promise<PreviewHeartbeatResult> {
  try {
    const res = await fetch(`${engineChatBaseUrl(params.chatId)}/preview-heartbeat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        versionId: params.versionId,
        previewSessionId: params.previewSessionId,
        viewerId: params.viewerId,
      }),
    });
    try {
      return { status: res.status, data: (await res.json()) as PreviewHeartbeatApiJson };
    } catch {
      return { status: res.status, data: null };
    }
  } catch {
    return { status: null, data: null };
  }
}

/** Browser `fetch` mot preview-hibernate; returnerar parsad kropp eller null. */
export async function postPreviewHibernate(params: {
  chatId: string;
  versionId: string;
  previewSessionId?: string | null;
  lifecycleToken: string | null;
  keepalive?: boolean;
}): Promise<PreviewHibernateApiJson | null> {
  try {
    const res = await fetch(`${engineChatBaseUrl(params.chatId)}/preview-hibernate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        versionId: params.versionId,
        lifecycleToken: params.lifecycleToken,
        ...(params.previewSessionId?.trim()
          ? { previewSessionId: params.previewSessionId.trim() }
          : {}),
      }),
      ...(params.keepalive ? { keepalive: true } : {}),
    });
    try {
      return (await res.json()) as PreviewHibernateApiJson;
    } catch {
      return null;
    }
  } catch {
    return null;
  }
}
