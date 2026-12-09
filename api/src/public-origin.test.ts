import { afterEach, expect, test } from "bun:test";

import {
  getLearnedPublicOrigin,
  recordPublicOrigin,
  resetLearnedPublicOriginForTest,
} from "./public-origin";

const requestWith = (headers: Record<string, string>): Request =>
  new Request("http://127.0.0.1:43011/api/health", { headers });

afterEach(() => {
  resetLearnedPublicOriginForTest();
});

test("learns origin from X-Forwarded-Proto + Host", () => {
  recordPublicOrigin(requestWith({ host: "agents.example.com", "x-forwarded-proto": "https" }));
  expect(getLearnedPublicOrigin()).toBe("https://agents.example.com");
});

test("X-Forwarded-Host wins over Host and only the first entry is used", () => {
  recordPublicOrigin(
    requestWith({
      host: "internal:43011",
      "x-forwarded-proto": "https, http",
      "x-forwarded-host": "Public.Example.com:8443, proxy.internal",
    }),
  );
  expect(getLearnedPublicOrigin()).toBe("https://public.example.com:8443");
});

test("ignores requests without the proxy protocol header", () => {
  recordPublicOrigin(requestWith({ host: "agents.example.com" }));
  expect(getLearnedPublicOrigin()).toBeNull();
});

test("ignores non-http protocols and loopback hosts", () => {
  recordPublicOrigin(requestWith({ host: "agents.example.com", "x-forwarded-proto": "ftp" }));
  expect(getLearnedPublicOrigin()).toBeNull();

  for (const host of ["localhost:43011", "127.0.0.1:43011", "127.9.9.9", "[::1]"]) {
    recordPublicOrigin(requestWith({ host, "x-forwarded-proto": "https" }));
    expect(getLearnedPublicOrigin()).toBeNull();
  }
});

test("a later public request overwrites the learned origin", () => {
  recordPublicOrigin(requestWith({ host: "a.example.com", "x-forwarded-proto": "https" }));
  recordPublicOrigin(requestWith({ host: "b.example.com", "x-forwarded-proto": "http" }));
  expect(getLearnedPublicOrigin()).toBe("http://b.example.com");
});
