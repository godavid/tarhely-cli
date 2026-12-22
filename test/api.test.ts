import { describe, expect, it } from "vitest";
import { EXIT_CODES, TarhelyError } from "../src/errors.js";
import {
  apiDetail,
  apiHeaders,
  apiList,
  apiRow,
  assertReadOnlyEndpoint,
  downloadLetter,
  isNewLetter,
  type LetterRow,
  type MailboxRef,
  type PageLike,
  readQuotaPercent,
  type SniffedState,
  sanitizeSuggestedFileName,
  slugify,
  toMailboxRefs
} from "../src/tarhely/api.js";

const testMailbox: MailboxRef = {
  index: 0,
  name: "12345678 (Példa Kft.)",
  slug: "12345678-pelda-kft",
  addressId: "addr-001"
};

const testSniffed: SniffedState = {
  addressId: "addr-001",
  xsrf: "token-xyz",
  mailboxes: [testMailbox]
};

const sampleRow: LetterRow = {
  eid: "000000012026010100000001",
  sender: "NAV",
  senderFull: "Nemzeti Adó- és Vámhivatal",
  recipient: "Példa Kft.",
  type: "Adóigazolás",
  desc: "Tájékoztatás adóügyben",
  receivedAt: "2026-01-01 10:00",
  receivedOn: "2026-01-01",
  size: 2048
};

describe("slugify", () => {
  it("converts Hungarian accented characters and punctuation to lowercase hyphens", () => {
    expect(slugify("12345678 (Példa Kft.)")).toBe("12345678-pelda-kft");
  });

  it("falls back to postafiok for non-alphanumeric input", () => {
    expect(slugify("---")).toBe("postafiok");
  });

  it("truncates long slug to 60 characters", () => {
    expect(slugify("a".repeat(100))).toHaveLength(60);
  });
});

describe("toMailboxRefs", () => {
  it("transforms mailbox array with index, name, slug, and addressId", () => {
    expect(toMailboxRefs([{ mailboxName: "Példa Kft.", azonosito: "addr-001" }])).toEqual([
      {
        index: 0,
        name: "Példa Kft.",
        slug: "pelda-kft",
        addressId: "addr-001"
      }
    ]);
  });

  it("falls back to megnevezes when mailboxName is missing", () => {
    expect(toMailboxRefs([{ megnevezes: "Példa Kft.", azonosito: "addr-002" }])[0]?.name).toBe(
      "Példa Kft."
    );
  });

  it("falls back to default numbered name when name properties are absent", () => {
    expect(toMailboxRefs([{ azonosito: "addr-003" }])[0]?.name).toBe("postafiók 1");
  });

  it("skips entries without azonosito", () => {
    expect(toMailboxRefs([{ mailboxName: "Hiányos Kft." }])).toEqual([]);
  });

  it("returns empty array for non-array input", () => {
    expect(toMailboxRefs(null)).toEqual([]);
  });
});

describe("apiHeaders", () => {
  it("returns address-id and x-xsrf-token when addressId matches", () => {
    expect(apiHeaders(testSniffed, testMailbox)).toEqual({
      "address-id": "addr-001",
      "x-xsrf-token": "token-xyz"
    });
  });

  it("omits x-xsrf-token when sniffed xsrf is null", () => {
    expect(apiHeaders({ addressId: "addr-001", xsrf: null, mailboxes: [] }, testMailbox)).toEqual({
      "address-id": "addr-001"
    });
  });

  it("throws TarhelyError portalChanged when addressId mismatches", () => {
    expect(() =>
      apiHeaders({ addressId: "addr-other", xsrf: null, mailboxes: [] }, testMailbox)
    ).toThrow(
      expect.objectContaining({
        code: EXIT_CODES.portalChanged
      })
    );
  });
});

