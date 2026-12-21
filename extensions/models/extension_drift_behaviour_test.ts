/**
 * Behaviour tests for @puddleworks/extension-drift: `run`, `lines` and the
 * `latest` method, with a fake swamp runner and temporary folders.
 *
 * @module
 */
import { assert, assertEquals, assertMatch } from "jsr:@std/assert@1.0.19";
import { stub } from "jsr:@std/testing@1.0.21/mock";
import { parse as parseYaml } from "jsr:@std/yaml@1.0.10";
import {
  answerOf,
  behaviour,
  type GlobalArgs,
  lines,
  model,
  type RepoReport,
  run,
  RunArgsSchema,
  type SwampRun,
} from "./extension_drift.ts";

const HOME = "/home/alex";

interface Installed {
  name: string;
  version: string;
}
interface Status {
  status: string;
  name: string;
  installedVersion?: string;
  latestVersion?: string;
  error?: string;
}
/** What the fake swamp says about one repo folder. */
interface FakeRepo {
  installed?: Installed[];
  outdated?: Status[];
  /** Both commands answer {error}, as swamp does outside a swamp repo. */
  error?: string;
  /** Only `outdated` answers {error}, as when the registry can't be read. */
  outdatedError?: string;
  /** The command never answers. */
  hang?: boolean;
}

/** A fake `behaviour.swamp` that answers from `repos` and records every argv. */
function fakeSwamp(repos: Record<string, FakeRepo>) {
  const calls: string[][] = [];
  const fn = (argv: string[], _timeoutMs: number): Promise<SwampRun> => {
    calls.push(argv);
    const dir = argv[argv.indexOf("--repo-dir") + 1];
    const repo = repos[dir] ?? {
      error:
        `Not a swamp repository: ${dir}. To initialize a new repository, run 'swamp repo init'.`,
    };
    if (repo.hang) {
      return Promise.resolve({
        code: -1,
        stdout: "",
        stderr: "",
        timedOut: true,
      });
    }
    const err = (message: string) =>
      Promise.resolve({
        code: 1,
        stdout: JSON.stringify({ error: message }, null, 2),
        stderr: "",
        timedOut: false,
      });
    if (repo.error) return err(repo.error);
    if (argv[1] === "list") {
      const extensions = (repo.installed ?? []).map((e) => ({
        ...e,
        pulledAt: "2026-12-01T00:00:00.000Z",
        files: [],
      }));
      return Promise.resolve({
        code: 0,
        stdout: JSON.stringify({ extensions }),
        stderr: "",
        timedOut: false,
      });
    }
    if (repo.outdatedError) return err(repo.outdatedError);
    const extensions = repo.outdated ?? [];
    const has = extensions.some((s) => s.status === "update_available");
    return Promise.resolve({
      code: has ? 1 : 0,
      stdout: JSON.stringify({
        extensions,
        hasUpdateAvailable: has,
        hasDeprecated: false,
      }),
      stderr: "",
      timedOut: false,
    });
  };
  return { fn, calls };
}

/** n installed extensions named @acme/e1 … @acme/eN at 2026.01.01.1. */
function many(n: number, prefix = "@acme/e"): Installed[] {
  return Array.from({ length: n }, (_, i) => ({
    name: `${prefix}${i + 1}`,
    version: "2026.01.01.1",
  }));
}

/** Run with the fake, HOME as /home/alex, and folders that exist. */
async function check(
  repos: Record<string, FakeRepo>,
  dirs: string,
  extra: { missing?: string[]; files?: string[] } = {},
) {
  const fake = fakeSwamp(repos);
  using _s = stub(behaviour, "swamp", fake.fn);
  using _h = stub(behaviour, "home", () => HOME);
  using _k = stub(
    behaviour,
    "kind",
    (dir: string) =>
      Promise.resolve(
        extra.missing?.includes(dir)
          ? "missing"
          : extra.files?.includes(dir)
          ? "file"
          : "folder",
      ),
  );
  const settings: GlobalArgs = { defaultRepoDirs: dirs };
  const items = await run(RunArgsSchema.parse({}), settings);
  return { items, calls: fake.calls };
}

const DESK = `${HOME}/dev/desk`;
const BENCH = `${HOME}/dev/bench`;

