// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { StrictMode, useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const createProject = vi.hoisted(() => vi.fn());
const getProject = vi.hoisted(() => vi.fn());
const saveProjectData = vi.hoisted(() => vi.fn());

vi.mock("@/lib/projects/project-client", () => ({ createProject, getProject, saveProjectData }));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

const { useBuilderProjectHydration } = await import("./useBuilderProjectHydration");

function ref<T>(current: T) {
  return { current };
}

function mountRememberedProject(initialId: string | null = null) {
  localStorage.setItem("sajtmaskin:lastProjectId", "missing");
  const router = { replace: vi.fn() };
  const setAppProjectName = vi.fn();
  const setters = {
    setAppProjectName,
    setAuthModalReason: vi.fn(),
    setClearedPreviewVersionId: vi.fn(),
    setEntryIntentActive: vi.fn(),
    setServerProjectChatId: vi.fn(),
    setServerProjectDemoUrl: vi.fn(),
    setServerProjectMessages: vi.fn(),
    setServerProjectPreviewOverrideUrl: vi.fn(),
    setServerProjectPreviewOverrideVersionId: vi.fn(),
  };
  const autoProjectInitRef = ref(false);
  const lastProjectIdRef = ref<string | null>(null);
  const params = new URLSearchParams("gclid=keep");
  const hook = renderHook(({ projectParam }: { projectParam: string | null }) => {
    const [appProjectId, setAppProjectId] = useState(initialId);
    useBuilderProjectHydration({
      ...setters, appProjectId, setAppProjectId, router, autoProjectInitRef, lastProjectIdRef,
      chatId: null, chatIdParam: null, entryKind: projectParam ? "project-restore" : "blank",
      forceNew: false, hasEntryParams: false, isAuthLoading: false, projectParam,
      searchParams: params as never,
    });
    return { appProjectId, setAppProjectId };
  }, { initialProps: { projectParam: initialId }, wrapper: StrictMode });
  return { ...hook, router, setAppProjectName };
}

