import { describe, expect, it } from "vitest";
import { createOutboundPrivacy } from "./outbound.js";

const secret = `sk-${"x".repeat(30)}`;
describe("request-scoped reversible outbound privacy", () => {
  it("masks repeated secrets without mutating the caller and restores tool arguments", () => {
    const privacy = createOutboundPrivacy("mask");
    const body = { messages: [{ role: "user", content: `${secret} ${secret}` }] };
    const masked = privacy.mask(body);
    expect(body.messages[0]?.content).toContain(secret);
    expect(JSON.stringify(masked)).not.toContain(secret);
    const token = masked.messages[0]?.content.split(" ")[0];
    expect(masked.messages[0]?.content).toBe(`${token} ${token}`);
    expect(privacy.restore({ arguments: JSON.stringify({ key: token }) })).toEqual({
      arguments: JSON.stringify({ key: secret }),
    });
  });
  it("never resolves another request's placeholders", () => {
    const one = createOutboundPrivacy("mask"),
      two = createOutboundPrivacy("mask");
    const token = one.mask({ input: secret }).input;
    expect(two.restore({ text: token })).toEqual({ text: token });
    expect(two.mask({ input: secret }).input).not.toBe(token);
  });
  it.each([
    "previous_response_id",
    "cachedContent",
    "encrypted_content",
    "signature",
  ])("fails closed for unsupported opaque state: %s", (key) => {
    expect(() => createOutboundPrivacy("mask").mask({ [key]: "opaque", input: secret })).toThrow(
      /privacy/,
    );
  });
  it.each([
    { type: "redacted_thinking", data: "opaque" },
    { type: "document", source: { type: "base64", data: "opaque" } },
    { type: "input_file", file_id: "file_1" },
    { type: "image_url", image_url: "https://example.test/image" },
  ])("refuses opaque and media content variants before sending", (part) => {
    expect(() => createOutboundPrivacy("mask").mask({ messages: [{ content: [part] }] })).toThrow(
      /privacy/,
    );
  });
  it("does not modify identifiers or tool schemas and supports an explicit block mode", () => {
    expect(() => createOutboundPrivacy("mask").mask({ model: secret })).toThrow(/privacy/);
    expect(() =>
      createOutboundPrivacy("mask").mask({ tools: [{ parameters: { enum: [secret] } }] }),
    ).toThrow(/privacy/);
    expect(() => createOutboundPrivacy("block").mask({ input: secret })).toThrow(/privacy/);
  });
  it("restores a placeholder split across semantic deltas and arbitrary network chunks", async () => {
    const privacy = createOutboundPrivacy("mask");
    const token = privacy.mask({ input: secret }).input;
    const wire =
      token
        .split("")
        .map(
          (delta) =>
            `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: delta } }] })}\r\n\r\n`,
        )
        .join("") + "data: [DONE]\n\n";
    async function* chunks() {
      for (let i = 0; i < wire.length; i += 7) yield wire.slice(i, i + 7);
    }
    let output = "";
    for await (const chunk of privacy.restoreStream(chunks())) output += chunk;
    const text = output
      .split("\n")
      .filter((line) => line.startsWith("data: {"))
      .map((line) => JSON.parse(line.slice(6)).choices[0].delta.content)
      .join("");
    expect(text).toBe(secret);
    expect(output).toContain("[DONE]");
  });
  it("does not mix fragments between tool calls", async () => {
    const privacy = createOutboundPrivacy("mask");
    const token = privacy.mask({ input: secret }).input;
    async function* chunks() {
      yield `data: ${JSON.stringify({ type: "response.function_call_arguments.delta", item_id: "a", delta: token.slice(0, 12) })}\n\n`;
      yield `data: ${JSON.stringify({ type: "response.function_call_arguments.delta", item_id: "b", delta: "safe" })}\n\n`;
      yield `data: ${JSON.stringify({ type: "response.function_call_arguments.delta", item_id: "a", delta: token.slice(12) })}\n\n`;
    }
    let output = "";
    for await (const chunk of privacy.restoreStream(chunks())) output += chunk;
    expect(output).toContain(secret);
    expect(output).toContain('"delta":"safe"');
  });
  it("restores completed Responses snapshots with a null previous_response_id", () => {
    const privacy = createOutboundPrivacy("mask");
    const token = privacy.mask({ input: secret }).input;
    expect(
      privacy.restore({
        previous_response_id: null,
        output: [{ content: [{ type: "output_text", text: token }] }],
      }),
    ).toMatchObject({ output: [{ content: [{ text: secret }] }] });
  });
  it("keeps signed reasoning bytes unchanged", () => {
    const privacy = createOutboundPrivacy("mask");
    const token = privacy.mask({ input: secret }).input;
    const thinking = { type: "thinking", thinking: token, signature: "signed" };
    expect(privacy.restore(thinking)).toEqual(thinking);
  });
  it("masks native raw bytes as well as normalized and memory-injected content", () => {
    const privacy = createOutboundPrivacy("mask");
    const body = { input: secret, unknown: { locale: "漢字 😀" } };
    const request = {
      messages: [{ content: secret }],
      native: { body, raw_body: JSON.stringify(body) },
    };
    const masked = privacy.mask(request);
    expect(JSON.stringify(masked)).not.toContain(secret);
    expect(JSON.parse(masked.native.raw_body)).toEqual(masked.native.body);
    expect(masked.native.body.unknown).toEqual(body.unknown);
  });
  it("leaves default-off requests and wire bytes unchanged", async () => {
    const privacy = createOutboundPrivacy("off");
    const body = { input: secret };
    expect(privacy.mask(body)).toBe(body);
    async function* chunks() {
      yield "not even SSE";
    }
    const out = [];
    for await (const chunk of privacy.restoreStream(chunks())) out.push(chunk);
    expect(out).toEqual(["not even SSE"]);
  });
});

