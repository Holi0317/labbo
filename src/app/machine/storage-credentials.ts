import type { FileResource } from "../../resource/file/service.ts";

export const storageboxCredentials: FileResource = {
  key: "/etc/cifs/storagebox.creds",
  spec: {
    ssh: "athena",
    owner: "0",
    group: "0",
    mode: "0600",
    content: `username={{secret:user}}
password={{secret:password}}
`,
    secretReferences: {
      user: "hetzner/storagebox/user",
      password: "hetzner/storagebox/password",
    },
  },
};
