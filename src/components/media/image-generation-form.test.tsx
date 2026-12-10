import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ImageGenerationForm } from "./image-generation-form";

const image = { id: "77", url: "https://x.public.blob.vercel-storage.com/bild.webp", filename: "bild.webp", mimeType: "image/webp" };

function imageFetch(post: () => Response = () => Response.json({ image, credits: 2 })) {
  return vi.fn(async (input: string, init?: RequestInit) => {
    if (input.startsWith("/api/media/upload?")) return Response.json({ success: true, projectId: "site-a", items: [] });
    if (init?.method === "POST") return post();
    return Response.json({ enabled: true, model: "gpt-image-2", quotes: { landscape: 1, portrait: 1, square: 2 } });
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("shows the price for the chosen format before ordering, then saves to the media library", async () => {
  const fetchMock = imageFetch();
  vi.stubGlobal("fetch", fetchMock);
  const onSaved = vi.fn();
  render(<ImageGenerationForm projectId="site-a" onSaved={onSaved} />);

  const order = await screen.findByRole("button", { name: "Skapa bild för 1 krediter" });
  expect(order.hasAttribute("disabled")).toBe(true);
  fireEvent.click(screen.getByRole("radio", { name: "Kvadrat · 2 krediter" }));
  expect(screen.getByText(/Pris: 2 krediter/)).toBeTruthy();
  expect(fetchMock.mock.calls.every(([, init]) => init?.method !== "POST")).toBe(true);

  fireEvent.change(screen.getByLabelText("Beskriv bilden"), { target: { value: "  Verkstad med verktyg " } });
  fireEvent.click(screen.getByRole("button", { name: "Skapa bild för 2 krediter" }));

  expect(await screen.findByText("Bilden har sparats i mediebiblioteket.")).toBeTruthy();
  const post = fetchMock.mock.calls.find(([, init]) => init?.method === "POST");
  expect(post?.[0]).toBe("/api/media/image-generations");
  expect(JSON.parse(String(post?.[1]?.body))).toMatchObject({
    projectId: "site-a", prompt: "Verkstad med verktyg", format: "square", maxCredits: 2,
  });
  expect(onSaved).toHaveBeenCalledExactlyOnceWith(image);
});

it("resolves the site from the chat and shows a refusal with the refund", async () => {
  const fetchMock = imageFetch(() => Response.json(
    { error: "OpenAI:s innehållskontroll nekade bilden. Krediterna har återförts." }, { status: 422 },
  ));
  vi.stubGlobal("fetch", fetchMock);
  render(<ImageGenerationForm chatId="chat-a" />);
  await screen.findByRole("button", { name: "Skapa bild för 1 krediter" });
  expect(fetchMock.mock.calls[0][0]).toBe("/api/media/upload?chatId=chat-a");
  expect(fetchMock.mock.calls[1][0]).toBe("/api/media/image-generations?projectId=site-a");

  fireEvent.change(screen.getByLabelText("Beskriv bilden"), { target: { value: "Något" } });
  fireEvent.click(screen.getByRole("button", { name: "Skapa bild för 1 krediter" }));
  expect((await screen.findByRole("alert")).textContent).toContain("Krediterna har återförts");
  // A settled refusal starts a fresh order, with an editable description.
  await waitFor(() => expect(screen.getByLabelText("Beskriv bilden").hasAttribute("disabled")).toBe(false));
});

it("repeats the same order ID after an uncertain failure", async () => {
  let calls = 0;
  const fetchMock = imageFetch(() => (++calls === 1
    ? Response.json({ error: "Bildgenereringen är tillfälligt otillgänglig." }, { status: 503 })
    : Response.json({ image, credits: 1 })));
  vi.stubGlobal("fetch", fetchMock);
  render(<ImageGenerationForm projectId="site-a" />);
  await screen.findByRole("button", { name: "Skapa bild för 1 krediter" });
  fireEvent.change(screen.getByLabelText("Beskriv bilden"), { target: { value: "Något" } });
  fireEvent.click(screen.getByRole("button", { name: "Skapa bild för 1 krediter" }));
  fireEvent.click(await screen.findByRole("button", { name: "Kontrollera samma beställning" }));
  await screen.findByText("Bilden har sparats i mediebiblioteket.");
  const ids = fetchMock.mock.calls.filter(([, init]) => init?.method === "POST")
    .map(([, init]) => JSON.parse(String(init?.body)).requestId);
  expect(ids).toHaveLength(2);
  expect(ids[0]).toBe(ids[1]);
});

it("says so when image generation is off", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ enabled: false, model: "gpt-image-2", quotes: { landscape: 1, portrait: 1, square: 2 } })));
  render(<ImageGenerationForm projectId="site-a" />);
  expect(await screen.findByText("Bildgenerering är inte aktiverad i den här miljön.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Skapa bild/ })).toBeNull();
});

it("fills in a proposal but orders nothing until the customer clicks (BILD 2)", async () => {
  const fetchMock = imageFetch();
  vi.stubGlobal("fetch", fetchMock);
  render(<ImageGenerationForm projectId="site-a" intent={{ prompt: "Tecknad trädgård", format: "portrait" }} />);
  const order = await screen.findByRole("button", { name: "Skapa bild för 1 krediter" });
  expect((screen.getByLabelText("Beskriv bilden") as HTMLTextAreaElement).value).toBe("Tecknad trädgård");
  expect(screen.getByRole("radio", { name: "Stående · 1 krediter" }).getAttribute("aria-checked")).toBe("true");
  expect(fetchMock.mock.calls.every(([, init]) => init?.method !== "POST")).toBe(true);
  fireEvent.click(order);
  await screen.findByText("Bilden har sparats i mediebiblioteket.");
  const post = fetchMock.mock.calls.find(([, init]) => init?.method === "POST");
  expect(JSON.parse(String(post?.[1]?.body))).toMatchObject({ prompt: "Tecknad trädgård", format: "portrait", maxCredits: 1 });
});
