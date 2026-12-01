import { existsSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { browserTools, checkUrl, isBlockedHost, Screenshotter, ShotCollector } from "../src/integrations/browser.js";

describe("스크린샷 주소 검사", () => {
  it("localhost 와 공개 주소는 허용", () => {
    for (const u of ["http://localhost:3123/", "http://127.0.0.1:3000/guide", "https://pogni.vercel.app/", "http://[::1]:3000/"]) {
      expect(() => checkUrl(u)).not.toThrow();
    }
  });
  it("메타데이터·사설망·다른 스킴은 막음", () => {
    for (const u of [
      "http://169.254.169.254/latest/meta-data/",
      "http://10.0.1.5/",
      "http://172.20.0.1/",
      "http://192.168.0.1/",
      "http://[fd00::1]/",
      "http://[::ffff:169.254.169.254]/",
      "file:///etc/passwd",
      "http://user:pw@example.com/",
      "nope",
    ]) {
      expect(() => checkUrl(u), u).toThrow();
    }
    expect(isBlockedHost("metadata.google.internal")).toBe(true);
    expect(isBlockedHost("172.32.0.1")).toBe(false);
  });
});

describe("찍은 화면 모으기", () => {
  it("같은 화면은 마지막 것만, grant 별로 따로", () => {
    const c = new ShotCollector();
    const shot = (label: string, n: number) => ({ label, data: Buffer.from([n]), mimetype: "image/jpeg" as const });
    c.add("a", shot("mobile x/", 1));
    c.add("a", shot("mobile x/guide", 2));
    c.add("a", shot("mobile x/", 3));
    c.add("b", shot("mobile y/", 4));
    expect(c.take("a").map((s) => [s.label, s.data[0]])).toEqual([
      ["mobile x/guide", 2],
      ["mobile x/", 3],
    ]);
    expect(c.take("a")).toEqual([]);
    expect(c.take("b")).toHaveLength(1);
  });
});

// 이 컨테이너·서버에 헤드리스 Chromium 이 있을 때만 실제로 찍는다 (BROWSER_EXECUTABLE 또는 playwright 기본 위치)
const exe = process.env.BROWSER_EXECUTABLE;
const canLaunch = exe ? existsSync(exe) : false;

describe.skipIf(!canLaunch)("실제 헤드리스 Chromium", () => {
  it("로컬 페이지를 휴대폰 폭으로 찍고 grant 에 모은다", async () => {
    const server = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><title>포그니</title><meta name=viewport content="width=device-width"><h1>촬영 요령</h1>`);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;
    try {
      const collector = new ShotCollector();
      const [tool] = browserTools(new Screenshotter({ executablePath: exe }), collector);
      const out = await tool.handler({ url: `http://localhost:${port}/` }, { repo: "me/app", grantId: "g1" });
      expect(Array.isArray(out)).toBe(true);
      const parts = out as Array<{ type: string; text?: string; data?: string }>;
      expect(parts[0].text).toContain('제목 "포그니"');
      expect(parts[0].text).toContain("HTTP 200");
      const img = Buffer.from(parts[1].data!, "base64");
      expect(img.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8])); // JPEG
      const shots = collector.take("g1");
      expect(shots).toHaveLength(1);
      expect(shots[0].label).toBe(`mobile localhost:${port}`);
    } finally {
      server.close();
    }
  }, 60_000);
});
