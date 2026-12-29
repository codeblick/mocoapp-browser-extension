import React, { Component, createRef } from "react"
import { sendMessage } from "webext-bridge/content-script"
import { onMessage } from "webext-bridge/popup"
import Spinner from "components/Spinner"
import Form from "components/Form"
import Calendar from "components/Calendar"
import TimerView from "components/App/TimerView"
import {
  ERROR_UNKNOWN,
  ERROR_UNAUTHORIZED,
  ERROR_UPGRADE_REQUIRED,
  extractAndSetTag,
  findProjectByValue,
  findSelectedProject,
  findTask,
  defaultTask,
  formatDate,
} from "utils"
import { parseISO } from "date-fns"
import InvalidConfigurationError from "components/Errors/InvalidConfigurationError"
import UpgradeRequiredError from "components/Errors/UpgradeRequiredError"
import UnknownError from "components/Errors/UnknownError"
import Header from "./shared/Header"
import TimeInputParser from "utils/TimeInputParser"
import { createFocusTrap } from "focus-trap"
import { Clickup } from "../utils/clickup"
import { Redmine } from "../utils/redmine"

class App extends Component {
  constructor(props) {
    super(props)
    this.state = {
      loading: true,
      activities: [],
      schedules: [],
      projects: [],
      changeset: {},
      formErrors: {},
    }
    this.containerRef = createRef()
  }

  get project() {
    const { service, projects, serviceLastProjectId, userLastProjectId } = this.state

    return findSelectedProject(projects, {
      assignmentId: this.state.changeset.assignment_id,
      service,
      serviceLastProjectId,
      userLastProjectId,
    })
  }

  get task() {
    const { service, serviceLastTaskId, userLastTaskId } = this.state
    return (
      findTask(
        this.state.changeset.task_id || serviceLastTaskId || service?.taskId || userLastTaskId,
      )(this.project) || defaultTask(this.project?.tasks)
    )
  }

  get billable() {
    return /\(.+\)/.test(this.state.changeset.hours) === true ? false : !!this.task?.billable
  }

  get changesetWithDefaults() {
    const { service } = this.state

    const defaults = {
      remote_service: service?.name,
      remote_id: service?.id,
      remote_url: service?.url,
      date: formatDate(new Date()),
      assignment_id: this.project?.value,
      task_id: this.task?.value,
      billable: this.billable,
      hours: "",
      seconds: new TimeInputParser(this.state.changeset.hours).parseSeconds(),
      description: service?.description || "",
      tag: "",
      type: "Sonstiges",
      custom_type: "",
    }

    return { ...defaults, ...this.state.changeset }
  }

  componentDidMount() {
    window.addEventListener("keydown", this.handleKeyDown)
    window.addEventListener("message", this.handleMessagePopupData)
    window.parent.postMessage({ type: "moco-bx-popup-ready" }, window.document.referrer || "*")
    onMessage("setFormErrors", (message) => {
      this.setState((prev) => ({ ...prev, formErrors: message.data }))
    })
  }

  componentDidUpdate() {
    if (this.containerRef.current && !this.focusTrap) {
      this.focusTrap = createFocusTrap(this.containerRef.current, { clickOutsideDeactivates: true })
      this.focusTrap.activate()
    }
  }

  componentWillUnmount() {
    window.removeEventListener("keydown", this.handleKeyDown)
    window.removeEventListener("message", this.handleMessagePopupData)
    if (this.focusTrap) {
      this.focusTrap.deactivate()
    }
  }

  handleChange = (event) => {
    const { projects, service, changeset } = this.state
    const {
      target: { name, value },
    } = event

    this.setState((prev) => {
      prev.changeset[name] = value
      return { ...prev }
    })

    if (name === "assignment_id") {
      const project = findProjectByValue(value)(projects)
      this.setState((prev) => {
        prev.changeset.task_id = defaultTask(project?.tasks)?.value
        return { ...prev }
      })
    }

    if (["type", "custom_type"].includes(name)) {
      this.setState((prev) => {
        prev.changeset.description = `${service?.description || ""}${this.changesetWithDefaults.type != "Sonstiges" ? `\n${this.changesetWithDefaults.type}` : ""}${this.changesetWithDefaults.type != "Sonstiges" && this.changesetWithDefaults.custom_type.length > 0 ? ": " : "\n"}${this.changesetWithDefaults.custom_type.length > 0 ? `${this.changesetWithDefaults.custom_type}` : ""}`
        return { ...prev }
      })
    }
  }