describe("apiRow", () => {
  it("maps raw API response fields into LetterRow", () => {
    const raw = {
      erkeztetesiSzam: "000000012026010100000001",
      feladoRovidNev: "NAV",
      feladoNev: "Nemzeti Adó- és Vámhivatal",
      cimzettNev: "Példa Kft.",
      dokumentumTipus: "Adóigazolás",
      dokumentumLeiras: "Tájékoztatás adóügyben",
      erkezesiDatum: 1704067200000,
      fajlMeret: 1024
    };
    expect(apiRow(raw)).toEqual({
      eid: "000000012026010100000001",
      sender: "NAV",
      senderFull: "Nemzeti Adó- és Vámhivatal",
      recipient: "Példa Kft.",
      type: "Adóigazolás",
      desc: "Tájékoztatás adóügyben",
      receivedAt: "2024-01-01 00:00",
      receivedOn: "2024-01-01",
      size: 1024
    });
  });

  it("reads the arrival time in UTC, not in the host zone, across a DST switch", () => {
    // A vitest.config.ts zónájában (America/New_York) az átállás 2026-03-08T07:00Z.
    // A zóna nélkül (UTC-ben) a helyi idős átírás is átmenne.
    const before = "2026-03-08T06:30:00Z";
    const after = "2026-03-08T07:30:00Z";
    expect([before, after].map((ts) => new Date(ts).getTimezoneOffset())).toEqual([300, 240]);
    expect([before, after].map((ts) => apiRow({ erkezesiDatum: ts }).receivedAt)).toEqual([
      "2026-03-08 06:30",
      "2026-03-08 07:30"
    ]);
  });

  it("falls back to feladoNev when feladoRovidNev is missing", () => {
    expect(apiRow({ feladoNev: "Példa Kft." }).sender).toBe("Példa Kft.");
  });

  it("handles missing optional fields with safe defaults", () => {
    expect(apiRow({})).toEqual({
      eid: null,
      sender: "",
      senderFull: "",
      recipient: "",
      type: "",
      desc: "",
      receivedAt: "",
      receivedOn: "",
      size: null
    });
  });
});

describe("isNewLetter", () => {
  it("returns false when eid is null", () => {
    expect(isNewLetter({ ...sampleRow, eid: null }, new Set(), null)).toBe(false);
  });

  it("returns false when eid is empty string", () => {
    expect(isNewLetter({ ...sampleRow, eid: "" }, new Set(), null)).toBe(false);
  });

  it("returns false when eid already exists in knownIds", () => {
    expect(isNewLetter(sampleRow, new Set(["000000012026010100000001"]), null)).toBe(false);
  });

  it("returns true when eid is unknown and since is null", () => {
    expect(isNewLetter(sampleRow, new Set(), null)).toBe(true);
  });

  it("returns true when receivedOn matches the since threshold", () => {
    expect(isNewLetter({ ...sampleRow, receivedOn: "2026-01-01" }, new Set(), "2026-01-01")).toBe(
      true
    );
  });

  it("returns true when receivedOn is after the since threshold", () => {
    expect(isNewLetter({ ...sampleRow, receivedOn: "2026-01-02" }, new Set(), "2026-01-01")).toBe(
      true
    );
  });

  it("returns false when receivedOn is before the since threshold", () => {
    expect(isNewLetter({ ...sampleRow, receivedOn: "2025-12-31" }, new Set(), "2026-01-01")).toBe(
      false
    );
  });
});

describe("sanitizeSuggestedFileName", () => {
  it("keeps Hungarian letters and replaces spaces and slashes with hyphens", () => {
    expect(sanitizeSuggestedFileName("Példa/Kft adat 2026.pdf")).toBe("Példa-Kft-adat-2026.pdf");
  });

  it("strips leading dots", () => {
    expect(sanitizeSuggestedFileName("...rejtett.pdf")).toBe("rejtett.pdf");
  });

  it("returns download.bin when input resolves to empty string", () => {
    expect(sanitizeSuggestedFileName("")).toBe("download.bin");
  });

  it("limits sanitized file name to 80 characters", () => {
    expect(sanitizeSuggestedFileName("a".repeat(100))).toHaveLength(80);
  });
});

describe("apiList", () => {
  it("fetches messages and maps them to letter rows", async () => {
    const fakePage: PageLike = {
      evaluate: async () => ({
        status: 200,
        body: {
          uzenetek: [
            {
              erkeztetesiSzam: "000000012026010100000001",
              feladoNev: "NAV",
              erkezesiDatum: 1704067200000
            }
          ],
          uzenetekSzama: 1
        }
      })
    };
    const rows = await apiList(fakePage, testSniffed, testMailbox);
    expect(rows[0]?.eid).toBe("000000012026010100000001");
  });
});

