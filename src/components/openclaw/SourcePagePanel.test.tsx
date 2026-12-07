import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { SourcePagePanel, type SourcePagePanelHandle } from "./SourcePagePanel";

afterEach(() => vi.unstubAllGlobals());

it("keeps reading separate from a rights-approved image import and returns the chosen passage and source", async () => {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(Response.json({
      url: "https://example.com/atelier", title: "Ateljén",
      passages: ["Första stycket", "Valt stycke"],
      images: [{ url: "https://images.example/chair.png", alt: "Stol i ek" }],
    }))
    .mockResolvedValueOnce(Response.json({
      media: { id: 42, url: "https://blob.example/chair.png", filename: "chair.png", contentType: "image/png" },
    }));
  vi.stubGlobal("fetch", fetchMock);
  const onUse = vi.fn();
  render(<SourcePagePanel chatId="chat-owner" projectId="site-owner" onUse={onUse} />);
  fireEvent.click(screen.getByText("Läs en webbsida"));
  fireEvent.change(screen.getByLabelText("Publik URL"), { target: { value: "https://example.com/atelier" } });
  fireEvent.click(screen.getByRole("button", { name: "Läs sidan" }));
  await screen.findByText("Ateljén");
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(onUse).not.toHaveBeenCalled();

  fireEvent.change(screen.getByLabelText("Textstycke"), { target: { value: "Valt stycke" } });
  fireEvent.change(screen.getByLabelText("Bild"), { target: { value: "https://images.example/chair.png" } });
  expect((screen.getByRole("button", { name: "Använd i utkastet" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByLabelText("Jag får återanvända bilden"));
  fireEvent.click(screen.getByRole("button", { name: "Använd i utkastet" }));
  await waitFor(() => expect(onUse).toHaveBeenCalledWith({
    url: "https://example.com/atelier",
    requestedUrl: "https://example.com/atelier",
    passage: "Valt stycke",
    // The saved copy travels with the selection so a later build can embed it.
    image: {
      url: "https://images.example/chair.png", alt: "Stol i ek",
      saved: { url: "https://blob.example/chair.png", filename: "chair.png", mimeType: "image/png" },
    },
  }, expect.objectContaining({ id: "42", url: "https://blob.example/chair.png" })));
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(JSON.parse(fetchMock.mock.calls[1]?.[1].body)).toMatchObject({
    chatId: "chat-owner", projectId: "site-owner", mediaScope: "media-library", sourcePageUrl: "https://example.com/atelier", url: "https://images.example/chair.png",
  });
});

it("reads an address typed without https:// and remembers the normalized address", async () => {
  const fetchMock = vi.fn().mockResolvedValueOnce(Response.json({
    url: "https://www.aftonbladet.se/", title: "Aftonbladet", passages: ["Senaste nytt"], images: [],
  }));
  vi.stubGlobal("fetch", fetchMock);
  const onUse = vi.fn();
  render(<SourcePagePanel onUse={onUse} />);
  fireEvent.click(screen.getByText("Läs en webbsida"));
  const input = screen.getByLabelText("Publik URL") as HTMLInputElement;
  // type="url" makes a browser refuse `aftonbladet.se` inside a form and marks it invalid.
  expect(input.type).toBe("text");
  expect(input.inputMode).toBe("url");
  fireEvent.change(input, { target: { value: " AFTONBLADET.SE " } });
  fireEvent.click(screen.getByRole("button", { name: "Läs sidan" }));
  await screen.findByText("Aftonbladet");

  expect(JSON.parse(fetchMock.mock.calls[0]?.[1].body)).toEqual({ url: "https://aftonbladet.se/" });
  expect(input.value).toBe("https://aftonbladet.se/");
  fireEvent.change(screen.getByLabelText("Textstycke"), { target: { value: "Senaste nytt" } });
  fireEvent.click(screen.getByRole("button", { name: "Använd i utkastet" }));
  expect(onUse).toHaveBeenCalledWith(
    expect.objectContaining({ url: "https://www.aftonbladet.se/", requestedUrl: "https://aftonbladet.se/" }),
    undefined,
  );
});

it("H29: the composer variant stays hidden until open() and moves focus to the address", async () => {
  const panel = createRef<SourcePagePanelHandle>();
  const { container } = render(<SourcePagePanel ref={panel} variant="composer" onUse={vi.fn()} />);
  const details = container.querySelector("details") as HTMLDetailsElement;
  expect(details.open).toBe(false);
  // Stängd panel tar ingen plats i komposern.
  expect(details.className).toContain("[&:not([open])]:hidden");

  act(() => panel.current?.open());
  expect(details.open).toBe(true);
  await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Publik URL")));
  // Rubriken stänger den igen.
  expect(screen.getByText("Läs en webbsida").closest("summary")?.textContent).toContain("Stäng");
});

it.each(["javascript:alert(1)", "ftp://aftonbladet.se", "user:pw@aftonbladet.se"])(
  "explains instead of calling the server for %s",
  async (address) => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    render(<SourcePagePanel onUse={vi.fn()} />);
    fireEvent.click(screen.getByText("Läs en webbsida"));
    fireEvent.change(screen.getByLabelText("Publik URL"), { target: { value: address } });
    fireEvent.click(screen.getByRole("button", { name: "Läs sidan" }));

    expect((await screen.findByRole("alert")).textContent).toContain("aftonbladet.se");
    expect(fetchMock).not.toHaveBeenCalled();
  },
);