Deno.test("AC1: each extension behind is listed per repo with installed and latest", async () => {
  const { items } = await check({
    [DESK]: {
      installed: [
        { name: "@swamp/git", version: "2026.10.23.1" },
        { name: "@acme/tool", version: "2026.11.10.3" },
        { name: "@acme/ok", version: "2026.12.01.1" },
      ],
      outdated: [
        {
          status: "update_available",
          name: "@swamp/git",
          installedVersion: "2026.10.23.1",
          latestVersion: "2026.12.15.1",
        },
        {
          status: "update_available",
          name: "@acme/tool",
          installedVersion: "2026.11.10.3",
          latestVersion: "2026.12.16.1",
        },
      ],
    },
  }, "~/dev/desk");
  assertEquals(lines(items), [
    "~/dev/desk: @swamp/git 2026.10.23.1 -> 2026.12.15.1",
    "~/dev/desk: @acme/tool 2026.11.10.3 -> 2026.12.16.1",
    "~/dev/desk: 1 current",
  ]);
  assertEquals(items[0].behind, 2);
  assertEquals(items[0].current, 1);
});

Deno.test("AC2: current extensions are counted per repo, not listed, but kept in the record", async () => {
  const installed = [...many(36), {
    name: "@swamp/git",
    version: "2026.10.23.1",
  }];
  const { items } = await check({
    [DESK]: {
      installed,
      outdated: [{
        status: "update_available",
        name: "@swamp/git",
        installedVersion: "2026.10.23.1",
        latestVersion: "2026.12.15.1",
      }],
    },
  }, "~/dev/desk");
  const out = lines(items);
  assertEquals(out, [
    "~/dev/desk: @swamp/git 2026.10.23.1 -> 2026.12.15.1",
    "~/dev/desk: 36 current",
  ]);
  assert(!out.some((l) => l.includes("@acme/e1")));
  assertEquals(items[0].extensions.length, 37);
  assertEquals(items[0].extensions.find((e) => e.name === "@acme/e7"), {
    name: "@acme/e7",
    installed: "2026.01.01.1",
    latest: "2026.01.01.1",
    status: "current",
    behind: false,
  });
});

Deno.test("AC3: a missing folder, a file and a folder that is not a swamp repo are not checked, the rest are", async () => {
  const { items } = await check(
    { [BENCH]: { installed: many(2), outdated: [] } },
    "~/dev/gone, ~/dev/notes.txt, ~/dev/plain, ~/dev/bench",
    { missing: [`${HOME}/dev/gone`], files: [`${HOME}/dev/notes.txt`] },
  );
  assertEquals(items.map((i) => [i.repo, i.checked, i.reason]), [
    ["~/dev/gone", false, "the folder does not exist"],
    ["~/dev/notes.txt", false, "it is not a folder"],
    ["~/dev/plain", false, "it is not a swamp repo"],
    ["~/dev/bench", true, ""],
  ]);
  assertEquals(lines(items), [
    "~/dev/bench: 2 current",
    "~/dev/gone: not checked, the folder does not exist",
    "~/dev/notes.txt: not checked, it is not a folder",
    "~/dev/plain: not checked, it is not a swamp repo",
  ]);
});

Deno.test("AC4: nothing behind in any repo gives no lines, and the recipe answers the agreed sentence", async () => {
  const { items } = await check({
    [DESK]: { installed: many(3), outdated: [] },
    [BENCH]: { installed: many(4), outdated: [] },
  }, "~/dev/desk,~/dev/bench");
  assertEquals(lines(items), []);
  const answer = answerOf({
    args: { repoDirs: "" },
    items,
    ranAt: "2026-12-21T12:00:00.000Z",
  });
  assertEquals(answer.items, []);
  assertEquals(
    await renderRecipe(answer),
    "Every installed extension is up to date.",
  );
});

Deno.test("AC5: only swamp extension list and outdated are ever run, read-only, with --repo-dir and --json", async () => {
  const { calls } = await check({
    [DESK]: {
      installed: many(2),
      outdated: [{
        status: "update_available",
        name: "@acme/e1",
        installedVersion: "2026.01.01.1",
        latestVersion: "2026.02.01.1",
      }],
    },
    [BENCH]: { installed: many(1), outdated: [] },
  }, "~/dev/desk,~/dev/bench,~/dev/plain");
  assertEquals(calls.length, 6);
  for (const argv of calls) {
    assertEquals(argv.length, 5, argv.join(" "));
    assertEquals(argv[0], "extension");
    assert(argv[1] === "list" || argv[1] === "outdated", argv.join(" "));
    assertEquals(argv[2], "--repo-dir");
    assert(argv[3].startsWith(`${HOME}/dev/`));
    assertEquals(argv[4], "--json");
  }
});

