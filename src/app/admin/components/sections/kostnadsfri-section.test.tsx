import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAdminResource } from "../../lib/use-admin-resource";
import type { KostnadsfriAdminPayload } from "../types";
import { EMPTY_QUICK_STATS } from "@/lib/kostnadsfri/analytics-paths";
import { KostnadsfriSection } from "./kostnadsfri-section";

vi.mock("../../lib/use-admin-resource", () => ({ useAdminResource: vi.fn() }));

const checkedAt = "2026-10-04T00:00:00.000Z";
function payload(): KostnadsfriAdminPayload {
  return {
    days: 90,
    configured: true,
    truncated: false,
    registry: { available: true, complete: true, checkedAt, returned: 2 },
    analytics: { available: true, complete: true, windowDays: 90, checkedAt },
    generationStatus: { available: true, checkedAt },
    mailStats: {
      available: true,
      total: 0,
      accepted: 0,
      delivered: 0,
      replied: 0,
      byVariant: [
        { variant: "text", total: 0, accepted: 0, firstAccepted: 0, delivered: 0, replied: 0 },
      ],
    },
    pages: ["Historik AB", "Nytt AB"].map((companyName, index) => ({
      slug: index ? "nytt-ab" : "historik-ab",
      companyName,
      industry: index ? "IT – AI/Data" : null,
      website: null,
      contactEmail: null,
      contactName: null,
      status: "active",
      createdAt: checkedAt,
      expiresAt: null,
      consumedAt: null,
      sentAt: checkedAt,
      source: "render-mail-flow:text",
      mailType: "text",
      quickBuilder: index ? { activated: true, completedEdits: 2, mailMessageId: "a".repeat(32) }
        : { activated: false, completedEdits: 0, mailMessageId: null },
      generation: { state: "succeeded", completedAt: checkedAt, siteId: `site_${index}` },
    })),
    stats: [
      {
        slug: "nytt-ab",
        visits: 1,
        uniqueVisitors: 1,
        verified: 1,
        wizardDone: 1,
        authShown: 1,
        started: 1,
        quick: { views: 2, accounts: 1, downloads: 0, requests: 1, edits: 1, errors: 0 },
        quickByMail: {
          confirmed: { ...EMPTY_QUICK_STATS },
          reported: { ...EMPTY_QUICK_STATS, views: 1 },
          unattributed: { views: 1, accounts: 1, downloads: 0, requests: 1, edits: 1, errors: 0 },
        },
        firstSeen: checkedAt,
        lastSeen: checkedAt,
      },
    ],
    recent: [],
  };
}

