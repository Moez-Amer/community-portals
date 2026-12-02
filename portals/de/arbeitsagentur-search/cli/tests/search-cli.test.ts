import { describe, expect, test } from "bun:test"
import { SEARCH_PATH, parseJSON, runWithApi } from "./helpers"

const search = (args: string[], file = "search-hamburg.json") =>
  runWithApi(["search", ...args], { [SEARCH_PATH]: { file } })

interface SearchOut {
  meta: { count: number; page: number; pageSize: number; total: number | null; fetchedBeforeAgeFilter?: number }
  results: Array<Record<string, unknown>>
}

describe("search against a captured response", () => {
  test("json output carries the contract fields and the BA's total", async () => {
    const { result, requests } = await search(["-q", "Data Engineer", "-l", "Hamburg"])
    const out = parseJSON<SearchOut>(result)
    expect(out.meta).toEqual({ count: 4, page: 1, pageSize: 25, total: 94 })
    for (const job of out.results) {
      for (const key of ["id", "title", "company", "location", "date", "url"]) expect(job).toHaveProperty(key)
    }
    expect(out.results[0]).toMatchObject({
      id: "10001-1003552327-S",
      title: "Data Engineer (m/w/d)",
      company: "ADS Allg Deutsche Steuerberatung mbH",
      location: "22297 Hamburg",
      url: "https://www.arbeitsagentur.de/jobsuche/jobdetail/10001-1003552327-S",
      contract: "permanent",
      externalUrl: null,
    })
    expect(requests).toHaveLength(1)
    expect(requests[0].searchParams.get("was")).toBe("Data Engineer")
    expect(requests[0].searchParams.get("wo")).toBe("Hamburg")
    expect(requests[0].searchParams.get("page")).toBe("1")
    expect(requests[0].searchParams.get("size")).toBe("25")
  })

  test("partner-board postings keep their external link; salary ranges become numbers", async () => {
    const out = parseJSON<SearchOut>((await search(["-q", "Data Engineer"])).result)
    const ext = out.results.find((j) => j.id === "13644-313923-S")!
    expect(String(ext.externalUrl)).toStartWith("https://www.get-in-it.de/")
    const paid = out.results.find((j) => j.id === "10001-1004076906-S")!
    expect(paid.salaryMin).toBe(65000)
    expect(paid.salaryMax).toBe(88000)
  })

  test("a reference number with a doubled hyphen survives the round trip", async () => {
    const out = parseJSON<SearchOut>((await search(["-q", "Data Engineer"])).result)
    expect(out.results.map((j) => j.id)).toContain("12951-42498840-1da2-4bfa--S")
  })

  test("--limit caps results client-side without changing the request", async () => {
    const { result, requests } = await search(["-q", "Data Engineer", "--limit", "2"])
    const out = parseJSON<SearchOut>(result)
    expect(out.results).toHaveLength(2)
    expect(requests[0].searchParams.get("size")).toBe("25")
  })

  test("table and plain formats render the captured postings", async () => {
    const table = (await search(["-q", "Data Engineer", "--format", "table"])).result
    expect(table.exitCode).toBe(0)
    expect(table.stdout).toContain("10001-1003552327-S")
    expect(table.stdout.split("\n")[0]).toStartWith("ID")
    const plain = (await search(["-q", "Data Engineer", "--format", "plain"])).result
    expect(plain.exitCode).toBe(0)
    expect(plain.stdout).toContain("partner board: https://www.get-in-it.de/")
    expect(plain.stdout).toContain("65.000 € - 88.000 €")
  })

  test("filters map to the API's own parameters", async () => {
    const { requests } = await search([
      "-q", "Pflegefachkraft", "-l", "80331", "-r", "30", "--worktime", "part",
      "--type", "apprenticeship", "--no-temp-agency", "--page", "3",
    ])
    const p = requests[0].searchParams
    expect(p.get("umkreis")).toBe("30")
    expect(p.get("arbeitszeit")).toBe("tz")
    expect(p.get("angebotsart")).toBe("4")
    expect(p.get("zeitarbeit")).toBe("false")
    expect(p.get("page")).toBe("3")
  })

  test("--no-temp-agency never swallows the flag after it", async () => {
    const { result, requests } = await search(["--no-temp-agency", "-q", "Koch"])
    expect(result.exitCode).toBe(0)
    expect(requests[0].searchParams.get("was")).toBe("Koch")
  })

  test("--jobage rounds up to an API bucket (the API silently ignores other values)", async () => {
    const cases: Array<[string, string | null]> = [["0", "0"], ["1", "1"], ["3", "7"], ["14", "14"], ["20", "28"], ["60", null]]
    for (const [days, bucket] of cases) {
      const { requests } = await search(["-q", "Data Engineer", "--jobage", days])
      expect(requests[0].searchParams.get("veroeffentlichtseit")).toBe(bucket)
    }
  })

  test("an unrecognised location is an error, not an empty result", async () => {
    const { result } = await runWithApi(["search", "-q", "Koch", "-l", "Xyzqwv"], {
      [SEARCH_PATH]: { json: { maxErgebnisse: 0, page: 1, size: 25, woOutput: { suchmodus: "UNGUELTIG" } } },
    })
    expect(result.exitCode).toBe(1)
    expect(result.stdout).toBe("")
    expect(JSON.parse(result.stderr).code).toBe("LOCATION_NOT_FOUND")
  })

  test("one malformed entry does not break the others", async () => {
    const { result } = await runWithApi(["search", "-q", "x"], {
      [SEARCH_PATH]: {
        json: {
          maxErgebnisse: 3,
          ergebnisliste: [null, { stellenangebotsTitel: "no id" }, { referenznummer: "10001-1-S", stellenangebotsTitel: "Koch (m/w/d)", stellenlokationen: "garbage" }],
        },
      },
    })
    const out = parseJSON<SearchOut>(result)
    expect(out.results).toHaveLength(1)
    expect(out.results[0]).toMatchObject({ id: "10001-1-S", title: "Koch (m/w/d)", company: null, location: null, date: null })
  })
})
