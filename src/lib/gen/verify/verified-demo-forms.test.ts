import { describe, expect, it } from "vitest";
import { findDemoMarkedFormLocations } from "./verified-demo-forms";

const QUOTE_PAGE = {
  path: "app/offert/page.tsx",
  language: "tsx",
  content: `"use client";
import { useState } from "react";
import { toast } from "sonner";

export default function Page() {
  const [sending, setSending] = useState(false);
  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSending(true);
    toast.success("Formuläret är inte kopplat ännu, så meddelandet skickades inte.");
    setSending(false);
  };
  return (
    <main>
      <section data-demo-only>
        <form onSubmit={submit}>
          <input name="message" />
          <button type="submit" disabled={sending}>Begär offert</button>
        </form>
      </section>
      <form data-demo-only="false" action="/api/real">
        <button type="submit">Skicka</button>
      </form>
    </main>
  );
}`,
};

describe("findDemoMarkedFormLocations (H02)", () => {
  it("finds a marked form whatever its submit handler does, and skips data-demo-only=\"false\"", () => {
    expect(findDemoMarkedFormLocations([QUOTE_PAGE])).toEqual(["app/offert/page.tsx:16:9"]);
  });

  it("ignores files without the marker", () => {
    expect(
      findDemoMarkedFormLocations([
        { path: "app/page.tsx", content: "export default function Page() { return <form />; }" },
      ]),
    ).toEqual([]);
  });
});