describe("apiList truncation", () => {
  function withPages(...pages: unknown[]): PageLike {
    return { evaluate: async () => ({ status: 200, body: pages.shift() }) };
  }

  it.each([120, undefined])(
    "rejects an empty page before the reported total (next total: %s)",
    async (nextTotal) => {
      const fakePage = withPages(
        { uzenetek: Array.from({ length: 100 }, () => ({})), uzenetekSzama: 120 },
        { uzenetek: [], uzenetekSzama: nextTotal }
      );
      await expect(apiList(fakePage, testSniffed, testMailbox)).rejects.toMatchObject({
        code: EXIT_CODES.portalChanged,
        message: expect.stringContaining("üres lapot")
      });
    }
  );

  it("keeps reading when a nonempty page omits the earlier total", async () => {
    const row = { uzenetek: [{}] };
    const fakePage = withPages({ ...row, uzenetekSzama: 2 }, row, row, { uzenetek: [] });
    await expect(apiList(fakePage, testSniffed, testMailbox)).resolves.toHaveLength(3);
  });

  it.each([0, 1])("checks page 51 for %i extra rows when the total is missing", async (extra) => {
    let calls = 0;
    const fakePage: PageLike = {
      evaluate: async (_fn, request) => {
        const { pageNumber } = request.payload as { pageNumber: number };
        expect(pageNumber).toBe(calls);
        calls += 1;
        const uzenetek = Array.from({ length: pageNumber < 50 ? 100 : extra }, () => ({}));
        return { status: 200, body: { uzenetek } };
      }
    };
    const rows = apiList(fakePage, testSniffed, testMailbox);
    if (extra === 0) {
      await expect(rows).resolves.toHaveLength(5000);
    } else {
      await expect(rows).rejects.toMatchObject({ code: EXIT_CODES.portalChanged });
    }
    expect(calls).toBe(51);
  });

  it("fails with a portal error instead of silently truncating after 50 pages", async () => {
    let calls = 0;
    const fakePage: PageLike = {
      evaluate: async () => {
        calls += 1;
        return {
          status: 200,
          body: {
            uzenetek: Array.from({ length: 100 }, (_, i) => ({
              erkeztetesiSzam: `${calls}-${i}`
            })),
            uzenetekSzama: 6000
          }
        };
      }
    };
    await expect(apiList(fakePage, testSniffed, testMailbox)).rejects.toMatchObject({
      code: EXIT_CODES.portalChanged
    });
    expect(calls).toBe(50);
  });

  it("returns every row when the last page completes the total", async () => {
    const fakePage: PageLike = {
      evaluate: async (_fn: unknown, request: unknown) => {
        const page = (request as { payload: { pageNumber: number } }).payload.pageNumber;
        return {
          status: 200,
          body: {
            uzenetek: Array.from({ length: page === 1 ? 20 : 100 }, (_, i) => ({
              erkeztetesiSzam: `${page}-${i}`
            })),
            uzenetekSzama: 120
          }
        };
      }
    };
    expect(await apiList(fakePage, testSniffed, testMailbox)).toHaveLength(120);
  });
});

describe("apiDetail", () => {
  it("fetches letter details by registration number", async () => {
    const fakePage: PageLike = {
      evaluate: async () => ({
        status: 200,
        body: {
          fajlNev: "level.pdf",
          hivatkozottErkeztetesiSzam: "000000012026010100000002",
          megjegyzes: "Fontos értesítés"
        }
      })
    };
    const detail = await apiDetail(fakePage, testSniffed, testMailbox, "000000012026010100000001");
    expect(detail).toEqual({
      fileName: "level.pdf",
      referencedRegistrationNumber: "000000012026010100000002",
      note: "Fontos értesítés"
    });
  });
});

describe("downloadLetter", () => {
  it("downloads binary content and returns sanitized file name with buffer", async () => {
    const fakePage: PageLike = {
      evaluate: async () => ({
        status: 200,
        contentType: "application/octet-stream",
        body: Buffer.from("tartalom").toString("base64")
      })
    };
    const file = await downloadLetter(
      fakePage,
      testSniffed,
      testMailbox,
      "000000012026010100000001",
      "irat.pdf"
    );
    expect(file.bytes.toString()).toBe("tartalom");
  });

  it("rejects when content-type is html", async () => {
    const fakePage: PageLike = {
      evaluate: async () => ({
        status: 200,
        contentType: "text/html; charset=utf-8",
        body: Buffer.from("<html></html>").toString("base64")
      })
    };
    await expect(
      downloadLetter(fakePage, testSniffed, testMailbox, "000000012026010100000001", "irat.pdf")
    ).rejects.toThrow(TarhelyError);
  });

  it("rejects when content-type is json", async () => {
    const fakePage: PageLike = {
      evaluate: async () => ({
        status: 200,
        contentType: "application/json",
        body: Buffer.from("{}").toString("base64")
      })
    };
    await expect(
      downloadLetter(fakePage, testSniffed, testMailbox, "000000012026010100000001", "irat.pdf")
    ).rejects.toThrow(TarhelyError);
  });

  it("rejects when downloaded body is empty", async () => {
    const fakePage: PageLike = {
      evaluate: async () => ({
        status: 200,
        contentType: "application/octet-stream",
        body: ""
      })
    };
    await expect(
      downloadLetter(fakePage, testSniffed, testMailbox, "000000012026010100000001", "irat.pdf")
    ).rejects.toThrow("üres letöltés");
  });

  it("rejects when status is not 200", async () => {
    const fakePage: PageLike = {
      evaluate: async () => ({
        status: 404,
        body: "Nem található"
      })
    };
    await expect(
      downloadLetter(fakePage, testSniffed, testMailbox, "000000012026010100000001", "irat.pdf")
    ).rejects.toThrow("HTTP 404");
  });
});