let data: KostnadsfriAdminPayload;
beforeEach(() => {
  data = payload();
  vi.mocked(useAdminResource).mockImplementation(() => ({
    data,
    loading: false,
    error: null,
    status: 200,
    reload: vi.fn(),
  }));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("KostnadsfriSection data-quality regressions", () => {
  it("expires the evidence while the same admin response is still on screen", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(checkedAt));
    const view = render(<KostnadsfriSection />);
    const replyCard = () => screen.getByText("Matchade svar").closest("[data-slot='card']");
    expect(replyCard()?.textContent).toContain("—");
    data.mailboxFeedback = {
      mailboxes: [{ mailbox: "mikael@sajtmaskin.se", hasAcceptedMail: true, checked_at: checkedAt }],
      counts: {}, recent: [],
    };
    view.rerender(<KostnadsfriSection />);
    expect(replyCard()?.textContent).toContain("0");
    act(() => vi.advanceTimersByTime(15 * 60_000 - 1));
    expect(replyCard()?.textContent).toContain("0");
    act(() => vi.advanceTimersByTime(1));
    expect(replyCard()?.textContent).toContain("—");
    expect(screen.getByText(/Inkorgskontrollen är försenad/)).toBeTruthy();
    data.mailboxFeedback.mailboxes[0].checked_at = new Date(Date.now()).toISOString();
    view.rerender(<KostnadsfriSection />);
    expect(replyCard()?.textContent).toContain("0");
    expect(screen.queryByText(/Inkorgskontrollen är försenad/)).toBeNull();
  });

  it("keeps global zeros unknown until every historical sender is covered", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(checkedAt));
    data.mailStats.accepted = 2;
    data.mailStats.replied = 1;
    const formerSender = { mailbox: "tidigare@example.test", hasAcceptedMail: true, checked_at: null as string | null };
    data.mailboxFeedback = {
      mailboxes: [
        formerSender,
        { mailbox: "nuvarande@example.test", hasAcceptedMail: true, checked_at: checkedAt },
        { mailbox: "oanvand@example.test", hasAcceptedMail: false, checked_at: "2020-01-01T00:00:00Z" },
      ],
      counts: {}, recent: [],
    };
    const view = render(<KostnadsfriSection />);
    const card = (label: string) => screen.getByText(label).closest("[data-slot='card']")?.textContent;
    expect(card("Accepterade av SMTP")).toContain("2");
    expect(card("Matchade svar")).toContain("1");
    expect(card("Autosvar")).toContain("—");
    expect(screen.getByText(/tidigare@example\.test · Ingen slutförd kontroll/)).toBeTruthy();
    formerSender.checked_at = checkedAt;
    view.rerender(<KostnadsfriSection />);
    expect(card("Autosvar")).toContain("0");
    expect(screen.queryByText(/Kontroll saknas/)).toBeNull();
  });
  it("does not present historical generations as a ratio of mail-event companies", () => {
    render(<KostnadsfriSection />);
    expect(screen.queryAllByText("av 0 accepterade första mejl")).toHaveLength(0);
    expect(
      screen.getByText(/Genereringarna gäller visat företagsregister, inklusive historik/),
    ).toBeTruthy();
  });

  it("shows industry, marks missing values and includes industry in register search", () => {
    render(<KostnadsfriSection />);
    const table = within(screen.getAllByRole("table")[0]);
    expect(table.getByRole("columnheader", { name: "Bransch" })).toBeTruthy();
    expect(table.getByText("IT – AI/Data")).toBeTruthy();
    expect(table.getByText("Ej angiven")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Sök i registret"), {
      target: { value: "ai/data" },
    });

    expect(table.getByText("Nytt AB")).toBeTruthy();
    expect(table.queryByText("Historik AB")).toBeNull();
  });

  it("shows the client-reported wizard and login steps before the builder handoff", () => {
    data = {
      ...data,
      recent: (["wizard", "konto", "skapad"] as const).map((event) => ({
        slug: "nytt-ab",
        event,
        mail: null,
        at: checkedAt,
        userEmail: null,
        userId: null,
        sessionId: null,
        ipAddress: null,
        userAgent: null,
      })),
    };
    render(<KostnadsfriSection />);
    const headers = within(screen.getAllByRole("table")[0])
      .getAllByRole("columnheader")
      .map((header) => header.textContent);
    expect(headers.slice(headers.indexOf("Rätt lösenord"), headers.indexOf("Senast"))).toEqual([
      "Rätt lösenord",
      "Wizard klar",
      "Inloggning",
      "Till buildern",
    ]);
    const recent = within(screen.getAllByRole("table")[1]);
    expect(recent.getByText("Klar med wizarden")).toBeTruthy();
    expect(recent.getByText("Fick inloggningsrutan")).toBeTruthy();
    expect(recent.getByText("Skickades till buildern")).toBeTruthy();
  });

  it("shows quick activity per company and keeps older invitations at zero", () => {
    data.stats[0].visits = 0;
    render(<KostnadsfriSection />);
    const table = within(screen.getAllByRole("table")[0]);
    expect(table.getByRole("columnheader", { name: "Snabbspår" })).toBeTruthy();
    expect(within(table.getByRole("row", { name: /Historik AB/ })).getByText("Händelser (0)")).toBeTruthy();
    const current = within(table.getByRole("row", { name: /Nytt AB/ }));
    expect(current.getByText("Händelser (5)")).toBeTruthy();
    expect(current.getByText("Visningar").nextElementSibling?.textContent).toBe("2");
    expect(current.getByText("Sparade textändringar").nextElementSibling?.textContent).toBe("1");
    expect(screen.getByText("Länkar med besök").parentElement?.nextElementSibling?.textContent).toBe("0");
  });

  it("distinguishes completed builder versions from text edits, earlier companies and unknown data", () => {
    data.pages.push({ ...data.pages[0], slug: "okant-ab", companyName: "Okänt AB", quickBuilder: null });
    data.pages.push({
      ...data.pages[0],
      slug: "grund-ab",
      companyName: "Grund AB",
      quickBuilder: { activated: true, completedEdits: 0, mailMessageId: null },
    });
    render(<KostnadsfriSection />);
    const table = within(screen.getAllByRole("table")[0]);
    const current = within(table.getByRole("row", { name: /Nytt AB/ }));
    expect(current.getByText("Aktiverat · 2 kodändringar")).toBeTruthy();
    expect(current.getByText("Byggd")).toBeTruthy();
    expect(current.getByText(`Mejlkvitto ${"a".repeat(32)}`)).toBeTruthy();
    expect(within(table.getByRole("row", { name: /Grund AB/ })).getByText("Grundversion sparad")).toBeTruthy();
    const history = within(table.getByRole("row", { name: /Historik AB/ }));
    expect(history.getByText("Ej aktiverat")).toBeTruthy();
    expect(history.getByText("Genererad")).toBeTruthy();
    expect(within(table.getByRole("row", { name: /Okänt AB/ })).getByText("Uppgift saknas")).toBeTruthy();
    expect(screen.getByText(/Uppgifter saknas för 1 företag/)).toBeTruthy();
  });

  it("splits the quick path into base versions, first real build and changed again", () => {
    data.pages.push({
      ...data.pages[0],
      slug: "grund-ab",
      companyName: "Grund AB",
      quickBuilder: { activated: true, completedEdits: 0, mailMessageId: null },
    });
    data.pages.push({
      ...data.pages[0],
      slug: "en-andring-ab",
      companyName: "En Ändring AB",
      quickBuilder: { activated: true, completedEdits: 1, mailMessageId: null },
    });
    render(<KostnadsfriSection />);
    const value = (label: string) => screen.getByText(label).nextElementSibling?.textContent;
    expect(value("Grundversioner (aktiverade projekt)")).toBe("3");
    expect(value("Första bygget klart")).toBe("2");
    expect(value("Ändrade igen")).toBe("1");
    expect(value("Sparade kodändringar")).toBe("3");
    expect(screen.getByText("Det första bygget räknas som en av de tre gratis ändringarna.")).toBeTruthy();
    expect(screen.getByText(/räknar Text och Animerat genererade grundversionen från aktiveringen/)).toBeTruthy();
  });

  it("marks lifetime totals as unknown when every builder binding is unreadable", () => {
    for (const page of data.pages) page.quickBuilder = null;
    render(<KostnadsfriSection />);
    expect(screen.getByText("Sparade kodändringar").nextElementSibling?.textContent).toBe("—");
    expect(screen.getByText("Grundversioner (aktiverade projekt)").nextElementSibling?.textContent).toBe("—");
    expect(screen.getByText("Första bygget klart").nextElementSibling?.textContent).toBe("—");
    expect(screen.getByText("Ändrade igen").nextElementSibling?.textContent).toBe("—");
  });

  it("says which classic numbers need cookie consent", () => {
    render(<KostnadsfriSection />);
    const hint = (label: string) =>
      screen.getAllByText(label).find((el) => el.tagName === "P")?.closest("[data-slot='card']")?.textContent;
    expect(hint("Besök")).toContain("kräver cookie-samtycke, undre gräns");
    expect(hint("Länkar med besök")).toContain("kräver cookie-samtycke, undre gräns");
    const table = within(screen.getAllByRole("table")[0]);
    expect(table.getByRole("columnheader", { name: "Besök" }).getAttribute("title")).toBe(
      "Kräver cookie-samtycke, undre gräns.",
    );
    expect(table.getByRole("columnheader", { name: "Unika" }).getAttribute("title")).toBe(
      "Kräver cookie-samtycke, undre gräns.",
    );
    expect(screen.getByText(/Visningar från mejlets korta länk räknas på servern utan cookie-samtycke sedan förslagssidan fick Alinas frågor \(2026-12-07\)\. Övriga visningar, på den klassiska vägen och från tidigare, räknas först efter samtycke och är en undre gräns/)).toBeTruthy();
  });

  it("renders the direct-link funnel only when the server sends it", () => {
    const view = render(<KostnadsfriSection />);
    expect(screen.queryByText("Direktlänken från mejlet")).toBeNull();
    const zeros = { accepted: 4, opened: 2, answered: 1, pressedBuild: 1, buildStarted: 1, firstBuildDone: 0, changedAgain: 0, accountSaved: null };
    const questions = [1, 2, 3].map((position) => ({ position, answered: 0, skipped: 0 })) as NonNullable<
      KostnadsfriAdminPayload["stepFunnel"]
    >["groups"][number]["questions"];
    data = {
      ...data,
      stepFunnel: {
        available: true,
        complete: true,
        windowDays: 90,
        checkedAt,
        groups: (["all", "text", "animated"] as const).map((variant) => ({
          variant,
          counts: { ...zeros },
          buildFactsUnknown: 0,
          builtWithoutSteps: 0,
          questions,
        })),
        outsideCohort: null,
        unlinked: null,
      },
    };
    view.rerender(<KostnadsfriSection />);
    const card = within(screen.getByText("Direktlänken från mejlet").closest("[data-slot='card']") as HTMLElement);
    const steps = within(card.getByRole("table", { name: "Direktlänkens steg" }));
    expect(steps.getByText("Öppnade förslaget").closest("tr")?.textContent).toContain("2 (50 %)");
    expect(steps.getByText("Sparade kontot").closest("tr")?.textContent).toContain("—");
    // The register table stays the first table outside the funnel card.
    expect(screen.getByRole("columnheader", { name: "Bransch" })).toBeTruthy();
  });

  it("shows queued activity separately from registered sends and reconciled SMTP events", () => {
    const id = "c".repeat(32);
    data.pages[1].sentAt = null;
    const common = { slug: "nytt-ab", at: checkedAt, event: "snabbvisning" as const, userEmail: null, userId: null, sessionId: null, ipAddress: null, userAgent: null };
    data.recent = [
      { ...common, mail: { messageId: id, status: "reported", variant: null } },
      { ...common, mail: { messageId: id, status: "confirmed", variant: "animated" } },
      { ...common, mail: null },
    ];
    render(<KostnadsfriSection />);
    expect(screen.getByText("Företag med skickatdatum").parentElement?.nextElementSibling?.textContent).toBe("1");
    expect(screen.getByText("Länkar med besök").parentElement?.nextElementSibling?.textContent).toBe("0");
    const sourceGroup = screen.getByRole("group", { name: "Mejlkoppling i snabbspåret" });
    const summary = within(sourceGroup.parentElement!);
    expect(summary.getByText("Visningar").nextElementSibling?.textContent).toBe("0");
    fireEvent.click(within(sourceGroup).getByRole("button", { name: "Rapporterat mejl-id" }));
    expect(summary.getByText("Visningar").nextElementSibling?.textContent).toBe("1");
    fireEvent.click(within(sourceGroup).getByRole("button", { name: "Utan mejl-id" }));
    expect(summary.getByText("Kontokopplingar").nextElementSibling?.textContent).toBe("1");
    const recent = within(screen.getAllByRole("table")[1]);
    expect(recent.getByText("Matchat SMTP-kvitto · Animerat")).toBeTruthy();
    expect(recent.getByText("Rapporterat mejl-id · Okänd variant")).toBeTruthy();
    expect(recent.getByText("Utan mejl-id · okänd källa")).toBeTruthy();
    expect(recent.getAllByText(id)).toHaveLength(2);
  });

  it.each([
    "Unika > 0",
    "Rätt lösenord > 0",
    "Rätt lösenord = 0",
    "Till buildern > 0",
    "Till buildern = 0",
  ])("disables and ignores %s during an analytics outage, then restores it", (filter) => {
    const { rerender } = render(<KostnadsfriSection />);
    fireEvent.click(screen.getByRole("button", { name: filter }));
    const before = within(screen.getAllByRole("table")[0]).getAllByRole("row").length;
    expect(before).toBe(2); // Header plus exactly one matching company.
    data = {
      ...data,
      analytics: { ...data.analytics, available: false, complete: false },
      stats: [],
    };
    rerender(<KostnadsfriSection />);
    expect((screen.getByRole("button", { name: filter }) as HTMLButtonElement).disabled).toBe(true);
    const table = within(screen.getAllByRole("table")[0]);
    expect(table.getByText("Historik AB")).toBeTruthy();
    expect(table.getByText("Nytt AB")).toBeTruthy();
    expect(screen.getByText(/Besöksfilter är avstängda/)).toBeTruthy();
    data = payload();
    rerender(<KostnadsfriSection />);
    expect((screen.getByRole("button", { name: filter }) as HTMLButtonElement).disabled).toBe(
      false,
    );
    expect(within(screen.getAllByRole("table")[0]).getAllByRole("row")).toHaveLength(before);
  });
});
