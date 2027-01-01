import type { AptPackagesResource } from "../../resource/apt/packages.ts";

export const bootstrapPackages: AptPackagesResource = {
  key: "athena/bootstrap",
  spec: {
    packages: ["podman", "aardvark-dns", "neovim", "ncdu", "tailscale"],
  },
};

export const storagePackages: AptPackagesResource = {
  key: "athena/storage",
  spec: {
    packages: ["cifs-utils"],
  },
};
