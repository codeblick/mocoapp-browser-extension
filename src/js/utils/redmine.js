import { sendMessage } from "webext-bridge/content-script"

export class Redmine {
  async track({ issueId, seconds, date, comments, activityName }) {
    return sendMessage(
      "trackRedmine",
      { issueId, seconds, date, comments, activityName },
      "background",
    )
  }
}
