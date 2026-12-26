import { describe, expect, it } from "vitest";

import {
  chatNavigationURL,
  isPlainNavigationClick,
  navigationURLsEqual,
  parseNavigationURL,
  projectNavigationURL,
  taskNavigationURL,
  workspaceNavigationURL,
  WORKSPACE_PATHS,
} from "./navigation";

const navigationClick = (
  overrides: Partial<Parameters<typeof isPlainNavigationClick>[0]> = {},
): Parameters<typeof isPlainNavigationClick>[0] => ({
  altKey: false,
  button: 0,
  ctrlKey: false,
  defaultPrevented: false,
  metaKey: false,
  shiftKey: false,
  ...overrides,
});

describe("workspace navigation URLs", () => {
  it.each([
    ["/teammates", "chats"],
    ["/projects", "projects"],
    ["/tasks", "tasks"],
    ["/connections", "connections"],
    ["/observability", "overview"],
    ["/usage", "usage"],
    ["/settings", "settings"],
  ] as const)("maps %s to the internal %s workspace", (path, workspace) => {
    expect(parseNavigationURL(path)).toMatchObject({ workspace, isCanonical: true });
    expect(WORKSPACE_PATHS[workspace]).toBe(path);
  });

  it("opens existing chat links in Teammates without losing message focus or host state", () => {
    const legacy = parseNavigationURL("/chats/?source=task&chat=a%2Fb&message=m%2B1#details");
    expect(legacy).toMatchObject({
      workspace: "chats",
      chat: { chatID: "a/b", messageID: "m+1" },
      canonicalURL: "/teammates?source=task&chat=a%2Fb&message=m%2B1#details",
      isCanonical: false,
    });
    expect(parseNavigationURL(legacy.canonicalURL)).toMatchObject({
      chat: legacy.chat,
      isCanonical: true,
    });
  });

  it("does not claim unknown application paths", () => {
    expect(parseNavigationURL("/unknown?project=opaque#section")).toEqual({
      workspace: null,
      project: null,
      task: null,
      chat: null,
      canonicalURL: "/unknown?project=opaque#section",
      isCanonical: true,
    });
  });

  it("canonicalizes a trailing slash without losing query parameters or the hash", () => {
    expect(parseNavigationURL("/usage/?source=desktop#totals")).toEqual({
      workspace: "usage",
      project: null,
      task: null,
      chat: null,
      canonicalURL: "/usage?source=desktop#totals",
      isCanonical: false,
    });
  });

  it("switches workspaces while preserving unrelated URL state", () => {
    expect(
      workspaceNavigationURL(
        "/projects?source=notification&project=proj_1&view=work&work=work_1#evidence",
        "tasks",
      ),
    ).toBe("/tasks?source=notification#evidence");
  });

  it("removes stale project keys from parsed non-project workspaces", () => {
    expect(
      parseNavigationURL(
        "/connections?source=notification&project=proj_1&view=skills&work=work_1#providers",
      ),
    ).toEqual({
      workspace: "connections",
      project: null,
      task: null,
      chat: null,
      canonicalURL: "/connections?source=notification#providers",
      isCanonical: false,
    });
  });
});

describe("task and chat navigation URLs", () => {
  it("roundtrips an exact Task and Run destination", () => {
    const destination = taskNavigationURL("/chats?source=transcript&chat=chat_1", {
      taskID: "task/opaque +λ",
      runID: "run/opaque +π",
    });

    expect(destination).toBe(
      "/tasks?source=transcript&task=task%2Fopaque+%2B%CE%BB&run=run%2Fopaque+%2B%CF%80",
    );
    expect(parseNavigationURL(destination)).toMatchObject({
      workspace: "tasks",
      task: { taskID: "task/opaque +λ", runID: "run/opaque +π" },
      chat: null,
      isCanonical: true,
    });
  });

  it("roundtrips an exact Chat and Message destination", () => {
    const destination = chatNavigationURL("/tasks?source=task&task=task_1&run=run_1", {
      chatID: "chat/opaque +λ",
      messageID: "msg/opaque +π",
    });

    expect(destination).toBe(
      "/teammates?source=task&chat=chat%2Fopaque+%2B%CE%BB&message=msg%2Fopaque+%2B%CF%80",
    );
    expect(parseNavigationURL(destination)).toMatchObject({
      workspace: "chats",
      chat: { chatID: "chat/opaque +λ", messageID: "msg/opaque +π" },
      task: null,
      isCanonical: true,
    });
  });

  it("drops orphan Run and Message targets", () => {
    expect(parseNavigationURL("/tasks?run=run_orphan")).toMatchObject({
      task: { taskID: null, runID: null },
      canonicalURL: "/tasks",
      isCanonical: false,
    });
    expect(parseNavigationURL("/chats?message=msg_orphan")).toMatchObject({
      chat: { chatID: null, messageID: null },
      canonicalURL: "/teammates",
      isCanonical: false,
    });
  });
});

