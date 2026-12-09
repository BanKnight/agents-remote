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

test("uses Host, not a client-supplied X-Forwarded-Host, and only the first proto entry", () => {
  recordPublicOrigin(
    requestWith({
      host: "Public.Example.com:8443",
      "x-forwarded-proto": "https, http",
      "x-forwarded-host": "evil.example.net",
    }),
  );
  expect(getLearnedPublicOrigin()).toBe("https://public.example.com:8443");
});

test("ignores requests without the proxy protocol header", () => {
  recordPublicOrigin(requestWith({ host: "agents.example.com" }));
  expect(getLearnedPublicOrigin()).toBeNull();
});

test("ignores non-http protocols and non-public hosts", () => {
  recordPublicOrigin(requestWith({ host: "agents.example.com", "x-forwarded-proto": "ftp" }));
  expect(getLearnedPublicOrigin()).toBeNull();

  for (const host of [
    "localhost:43011",
    "localhost.:43011",
    "app.localhost",
    "127.0.0.1:43011",
    "127.9.9.9",
    "[::1]",
    "[::ffff:127.0.0.1]",
    "10.0.0.7:43011",
    "192.168.1.20",
    "172.20.0.3",
    "0.0.0.0:43011",
  ]) {
    recordPublicOrigin(requestWith({ host, "x-forwarded-proto": "https" }));
    expect(getLearnedPublicOrigin()).toBeNull();
  }
});

test("a later public request overwrites the learned origin", () => {
  recordPublicOrigin(requestWith({ host: "a.example.com", "x-forwarded-proto": "https" }));
  recordPublicOrigin(requestWith({ host: "b.example.com", "x-forwarded-proto": "http" }));
  expect(getLearnedPublicOrigin()).toBe("http://b.example.com");
});