describe("useBuilderProjectHydration new entry", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    getProject.mockReset();
    createProject.mockResolvedValue({ id: "project_new" });
  });

  it("replaces a stale remembered project once without opening it in the preparation", async () => {
    getProject.mockImplementation(async (id: string) => {
      if (id === "missing") throw Object.assign(new Error("Not found"), { status: 404 });
      return { project: { id, name: "Nytt" }, data: null };
    });
    const { result, router, setAppProjectName } = mountRememberedProject();

    await waitFor(() => expect(setAppProjectName).toHaveBeenCalledWith("Nytt"));
    expect(result.current.appProjectId).toBe("project_new");
    expect(createProject).toHaveBeenCalledTimes(1);
    expect(router.replace.mock.calls).toEqual([["/builder?gclid=keep&project=project_new"]]);
    expect(localStorage.getItem("sajtmaskin:lastProjectId")).toBe("project_new");
  });

  it("keeps a valid remembered project and reuses the project response", async () => {
    getProject.mockResolvedValue({ project: { id: "missing", name: "Befintligt" }, data: null });
    const { result, setAppProjectName } = mountRememberedProject();
    await waitFor(() => expect(setAppProjectName).toHaveBeenCalledWith("Befintligt"));
    expect(result.current.appProjectId).toBe("missing");
    expect(getProject).toHaveBeenCalledTimes(1);
    expect(createProject).not.toHaveBeenCalled();
  });

  it.each([401, 403, 500])("does not replace a project on HTTP %i", async (status) => {
    getProject.mockRejectedValue(Object.assign(new Error("Project not found"), { status }));
    await act(async () => { mountRememberedProject(); });
    expect(createProject).not.toHaveBeenCalled();
    expect(localStorage.getItem("sajtmaskin:lastProjectId")).toBe("missing");
  });

  it("ignores a late 404 after navigation to a different project", async () => {
    const pending = Promise.withResolvers<never>();
    getProject.mockReturnValue(pending.promise);
    const { rerender, router } = mountRememberedProject();
    rerender({ projectParam: "chosen" });
    await act(async () => { pending.reject(Object.assign(new Error("Not found"), { status: 404 })); });
    expect(createProject).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("does not clear the selected project when an earlier explicit project returns a late 404", async () => {
    const pending = Promise.withResolvers<never>();
    getProject.mockImplementation((id: string) => id === "first"
      ? pending.promise
      : Promise.resolve({ project: { id, name: "Andra projektet" }, data: null }));
    const { result, rerender, setAppProjectName } = mountRememberedProject("first");
    rerender({ projectParam: "second" });
    act(() => result.current.setAppProjectId("second"));
    await waitFor(() => expect(setAppProjectName).toHaveBeenCalledWith("Andra projektet"));
    await act(async () => { pending.reject(Object.assign(new Error("Project not found"), { status: 404 })); });
    expect(result.current.appProjectId).toBe("second");
    expect(localStorage.getItem("sajtmaskin:lastProjectId")).toBe("second");
    expect(createProject).not.toHaveBeenCalled();
  });

  it("ignores the remembered project, creates a new one and consumes new=1", async () => {
    localStorage.setItem("sajtmaskin:lastProjectId", "project_old");
    const setAppProjectId = vi.fn();
    const router = { replace: vi.fn() };
    const setter = () => vi.fn() as never;

    renderHook(() =>
      useBuilderProjectHydration({
        appProjectId: null,
        chatId: null,
        chatIdParam: null,
        entryKind: "blank",
        forceNew: true,
        hasEntryParams: false,
        isAuthLoading: false,
        projectParam: null,
        autoProjectInitRef: ref(false),
        lastProjectIdRef: ref<string | null>(null),
        router,
        searchParams: new URLSearchParams("new=1") as never,
        setAppProjectId: setAppProjectId as never,
        setAppProjectName: setter(),
        setAuthModalReason: setter(),
        setClearedPreviewVersionId: setter(),
        setEntryIntentActive: setter(),
        setServerProjectChatId: setter(),
        setServerProjectDemoUrl: setter(),
        setServerProjectMessages: setter(),
        setServerProjectPreviewOverrideUrl: setter(),
        setServerProjectPreviewOverrideVersionId: setter(),
      }),
    );

    await waitFor(() => expect(createProject).toHaveBeenCalledWith("Namnlöst projekt"));
    await waitFor(() =>
      expect(router.replace).toHaveBeenCalledWith("/builder?project=project_new"),
    );
    expect(setAppProjectId).toHaveBeenCalledWith("project_new");
    expect(localStorage.getItem("sajtmaskin:lastProjectId")).toBe("project_new");
    expect(router.replace).not.toHaveBeenCalledWith(expect.stringContaining("project_old"));
  });

  it("does not create a second project when startBuild already passed project + new=1", () => {
    localStorage.setItem("sajtmaskin:lastProjectId", "project_old");
    const setAppProjectId = vi.fn();
    const router = { replace: vi.fn() };
    const setter = () => vi.fn() as never;

    renderHook(() =>
      useBuilderProjectHydration({
        appProjectId: null,
        chatId: null,
        chatIdParam: null,
        entryKind: "prompt-handoff",
        forceNew: true,
        hasEntryParams: true,
        isAuthLoading: false,
        projectParam: "proj_1",
        autoProjectInitRef: ref(false),
        lastProjectIdRef: ref<string | null>(null),
        router,
        searchParams: new URLSearchParams(
          "project=proj_1&promptId=prompt_1&buildMethod=freeform&new=1",
        ) as never,
        setAppProjectId: setAppProjectId as never,
        setAppProjectName: setter(),
        setAuthModalReason: setter(),
        setClearedPreviewVersionId: setter(),
        setEntryIntentActive: setter(),
        setServerProjectChatId: setter(),
        setServerProjectDemoUrl: setter(),
        setServerProjectMessages: setter(),
        setServerProjectPreviewOverrideUrl: setter(),
        setServerProjectPreviewOverrideVersionId: setter(),
      }),
    );

    expect(createProject).not.toHaveBeenCalled();
    expect(setAppProjectId).not.toHaveBeenCalled();
    expect(router.replace).toHaveBeenCalledWith(
      "/builder?project=proj_1&promptId=prompt_1&buildMethod=freeform",
    );
  });

  it("keeps gclid when consuming new=1 from a project handoff URL", () => {
    const router = { replace: vi.fn() };
    const setter = () => vi.fn() as never;

    renderHook(() =>
      useBuilderProjectHydration({
        appProjectId: null,
        chatId: null,
        chatIdParam: null,
        entryKind: "project-restore",
        forceNew: true,
        hasEntryParams: false,
        isAuthLoading: false,
        projectParam: "proj_1",
        autoProjectInitRef: ref(false),
        lastProjectIdRef: ref<string | null>(null),
        router,
        searchParams: new URLSearchParams(
          "project=proj_1&buildMethod=freeform&new=1&gclid=KeepMe",
        ) as never,
        setAppProjectId: setter(),
        setAppProjectName: setter(),
        setAuthModalReason: setter(),
        setClearedPreviewVersionId: setter(),
        setEntryIntentActive: setter(),
        setServerProjectChatId: setter(),
        setServerProjectDemoUrl: setter(),
        setServerProjectMessages: setter(),
        setServerProjectPreviewOverrideUrl: setter(),
        setServerProjectPreviewOverrideVersionId: setter(),
      }),
    );

    expect(createProject).not.toHaveBeenCalled();
    expect(router.replace).toHaveBeenCalledWith(
      "/builder?project=proj_1&buildMethod=freeform&gclid=KeepMe",
    );
  });

  it("two tabs on new=1 each create their own project and never share one (SM-133, R-1744)", async () => {
    // localStorage is shared between tabs. After the first tab the remembered
    // project is the first tab's own, still empty project; a second fresh start
    // must not reuse it, or two builds could land in one project.
    localStorage.setItem("sajtmaskin:lastProjectId", "project_old");
    createProject
      .mockResolvedValueOnce({ id: "project_tab_one" })
      .mockResolvedValueOnce({ id: "project_tab_two" });
    const setter = () => vi.fn() as never;
    const tab = () => {
      const setAppProjectId = vi.fn();
      const router = { replace: vi.fn() };
      renderHook(() =>
        useBuilderProjectHydration({
          appProjectId: null,
          chatId: null,
          chatIdParam: null,
          entryKind: "blank",
          forceNew: true,
          hasEntryParams: false,
          isAuthLoading: false,
          projectParam: null,
          autoProjectInitRef: ref(false),
          lastProjectIdRef: ref<string | null>(null),
          router,
          searchParams: new URLSearchParams("new=1") as never,
          setAppProjectId: setAppProjectId as never,
          setAppProjectName: setter(),
          setAuthModalReason: setter(),
          setClearedPreviewVersionId: setter(),
          setEntryIntentActive: setter(),
          setServerProjectChatId: setter(),
          setServerProjectDemoUrl: setter(),
          setServerProjectMessages: setter(),
          setServerProjectPreviewOverrideUrl: setter(),
          setServerProjectPreviewOverrideVersionId: setter(),
        }),
      );
      return { setAppProjectId, router };
    };

    const first = tab();
    await waitFor(() => expect(first.setAppProjectId).toHaveBeenCalledWith("project_tab_one"));
    expect(localStorage.getItem("sajtmaskin:lastProjectId")).toBe("project_tab_one");

    const second = tab();
    await waitFor(() => expect(second.setAppProjectId).toHaveBeenCalledWith("project_tab_two"));

    // Only the placeholder name goes to the server: no project id to reuse.
    expect(createProject.mock.calls).toEqual([["Namnlöst projekt"], ["Namnlöst projekt"]]);
    expect(second.setAppProjectId).not.toHaveBeenCalledWith("project_tab_one");
    expect(second.router.replace).not.toHaveBeenCalledWith(
      expect.stringContaining("project_tab_one"),
    );
    for (const { router } of [first, second]) {
      expect(router.replace).not.toHaveBeenCalledWith(expect.stringContaining("project_old"));
    }
  });

  it("loads a saved project whose meta still carries an old palette payload without saving it back", async () => {
    getProject.mockResolvedValue({
      project: { name: "Gammalt projekt" },
      data: {
        chat_id: "chat_old",
        meta: {
          palette: { selections: [{ id: "dialog", label: "Dialog", source: "shadcn-component" }] },
        },
      },
    });
    const setter = () => vi.fn() as never;
    const setAppProjectName = vi.fn();
    const setServerProjectChatId = vi.fn();

    renderHook(() =>
      useBuilderProjectHydration({
        appProjectId: "project_old",
        chatId: null,
        chatIdParam: null,
        entryKind: "blank",
        forceNew: false,
        hasEntryParams: false,
        isAuthLoading: false,
        projectParam: "project_old",
        autoProjectInitRef: ref(false),
        lastProjectIdRef: ref<string | null>(null),
        router: { replace: vi.fn() },
        searchParams: new URLSearchParams("project=project_old") as never,
        setAppProjectId: setter(),
        setAppProjectName: setAppProjectName as never,
        setAuthModalReason: setter(),
        setClearedPreviewVersionId: setter(),
        setEntryIntentActive: setter(),
        setServerProjectChatId: setServerProjectChatId as never,
        setServerProjectDemoUrl: setter(),
        setServerProjectMessages: setter(),
        setServerProjectPreviewOverrideUrl: setter(),
        setServerProjectPreviewOverrideVersionId: setter(),
      }),
    );

    await waitFor(() => expect(setAppProjectName).toHaveBeenCalledWith("Gammalt projekt"));
    await waitFor(() => expect(setServerProjectChatId).toHaveBeenCalledWith("chat_old"));
    expect(saveProjectData).not.toHaveBeenCalled();
  });
});