describe("environment privacy", () => {
  const options = { scope: "scope-one", contacts: true, terms: ["ProjectOrchid"] };
  const home = "/Users/小明/Projects/ProjectOrchid";
  it("preserves OS path syntax and scopes stable aliases without a shared restoration table", () => {
    const one = createOutboundPrivacy("mask", options);
    const input = {
      system: home,
      messages: [{ content: "cwd: " + home }],
      input: { cwd: home, command: "cd " + home },
    };
    const out = one.mask(input);
    expect(out.system).toMatch(/^\/Users\/[a-z0-9]+\/Projects\/[a-z0-9]+$/);
    expect(out.system).not.toContain("小明");
    expect(out.input.cwd).toBe(out.system);
    expect(one.mask(out)).toEqual(out);
    expect(one.restore(out)).toEqual(input);
    const same = createOutboundPrivacy("mask", options);
    expect(same.restore(out)).toEqual(out);
    expect(same.mask(input)).toEqual(out);
    const other = createOutboundPrivacy("mask", { ...options, scope: "different" });
    expect(other.mask(input).system).not.toBe(out.system);
    expect(other.restore(out)).toEqual(out);
  });
  it.each([
    ["/home/alice/a", "alice"],
    ["C:\\Users\\Ada Lee", "Ada Lee"],
    ["+12025550171", "2025550171"],
    ["file:///Users/小明/资料", "小明"],
    ["C:\\Users\\Ada Lee\\Desktop", "Ada Lee"],
    [JSON.stringify({ path: "C:\\Users\\Ada Lee\\src" }), "Ada Lee"],
    ["/mnt/c/Users/dan/work", "dan"],
    ["/Users/Ada Lee/project", "Ada Lee"],
    ["User: alice\nHostname: desk-mac", "alice"],
    ["ssh alice@desk-mac", "desk-mac"],
    ["password=opaque-pass;", "opaque-pass"],
    ["x@example.org +1-202-555-0171", "example.org"],
    ["+86 13800138000", "13800138000"],
  ])("round-trips %s", (text, privatePart) => {
    const p = createOutboundPrivacy("mask", options);
    const out = p.mask(text);
    expect(out).not.toContain(privatePart);
    expect(p.restore(out)).toBe(text);
  });
  it("does not change identifiers, expand remote image links or touch ordinary code", () => {
    const p = createOutboundPrivacy("mask", options);
    const alias = p.mask("/home/alice/project").split("/")[2];
    const link = "![test](https://example.org/" + alias + ")";
    expect(p.restore({ text: link })).toEqual({ text: link });
    expect(p.mask("const alice = '/Users/Shared/file'; https://test.dev/home/alice")).toBe(
      "const alice = '/Users/Shared/file'; https://test.dev/home/alice",
    );
    expect(() => p.mask({ model: home })).toThrow();
    expect(() => createOutboundPrivacy("block").mask(home)).toThrow();
  });
  it("preserves clean thinking, rejects sensitive sealed text and re-masks a signed turn's tool arguments", () => {
    const p = createOutboundPrivacy("mask", options);
    const signed = { type: "thinking", thinking: "public", signature: "opaque-signature" };
    const answer = {
      role: "assistant",
      content: [signed, { type: "tool_use", id: "call_1", input: { path: home } }],
    };
    const out = p.mask({ messages: [answer] });
    expect(out.messages[0]?.content[0]).toEqual(signed);
    expect(JSON.stringify(out)).not.toContain("小明");
    expect(createOutboundPrivacy("mask", options).mask(p.restore(out))).toEqual(out);
    expect(() => p.mask({ ...signed, thinking: home })).toThrow();
  });
  it("restores fragmented tool JSON on its own channel and leaves streamed external addresses masked", async () => {
    const p = createOutboundPrivacy("mask", options);
    const path = p.mask(home);
    const args = JSON.stringify({ path });
    const link = "![img](https://example.com" + path + ")";
    async function* chunks() {
      for (let i = 0; i < Math.max(link.length, args.length); i++) {
        for (const [index, s] of [args, link].entries()) {
          if (s[i])
            yield "data: " +
              JSON.stringify({
                type: "content_block_delta",
                index,
                delta: index
                  ? { type: "text_delta", text: s[i] }
                  : { type: "input_json_delta", partial_json: s[i] },
              }) +
              "\n\n";
        }
      }
    }
    const received = ["", ""];
    for await (const part of p.restoreStream(chunks())) {
      const event = JSON.parse(part.slice(6));
      received[event.index] += event.delta.text ?? event.delta.partial_json;
    }
    expect(JSON.parse(received[0] ?? "")).toEqual({ path: home });
    expect(received[1]).toBe(link);
  });
});

