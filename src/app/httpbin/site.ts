import type { CaddySiteResource } from "../../resource/caddy/site.model.ts";

export const site: CaddySiteResource = {
  key: "httpbin",
  spec: {
    name: "httpbin",
    tailnet: {
      host: "httpbin.tail351aa.ts.net",
      upstreams: [{ name: "httpbin", port: 8080 }],
    },
  },
};
