import * as z from "zod";
import * as zu from "../../zod-utils/index.ts";

/** Identifier used for site names, upstream names, and the Caddy unit name. */
export const IdentifierSchema = z
  .string()
  .min(1)
  .max(63)
  .regex(
    /^[A-Za-z0-9][A-Za-z0-9_.-]*$/,
    "must start with a letter or number and contain only letters, numbers, '.', '_', or '-'",
  );

/** ASCII DNS hostname without a scheme, port, or path. */
const HostnameSchema = z
  .string()
  .min(1)
  .max(253)
  .regex(
    /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/,
    "must be an ASCII DNS hostname without a scheme, port, or path",
  );

/** Tailscale Service hostname eligible for a Tailscale HTTPS certificate. */
export const TsNetServiceHostnameSchema = HostnameSchema.refine((host) => {
  const labels = host.split(".").map((label) => label.toLowerCase());
  return labels.length === 4 && labels[2] === "ts" && labels[3] === "net";
}, "must be a <service>.<tailnet>.ts.net Tailscale Service FQDN; deeper names fail Tailscale HTTPS certificate issuance");

/** Caddy duration with millisecond, second, minute, or hour units. */
export const DurationSchema = z
  .string()
  .regex(
    /^\d+(?:ms|s|m|h)(?:\d+(?:ms|s|m|h))*$/,
    "must be a Caddy duration such as 5s or 1m30s",
  );

/** Header names mapped to non-empty lists of non-empty values. */
export const HeaderValuesSchema = z.record(
  z.string().min(1),
  z.array(z.string().min(1)).min(1),
);

/** At least one operation to set, append, or delete headers. */
const HeaderOperationsSchema = z
  .strictObject({
    set: HeaderValuesSchema.optional(),
    add: HeaderValuesSchema.optional(),
    delete: z.array(z.string().min(1)).min(1).optional(),
  })
  .refine(
    (value) =>
      value.set !== undefined ||
      value.add !== undefined ||
      value.delete !== undefined,
    "must define at least one header operation",
  );

/** Header operations for requests, responses, or both. */
const HeadersMiddlewareSchema = z
  .strictObject({
    request: HeaderOperationsSchema.optional(),
    response: HeaderOperationsSchema.optional(),
  })
  .refine(
    (value) => value.request !== undefined || value.response !== undefined,
    "must define request or response header operations",
  );

/** Allowed response encodings for Caddy's encode middleware. */
const EncodeMiddlewareSchema = z.strictObject({
  encodings: z.array(z.enum(["gzip", "zstd", "identity"])).min(1),
});

/** At least one header or encoding middleware handler. */
export const MiddlewareSchema = z
  .strictObject({
    headers: HeadersMiddlewareSchema.optional(),
    encode: EncodeMiddlewareSchema.optional(),
  })
  .refine(
    (value) => value.headers !== undefined || value.encode !== undefined,
    "must define at least one middleware handler",
  );

/** One reverse proxy backend and its transport settings. */
export const UpstreamSchema = z
  .strictObject({
    name: IdentifierSchema,
    port: zu.port(),
    protocol: z.enum(["http", "h2c"]).default("http"),
    tls: z
      .strictObject({
        insecureSkipVerify: z.boolean().default(false),
      })
      .optional(),
  })
  .superRefine((upstream, context) => {
    if (upstream.protocol === "h2c" && upstream.tls !== undefined) {
      context.addIssue({
        code: "custom",
        path: ["tls"],
        message: "h2c upstreams cannot configure TLS",
      });
    }
  });

/** Non-empty list of unique backends sharing one transport policy. */
export const UpstreamsSchema = z
  .array(UpstreamSchema)
  .min(1)
  .superRefine((upstreams, context) => {
    const first = upstreams[0];
    const firstTransport = `${first.protocol}:${
      first.tls?.insecureSkipVerify ?? "plain"
    }`;
    const names = new Set<string>();
    for (let index = 0; index < upstreams.length; index++) {
      const upstream = upstreams[index];
      const key = `${upstream.name}:${upstream.port}`;
      if (names.has(key)) {
        context.addIssue({
          code: "custom",
          path: [index],
          message: `duplicate upstream ${key}`,
        });
      }
      names.add(key);
      const transport = `${upstream.protocol}:${
        upstream.tls?.insecureSkipVerify ?? "plain"
      }`;
      if (transport !== firstTransport) {
        context.addIssue({
          code: "custom",
          path: [index],
          message: "all upstreams must use the same transport policy",
        });
      }
    }
  });

