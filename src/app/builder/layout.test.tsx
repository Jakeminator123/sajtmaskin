import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useUnavailableModelTiers } from "@/components/builder/chat/ModelTierAvailability";
import BuilderLayout from "./layout";

function Probe() {
  return <output data-testid="unavailable">{useUnavailableModelTiers().join(",")}</output>;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("BuilderLayout: Claude-nivåernas tillgänglighet når reglaget", () => {
  it("hands the Claude tiers to the builder as unavailable when the key is missing", () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    render(
      <BuilderLayout>
        <Probe />
      </BuilderLayout>,
    );
    expect(screen.getByTestId("unavailable").textContent).toBe("anthropic,ultra-opus,super");
  });

  it("reports every tier as available when the key is configured", () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-test");
    render(
      <BuilderLayout>
        <Probe />
      </BuilderLayout>,
    );
    expect(screen.getByTestId("unavailable").textContent).toBe("");
  });
});
