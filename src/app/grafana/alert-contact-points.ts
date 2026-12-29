import type { FileResource } from "../../resource/file/service.ts";

/**
 * Keep the Telegram chat ID quoted in the file. Grafana's provisioning
 * loader converts numeric environment values to numbers, not strings.
 */
export const alertContactPoints: FileResource = {
  key: "/etc/grafana/provisioning/alerting/contact-points.yaml",
  spec: {
    ssh: "athena",
    owner: "65534",
    group: "65534",
    mode: "0600",
    secretReferences: {
      telegramBotToken: "telegram/bot-token",
      telegramChatId: "telegram/chat-id",
    },
    content: `apiVersion: 1

contactPoints:
  - orgId: 1
    name: telegram
    receivers:
      - uid: telegram-receiver
        type: telegram
        disableResolveMessage: false
        settings:
          bottoken: '{{secret:telegramBotToken}}'
          chatid: '{{secret:telegramChatId}}'
          message: '{{ template "default.message" . }}'
`,
  },
};
