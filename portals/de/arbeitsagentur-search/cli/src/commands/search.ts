import {
  OFFER_TYPE,
  PAGE_SIZE,
  SEARCH_URL,
  WORKTIME,
  apiFetch,
  formatSalary,
  jobageBucket,
  mapResults,
  stripInvisible,
  writeError,
  type JobResult,
} from "../helpers.js"

export interface SearchOpts {
  query?: string
  location?: string
  radius?: number
  jobage?: number
  worktime?: string
  type?: string
  noTempAgency: boolean
  page: number
  limit?: number
  format: "json" | "table" | "plain"
  /** Injected by tests; defaults to the real clock. */
  today?: Date
}

export function buildUrl(opts: SearchOpts): string {
  const params = new URLSearchParams()
  if (opts.query) params.set("was", opts.query)
  if (opts.location) params.set("wo", opts.location)
  if (opts.radius !== undefined) params.set("umkreis", String(opts.radius))
  if (opts.jobage !== undefined) {
    const bucket = jobageBucket(opts.jobage)
    if (bucket !== null) params.set("veroeffentlichtseit", String(bucket))
  }
  if (opts.worktime) params.set("arbeitszeit", WORKTIME[opts.worktime])
  if (opts.type) params.set("angebotsart", OFFER_TYPE[opts.type])
  if (opts.noTempAgency) params.set("zeitarbeit", "false")
  params.set("page", String(opts.page))
  params.set("size", String(PAGE_SIZE))
  return `${SEARCH_URL}?${params.toString()}`
}

/** ISO date (YYYY-MM-DD) `days` before `today`, in UTC. */
export function cutoffDate(today: Date, days: number): string {
  const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()))
  d.setUTCDate(d.getUTCDate() - days)
  return d.toISOString().slice(0, 10)
}

/**
 * Keep postings published within `days` of `today`. The API only filters by
 * 0/1/7/14/28-day buckets, so this trims a rounded-up bucket to the exact age.
 * A posting without a date is kept: dropping it would hide a live job.
 */
export function filterByAge<T extends { date: string | null }>(jobs: T[], days: number, today: Date): T[] {
  const cutoff = cutoffDate(today, days)
  return jobs.filter((j) => j.date === null || j.date >= cutoff)
}

function renderTable(jobs: JobResult[]): string {
  if (jobs.length === 0) return "No results."
  const rows = jobs.map((j) => {
    const id = j.id.slice(0, 26).padEnd(26)
    const title = j.title.slice(0, 40).padEnd(40)
    const company = (j.company || "—").slice(0, 26).padEnd(26)
    const loc = (j.location || "—").slice(0, 22).padEnd(22)
    return `${id} ${title} ${company} ${loc} ${j.date || "—"}`
  })
  const header =
    "ID".padEnd(26) + " " + "TITLE".padEnd(40) + " " + "COMPANY".padEnd(26) + " " + "LOCATION".padEnd(22) + " DATE"
  return [header, "-".repeat(header.length), ...rows].join("\n")
}

function renderPlain(jobs: JobResult[]): string {
  return jobs
    .map((j) => {
      const extras = [j.workTime, j.contract, formatSalary(j), j.remotePossible ? "remote possible" : null]
        .filter(Boolean)
        .join(" · ")
      return [
        j.title,
        `  ${j.company || "—"} · ${j.location || "—"} · ${j.date || "—"}`,
        extras ? `  ${extras}` : null,
        `  id: ${j.id}`,
        `  ${j.url}`,
        j.externalUrl ? `  partner board: ${j.externalUrl}` : null,
      ]
        .filter((l): l is string => l !== null)
        .join("\n")
    })
    .join("\n\n")
}

export async function runSearch(opts: SearchOpts): Promise<number> {
  try {
    const data = (await apiFetch(buildUrl(opts))) as Record<string, unknown> | null
    if (data === null || typeof data !== "object") {
      writeError("search endpoint returned no data", "SEARCH_FAILED")
      return 1
    }
    // An unknown place is not an empty result: the API flags it and returns 0
    // hits, which would read as "no jobs here".
    const wo = data.woOutput as Record<string, unknown> | undefined
    if (opts.location && wo?.suchmodus === "UNGUELTIG") {
      writeError(
        `the Bundesagentur did not recognise the location "${opts.location}" - use a German city or postcode, e.g. "Hamburg" or "20095"`,
        "LOCATION_NOT_FOUND",
      )
      return 1
    }

    let jobs = mapResults(data.ergebnisliste)
    const fetched = jobs.length
    // The API only knows 1/7/14/28-day windows; trim to the exact age asked for.
    if (opts.jobage !== undefined) jobs = filterByAge(jobs, opts.jobage, opts.today ?? new Date())
    jobs = stripInvisible(jobs)
    if (opts.limit !== undefined) jobs = jobs.slice(0, opts.limit)

    if (opts.format === "table") {
      process.stdout.write(renderTable(jobs) + "\n")
    } else if (opts.format === "plain") {
      process.stdout.write((jobs.length ? renderPlain(jobs) : "No results.") + "\n")
    } else {
      const total = typeof data.maxErgebnisse === "number" ? data.maxErgebnisse : null
      process.stdout.write(
        JSON.stringify(
          {
            meta: {
              count: jobs.length,
              page: opts.page,
              pageSize: PAGE_SIZE,
              total,
              ...(opts.jobage !== undefined ? { fetchedBeforeAgeFilter: fetched } : {}),
            },
            results: jobs,
          },
          null,
          2,
        ) + "\n",
      )
    }
    return 0
  } catch (e) {
    writeError(e instanceof Error ? e.message : String(e), "SEARCH_FAILED")
    return 1
  }
}