Deno.test("the repoDirs input overrides the defaultRepoDirs setting", async () => {
  const fake = fakeSwamp({ [BENCH]: { installed: many(1), outdated: [] } });
  using _s = stub(behaviour, "swamp", fake.fn);
  using _h = stub(behaviour, "home", () => HOME);
  using _k = stub(behaviour, "kind", () => Promise.resolve("folder" as const));
  const items = await run(
    RunArgsSchema.parse({ repoDirs: " ~/dev/bench ,," }),
    { defaultRepoDirs: "~/dev/desk" },
  );
  assertEquals(items.map((i) => i.repo), ["~/dev/bench"]);
});

Deno.test("~ alone and absolute paths are kept; home is shown as ~ in lines and messages", async () => {
  const { items } = await check({}, `~,/srv/repos/x`);
  assertEquals(items.map((i) => [i.repo, i.dir]), [
    ["~", HOME],
    ["/srv/repos/x", "/srv/repos/x"],
  ]);
  assertEquals(items[0].reason, "it is not a swamp repo");
});

Deno.test("not_found is not in the registry, failed could not be checked, deprecated is current", async () => {
  const { items } = await check({
    [DESK]: {
      installed: [
        { name: "@acme/gone", version: "2026.01.01.1" },
        { name: "@acme/flaky", version: "2026.01.01.1" },
        { name: "@acme/old", version: "2026.01.01.1" },
        { name: "@acme/fine", version: "2026.01.01.1" },
      ],
      outdated: [
        {
          status: "not_found",
          name: "@acme/gone",
          installedVersion: "2026.01.01.1",
        },
        {
          status: "failed",
          name: "@acme/flaky",
          installedVersion: "2026.01.01.1",
          error: "request timed out",
        },
        {
          status: "deprecated",
          name: "@acme/old",
          installedVersion: "2026.01.01.1",
          latestVersion: "2026.01.01.1",
        },
      ],
    },
  }, "~/dev/desk");
  assertEquals(lines(items), [
    "~/dev/desk: @acme/gone 2026.01.01.1 is not in the registry",
    "~/dev/desk: could not check @acme/flaky, request timed out",
    "~/dev/desk: 2 current",
  ]);
  const r = items[0];
  assertEquals([r.behind, r.current, r.notInRegistry, r.couldNotCheck], [
    0,
    2,
    1,
    1,
  ]);
  assertEquals(r.extensions.find((e) => e.name === "@acme/gone")?.latest, "");
});

Deno.test("a pinned extension is reported behind like any other", async () => {
  const { items } = await check({
    [BENCH]: {
      installed: [{ name: "@swamp/stagecraft", version: "2026.11.11.1" }],
      outdated: [{
        status: "update_available",
        name: "@swamp/stagecraft",
        installedVersion: "2026.11.11.1",
        latestVersion: "2026.12.14.4",
      }],
    },
  }, "~/dev/bench");
  assertEquals(
    lines(items)[0],
    "~/dev/bench: @swamp/stagecraft 2026.11.11.1 -> 2026.12.14.4",
  );
});

Deno.test("when swamp can't read the registry for a repo it is not checked with swamp's message, and the others are", async () => {
  const { items } = await check({
    [DESK]: {
      installed: many(2),
      outdatedError:
        `Could not reach swamp-club.com from ${HOME}/dev/desk: offline`,
    },
    [BENCH]: {
      installed: many(2),
      outdated: [
        {
          status: "failed",
          name: "@acme/e1",
          installedVersion: "2026.01.01.1",
          error: "unauthorized",
        },
        {
          status: "failed",
          name: "@acme/e2",
          installedVersion: "2026.01.01.1",
          error: "unauthorized",
        },
      ],
    },
    [`${HOME}/dev/third`]: { installed: many(1), outdated: [] },
  }, "~/dev/desk,~/dev/bench,~/dev/third");
  assertEquals(items.map((i) => [i.repo, i.checked, i.reason]), [
    [
      "~/dev/desk",
      false,
      "Could not reach swamp-club.com from ~/dev/desk: offline",
    ],
    ["~/dev/bench", false, "swamp could not check any extension: unauthorized"],
    ["~/dev/third", true, ""],
  ]);
});

