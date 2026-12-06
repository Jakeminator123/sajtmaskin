import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_CREDIT_ACTION_PRICES } from "@/lib/credits/pricing";
import { DeployNameDialog } from "./DeployNameDialog";

describe("DeployNameDialog", () => {
  it("shows the one-time publish cost and does not promise a monthly hosting fee", () => {
    render(
      <DeployNameDialog
        open
        deployName="demo"
        deployNameError={null}
        isDeploying={false}
        isSaving={false}
        onDeployNameChange={vi.fn()}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );

    expect(
      screen.getByText(
        `${DEFAULT_CREDIT_ACTION_PRICES.deployProduction} credits för publicering`,
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/credits\/månad/i)).toBeNull();
    expect(screen.queryByText(/Hosting/)).toBeNull();
  });

  it("shows the address a first publish creates", async () => {
    render(
      <DeployNameDialog
        open
        deployName="Frisör i Malmö"
        deployNameError={null}
        isDeploying={false}
        isSaving={false}
        projectId="project_a"
        onDeployNameChange={vi.fn()}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );

    const preview = await waitFor(() => screen.getByTestId("deploy-address-preview"));
    expect(preview.textContent).toMatch(/sajtmaskin-frisor-i-malmo-[0-9a-f]{8}\.vercel\.app/);
  });

  it("keeps the existing address on a re-publish", () => {
    render(
      <DeployNameDialog
        open
        deployName="Nytt namn"
        deployNameError={null}
        isDeploying={false}
        isSaving={false}
        projectId="project_a"
        existingHostingName="sajtmaskin-frisor-ab12cd34"
        onDeployNameChange={vi.fn()}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );

    expect(screen.getByTestId("deploy-address-preview").textContent).toContain(
      "Adressen är kvar: sajtmaskin-frisor-ab12cd34.vercel.app",
    );
  });
});

describe("DeployNameDialog publish notices (H02)", () => {
  const notices = [
    {
      id: "demo-form",
      title: "Formuläret på sajten skickar inget.",
      detail: "Besökare kan fylla i och skicka, men inget sparas.",
      confirmLabel: "Jag förstår att formuläret inte skickar besökarnas meddelanden.",
    },
    {
      id: "planned-integrations",
      title: "Beställd funktion är inte inkopplad: Kontaktformulär — Resend.",
      detail: null,
      confirmLabel: null,
    },
  ];

  it("shows the notices and keeps Publicera disabled until the owner confirms", () => {
    const onConfirm = vi.fn();
    render(
      <DeployNameDialog
        open
        deployName="demo"
        deployNameError={null}
        isDeploying={false}
        isSaving={false}
        publishNotices={notices}
        onDeployNameChange={vi.fn()}
        onCancel={vi.fn()}
        onConfirm={onConfirm}
      />,
    );

    expect(screen.getByTestId("deploy-publish-notices").textContent).toContain(
      "Beställd funktion är inte inkopplad",
    );
    const publish = screen.getByRole("button", { name: "Publicera" }) as HTMLButtonElement;
    expect(publish.disabled).toBe(true);

    fireEvent.click(
      screen.getByRole("checkbox", {
        name: "Jag förstår att formuläret inte skickar besökarnas meddelanden.",
      }),
    );
    expect(publish.disabled).toBe(false);
    fireEvent.click(publish);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("needs no confirmation when no notice asks for one", () => {
    render(
      <DeployNameDialog
        open
        deployName="demo"
        deployNameError={null}
        isDeploying={false}
        isSaving={false}
        publishNotices={[notices[1]]}
        onDeployNameChange={vi.fn()}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );

    expect(screen.queryByRole("checkbox")).toBeNull();
    expect((screen.getByRole("button", { name: "Publicera" }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByTestId("deploy-publish-check-unavailable")).toBeNull();
  });

  it("says the visitor check could not run, without blocking Publicera", () => {
    const onConfirm = vi.fn();
    render(
      <DeployNameDialog
        open
        deployName="demo"
        deployNameError={null}
        isDeploying={false}
        isSaving={false}
        publishNotices={[]}
        publishCheckUnavailable
        onDeployNameChange={vi.fn()}
        onCancel={vi.fn()}
        onConfirm={onConfirm}
      />,
    );

    expect(screen.getByTestId("deploy-publish-check-unavailable").textContent).toContain(
      "Det gick inte att kontrollera vad besökarna möter på sajten",
    );
    expect(screen.queryByRole("checkbox")).toBeNull();
    const publish = screen.getByRole("button", { name: "Publicera" }) as HTMLButtonElement;
    expect(publish.disabled).toBe(false);
    fireEvent.click(publish);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });
});
