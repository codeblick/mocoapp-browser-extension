import RedmineClient from "../../src/js/api/RedmineClient"

const field = (name, value, attrs = {}) => ({ name, value, type: "text", ...attrs })
const option = (value, textContent, selected = false) => ({ value, textContent, selected })

const fakeForm = ({ action = "/time_entries", fields, activities }) => ({
  getAttribute: (attr) => (attr === "action" ? action : null),
  querySelectorAll: (selector) =>
    selector.includes("option") ? activities : fields.filter((field) => field.name),
})

const fakeDocument = ({ form = null, errors = [] } = {}) => ({
  querySelector: (selector) => (selector.startsWith("form") ? form : null),
  querySelectorAll: () => errors.map((textContent) => ({ textContent })),
})

describe("RedmineClient", () => {
  const baseUrl = "https://redmine-fnz.cob-staging.de"
  const activities = [
    option("", "--- Bitte auswählen ---"),
    option("8", "Design"),
    option("9", "Entwicklung"),
    option("10", "Support", true),
  ]
  const form = fakeForm({
    fields: [
      field("authenticity_token", "csrf-token", { type: "hidden" }),
      field("back_url", "/issues/16909", { type: "hidden" }),
      field("time_entry[issue_id]", "16909"),
      field("time_entry[user_id]", "5"),
      field("time_entry[spent_on]", "2026-12-28"),
      field("time_entry[hours]", ""),
      field("time_entry[comments]", ""),
      field("time_entry[activity_id]", "10"),
      field("commit", "Anlegen", { type: "submit" }),
    ],
    activities,
  })

  const formResponse = { ok: true, status: 200, url: `${baseUrl}/issues/16909/time_entries/new` }
  const successResponse = {
    ok: true,
    status: 200,
    redirected: true,
    text: jest.fn().mockResolvedValue("<html></html>"),
  }

  const createClient = (fetchImpl, documents = [fakeDocument({ form })]) => {
    const parseHtml = jest.fn()
    documents.forEach((document) => parseHtml.mockReturnValueOnce(document))
    return new RedmineClient({ baseUrl, fetchImpl, parseHtml })
  }

  it("books time through the Redmine time entry form", async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce({ ...formResponse, text: jest.fn().mockResolvedValue("form") })
      .mockResolvedValueOnce(successResponse)
    const client = createClient(fetchImpl)

    await client.createTimeEntry({
      issueId: "16909",
      seconds: 5400,
      date: "2026-12-27",
      comments: "\nEntwicklung: Login  gefixt",
      activityName: "Entwicklung",
    })

    expect(fetchImpl).toHaveBeenNthCalledWith(1, `${baseUrl}/issues/16909/time_entries/new`, {
      credentials: "include",
    })

    const [url, request] = fetchImpl.mock.calls[1]
    expect(url).toEqual(`${baseUrl}/time_entries`)
    expect(request.method).toEqual("POST")
    expect(request.headers["X-CSRF-Token"]).toEqual("csrf-token")

    const body = new URLSearchParams(request.body)
    expect(body.get("authenticity_token")).toEqual("csrf-token")
    expect(body.get("back_url")).toEqual("/issues/16909")
    expect(body.get("time_entry[issue_id]")).toEqual("16909")
    expect(body.get("time_entry[user_id]")).toEqual("5")
    expect(body.get("time_entry[spent_on]")).toEqual("2026-12-27")
    expect(body.get("time_entry[hours]")).toEqual("1:30")
    expect(body.get("time_entry[activity_id]")).toEqual("9")
    expect(body.get("time_entry[comments]")).toEqual("Entwicklung: Login gefixt")
    expect(body.has("commit")).toBe(false)
  })

  it("falls back to the default Redmine activity", () => {
    const client = createClient(jest.fn())
    expect(client.selectActivityId(form, "Sonstiges")).toEqual("10")
  })

  it("falls back to the first Redmine activity without a default", () => {
    const client = createClient(jest.fn())
    const formWithoutDefault = fakeForm({
      fields: [],
      activities: [option("", "---"), option("8", "Design"), option("9", "Entwicklung")],
    })
    expect(client.selectActivityId(formWithoutDefault, "Testing")).toEqual("8")
  })

  it("reports validation errors from Redmine", async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce({ ...formResponse, text: jest.fn().mockResolvedValue("form") })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        redirected: false,
        text: jest.fn().mockResolvedValue('<div id="errorExplanation"></div>'),
      })
    const client = createClient(fetchImpl, [
      fakeDocument({ form }),
      fakeDocument({ errors: ["Aktivität ist nicht gültig"] }),
    ])

    await expect(
      client.createTimeEntry({ issueId: "16909", seconds: 3600, activityName: "Entwicklung" }),
    ).rejects.toThrow("Redmine-Zeitbuchung fehlgeschlagen: Aktivität ist nicht gültig")
  })

  it("asks to log in when Redmine redirects to the login page", async () => {
    const fetchImpl = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      url: `${baseUrl}/login?back_url=%2Fissues%2F16909%2Ftime_entries%2Fnew`,
      text: jest.fn().mockResolvedValue("login"),
    })
    const client = createClient(fetchImpl)

    await expect(client.createTimeEntry({ issueId: "16909", seconds: 3600 })).rejects.toThrow(
      "Bitte zuerst in Redmine anmelden.",
    )
  })

  it("reports missing permissions when the form is not available", async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValue({ ...formResponse, text: jest.fn().mockResolvedValue("") })
    const client = createClient(fetchImpl, [fakeDocument()])

    await expect(client.createTimeEntry({ issueId: "16909", seconds: 3600 })).rejects.toThrow(
      "Keine Berechtigung",
    )
  })

  it("requires a duration", async () => {
    const fetchImpl = jest.fn()
    const client = createClient(fetchImpl)

    await expect(client.createTimeEntry({ issueId: "16909", seconds: 0 })).rejects.toThrow(
      "mindestens einer Minute",
    )
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})