describe("read-only endpoint guard", () => {
  it("rejects any endpoint outside the read-only allowlist", () => {
    const forbidden: [string, string][] = [
      ["POST", "/uzenet/torles/000000012026010100000001"],
      ["DELETE", "/uzenet/beerkezett/000000012026010100000001"],
      ["PUT", "/uzenet/beerkezett/000000012026010100000001"],
      ["POST", "/uzenet/beerkezett/000000012026010100000001"],
      ["GET", "/uzenetek/BEERKEZETT/kereses"],
      ["POST", "/mailbox/details"],
      ["GET", "/uzenet/beerkezett/"],
      ["GET", "/uzenet/beerkezett/a/torles"],
      ["GET", "/uzenet/beerkezett/../torles"],
      ["GET", "/uzenet/beerkezett/a%2Ftorles"],
      ["GET", "/uzenet/beerkezett/%2e%2e"],
      ["GET", "/uzenet/letoltes/beerkezett/%2E%2E"],
      ["GET", "/uzenet/beerkezett/a%5ctorles"],
      ["GET", "/uzenet/letoltes/beerkezett/a%2ftorles"],
      ["GET", "/uzenet/letoltes/beerkezett/a%5Ctorles"],
      ["GET", "/uzenet/letoltes/beerkezett/1?torles=1"],
      ["GET", "/mailbox/reload"],
      ["POST", "/uzenet/kuldes"]
    ];
    for (const [method, path] of forbidden) {
      expect(() => assertReadOnlyEndpoint(method, path), `${method} ${path}`).toThrow(TarhelyError);
    }
  });

  it("accepts the four read-only endpoints", () => {
    assertReadOnlyEndpoint("POST", "/uzenetek/BEERKEZETT/kereses");
    assertReadOnlyEndpoint("GET", "/uzenet/beerkezett/000000012026010100000001");
    assertReadOnlyEndpoint("GET", "/uzenet/letoltes/beerkezett/000000012026010100000001");
    assertReadOnlyEndpoint("GET", "/mailbox/details");
  });

  it("issues only allowlisted calls from apiList, apiDetail, downloadLetter and readQuotaPercent", async () => {
    const calls: string[] = [];
    const fakePage: PageLike = {
      evaluate: async (_fn, request) => {
        calls.push(`${request.method} ${request.path}`);
        if (request.path.includes("/uzenetek/")) {
          return { status: 200, body: { uzenetek: [], uzenetekSzama: 0 } };
        }
        if (request.path.includes("/letoltes/")) {
          return {
            status: 200,
            contentType: "application/octet-stream",
            body: Buffer.from("tartalom").toString("base64")
          };
        }
        return { status: 200, body: {} };
      }
    };
    const eid = "000000012026010100000001";
    await apiList(fakePage, testSniffed, testMailbox);
    await apiDetail(fakePage, testSniffed, testMailbox, eid);
    await downloadLetter(fakePage, testSniffed, testMailbox, eid, "irat.pdf");
    await readQuotaPercent(fakePage, testSniffed, testMailbox);
    expect(calls).toEqual([
      "POST /levelezes/api/uzenetek/BEERKEZETT/kereses",
      `GET /levelezes/api/uzenet/beerkezett/${eid}`,
      `GET /levelezes/api/uzenet/letoltes/beerkezett/${eid}`,
      "GET /levelezes/api/mailbox/details"
    ]);
  });

  it.each(["a/torles", "a\\torles"])(
    "does not send a call for an id with a separator: %s",
    async (eid) => {
      let sent = 0;
      const fakePage: PageLike = {
        evaluate: async () => {
          sent += 1;
          return { status: 200, body: {} };
        }
      };
      await expect(apiDetail(fakePage, testSniffed, testMailbox, eid)).rejects.toThrow(
        "engedélylistán"
      );
      await expect(
        downloadLetter(fakePage, testSniffed, testMailbox, eid, "irat.pdf")
      ).rejects.toThrow("engedélylistán");
      expect(sent).toBe(0);
    }
  );

  it("does not send a call whose path fails the guard", async () => {
    let sent = 0;
    const fakePage: PageLike = {
      evaluate: async () => {
        sent += 1;
        return { status: 200, body: {} };
      }
    };
    await expect(apiDetail(fakePage, testSniffed, testMailbox, "a.b")).rejects.toThrow(
      TarhelyError
    );
    expect(sent).toBe(0);
  });
});
