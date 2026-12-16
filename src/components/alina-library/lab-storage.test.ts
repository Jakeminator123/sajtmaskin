import { describe, expect, it } from "vitest";
import { labStorageKeys, readStoredProject, writeStoredProject } from "./lab-storage";

describe("administratörens bibliotek", () => {
  it("sparar bara sökkontext och vyval, ingen parallell skiss", () => {
    const keys = labStorageKeys("test");
    expect(Object.keys(keys).sort()).toEqual(["lane", "project", "trace", "wide"]);
    const context = { name: "Kafé", text: "Ljus och varm" };
    writeStoredProject(localStorage, keys.project, context);
    expect(readStoredProject(localStorage, keys.project)).toEqual(context);
  });
});
