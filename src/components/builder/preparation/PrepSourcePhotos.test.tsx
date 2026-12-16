// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PrepSourcePhotos } from "./PrepSourcePhotos";
import { preparationBasisSchema } from "@/lib/builder/preparation/schema";
import { emptyPreparationBasis } from "@/lib/builder/preparation/use-preparation";

const photos = Array.from({ length: 7 }, (_, i) => ({
  url: `https://example.org/${i}.jpg`, sourceKey: String(i).repeat(64), alt: `Motiv ${i}`, recommended: i === 0,
}));
const pageUrl = "https://example.org/";
const url = "https://test.public.blob.vercel-storage.com/import.jpg";
const selected = { id: "8", url, sourceKey: photos[1].sourceKey };

function setup(id: number | string = "8") {
  const request = vi.fn().mockResolvedValueOnce(Response.json({ media: { id, url, storageType: "blob" } }));
  vi.stubGlobal("fetch", request);
  const props = {
    projectId: "proj", offers: [{ pageUrl, photos }], selected: [], disabled: false,
    onChange: vi.fn(), onBusyChange: vi.fn(), onPendingChange: vi.fn(),
  };
  const view = render(<PrepSourcePhotos {...props} />);
  expect(screen.queryByRole("img")).toBeNull();
  fireEvent.click(screen.getByText("Visa bilder (7)"));
  const boxes = screen.getAllByRole("checkbox") as HTMLInputElement[];
  screen.getAllByRole("img").forEach((img) => fireEvent.load(img));
  return { request, props, boxes, ...view };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("kopierar enbart godkända bilder till det öppna projektet", async () => {
  const { request, props, boxes, rerender } = setup();
  expect(screen.getByText(/Bild 1 · Alinas förslag/)).toBeTruthy();
  expect(boxes[0].checked).toBe(false);
  fireEvent.click(boxes[1]);
  expect(request).not.toHaveBeenCalled();
  expect(props.onPendingChange).toHaveBeenLastCalledWith(true);
  fireEvent.click(screen.getByText("Godkänn och använd (1)"));
  await waitFor(() => expect(props.onChange).toHaveBeenCalledExactlyOnceWith([selected]));
  expect(JSON.parse(request.mock.calls[0][1].body)).toMatchObject({
    projectId: "proj", sourcePageUrl: pageUrl, url: photos[1].url, requireHostedMedia: true,
  });
  expect(props.onBusyChange.mock.calls).toEqual([[true], [false]]);
  rerender(<PrepSourcePhotos {...props} selected={[selected]} offers={[]} />);
  fireEvent.click(screen.getByText("Ta bort från bygget"));
  expect(props.onChange).toHaveBeenLastCalledWith([]);
  expect(request).toHaveBeenCalledTimes(1);
});

it("visar större versioner först och kräver ett nytt val när storleken ändras", async () => {
  const { props, rerender, request } = setup();
  const larger = { url: "https://example.org/large.jpg", sourceKey: "b".repeat(64) };
  const offers = [{ pageUrl, photos: [{ ...photos[1], larger: [larger] }] }];
  rerender(<PrepSourcePhotos {...props} offers={offers} />);
  const img = screen.getByRole("img");
  expect(img.getAttribute("src")).toBe(larger.url);
  fireEvent.load(img);
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByText("Byt storlek"));
  expect(screen.getByText("Godkänn och använd (0)")).toBeTruthy();
  expect(screen.getByRole("img").getAttribute("src")).toBe(photos[1].url);
  expect(request).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Byt storlek"));
  fireEvent.error(screen.getByRole("img"));
  expect(screen.getByRole("img").getAttribute("src")).toBe(photos[1].url);
});

it.each([[1200, 800], [400, 1000]])("jämför originalets verkliga %i px med alternativets %i px innan val", (original, alternative) => {
  const { props, rerender, container } = setup();
  const base = { ...photos[0], sourceKey: "c".repeat(64), url: "https://example.org/base.jpg" };
  const other = { sourceKey: "d".repeat(64), url: "https://example.org/other.jpg" };
  const offers = [{ pageUrl, photos: [{ ...base, larger: [other] }] }];
  rerender(<PrepSourcePhotos {...props} offers={offers} />);
  const measure = (url: string, width: number) => {
    const img = container.querySelector(`img[src="${url}"]`)!;
    Object.defineProperties(img, { naturalWidth: { value: width }, naturalHeight: { value: width / 2 } });
    fireEvent.load(img);
  };
  measure(other.url, alternative);
  expect((screen.getByRole("checkbox") as HTMLInputElement).disabled).toBe(true);
  measure(base.url, original);
  expect(screen.getByRole("img").getAttribute("src")).toBe(original > alternative ? base.url : other.url);
  expect((screen.getByRole("checkbox") as HTMLInputElement).disabled).toBe(false);
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByText("Byt storlek"));
  expect(screen.getByRole("img").getAttribute("src")).toBe(original > alternative ? other.url : base.url);
  expect(screen.getByText("Godkänn och använd (0)")).toBeTruthy();
});