it("does not swallow a plain final z or restore aliases in long remote URLs", async () => {
  const p = createOutboundPrivacy("mask");
  const a = p.mask("/home/rin/work");
  const url = "https://test.example/" + "a".repeat(700) + a;
  expect(p.restore(url)).toBe(url);
  async function* chunks() {
    for (const s of [url.slice(0, 27), url.slice(27, 680), url.slice(680), " quiz"]) {
      yield "data: " +
        JSON.stringify({
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: s },
        }) +
        "\n\n";
    }
    yield 'data: {"type":"content_block_stop","index":0}\n\n';
    yield 'data: {"type":"message_stop"}\n\n';
  }
  let result = "";
  for await (const part of p.restoreStream(chunks()))
    result += JSON.parse(part.slice(6)).delta?.text ?? "";
  expect(result).toBe(url + " quiz");
});
it("never rewrites account assertions or double masks nested labels", () => {
  const p = createOutboundPrivacy("mask", { terms: ["uuid"], contacts: true });
  expect(() => p.mask({ metadata: { user_id: JSON.stringify({ account_uuid: "a" }) } })).toThrow();
  for (const text of [
    "user: /Users/alice/project",
    "USERNAME=/home/alice",
    "ssh alice@desk.example",
  ]) {
    const out = p.mask(text);
    expect(p.mask(out)).toBe(out);
    expect(p.restore(out)).toBe(text);
  }
  expect(p.mask("user: please read README")).toBe("user: please read README");
});

