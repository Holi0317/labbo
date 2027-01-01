import type { FileResource } from "../../resource/file/file.model.ts";

export const scrapeConfig: FileResource = {
  key: "/etc/victoriametrics/promscrape.yml",
  spec: {
    owner: "0",
    group: "0",
    mode: "0644",
    content: `global:
  scrape_interval: 30s
  scrape_timeout: 10s

scrape_configs:
  - job_name: victoriametrics
    static_configs:
      - targets:
          - localhost:8428

  - job_name: node
    static_configs:
      - targets:
          - node-exporter:9100

  - job_name: jellyfin
    static_configs:
      - targets:
          - jellyfin:8096
`,
  },
};
