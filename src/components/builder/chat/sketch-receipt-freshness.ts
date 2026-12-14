"use client";

/**
 * N4 on #2263: does a sketch receipt describe the version the builder shows?
 *
 * The receipt's `basis` names the version and the files it checked (stamped by
 * the version writer). The shown version's `files_revision` comes from the
 * versions list, which the builder polls, so an accepted repair or a customer
 * edit on the same version turns the card stale without a reload.
 * - same version and revision: current, without a request;
 * - otherwise the shown version's files are read once per (version, revision)
 *   and hashed like the server (`sketchPartsBasisText`): equal means only the
 *   effect list changed (the effect switch), so the parts' and effects'
 *   outcomes still hold; anything else is stale;
 * - no basis (a receipt from before N4), no shown version or a failed read: unknown.
 */

import { useEffect, useState } from "react";
import { engineChatBaseUrl } from "@/lib/api/engine-chats-path";
import { sketchPartsBasisText, type SketchBuildReceiptV1 } from "@/lib/gen/verify/sketch-receipt";
import type { SketchReceiptFreshness } from "./SketchReceiptCard";

type FilesRead = { filesRevision: string | null; partsDigest: string } | null;

/** One read per (chat, version, revision): a revision names fixed files, so the result never goes stale. */
const reads = new Map<string, Promise<FilesRead>>();

/** @internal */
export function resetSketchReceiptFreshnessForTests(): void {
  reads.clear();
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function fetchShownFiles(chatId: string, versionId: string): Promise<FilesRead> {
  try {
    const response = await fetch(`${engineChatBaseUrl(chatId)}/files?versionId=${encodeURIComponent(versionId)}`, { cache: "no-store" });
    const data = (await response.json().catch(() => null)) as { files?: { name?: unknown; content?: unknown }[]; filesRevision?: unknown } | null;
    if (!response.ok || !Array.isArray(data?.files)) return null;
    const files = data.files.flatMap((file) => (typeof file?.name === "string" && typeof file.content === "string"
      ? [{ path: file.name, content: file.content }] : []));
    return {
      filesRevision: typeof data.filesRevision === "string" ? data.filesRevision : null,
      partsDigest: await sha256Hex(sketchPartsBasisText(files)),
    };
  } catch {
    return null;
  }
}

function readShownFiles(chatId: string, versionId: string, filesRevision: string | null): Promise<FilesRead> {
  // Without a known revision the read is not kept: the same version may change in place.
  if (!filesRevision) return fetchShownFiles(chatId, versionId);
  const key = `${chatId}:${versionId}:${filesRevision}`;
  const cached = reads.get(key);
  if (cached) return cached;
  const pending = fetchShownFiles(chatId, versionId).then((read) => {
    // A failed read, or files that moved on since the list said this revision, is not kept.
    if (!read || read.filesRevision !== filesRevision) reads.delete(key);
    return read;
  });
  reads.set(key, pending);
  return pending;
}

export function sketchReceiptFreshnessNow(
  receipt: SketchBuildReceiptV1, shown: { chatId: string | null; versionId: string | null; filesRevision: string | null },
): SketchReceiptFreshness | null {
  const basis = receipt.basis;
  if (!basis || !shown.chatId || !shown.versionId) return "unknown";
  if (basis.versionId === shown.versionId && shown.filesRevision && basis.filesRevision === shown.filesRevision) return "current";
  return null;
}

export function useSketchReceiptFreshness(
  receipt: SketchBuildReceiptV1 | null,
  shown: { chatId: string | null; versionId: string | null; filesRevision: string | null },
): SketchReceiptFreshness {
  const settled = receipt ? sketchReceiptFreshnessNow(receipt, shown) : "unknown";
  const basis = receipt?.basis;
  const key = settled === null && basis ? `${shown.chatId}:${shown.versionId}:${shown.filesRevision ?? ""}:${basis.partsDigest}:${basis.filesRevision}:${basis.versionId}` : null;
  const [result, setResult] = useState<{ key: string; freshness: SketchReceiptFreshness } | null>(null);

  useEffect(() => {
    if (!key || !basis || !shown.chatId || !shown.versionId) return;
    let live = true;
    void readShownFiles(shown.chatId, shown.versionId, shown.filesRevision).then((read) => {
      if (!live) return;
      const freshness: SketchReceiptFreshness = !read ? "unknown"
        : (basis.versionId === shown.versionId && read.filesRevision === basis.filesRevision) || read.partsDigest === basis.partsDigest
          ? "current" : "stale";
      setResult({ key, freshness });
    });
    return () => {
      live = false;
    };
    // `key` carries every input the read and the comparison use.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  if (settled) return settled;
  return result?.key === key ? result.freshness : "checking";
}