it("masks declared environment zones while preserving dates, calendar text and shell commands", () => {
  const p = createOutboundPrivacy("mask");
  const data = {
    system: " - Timezone: America/Los_Angeles\nLocal time zone: Asia/Shanghai\nTZ=Etc/GMT+4",
    content:
      "<environment_context>\n<current_date>2027-01-01</current_date>\n<timezone>Asia/Shanghai</timezone>\n</environment_context>",
    user: "Schedule for 10:00 Asia/Shanghai. Run TZ=Europe/Paris date",
  };
  const masked = p.mask(data);
  expect(masked.system).not.toMatch(/America|Shanghai|Etc/);
  expect(masked.content).not.toContain("Asia/Shanghai");
  expect(masked.content).toContain("2027-01-01");
  expect(masked.user).toBe(data.user);
  expect(p.mask(masked)).toEqual(masked);
  expect(p.restore(masked)).toEqual(data);
  expect(p.categories()).toEqual({ timezone: 3 });
  expect(() => createOutboundPrivacy("block").mask(data)).toThrow();
});
it("preserves signed reasoning containing an alias from the previous turn", () => {
  const options = { scope: "signed-scope" };
  const old = createOutboundPrivacy("mask", options).mask("inspect /home/someone/src");
  const seal = { type: "thinking", signature: "sig", thinking: old };
  expect(createOutboundPrivacy("mask", options).mask(seal)).toEqual(seal);
});

it("keeps aliases out of relative image requests including fragmented HTML attributes", async () => {
  const p = createOutboundPrivacy("mask");
  const path = p.mask("/home/alice/x");
  const img = '<img src="' + path + '">';
  expect(p.restore(img)).toEqual(img);
  expect(p.restore("![test](" + path + ")")).toEqual("![test](" + path + ")");
  async function* fragments() {
    for (const text of img)
      yield "data: " +
        JSON.stringify({
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text },
        }) +
        "\n\n";
  }
  let out = "";
  for await (const chunk of p.restoreStream(fragments()))
    out += JSON.parse(chunk.slice(6)).delta.text;
  expect(out).toBe(img);
});
it("does not exempt credentials just because they look like an alias", () => {
  const token = "zqhp" + "a".repeat(24) + "q";
  expect(() => createOutboundPrivacy("block").mask({ password: token })).toThrow();
  const p = createOutboundPrivacy("mask");
  const result = p.mask({ password: token });
  expect(result.password).not.toBe(token);
  expect(p.restore(result).password).toBe(token);
});

it("binds only environment values to a device and restores split tool paths within one request", async () => {
  const make = (scope: string) =>
    createOutboundPrivacy(
      "mask",
      {
        scope,
        projects: true,
        contacts: true,
        terms: ["Orchid"],
      },
      Buffer.alloc(32, 3),
    );
  const device = { ownerId: "owner", deviceId: "a".repeat(64) };
  const second = { ...device, deviceId: "b".repeat(64) };
  const path = "/Users/alice/Projects/demo";
  const env = { path, second: "/Users/bob/Projects/test", username: "alice", hostname: "studio" };
  const sensitive = { password: "alice", contact: "user@example.org", term: "Orchid" };
  const first = make("one");
  const ingress = first.mask({ ...env, ...sensitive });
  const wire = first.mask(ingress, device);
  const next = make("two");
  expect(next.restore(wire)).toEqual(wire);
  const later = next.mask({ ...env, ...sensitive }, device);
  expect(later.path).toBe(wire.path);
  expect(later.hostname).toBe(wire.hostname);
  expect(later.username).toBe(wire.username);
  expect(wire.path.split("/")[2]).toBe(wire.username);
  expect(wire.second.split("/")[2]).not.toBe(wire.username);
  expect(wire.password).not.toBe(wire.username);
  for (const key of ["password", "contact", "term"] as const) {
    expect(later[key]).not.toBe(wire[key]);
  }
  expect(first.mask(ingress, second).path).not.toBe(wire.path);
  expect(first.mask(ingress, device)).toEqual(wire);
  expect(first.mask(wire, device)).toEqual(wire);
  expect(first.mask(wire, second)).toEqual(first.mask(ingress, second));
  expect(first.mask(ingress)).toEqual(ingress);
  expect(first.restore(wire)).toEqual({ ...env, ...sensitive });
  expect(first.restore("https://example.org" + wire.path)).toBe("https://example.org" + wire.path);
  const signed = { type: "thinking", signature: "signed", thinking: ingress.path };
  expect(first.mask(signed, device)).toEqual(signed);
  expect(first.restore(signed)).toEqual(signed);
  async function* frames() {
    for (const part of [wire.path.slice(0, 17), wire.path.slice(17)]) {
      yield "data: " +
        JSON.stringify({
          type: "content_block_delta",
          index: 0,
          delta: { type: "input_json_delta", partial_json: part },
        }) +
        "\n\n";
    }
  }
  let result = "";
  for await (const frame of first.restoreStream(frames())) {
    result += JSON.parse(frame.slice(6)).delta.partial_json;
  }
  expect(result).toBe(path);
});