/** Probe settings for active backend health checks. */
const ActiveHealthSchema = z.strictObject({
  uri: z.string().min(1),
  interval: DurationSchema.default("30s"),
  timeout: DurationSchema.default("5s"),
  headers: HeaderValuesSchema.optional(),
});

/** Failure thresholds and status codes for passive backend health checks. */
const PassiveHealthSchema = z.strictObject({
  maxFails: z.number().int().positive().default(3),
  failDuration: DurationSchema.default("30s"),
  unhealthyStatus: z.array(z.number().int().min(100).max(599)).default([]),
});

/** Active health checks, passive health checks, or both. */
export const HealthChecksSchema = z
  .strictObject({
    active: ActiveHealthSchema.optional(),
    passive: PassiveHealthSchema.optional(),
  })
  .refine(
    (value) => value.active !== undefined || value.passive !== undefined,
    "must define active or passive health checks",
  );

/** Backend selection strategy and optional retry settings. */
const LoadBalancingSchema = z.strictObject({
  policy: z.enum(["first", "ip_hash", "least_conn", "random", "uri_hash"]),
  retries: z.number().int().nonnegative().optional(),
  tryDuration: DurationSchema.optional(),
  tryInterval: DurationSchema.optional(),
});

/** Path-specific backend group matched by an absolute URL path. */
const RouteSchema = z.strictObject({
  path: z
    .string()
    .min(1)
    .max(2048)
    .regex(
      /^\/(?:[^\s?*]*)$/,
      "must be an absolute path without whitespace, query, or wildcard characters",
    ),
  upstreams: UpstreamsSchema,
});

/** Proxy settings shared by public and tailnet exposures. */
const SiteExposureShape = {
  upstreams: UpstreamsSchema.optional(),
  routes: z.array(RouteSchema).min(1).optional(),
  middleware: MiddlewareSchema.optional(),
  forwardedHeaders: HeaderValuesSchema.optional(),
  healthChecks: HealthChecksSchema.optional(),
  loadBalancing: LoadBalancingSchema.optional(),
};

function refineExposure<
  T extends { upstreams?: unknown; routes?: Array<{ path: string }> },
>(schema: z.ZodType<T>): z.ZodType<T> {
  return schema.superRefine((site, context) => {
    if (site.upstreams === undefined && site.routes === undefined) {
      context.addIssue({
        code: "custom",
        path: ["upstreams"],
        message: "configure upstreams or path-specific routes",
      });
    }
    if (site.upstreams !== undefined && site.routes !== undefined) {
      context.addIssue({
        code: "custom",
        path: ["routes"],
        message: "configure either upstreams or path-specific routes, not both",
      });
    }
    const routePaths = new Set<string>();
    for (const route of site.routes ?? []) {
      if (routePaths.has(route.path)) {
        context.addIssue({
          code: "custom",
          path: ["routes"],
          message: `duplicate route path ${route.path}`,
        });
      }
      routePaths.add(route.path);
    }
  });
}

/** Public hostname, TLS mode, and either site-wide backends or path routes. */
export const PublicSiteSchema = refineExposure(
  z.strictObject({
    host: HostnameSchema,
    tls: z.enum(["automatic", "internal", "off"]).default("automatic"),
    ...SiteExposureShape,
  }),
);

/** Tailnet Service hostname and either site-wide backends or path routes. */
export const TailnetSiteSchema = refineExposure(
  z.strictObject({
    host: TsNetServiceHostnameSchema,
    ...SiteExposureShape,
  }),
);

/** Named site with optional public and tailnet exposures. */
export const SiteSchema = z.strictObject({
  name: IdentifierSchema,
  enabled: z.boolean().default(true),
  public: PublicSiteSchema.optional(),
  tailnet: TailnetSiteSchema.optional(),
});

