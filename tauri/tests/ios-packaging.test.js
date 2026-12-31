import { describe, expect, it } from "bun:test";

const appleProject = new URL("../src-tauri/gen/apple/", import.meta.url);
const projectSpec = await Bun.file(new URL("project.yml", appleProject)).text();
const pbxProject = await Bun.file(
  new URL("hecate-app.xcodeproj/project.pbxproj", appleProject),
).text();

describe("iOS packaging", () => {
  it("installs the LLVM tools needed by the Swift plugins before the simulator build", async () => {
    const file = new URL("../../.github/workflows/_tauri-mobile-shared.yml", import.meta.url);
    const { steps } = Bun.YAML.parse(await Bun.file(file).text()).jobs.ios;
    const build = steps.findIndex((step) => step.run === "just tauri-ios-build-debug");
    expect(build).toBeGreaterThan(0);
    const rust = steps
      .slice(0, build)
      .find((step) => step.uses?.startsWith("dtolnay/rust-toolchain@"));
    expect(rust?.with?.targets).toContain("aarch64-apple-ios-sim");
    expect((rust?.with?.components ?? "").split(/[\s,]+/)).toContain("llvm-tools");
  });

  it("links the Rust archive without copying it into the app bundle", () => {
    expect(projectSpec).toMatch(
      /- path: Externals[\s\S]*?excludes:\s*\n\s*- "\*\*\/\*\.a"/,
    );
    expect(pbxProject).toContain("libapp.a in Frameworks");
    expect(pbxProject).not.toContain("libapp.a in Resources");
  });
});
