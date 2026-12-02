"use client";

export function PasswordRequirements({
  id,
  password,
  minimumLength,
  requireNumber = false,
  requireSymbol = false,
}: {
  id: string;
  password: string;
  minimumLength: number;
  requireNumber?: boolean;
  requireSymbol?: boolean;
}) {
  const length = password.length;
  return (
    <ul id={id} className="space-y-1 text-sm">
      <li>Minst {minimumLength} tecken · {length >= minimumLength ? "Uppfyllt" : "Återstår"}</li>
      {requireNumber && <li>Minst en siffra · {/\p{N}/u.test(password) ? "Uppfyllt" : "Återstår"}</li>}
      {requireSymbol && <li>Minst ett specialtecken · {/[\p{P}\p{S}]/u.test(password) ? "Uppfyllt" : "Återstår"}</li>}
    </ul>
  );
}