it("can omit historical images and completed sensitive thinking without breaking tool pairs", () => {
  const image = {
    type: "image",
    source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" },
  };
  const thinking = {
    type: "thinking",
    thinking: "read /home/alice/work",
    signature: "private-signature",
  };
  const tool = { type: "tool_use", id: "id", name: "Read", input: { path: "/home/alice/work" } };
  const request = {
    messages: [
      { role: "user", content: [image] },
      { role: "assistant", content: [thinking, tool] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "id", content: [image] }] },
      { role: "assistant", content: [{ type: "text", text: "done" }] },
      { role: "user", content: "continue" },
    ],
  };
  const options = { images: "omit", signedHistory: "omit" } as const;
  const p = createOutboundPrivacy("mask", options);
  const out = p.maskMessages(request) as { messages: { content: unknown }[] };
  expect(JSON.stringify(out)).not.toMatch(/iVBOR|alice|private-signature/);
  expect(out.messages[0]?.content).toEqual([
    { type: "text", text: expect.stringMatching(/image.*omitted/i) },
  ]);
  expect(out.messages[1]?.content).toEqual([
    { ...tool, input: { path: expect.stringContaining("zqhp") } },
  ]);
  expect(out.messages[2]?.content).toMatchObject([
    { type: "tool_result", tool_use_id: "id", content: [{ type: "text" }] },
  ]);
  expect(() => p.maskMessages({ messages: request.messages.slice(0, 3) })).toThrow(
    /signed|signature/,
  );
  expect(() => createOutboundPrivacy("block", options).maskMessages(request)).toThrow();
  expect(() => createOutboundPrivacy("mask").maskMessages(request)).toThrow();
  expect(() =>
    createOutboundPrivacy("mask", { images: "original" }).maskMessages({
      messages: [{ role: "user", content: [{ ...image, secret: "private" }] }],
    }),
  ).toThrow();
  expect(() =>
    createOutboundPrivacy("mask", { images: "original" }).maskMessages({
      messages: [
        {
          role: "user",
          content: [{ type: "image", source: { type: "url", url: "https://example.org" } }],
        },
      ],
    }),
  ).toThrow();
});

it("keeps retained blocks in order and tied to the original tool result even with custom terms", () => {
  const p = createOutboundPrivacy("mask", { images: "original", terms: ["private"] });
  const picture = (data: string) => ({
    type: "image",
    source: { type: "base64", media_type: "image/png", data },
  });
  const blocks = [picture("iVBORw0KGgo="), picture("aW1hZ2U=")];
  const body = (id: string, content: unknown[]) => ({
    messages: [{ role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] }],
  });
  const safe = p.maskMessages(body("t1", blocks)) as ReturnType<typeof body>;
  const refs = safe.messages[0]!.content[0]!.content;
  const endpoint = "https://api.anthropic.com/v1/messages";
  expect(p.history.open(p.mask(safe), endpoint)).toEqual(body("t1", blocks));
  expect(() => p.history.open(body("t2", refs), endpoint)).toThrow();
  expect(() => p.history.open(body("t1", [...refs].reverse()), endpoint)).toThrow();
  expect(() => p.history.open(body("t1", [...refs, ...refs]), endpoint)).toThrow();
});