Deno.test("a command that does not answer in time leaves that repo not checked", async () => {
  const { items } = await check({ [DESK]: { hang: true } }, "~/dev/desk");
  assertEquals(items[0].checked, false);
  assertMatch(items[0].reason, /did not answer within 120 s/);
});

Deno.test("output that is not JSON leaves the repo not checked with what swamp printed", async () => {
  using _s = stub(
    behaviour,
    "swamp",
    () =>
      Promise.resolve({
        code: 2,
        stdout: "",
        stderr: "boom\n",
        timedOut: false,
      }),
  );
  using _h = stub(behaviour, "home", () => HOME);
  using _k = stub(behaviour, "kind", () => Promise.resolve("folder" as const));
  const items = await run(RunArgsSchema.parse({}), {
    defaultRepoDirs: "~/dev/desk",
  });
  assertEquals(items[0].checked, false);
  assertEquals(items[0].reason, "swamp extension list failed: boom");
});

Deno.test("a repo with nothing installed counts 0 current", async () => {
  const { items } = await check({
    [DESK]: { installed: [], outdated: [] },
    [BENCH]: { error: "Not a swamp repository: x" },
  }, "~/dev/desk,~/dev/bench");
  assertEquals(lines(items), [
    "~/dev/desk: 0 current",
    "~/dev/bench: not checked, it is not a swamp repo",
  ]);
});

Deno.test("F2: with more than 20 lines the whole answer is one text, ending with the repo not checked", async () => {
  const outdated = many(25).map((e) => ({
    status: "update_available",
    name: e.name,
    installedVersion: e.version,
    latestVersion: "2026.12.01.1",
  }));
  const { items } = await check(
    { [DESK]: { installed: many(25), outdated } },
    "~/dev/desk,~/dev/plain",
  );
  const answer = answerOf({
    args: { repoDirs: "" },
    items,
    ranAt: "2026-12-21T12:05:09.000Z",
  });
  const text = await renderRecipe(answer);
  const out = text.split("\n");
  assertEquals(out[0], "Checked 2026-12-21 12:05 UTC:");
  assertEquals(out.length, 1 + 25 + 1 + 1);
  assertEquals(out.at(-2), "~/dev/desk: 0 current");
  assertEquals(out.at(-1), "~/dev/plain: not checked, it is not a swamp repo");
});

Deno.test("latest with no stored result says no check has run yet", async () => {
  const answer = answerOf(null);
  assertEquals(
    await renderRecipe(answer),
    "No check has run yet: run swamp workflow run @puddleworks/extension-drift.",
  );
  assertEquals(answer.ranAt, null);
  assertEquals(answerOf({ items: "nonsense" }).text, answer.text);
});

Deno.test("the latest method reads the stored result, writes only its answer and starts no swamp", async () => {
  using swampStub = stub(behaviour, "swamp", () => {
    throw new Error("latest must not run swamp");
  });
  const stored = {
    args: { repoDirs: "" },
    items: [{
      repo: "~/dev/desk",
      dir: DESK,
      checked: true,
      reason: "",
      extensions: [{
        name: "@swamp/git",
        installed: "1",
        latest: "2",
        status: "behind",
        behind: true,
      }],
      behind: 1,
      current: 0,
      notInRegistry: 0,
      couldNotCheck: 0,
    }] satisfies RepoReport[],
    ranAt: "2026-12-21T09:30:00.000Z",
  };
  const reads: string[] = [];
  const writes: Array<
    { specName: string; name: string; data: Record<string, unknown> }
  > = [];
  const out = await model.methods.latest.execute({}, {
    globalArgs: { defaultRepoDirs: "~/dev/desk" },
    readResource: (name: string) => {
      reads.push(name);
      return Promise.resolve(stored);
    },
    writeResource: (specName, name, data) => {
      writes.push({ specName, name, data });
      return Promise.resolve({ name });
    },
  });
  assertEquals(reads, ["result"]);
  assertEquals(writes.length, 1);
  assertEquals(writes[0].specName, "answer");
  assertEquals(
    writes[0].data.text,
    "Checked 2026-12-21 09:30 UTC:\n~/dev/desk: @swamp/git 1 -> 2\n~/dev/desk: 0 current",
  );
  assertEquals(out.dataHandles.length, 1);
  assertEquals(swampStub.calls.length, 0);
});