  handleSelectDate = (date) => {
    this.setState((prev) => {
      prev.changeset.date = formatDate(date)
      return { ...prev }
    })
  }

  handleStopTimer = (timedActivity) => {
    const { service } = this.state
    sendMessage("stopTimer", { timedActivity, service }, "background")
  }

  handleSubmit = async (event) => {
    event.preventDefault()
    const { service } = this.state

    this.setState((prev) => ({ ...prev, formErrors: {} }))

    try {
      if (this.changesetWithDefaults.remote_service == "clickup") {
        const result = await new Clickup().track(
          this.changesetWithDefaults.seconds,
          this.changesetWithDefaults.billable,
          this.changesetWithDefaults.description,
        )

        if (!result?.ok) {
          throw new Error(result?.error || "ClickUp-Zeitbuchung fehlgeschlagen.")
        }
      }

      if (this.changesetWithDefaults.remote_service == "redmine") {
        const activity = extractAndSetTag(this.changesetWithDefaults)
        const result = await new Redmine().track({
          issueId: activity.remote_id,
          seconds: activity.seconds,
          date: activity.date,
          // The ticket title is already visible in Redmine
          comments: activity.description.replace(service?.description || "", ""),
          activityName: activity.type,
        })

        if (!result?.ok) {
          throw new Error(result?.error || "Redmine-Zeitbuchung fehlgeschlagen.")
        }
      }
    } catch (error) {
      this.setState((prev) => ({
        ...prev,
        formErrors: {
          description: [error?.message || "Zeitbuchung fehlgeschlagen."],
        },
      }))
      return
    }

    sendMessage(
      "createActivity",
      {
        activity: extractAndSetTag(this.changesetWithDefaults),
        service,
      },
      "background",
    )
  }

  handleKeyDown = (event) => {
    if (event.keyCode === 27) {
      event.stopPropagation()
      sendMessage("closePopup", null, "background")
    }
  }

  handleMessagePopupData = (event) => {
    if (event.data.type === "moco-bx-popup-data") {
      this.setState({
        loading: false,
        ...JSON.parse(event.data.data),
      })
    }
  }

  render() {
    const {
      loading,
      subdomain,
      projects,
      timedActivity,
      activities,
      schedules,
      fromDate,
      toDate,
      settingTimeTrackingHHMM,
      errorType,
      errorMessage,
    } = this.state

    if (loading) {
      return <Spinner />
    }

    if (errorType === ERROR_UNAUTHORIZED) {
      return <InvalidConfigurationError />
    }

    if (errorType === ERROR_UPGRADE_REQUIRED) {
      return <UpgradeRequiredError />
    }

    if (errorType === ERROR_UNKNOWN) {
      return <UnknownError message={errorMessage} />
    }

    return (
      <div ref={this.containerRef} className="moco-bx-app-container">
        <Header subdomain={subdomain} />
        {timedActivity ? (
          <TimerView timedActivity={timedActivity} onStopTimer={this.handleStopTimer} />
        ) : (
          <>
            <Calendar
              fromDate={parseISO(fromDate)}
              toDate={parseISO(toDate)}
              activities={activities}
              schedules={schedules}
              selectedDate={new Date(this.changesetWithDefaults.date)}
              settingTimeTrackingHHMM={settingTimeTrackingHHMM}
              onChange={this.handleSelectDate}
            />
            <Form
              changeset={this.changesetWithDefaults}
              projects={projects}
              errors={this.state.formErrors}
              onChange={this.handleChange}
              onSubmit={this.handleSubmit}
            />
          </>
        )}
      </div>
    )
  }
}

export default App
