import Image from "next/image";

/** Alinas stillbild. Ligger utanför avatarens spärrade mapp, så den syns även utan röst. */
export const ALINA_PORTRAIT_SRC = "/images/alina-portratt.webp";

/** Alina's face. Decorative: her name stands next to it. */
export function AlinaPortrait({ size = "sm" }: { size?: "sm" | "lg" }) {
  const px = size === "lg" ? 72 : 36;
  return (
    <span
      aria-hidden="true"
      className={`inline-block shrink-0 overflow-hidden rounded-full bg-linear-to-b from-brand-teal/30 to-zinc-900 ring-2 ring-brand-teal/40 ${
        size === "lg" ? "size-18" : "size-9"
      }`}
    >
      <Image src={ALINA_PORTRAIT_SRC} alt="" width={px} height={px} className="size-full object-cover object-top" />
    </span>
  );
}