it("väljer, byter och avmarkerar huvudbild utan att ändra galleriordning eller skapa nya kopior", () => {
  const { props, rerender, request } = setup();
  const another = { id: "9", url: url + "2", sourceKey: photos[2].sourceKey };
  const chosen = [selected, another];
  const show = (items: typeof chosen) => rerender(<PrepSourcePhotos {...props} selected={items} />);
  show(chosen);
  fireEvent.click(screen.getByRole("radio", { name: "Huvudbild 2" }));
  const updated = props.onChange.mock.calls[0][0];
  expect(updated).toEqual([selected, { ...another, hero: true }]);
  const basis = { ...emptyPreparationBasis(), sourcePhotos: updated };
  expect(preparationBasisSchema.parse(basis).sourcePhotos).toEqual(updated);
  expect(preparationBasisSchema.safeParse({ ...basis, sourcePhotos: chosen.map(p => ({ ...p, hero: true })) }).success).toBe(false);
  show(updated);
  fireEvent.click(screen.getByRole("radio", { name: "Huvudbild 1" }));
  expect(props.onChange).toHaveBeenLastCalledWith([{ ...selected, hero: true }, another]);
  fireEvent.click(screen.getByRole("radio", { name: "Låt byggaren välja" }));
  expect(props.onChange).toHaveBeenLastCalledWith(chosen);
  fireEvent.click(screen.getByRole("button", { name: "Ta bort bild 2 från bygget" }));
  expect(props.onChange).toHaveBeenLastCalledWith([selected]);
  expect(request).not.toHaveBeenCalled();
});

it("bevarar ett stort int8-id från importen i det sparade underlaget", async () => {
  const id = "9007199254740993";
  const { props, boxes } = setup(id);
  fireEvent.click(boxes[1]);
  fireEvent.click(screen.getByText("Godkänn och använd (1)"));
  await waitFor(() => expect(props.onChange).toHaveBeenCalledOnce());
  const sourcePhotos = props.onChange.mock.calls[0][0];
  const basis = preparationBasisSchema.parse({ ...emptyPreparationBasis(), sourcePhotos });
  expect(basis.sourcePhotos).toEqual([{ ...selected, id }]);
});

it("bevarar numeriska id:n i äldre utkast och avvisar dubbletter och ogiltiga id:n", () => {
  const old = { ...selected, id: 8 };
  const basis = { ...emptyPreparationBasis(), sourcePhotos: [old] };
  expect(preparationBasisSchema.parse(basis).sourcePhotos).toEqual([old]);
  const duplicate = { ...selected, url: url + "2", sourceKey: photos[0].sourceKey };
  expect(preparationBasisSchema.safeParse({ ...basis, sourcePhotos: [old, duplicate] }).success).toBe(false);
  for (const id of ["9223372036854775808", "08", -1, 1.5, 2 ** 53]) {
    expect(preparationBasisSchema.safeParse({ ...basis, sourcePhotos: [{ ...selected, id }] }).success).toBe(false);
  }
});

it("begränsar antalet och behåller den lyckade kopian när nästa bild misslyckas", async () => {
  const { request, props, boxes } = setup(8);
  boxes.slice(1).forEach((box) => fireEvent.click(box));
  expect(boxes[0].disabled).toBe(true);
  request.mockResolvedValueOnce(Response.json({ error: "För stor bild" }, { status: 413 }));
  fireEvent.click(screen.getByText("Godkänn och använd (6)"));
  expect((await screen.findByRole("alert")).textContent).toBe("För stor bild");
  expect(props.onChange).toHaveBeenCalledExactlyOnceWith([selected]);
  expect(props.onPendingChange).toHaveBeenLastCalledWith(true);
});
