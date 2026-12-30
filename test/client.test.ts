import assert from "node:assert/strict";
import { test } from "node:test";

import { buildLayerTree, CoDesignClient, toCdnUrl } from "../src/client.js";
import { resolveScreens } from "../src/tools.js";

test("toCdnUrl 保留签名参数顺序（回归：不能重排 OSS 签名）", () => {
  const out = toCdnUrl("https://cdn4.codesign.qq.com/x.png?a=1&b=2");
  assert.equal(out, "https://cdn4.codesign.qq.com/x.png?a=1&b=2&imageMogr2/format/png");
});

test("getShare 解析画板列表", async (t) => {
  const client = new CoDesignClient("");
  t.mock.method(globalThis, "fetch", async () =>
    new Response(
      JSON.stringify({
        id: 1,
        title: "设计稿",
        team: { name: "团队" },
        permissions: { commentable: true, inspectable: true, assetsDownloadable: false },
        designs: [
          {
            id: 10,
            name: "设计",
            viewport: "mobile",
            sections: [{ screens: [{ id: 100, name: "首页" }, { id: 101, name: "详情" }] }],
          },
        ],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    ),
  );

  const share = await client.getShare(1);
  assert.equal(share.title, "设计稿");
  assert.equal(share.teamName, "团队");
  assert.equal(share.permissions.assetsDownloadable, false);
  assert.deepEqual(share.designs[0].screens, [
    { id: 100, name: "首页" },
    { id: 101, name: "详情" },
  ]);
});

test("未配 Cookie 时读取画板详情抛出带指引的错误", async () => {
  const client = new CoDesignClient("");
  await assert.rejects(
    () => client.getScreen(10, 100),
    (e: any) => e.name === "CoDesignError" && /CODESIGN_COOKIE/.test(e.hint ?? ""),
  );
});

test("鉴权请求同时带 Cookie 与 Bearer，缺失时给出提示", async (t) => {
  const client = new CoDesignClient("access_token=abc; X-Team-Id=42");
  let seen: Headers | undefined;

  t.mock.method(globalThis, "fetch", async (_url: string, init: any) => {
    seen = new Headers(init.headers);
    return new Response(
      JSON.stringify({ id: 100, name: "首页", width: 750, height: 1334, meta_url: "/m.json" }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  });

  const detail = await client.getScreen(10, 100);
  assert.equal(seen?.get("cookie"), "access_token=abc; X-Team-Id=42");
  assert.equal(seen?.get("authorization"), "Bearer abc");
  assert.equal(seen?.get("x-team-id"), "42");
  assert.equal(detail.metaUrl, "https://cdn4.codesign.qq.com/m.json");
});

test("403 会翻译成可操作提示", async (t) => {
  const client = new CoDesignClient("");
  t.mock.method(globalThis, "fetch", async () => new Response("forbidden", { status: 403 }));

  await assert.rejects(
    () => client.getShare(1),
    (e: any) => e.name === "CoDesignError" && /Origin/.test(e.hint ?? ""),
  );
});

test("5xx 会重试，4xx 不重试", async (t) => {
  const client = new CoDesignClient("", { retries: 2 });
  let attempts = 0;

  t.mock.method(globalThis, "fetch", async () => {
    attempts++;
    if (attempts < 3) return new Response("boom", { status: 502 });
    return new Response(JSON.stringify({ id: 1, designs: [] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });

  const share = await client.getShare(1);
  assert.equal(share.id, 1);
  assert.equal(attempts, 3);

  attempts = 0;
  t.mock.method(globalThis, "fetch", async () => {
    attempts++;
    return new Response("nope", { status: 404 });
  });
  await assert.rejects(() => client.getShare(1));
  assert.equal(attempts, 1);
});

test("getShare 解析单画板/选中画板分享（顶层 screens，无 designs）并保留附带详情", async (t) => {
  const client = new CoDesignClient("");
  t.mock.method(globalThis, "fetch", async () =>
    new Response(
      JSON.stringify({
        id: 763584559067859,
        title: "示例设计稿（注册）",
        team: { name: "团队 A" },
        permissions: { commentable: true, inspectable: true, assetsDownloadable: false },
        sharables: { screens: 1 },
        screens: [
          {
            id: 2001,
            name: "注册",
            width: 750,
            height: 1624,
            design_id: 1001,
            source: "sketch",
            cdn_host: "https://cdn4.codesign.qq.com",
            meta_url: "https://cdn4.codesign.qq.com/meta/register.json",
            preview_path: "/screens/register.png",
            original_path: "/screens/register.png",
            slices_url: null,
            slices_count: 0,
            design: {
              id: 1001,
              name: "示例项目",
              viewport: "desktop",
              // 所属设计稿里还有其它未分享画板，不应泄露进分享结果
              sections: [{ screens: [{ id: 2000, name: "未分享页" }, { id: 2001, name: "注册" }] }],
            },
          },
        ],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    ),
  );

  const share = await client.getShare(763584559067859);
  assert.equal(share.designs.length, 1);
  assert.equal(share.designs[0].id, 1001);
  assert.equal(share.designs[0].name, "示例项目");
  assert.equal(share.designs[0].viewport, "desktop");
  assert.equal(share.designs[0].screens.length, 1);
  assert.equal(share.designs[0].screens[0].id, 2001);
  assert.equal(share.designs[0].screens[0].name, "注册");
  assert.equal(share.designs[0].screens[0].detail?.metaUrl, "https://cdn4.codesign.qq.com/meta/register.json");
  assert.equal(share.designs[0].screens[0].detail?.previewUrl, "https://cdn4.codesign.qq.com/screens/register.png");
  assert.equal(share.designs[0].screens[0].detail?.width, 750);
  assert.equal(share.designs[0].screens[0].detail?.height, 1624);
});

test("getShare 按 design_id 分组多个选中画板", async (t) => {
  const client = new CoDesignClient("");
  t.mock.method(globalThis, "fetch", async () =>
    new Response(
      JSON.stringify({
        id: 99,
        title: "多画板分享",
        screens: [
          { id: 1, name: "登录", design_id: 10, design: { id: 10, name: "项目 A" } },
          { id: 2, name: "注册", design_id: 10, design: { id: 10, name: "项目 A" } },
          { id: 3, name: "弹窗", design_id: 20, design: { id: 20, name: "项目 B" } },
        ],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    ),
  );

  const share = await client.getShare(99);
  assert.equal(share.designs.length, 2);
  assert.deepEqual(
    share.designs.map((d) => ({ id: d.id, name: d.name, ids: d.screens.map((s) => s.id) })),
    [
      { id: 10, name: "项目 A", ids: [1, 2] },
      { id: 20, name: "项目 B", ids: [3] },
    ],
  );
});

test("resolveScreens 复用分享附带的画板详情：无 Cookie 也能拉取图层树", async (t) => {
  const seenUrls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    seenUrls.push(url);
    if (url.includes("/api/sharings/")) {
      return new Response(
        JSON.stringify({
          id: 500,
          title: "单画板公开分享",
          screens: [
            {
              id: 2001,
              name: "注册",
              width: 750,
              height: 1624,
              design_id: 1001,
              meta_url: "https://cdn4.codesign.qq.com/meta/register.json",
              preview_path: "/screens/register.png",
              slices_url: null,
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url.includes("/meta/register.json")) {
      return new Response(
        JSON.stringify({
          name: "注册",
          width: 750,
          height: 1624,
          object_id: "root",
          layers: [{ object_id: "L1", parent_id: "root", name: "标题", type: "text", rect: { x: 0, y: 0, width: 100, height: 30 } }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("unexpected", { status: 404 });
  });

  // 不配 Cookie
  const client = new CoDesignClient("");
  const share = await client.getShare(500);
  const targets = await resolveScreens(client, share, undefined, { meta: true, slices: true });

  assert.equal(targets.length, 1);
  assert.equal(targets[0].detail.name, "注册");
  assert.equal(targets[0].tree?.layers.length, 1);
  // 没有请求需要鉴权的 /api/designs/:id/screens/:id
  assert.ok(!seenUrls.some((u) => u.includes("/api/designs/")));
});

test("resolveScreens 跨团队外部分享：带 Cookie 补拉切图 403 时优雅回退到附带详情", async (t) => {
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (url.includes("/api/sharings/")) {
      return new Response(
        JSON.stringify({
          id: 501,
          title: "外部单画板分享",
          screens: [
            {
              id: 2001,
              name: "注册",
              width: 750,
              height: 1624,
              design_id: 1001,
              meta_url: "https://cdn4.codesign.qq.com/meta/register.json",
              preview_path: "/screens/register.png",
              slices_url: null,
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url.includes("/api/designs/1001/screens/2001")) {
      return new Response(JSON.stringify({ message: "非项目成员" }), { status: 403 });
    }
    if (url.includes("/meta/register.json")) {
      return new Response(
        JSON.stringify({ name: "注册", width: 750, height: 1624, object_id: "root", layers: [] }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("unexpected", { status: 404 });
  });

  const client = new CoDesignClient("access_token=other_team_token");
  const share = await client.getShare(501);
  const targets = await resolveScreens(client, share, undefined, { meta: true, slices: true });

  assert.equal(targets.length, 1);
  assert.equal(targets[0].detail.previewUrl, "https://cdn4.codesign.qq.com/screens/register.png");
  assert.equal(targets[0].tree?.name, "注册");
});