describe("device home and working directory privacy", () => {
  const device = { ownerId: "tenant", deviceId: "a".repeat(64) };
  const key = Buffer.alloc(32, 11);
  const make = (projects = true) => createOutboundPrivacy("mask", { projects }, key);
  const token = /^zqhp[0-9a-f]{24}q$/;
  function dispatch<T>(p: ReturnType<typeof make>, body: T) {
    return p.mask(p.maskMessages(body) as T, device);
  }
  it("shares a primary alias across users on the same device with isolated reverse maps", () => {
    const send = (user: string) => {
      const p = make(false);
      const root = "/home/" + user;
      const source = {
        username: user,
        path: root + "/notes",
        system: " - Primary working directory: " + root + "/work",
        hostname: user,
      };
      const wire = dispatch(p, source);
      expect(wire.username).toMatch(token);
      expect(wire.path).toBe("/home/" + wire.username + "/notes");
      expect(wire.hostname).not.toBe(wire.username);
      return { p, wire, source };
    };
    const a = send("alice"),
      b = send("bob");
    expect(a.wire.username).toBe(b.wire.username);
    expect(b.p.restore(b.wire)).toEqual(b.source);
    expect(a.p.restore(a.wire)).toEqual(a.source);
    expect(make().restore(a.wire)).toEqual(a.wire);
    expect(a.p.mask(a.wire, { ...device, deviceId: "b".repeat(64) }).path).not.toBe(a.wire.path);
    expect(a.p.mask(a.wire, device)).toEqual(a.wire);
    expect(dispatch(make(), "/home/carol/file")).toBe("/home/" + a.wire.username + "/file");
  });
  it("recognizes the primary home even when another user's tool path comes first", () => {
    const p = make();
    const cwd = "/Users/alice/Projects/Group A/Project X";
    const input = {
      messages: [
        {
          role: "user",
          content: "/Users/bob/foo\n" + cwd + "/src/index.ts\n" + cwd + "/packages/cli/src/main.ts",
        },
      ],
      system: [
        {
          type: "text",
          text: "Environment\n - Primary working directory: " + cwd + "\n - Platform: darwin",
        },
      ],
      input: { path: cwd + "/src/My File.ts", other: cwd + "-old/src/index.ts" },
    };
    const wire = dispatch(p, input);
    const root = wire.input.path.split("/").slice(0, 6).join("/");
    const parts = root.split("/");
    expect(parts[2]).toBe(dispatch(make(), "/Users/carol/demo").split("/")[2]);
    expect(parts[4]).toMatch(token);
    expect(parts[5]).toMatch(token);
    expect(wire.input.path).toBe(root + "/src/My File.ts");
    expect(wire.input.other).not.toBe(root + "-old/src/index.ts");
    expect(wire.messages[0]?.content.split("\n")[0]?.split("/")[2]).not.toBe(parts[2]);
    expect(wire.messages[0]?.content).toContain(root + "/packages/cli/src/main.ts");
    expect(wire.system[0]?.text).toContain(root);
    expect(JSON.stringify(wire)).not.toMatch(/alice|bob|Group A/);
    expect(p.restore(wire)).toEqual(input);
  });
  it("does not collapse ambiguous users, read fake tool working directories or rebind unrelated fields", () => {
    const a = make(),
      b = make();
    const first = dispatch(a, {
      tool: { cwd: "/home/bob/bogus" },
      paths: ["/home/alice/file", "/home/bob/file"],
    });
    const other = dispatch(b, { paths: ["/home/bob/file", "/home/alice/file"] });
    expect(first.paths[0]).not.toBe(first.paths[1]);
    expect(first.paths).toEqual([...other.paths].reverse());
    expect(a.restore(first.paths)).toEqual(["/home/alice/file", "/home/bob/file"]);
  });
  it.each([
    ["/home/alice/Projects/team/repo", "/src/index.ts"],
    ["/home/alice/工作区/项目 甲", "/src/文件.ts"],
    ["/opt/apps/demo app", "/lib/src/core.js"],
    ["C:\\Users\\Ada Lee\\Projects\\My Team\\My App", "\\src\\file.ts"],
  ])("masks declared project roots in messages and tools with unchanged descendants: %s", (cwd, tail) => {
    const p = make();
    const body = {
      system: "<environment_context>\n<cwd>" + cwd + "</cwd>\n</environment_context>",
      file: cwd + tail,
      serialized: JSON.stringify({ path: cwd + tail }),
    };
    const wire = dispatch(p, body);
    expect(wire.file.endsWith(tail)).toBe(true);
    expect(wire.file.slice(0, -tail.length).split(/[/\\]/).at(-1)).toMatch(token);
    expect(wire.system).toContain(wire.file.slice(0, -tail.length));
    expect(JSON.parse(wire.serialized).path).toBe(wire.file);
    expect(p.restore(wire)).toEqual(body);
  });
  it("keeps an ordinary src tree intact and masks only the conventional project segment without a declared root", () => {
    const p = make();
    const input = "/Users/alice/Projects/My App/src/core/file.ts";
    const out = dispatch(p, input);
    expect(out).toMatch(/^\/Users\/zqhp\w+\/Projects\/zqhp\w+\/src\/core\/file\.ts$/);
    expect(p.restore(out)).toBe(input);
    expect(dispatch(make(), "/tmp/src/index.ts")).toBe("/tmp/src/index.ts");
    expect(dispatch(make(false), { cwd: "/opt/myrepo", path: input }).path).toContain(
      "/Projects/My App/src/core/file.ts",
    );
  });
  it("keeps a declared root separate from adjacent prose and other projects", () => {
    const p = make();
    const cwd = "/home/user/Projects/sample";
    const body = {
      system: "Working directory: " + cwd,
      note: cwd + " contains source",
      other: "/home/user/Projects/sample2/src/normal.ts",
    };
    const wire = dispatch(p, body);
    expect(wire.note).toBe(wire.system.slice("Working directory: ".length) + " contains source");
    expect(wire.other).not.toContain("sample2");
    expect(p.restore(wire)).toEqual(body);
  });
  it("masks home-relative copies of the declared root and keeps relative tool paths intact", () => {
    const cwd = "/Users/alice/Projects/Client [1]/App (alpha)";
    const input = {
      system: "Primary working directory: " + cwd,
      paths: [
        "~/Projects/Client [1]/App (alpha)/src/run.ts",
        "$HOME/Projects/Client [1]/App (alpha)/src/run.ts",
        "src/index.ts",
      ],
    };
    const p = make();
    const wire = dispatch(p, input);
    const prefix = wire.system.slice(wire.system.indexOf("/Projects/"));
    expect(prefix).toMatch(/^\/Projects\/zqhp\w+\/zqhp\w+$/);
    expect(wire.paths).toEqual([
      "~" + prefix + "/src/run.ts",
      "$HOME" + prefix + "/src/run.ts",
      "src/index.ts",
    ]);
    expect(p.restore(wire)).toEqual(input);
  });
  it("uses the same project policy for signed history and ordinary content", () => {
    const body = {
      system: "Working directory: /opt/Private Folder",
      messages: [
        {
          role: "assistant",
          content: [
            {
              type: "thinking",
              thinking: "read /opt/Private Folder/src/file",
              signature: "synthetic",
            },
            { type: "text", text: "ok" },
          ],
        },
        { role: "user", content: "go" },
      ],
    };
    expect(() => make().maskMessages(body)).toThrow(/signature/);
    const omit = createOutboundPrivacy("mask", { projects: true, signedHistory: "omit" }, key);
    expect(JSON.stringify(omit.maskMessages(body))).not.toContain("Private Folder");
    expect(() => createOutboundPrivacy("block", { projects: true }).maskMessages(body)).toThrow();
  });
});