describe("native navigation clicks", () => {
  it("intercepts only unmodified primary-button navigation", () => {
    expect(isPlainNavigationClick(navigationClick())).toBe(true);
    expect(isPlainNavigationClick(navigationClick({ button: 1 }))).toBe(false);
    expect(isPlainNavigationClick(navigationClick({ ctrlKey: true }))).toBe(false);
    expect(isPlainNavigationClick(navigationClick({ metaKey: true }))).toBe(false);
    expect(isPlainNavigationClick(navigationClick({ shiftKey: true }))).toBe(false);
    expect(isPlainNavigationClick(navigationClick({ altKey: true }))).toBe(false);
    expect(isPlainNavigationClick(navigationClick({ defaultPrevented: true }))).toBe(false);
  });
});

describe("project navigation URLs", () => {
  it("only keeps roster intent on an exact project overview", () => {
    const url = projectNavigationURL("/teammates?chat=previous", {
      projectID: "project/A",
      roster: true,
    });
    expect(url).toBe("/projects?project=project%2FA&roster=1");
    expect(parseNavigationURL(url).project).toEqual({
      projectID: "project/A",
      view: "overview",
      workItemID: null,
      roster: true,
    });
    expect(workspaceNavigationURL(url, "chats")).toBe("/teammates");
    expect(projectNavigationURL(url, { projectID: "other" })).toBe("/projects?project=other");
    expect(parseNavigationURL("/projects?roster=1").canonicalURL).toBe("/projects");
    expect(parseNavigationURL(url + "&work=task").project).not.toHaveProperty("roster");
    expect(parseNavigationURL(url + "&view=memory").project).not.toHaveProperty("roster");
  });

  it("parses an exact project work-item destination", () => {
    expect(parseNavigationURL("/projects?project=proj_1&view=work&work=work_1")).toEqual({
      workspace: "projects",
      project: { projectID: "proj_1", view: "work", workItemID: "work_1" },
      task: null,
      chat: null,
      canonicalURL: "/projects?project=proj_1&view=work&work=work_1",
      isCanonical: true,
    });
  });

  it("makes a work-item destination the Work view", () => {
    expect(parseNavigationURL("/projects?project=proj_1&view=timeline&work=work_1")).toEqual({
      workspace: "projects",
      project: { projectID: "proj_1", view: "work", workItemID: "work_1" },
      task: null,
      chat: null,
      canonicalURL: "/projects?project=proj_1&view=work&work=work_1",
      isCanonical: false,
    });
  });

  it("removes project child state when no project is addressed", () => {
    expect(parseNavigationURL("/projects?view=memory&work=orphan")).toMatchObject({
      project: { projectID: null, view: "overview", workItemID: null },
      canonicalURL: "/projects",
      isCanonical: false,
    });
    expect(
      projectNavigationURL("/projects?source=inbox", {
        projectID: null,
        view: "work",
        workItemID: "orphan",
      }),
    ).toBe("/projects?source=inbox");
  });

  it("canonicalizes an unknown or explicit Overview view to the omitted default", () => {
    expect(parseNavigationURL("/projects?project=proj_1&view=internal")).toMatchObject({
      project: { projectID: "proj_1", view: "overview", workItemID: null },
      canonicalURL: "/projects?project=proj_1",
      isCanonical: false,
    });
    expect(parseNavigationURL("/projects?project=proj_1&view=overview")).toMatchObject({
      project: { projectID: "proj_1", view: "overview", workItemID: null },
      canonicalURL: "/projects?project=proj_1",
      isCanonical: false,
    });
  });

  it("roundtrips opaque project and work-item IDs through URLSearchParams", () => {
    const projectID = " project/with?reserved&characters=and + unicode λ ";
    const workItemID = "work/#42?review=yes&owner=A+B π";
    const destination = projectNavigationURL("/chats?source=inbox#assignment", {
      projectID,
      view: "timeline",
      workItemID,
    });

    expect(destination).toContain("source=inbox");
    expect(destination.endsWith("#assignment")).toBe(true);
    expect(parseNavigationURL(destination)).toMatchObject({
      workspace: "projects",
      project: { projectID, view: "work", workItemID },
      isCanonical: true,
    });
  });

  it("serializes every supporting project view and omits Overview", () => {
    const current = "/projects?source=command&project=old&view=work&work=old#project";

    expect(projectNavigationURL(current, { projectID: "proj_2" })).toBe(
      "/projects?source=command&project=proj_2#project",
    );
    expect(projectNavigationURL(current, { projectID: "proj_2", view: "timeline" })).toBe(
      "/projects?source=command&project=proj_2&view=timeline#project",
    );
    expect(projectNavigationURL(current, { projectID: "proj_2", view: "memory" })).toBe(
      "/projects?source=command&project=proj_2&view=memory#project",
    );
    expect(projectNavigationURL(current, { projectID: "proj_2", view: "skills" })).toBe(
      "/projects?source=command&project=proj_2&view=skills#project",
    );
    expect(projectNavigationURL(current, { projectID: "proj_2", view: "work" })).toBe(
      "/projects?source=command&project=proj_2&view=work#project",
    );
  });

  it("accepts location-shaped inputs and compares normalized destinations", () => {
    const location = {
      pathname: "/projects/",
      search: "?project=proj_1",
      hash: "#overview",
    };

    expect(parseNavigationURL(location)).toMatchObject({
      workspace: "projects",
      canonicalURL: "/projects?project=proj_1#overview",
      isCanonical: false,
    });
    expect(
      navigationURLsEqual(
        projectNavigationURL(location, { projectID: "proj_1" }),
        "/projects?project=proj_1#overview",
      ),
    ).toBe(true);
  });
});