Deno.test("the answer resource is kept like the result, with a small history", () => {
  assertEquals(model.resources.answer.lifetime, "infinite");
  assert(model.resources.answer.garbageCollection <= 5);
});

/**
 * Render an answer the way @puddleworks/recipes does (models/_lib/config.ts):
 * `empty` when `each.path` is an empty list, otherwise `template` filled from
 * the answer's fields, with the recipe tag read from the workflow file.
 */
async function renderRecipe(answer: Record<string, unknown>): Promise<string> {
  const wf = parseYaml(
    await Deno.readTextFile(
      new URL(
        "../../workflows/workflow-extension-drift-recipe.yaml",
        import.meta.url,
      ),
    ),
  ) as {
    tags: { puddlerouterRecipe: string };
    jobs: Array<{ steps: Array<{ task: { methodName: string } }> }>;
  };
  const tag = JSON.parse(wf.tags.puddlerouterRecipe);
  assertEquals(wf.jobs[0].steps[0].task.methodName, "latest");
  assertEquals(tag.dataName, "answer");
  const pick = (v: unknown, path: string) =>
    path.split(".").reduce<unknown>(
      (o, k) => (typeof o === "object" && o !== null
        ? (o as Record<string, unknown>)[k]
        : undefined),
      v,
    );
  const fill = (t: string, data: unknown) =>
    t.replace(/\{([\w.]+)\}/g, (_w, p) => {
      const v = pick(data, p);
      return v === undefined || v === null ? "" : String(v);
    });
  const list = pick(answer, tag.each.path);
  const count = Array.isArray(list) ? list.length : 0;
  if (count === 0 && tag.empty !== undefined) return tag.empty;
  const lines = (Array.isArray(list) ? list : []).slice(0, 20).map((i) =>
    fill(tag.each.line, i)
  ).join("\n");
  return fill(tag.template, { ...answer, count, lines });
}

Deno.test("R1: a folder swamp can't stat (a path under a file) is not checked, and the others still are", async () => {
  const tmp = await Deno.makeTempDir();
  try {
    await Deno.writeTextFile(`${tmp}/notes`, "x");
    const fake = fakeSwamp({ [BENCH]: { installed: many(1), outdated: [] } });
    using _s = stub(behaviour, "swamp", fake.fn);
    using _h = stub(behaviour, "home", () => HOME);
    const realKind = behaviour.kind;
    using _k = stub(
      behaviour,
      "kind",
      (dir: string) =>
        dir === BENCH ? Promise.resolve("folder" as const) : realKind(dir),
    );
    const items = await run(RunArgsSchema.parse({}), {
      defaultRepoDirs: `${tmp}/notes/x,~/dev/bench`,
    });
    assertEquals(items.map((i) => i.checked), [false, true]);
    assertMatch(items[0].reason, /^could not read the folder: /);
  } finally {
    await Deno.remove(tmp, { recursive: true });
  }
});

Deno.test("R1: any other error reading a folder is a reason, not a failed run", async () => {
  using _s = stub(behaviour, "swamp", fakeSwamp({}).fn);
  using _h = stub(behaviour, "home", () => HOME);
  using _k = stub(
    behaviour,
    "kind",
    () =>
      Promise.reject(
        new Deno.errors.PermissionDenied(
          `Permission denied: ${HOME}/dev/locked`,
        ),
      ),
  );
  const items = await run(RunArgsSchema.parse({}), {
    defaultRepoDirs: "~/dev/locked",
  });
  assertEquals(items[0].checked, false);
  assertEquals(
    items[0].reason,
    "could not read the folder: Permission denied: ~/dev/locked",
  );
});

Deno.test("R2: a command killed by its timeout is reported as not answering in time", async () => {
  const out = await behaviour.swamp(["5"], 100, "sleep");
  assertEquals(out.timedOut, true);
});

Deno.test("R3: only the home folder itself is written as ~, not a longer name that starts the same", async () => {
  const { items } = await check({}, `${HOME}2/x,${HOME}/dev/y`);
  assertEquals(items.map((i) => i.repo), [`${HOME}2/x`, "~/dev/y"]);
});

Deno.test("a swamp that can't be started is a reason, not a failed run", async () => {
  const out = await behaviour.swamp(
    ["--version"],
    1000,
    "no-such-program-for-extension-drift",
  );
  assertEquals(out.timedOut, false);
  assert(out.stderr.length > 0);
});