/** Site inventory with unique names and no conflicting enabled exposures. */
export const InventorySchema = z
  .strictObject({
    sites: z.array(SiteSchema).default([]),
  })
  .superRefine((inventory, context) => {
    const names = new Set<string>();
    const publicHosts = new Set<string>();
    const tailnetHosts = new Set<string>();
    const tailnetServices = new Set<string>();
    for (const site of inventory.sites) {
      if (names.has(site.name)) {
        context.addIssue({
          code: "custom",
          path: ["sites"],
          message: `duplicate site ${site.name}`,
        });
      }
      names.add(site.name);
      if (site.enabled && site.public !== undefined) {
        const host = site.public.host.toLowerCase();
        if (publicHosts.has(host)) {
          context.addIssue({
            code: "custom",
            path: ["sites"],
            message: `duplicate public host ${site.public.host}`,
          });
        }
        publicHosts.add(host);
      }
      if (site.enabled && site.tailnet !== undefined) {
        const host = site.tailnet.host.toLowerCase();
        if (tailnetHosts.has(host)) {
          context.addIssue({
            code: "custom",
            path: ["sites"],
            message: `duplicate tailnet host ${site.tailnet.host}`,
          });
        }
        const service = host.split(".", 1)[0];
        if (!tailnetHosts.has(host) && tailnetServices.has(service)) {
          context.addIssue({
            code: "custom",
            path: ["sites"],
            message: `duplicate Tailscale Service svc:${service}`,
          });
        }
        tailnetHosts.add(host);
        tailnetServices.add(service);
      }
    }
  });

export type Inventory = z.output<typeof InventorySchema>;
export type PublicSite = z.output<typeof PublicSiteSchema>;
export type TailnetSite = z.output<typeof TailnetSiteSchema>;

/** Rendered Caddy JSON with its digest and included site names. */
export const RenderedConfigSchema = z.strictObject({
  digest: zu.sha256Hex(),
  json: z.string().min(1),
  siteNames: z.array(IdentifierSchema),
});

/** Deployment receipt with digests, remote paths, and rollback status. */
export const DeploymentSchema = z.strictObject({
  digest: zu.sha256Hex(),
  remoteDigest: zu.sha256Hex(),
  candidatePath: z.string().min(1),
  activePath: z.string().min(1),
  serviceName: IdentifierSchema,
  backupPath: z.string().optional(),
  rolledBack: z.boolean(),
  appliedAt: zu.utcDateTime(),
});

/** Cloudflare dynamic DNS settings for at least one DNS zone. */
export const DynamicDnsSchema = z
  .strictObject({
    tokenEnv: z.literal("CLOUDFLARE_API_TOKEN").default("CLOUDFLARE_API_TOKEN"),
    domains: z.record(z.string().min(1), z.array(z.string().min(1)).min(1)),
    checkInterval: DurationSchema.default("5m"),
    ttl: z.union([DurationSchema, z.literal("auto")]).default("auto"),
    versions: z
      .strictObject({
        ipv4: z.boolean().default(true),
        ipv6: z.boolean().default(true),
      })
      .default({ ipv4: true, ipv6: true }),
  })
  .refine(
    (value) => Object.keys(value.domains).length > 0,
    "must configure at least one DNS zone",
  );

/** Shared CLI arguments for the site inventory and dynamic DNS settings. */
const GlobalArgumentsSchema = z.strictObject({
  inventory: InventorySchema.default({ sites: [] }),
  dynamicDns: DynamicDnsSchema.optional(),
});

/** Fleet and host selectors for a remote Caddy target. */
export const RemoteSchema = z.strictObject({
  fleet: z.string().min(1),
  host: z.string().min(1),
});

/** Shared CLI arguments for rendering and deploying Caddy configuration. */
export const ConfigGlobalArgumentsSchema = GlobalArgumentsSchema.extend({
  remote: RemoteSchema.optional(),
  configDirectory: z
    .string()
    .min(1)
    .refine(
      (value) => value.startsWith("/") && !value.includes(".."),
      "must be an absolute path without traversal",
    )
    .default("/srv/persistent/caddy/config"),
  caddyImage: z
    .string()
    .min(1)
    .regex(/\S+/, "must not contain whitespace")
    .default("localhost/caddy-cloudflare-ddns:2.11.4"),
  serviceName: IdentifierSchema.default("caddy.service"),
  timeoutSeconds: z.number().int().positive().default(300),
});

/** CLI arguments identifying the configuration to validate. */
export const ValidateArgumentsSchema = ConfigGlobalArgumentsSchema.extend({
  configName: z.string().min(1).default("current"),
});

/** CLI arguments for applying a named configuration. */
export const ApplyArgumentsSchema = ValidateArgumentsSchema;
