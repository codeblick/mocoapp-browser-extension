import { formatDuration } from "../utils"

// Redmine allows 1024 characters since 4.x, older instances only 255
const MAX_COMMENT_LENGTH = 255

const defaultParseHtml = (html) => new DOMParser().parseFromString(html, "text/html")

const normalize = (text) => text?.trim()?.toLowerCase()

// Books time through the regular Redmine web form, so the session of the logged-in
// user is used and no Redmine API key is required. Must run in the Redmine page context.
export default class RedmineClient {
  constructor({
    baseUrl,
    fetchImpl = (...args) => globalThis.fetch(...args),
    parseHtml = defaultParseHtml,
  }) {
    this.baseUrl = baseUrl?.replace(/\/+$/, "")
    this.fetchImpl = (...args) => fetchImpl(...args)
    this.parseHtml = parseHtml
  }

  async createTimeEntry({ issueId, seconds, date, comments, activityName }) {
    if (!issueId) {
      throw new Error("Redmine Ticket-ID konnte nicht ermittelt werden.")
    }
    if (!Number.isFinite(seconds) || seconds < 60) {
      throw new Error("Für Redmine bitte eine Dauer von mindestens einer Minute eingeben.")
    }

    const form = await this.fetchTimeEntryForm(issueId)
    const activityId = this.selectActivityId(form, activityName)
    if (!activityId) {
      throw new Error("Keine Redmine-Aktivität für dieses Ticket verfügbar.")
    }

    const body = new URLSearchParams(this.formFields(form))
    body.set("time_entry[issue_id]", String(issueId))
    body.set("time_entry[hours]", formatDuration(seconds, { showSeconds: false }))
    body.set("time_entry[activity_id]", activityId)
    body.set(
      "time_entry[comments]",
      (comments || "").replace(/\s+/g, " ").trim().slice(0, MAX_COMMENT_LENGTH),
    )
    if (date) {
      body.set("time_entry[spent_on]", date)
    }

    const response = await this.fetchImpl(this.formAction(form, issueId), {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "X-CSRF-Token": body.get("authenticity_token") || "",
      },
      body: body.toString(),
    })

    const responseText = await response.text()
    const errors = this.errorMessages(responseText)
    if (errors.length) {
      throw new Error(`Redmine-Zeitbuchung fehlgeschlagen: ${errors.join(", ")}`)
    }
    if (!response.ok || !response.redirected) {
      throw new Error(`Redmine-Zeitbuchung fehlgeschlagen (${response.status}).`)
    }

    return responseText
  }

  async fetchTimeEntryForm(issueId) {
    const response = await this.fetchImpl(`${this.baseUrl}/issues/${issueId}/time_entries/new`, {
      credentials: "include",
    })
    if (/\/login(\?|$)/.test(response.url || "")) {
      throw new Error("Bitte zuerst in Redmine anmelden.")
    }
    if (!response.ok) {
      throw new Error(`Redmine-Formular konnte nicht geladen werden (${response.status}).`)
    }

    const document = this.parseHtml(await response.text())
    const form =
      document.querySelector("form#new_time_entry") ||
      document.querySelector('form[action$="/time_entries"]')
    if (!form) {
      throw new Error("Keine Berechtigung, in Redmine Aufwand für dieses Ticket zu buchen.")
    }

    return form
  }

  // Takes over hidden fields like authenticity_token, the preselected user and custom fields
  formFields(form) {
    return Array.from(form.querySelectorAll("input[name], select[name], textarea[name]"))
      .filter((field) => !field.disabled && !["submit", "button", "file"].includes(field.type))
      .filter((field) => !["checkbox", "radio"].includes(field.type) || field.checked)
      .map((field) => [field.name, field.value ?? ""])
  }

  formAction(form, issueId) {
    const action = form.getAttribute("action") || `/issues/${issueId}/time_entries`
    return new URL(action, `${this.baseUrl}/`).toString()
  }

  // Prefers the activity matching the MOCO type, then Redmine's default activity
  selectActivityId(form, activityName) {
    const options = Array.from(
      form.querySelectorAll('select[name="time_entry[activity_id]"] option'),
    ).filter((option) => option.value)

    const matching = options.find(
      (option) => normalize(option.textContent) === normalize(activityName),
    )
    const selected = options.find((option) => option.selected)
    return (matching || selected || options[0])?.value
  }

  errorMessages(html) {
    if (!html?.includes("errorExplanation")) {
      return []
    }

    return Array.from(this.parseHtml(html).querySelectorAll("#errorExplanation li"))
      .map((item) => item.textContent?.trim())
      .filter(Boolean)
  }
}
