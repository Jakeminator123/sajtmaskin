import type { SVGAttributes } from "react";

interface QRCodeSvgStubProps extends SVGAttributes<SVGSVGElement> {
  value: string;
  size?: number;
  level?: "L" | "M" | "Q" | "H";
  marginSize?: number;
  title?: string;
  bgColor?: string;
  fgColor?: string;
}

/** Inert stub: återger propsen som attribut. Själva QR-kodningen testas inte här. */
export function QRCodeSVG({
  value, size = 128, level, marginSize, title, bgColor, fgColor, ...rest
}: QRCodeSvgStubProps) {
  return (
    <svg
      data-testid="qr-code"
      data-value={value}
      data-level={level}
      data-margin={marginSize}
      data-bg={bgColor}
      data-fg={fgColor}
      width={size}
      height={size}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
    </svg>
  );
}
