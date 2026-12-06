"use client";

import { QRCodeSVG } from "qrcode.react";

interface QrCodeProps {
  /** The exact link or text the code holds. Use an absolute https:// URL for links. */
  value: string;
  /** Where the code leads, e.g. "Skanna för att öppna menyn". Caption and accessible name. */
  label: string;
  /** Rendered size in CSS pixels. Keep it at 160 or more so cameras can read it. */
  size?: number;
  /** Show a URL value as a link under the code, for visitors who cannot scan. */
  showLink?: boolean;
  className?: string;
}

function isHttpUrl(value: string): boolean {
  return /^https?:\/\//iu.test(value);
}

export function QrCode({ value, label, size = 192, showLink = true, className }: QrCodeProps) {
  const link = showLink && isHttpUrl(value);
  return (
    <figure className={["inline-flex flex-col items-center gap-3", className].filter(Boolean).join(" ")}>
      {/* White plate and black modules in both themes: cameras need the contrast. */}
      <div className="rounded-xl bg-white p-4 shadow-sm ring-1 ring-black/5">
        <QRCodeSVG
          value={value}
          size={Math.max(size, 160)}
          level="M"
          marginSize={0}
          bgColor="#ffffff"
          fgColor="#000000"
          title={label}
          role="img"
          aria-label={label}
        />
      </div>
      <figcaption className="max-w-[16rem] text-center text-sm text-muted-foreground">
        {label}
        {link ? (
          <a
            href={value}
            className="mt-1 block break-all font-medium text-foreground underline underline-offset-4"
          >
            {value.replace(/^https?:\/\//iu, "")}
          </a>
        ) : null}
      </figcaption>
    </figure>
  );
}
