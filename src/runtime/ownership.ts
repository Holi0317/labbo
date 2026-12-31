import {
  TerminalError,
  type ObjectContext,
  type ObjectSharedContext,
} from "@restatedev/restate-sdk";
import * as z from "zod";

import { ownershipKey } from "./state-keys.ts";

/** Positive version of an existing resource claim. */
const ClaimVersionSchema = z.int().positive();
/** Workflow service name that owns a resource claim. */
const OwnerNameSchema = z.string().trim().min(1);

/** A short audit reason, not a channel for credentials or command output. */
export const AuditReasonSchema = z.string().trim().min(1).max(500);

/** Owner, expected claim version and model input for a managed apply. */
export const ManagedApplyInputSchema = z.strictObject({
  owner: OwnerNameSchema,
  expectedVersion: ClaimVersionSchema.nullable(),
  input: z.unknown(),
});

/** Claim identity required to retire a managed resource. */
export const RetirementInputSchema = z.strictObject({
  owner: OwnerNameSchema,
  target: z.string().min(1),
  version: ClaimVersionSchema,
});

/** Claim identity and audit reason for relinquishing management. */
export const HandoffInputSchema = RetirementInputSchema.extend({
  reason: AuditReasonSchema,
});

/** Claim identity and destination owner for a transfer. */
export const TransferInputSchema = RetirementInputSchema.extend({
  to: OwnerNameSchema,
});
export type TransferRequest = z.output<typeof TransferInputSchema>;

/** Audited standalone apply against an existing claim. */
export const OverrideInputSchema = RetirementInputSchema.extend({
  reason: AuditReasonSchema,
  input: z.unknown(),
});

type RetirementRequest = z.output<typeof RetirementInputSchema>;

export type DestroyResult =
  | { outcome: "removed" }
  | { outcome: "alreadyAbsent" }
  | { outcome: "blocked"; reason: string };

type CompletedDestroy = Exclude<DestroyResult, { outcome: "blocked" }>;
export type DestroyReceipt =
  | ({ action: "destroy" } & RetirementRequest & CompletedDestroy)
  | { outcome: "blocked"; reason: string };
export type ForgetReceipt =
  | ({ action: "forget"; outcome: "forgotten" } & RetirementRequest)
  | { outcome: "blocked"; reason: string };
export type HandoffReceipt =
  | ({
      action: "handoff";
      outcome: "forgotten";
      reason: string;
    } & RetirementRequest)
  | { outcome: "blocked"; reason: string };
type Receipt = Extract<
  DestroyReceipt | ForgetReceipt | HandoffReceipt,
  { action: string }
>;

/** Only produce an owned binding after verified creation or adoption. */
type Binding<Spec> =
  | { kind: "external" }
  | { kind: "unknown" }
  | { kind: "owned"; destroySpec: Spec };

export interface ModelOwnershipOptions<
  Key,
  Spec,
  Applied,
  Refreshed,
  DestroySpec extends z.ZodType,
> {
  /** Safe, resolved identity of the deployment target; not a caller label. */
  target: (spec: Spec, key: Key) => string;
  /** Schema for stored identity (must accept its own output). Use z.never() for assertions. */
  destroySpec: DestroySpec;
  /** Once recorded, a legacy protection cannot be lifted by a routine apply. */
  protect?: (spec: Spec, key: Key) => boolean;
  /** The apply handler must also enforce create-only semantics at the write. */
  checkHandoffAbsent?: (
    ctx: ObjectContext,
    spec: Spec,
    key: Key,
  ) => Promise<boolean>;
  /** Verify the bound incarnation before another apply may mutate it. */
  check?: (input: {
    ctx: ObjectContext;
    key: Key;
    target: string;
    spec: Spec;
    destroySpec: z.output<DestroySpec>;
  }) => void | Promise<void>;
  bind: (input: {
    key: Key;
    spec: Spec;
    applied: Applied;
    refreshed: Refreshed;
    previous: Binding<z.output<DestroySpec>>;
  }) => Binding<z.input<DestroySpec>>;
  /** Inspect the bound identity and policy, remove, then verify absence. */
  destroy?: (input: {
    ctx: ObjectContext;
    key: Key;
    target: string;
    spec: z.output<DestroySpec>;
  }) => Promise<DestroyResult>;
}

interface Claim<Spec> {
  owner: string;
  phase: "provisional" | "reconciled" | "overridden";
  binding: Binding<Spec>;
  protected: boolean;
  lastOverride?: { version: number; reason: string };
}

interface Ownership<Spec> {
  target: string;
  version: number;
  claim: Claim<Spec> | null;
  handedOff?: true;
}

type Claimed<Spec> = Ownership<Spec> & { claim: Claim<Spec> };

export type ClaimStatus = RetirementRequest & {
  phase: Claim<unknown>["phase"];
  binding: Binding<unknown>["kind"];
  protected: boolean;
  lastOverride?: Claim<unknown>["lastOverride"];
};

function publicClaim({
  target,
  version,
  claim,
}: Claimed<unknown>): ClaimStatus {
  return {
    target,
    version,
    owner: claim.owner,
    phase: claim.phase,
    binding: claim.binding.kind,
    protected: claim.protected,
    ...(claim.lastOverride && { lastOverride: claim.lastOverride }),
  };
}

export function createModelOwnership<
  Key,
  Spec,
  Applied,
  Refreshed,
  DestroySpec extends z.ZodType,
>(
  options: ModelOwnershipOptions<Key, Spec, Applied, Refreshed, DestroySpec>,
  clearSnapshot: (ctx: ObjectContext) => void,
) {
  type Projected = z.output<DestroySpec>;
  const read = (ctx: ObjectSharedContext) =>
    ctx.get<Ownership<Projected>>(ownershipKey);
  const write = (ctx: ObjectContext, state: Ownership<Projected>) =>
    ctx.set(ownershipKey, state);

  function checkTarget(existing: Ownership<Projected> | null, target: string) {
    if (existing && existing.target !== target) {
      throw new TerminalError(
        "resource target does not match its recorded target",
      );
    }
  }

  function checkClaim(
    state: Ownership<Projected> | null,
    request: RetirementRequest,
  ): Claimed<Projected> {
    if (!state?.claim || state.claim.owner !== request.owner) {
      throw new TerminalError("resource is not claimed by this owner");
    }
    checkTarget(state, request.target);
    if (state.version !== request.version) {
      throw new TerminalError("stale resource version");
    }
    return { ...state, claim: state.claim };
  }

  async function checkBinding(
    ctx: ObjectContext,
    key: Key,
    spec: Spec,
    state: Claimed<Projected>,
  ) {
    const { binding } = state.claim;
    if (binding.kind === "owned") {
      if (!options.check) {
        throw new TerminalError(
          "model cannot verify the owned binding before apply",
        );
      }
      const projection = options.destroySpec.safeParse(binding.destroySpec);
      if (!projection.success) {
        throw new TerminalError("stored resource binding needs review");
      }
      await options.check({
        ctx,
        key,
        target: state.target,
        spec,
        destroySpec: projection.data,
      });
      return projection.data;
    }
  }

  async function standalone(ctx: ObjectContext, spec: Spec, key: Key) {
    const existing = await read(ctx);
    if (existing?.claim) {
      throw new TerminalError(`resource is claimed by ${existing.claim.owner}`);
    }
    const target = options.target(spec, key);
    checkTarget(existing, target);
    if (!existing) {
      write(ctx, { target, version: 0, claim: null });
    }
  }

  async function start(
    ctx: ObjectContext,
    key: Key,
    spec: Spec,
    { owner, expectedVersion }: z.output<typeof ManagedApplyInputSchema>,
  ) {
    const target = options.target(spec, key);
    const existing = await read(ctx);
    checkTarget(existing, target);
    if (existing?.claim && existing.claim.owner !== owner) {
      throw new TerminalError(`resource is claimed by ${existing.claim.owner}`);
    }
    if (expectedVersion !== (existing?.claim ? existing.version : null)) {
      throw new TerminalError("stale resource version");
    }
    if (
      existing?.handedOff &&
      !(
        options.checkHandoffAbsent &&
        (await options.checkHandoffAbsent(ctx, spec, key))
      )
    ) {
      throw new TerminalError(
        "resource was handed off; absence must be verified before claiming it again",
      );
    }
    const state: Claimed<Projected> = {
      target,
      version: (existing?.version ?? 0) + 1,
      handedOff: existing?.handedOff,
      claim: {
        ...existing?.claim,
        owner,
        phase: "provisional",
        binding: existing?.claim?.binding ?? { kind: "unknown" },
        protected:
          existing?.claim?.protected === true ||
          options.protect?.(spec, key) === true,
      },
    };
    const managedBinding = await checkBinding(ctx, key, spec, state);
    write(ctx, state);
    return { state, managedBinding, createOnly: state.handedOff };
  }

  function reconcile(
    ctx: ObjectContext,
    key: Key,
    state: Claimed<Projected>,
    spec: Spec,
    applied: Applied,
    refreshed: Refreshed,
    converged: boolean,
  ) {
    if (!converged) {
      return publicClaim(state);
    }
    const previous = state.claim.binding;
    const binding = options.bind({
      key,
      spec,
      applied,
      refreshed,
      previous,
    });
    let verified: Binding<Projected>;
    if (binding.kind === "owned") {
      if (!options.check) {
        throw new TerminalError(
          "model cannot verify the owned binding before apply",
        );
      }
      const parsed = options.destroySpec.safeParse(binding.destroySpec);
      if (!parsed.success) {
        throw new TerminalError("model produced an invalid destroy spec");
      }
      verified = { kind: "owned", destroySpec: parsed.data };
    } else if (binding.kind === "external" && previous.kind !== "owned") {
      verified = { kind: "external" };
    } else {
      // A later assertion or unverified apply cannot erase an owned binding.
      return publicClaim(state);
    }
    const reconciled: Claimed<Projected> = {
      ...state,
      claim: { ...state.claim, binding: verified, phase: "reconciled" },
    };
    if (verified.kind === "owned") {
      delete reconciled.handedOff;
    }
    write(ctx, reconciled);
    return publicClaim(reconciled);
  }

  async function override(
    ctx: ObjectContext,
    key: Key,
    spec: Spec,
    request: z.output<typeof OverrideInputSchema>,
  ) {
    const state = checkClaim(await read(ctx), request);
    checkTarget(state, options.target(spec, key));
    if (state.handedOff) {
      throw new TerminalError(
        "reconcile the handed-off resource before overriding it",
      );
    }
    const managedBinding = await checkBinding(ctx, key, spec, state);
    const version = state.version + 1;
    const overridden: Claimed<Projected> = {
      ...state,
      version,
      claim: {
        ...state.claim,
        phase: "overridden",
        lastOverride: { version, reason: request.reason },
      },
    };
    write(ctx, overridden);
    return { claim: publicClaim(overridden), managedBinding };
  }

  async function retire(
    ctx: ObjectContext,
    request: RetirementRequest,
    retirement:
      | { action: "destroy"; key: Key }
      | { action: "forget" }
      | { action: "handoff"; reason: string },
  ): Promise<DestroyReceipt | ForgetReceipt | HandoffReceipt> {
    const { action } = retirement;
    const receiptKey = `resource/retirement/${request.version}`;
    const receipt = await ctx.get<Receipt>(receiptKey);
    if (receipt) {
      if (
        receipt.action !== action ||
        receipt.owner !== request.owner ||
        receipt.target !== request.target ||
        (receipt.action === "handoff" &&
          retirement.action === "handoff" &&
          receipt.reason !== retirement.reason)
      ) {
        throw new TerminalError(
          "retirement receipt does not match this request",
        );
      }
      return receipt;
    }
    const state = checkClaim(await read(ctx), request);
    const { claim } = state;
    if (claim.protected !== false) {
      return {
        outcome: "blocked",
        reason: "resource is protected; review its recorded protection",
      };
    }
    if (claim.phase !== "reconciled") {
      return {
        outcome: "blocked",
        reason: "owner must reconcile and verify the resource binding",
      };
    }

    let completed: Receipt;
    if (action === "forget") {
      if (claim.binding.kind !== "external") {
        return {
          outcome: "blocked",
          reason:
            "only a verified external assertion can be forgotten by cleanup",
        };
      }
      completed = { ...request, action, outcome: "forgotten" };
    } else if (action === "handoff") {
      if (
        claim.binding.kind === "unknown" ||
        (claim.binding.kind === "owned" &&
          !options.destroySpec.safeParse(claim.binding.destroySpec).success)
      ) {
        return {
          outcome: "blocked",
          reason: "stored resource binding needs review",
        };
      }
      completed = {
        ...request,
        action,
        outcome: "forgotten",
        reason: retirement.reason,
      };
    } else {
      if (claim.binding.kind !== "owned" || !options.destroy) {
        return {
          outcome: "blocked",
          reason: "no verified owned removal is available",
        };
      }
      const projection = options.destroySpec.safeParse(
        claim.binding.destroySpec,
      );
      if (!projection.success) {
        return {
          outcome: "blocked",
          reason: "stored resource binding needs review",
        };
      }
      const result = await options.destroy({
        ctx,
        key: retirement.key,
        target: state.target,
        spec: projection.data,
      });
      if (result.outcome === "blocked") {
        return result;
      }
      if (result.outcome !== "removed" && result.outcome !== "alreadyAbsent") {
        throw new TerminalError("model did not verify removal");
      }
      completed = { ...request, action, outcome: result.outcome };
    }
    ctx.set(receiptKey, completed);
    write(ctx, {
      target: state.target,
      version: state.version,
      claim: null,
      ...(action === "handoff" &&
        claim.binding.kind === "owned" && { handedOff: true as const }),
    });
    clearSnapshot(ctx);
    return completed;
  }

  async function transfer(
    ctx: ObjectContext,
    request: TransferRequest,
  ): Promise<ClaimStatus> {
    const { owner, to, target, version } = request;
    if (owner === to) {
      throw new TerminalError("transfer requires a different owner");
    }
    const receiptKey = `resource/transfer/${version}`;
    const receipt = await ctx.get<{
      request: TransferRequest;
      claim: ClaimStatus;
    }>(receiptKey);
    if (receipt) {
      if (
        receipt.request.owner !== owner ||
        receipt.request.to !== to ||
        receipt.request.target !== target
      ) {
        throw new TerminalError("transfer receipt does not match this request");
      }
      return receipt.claim;
    }
    const state = checkClaim(await read(ctx), request);
    if (state.handedOff) {
      throw new TerminalError(
        "reconcile the handed-off resource before transferring it",
      );
    }
    const transferred: Claimed<Projected> = {
      ...state,
      version: version + 1,
      claim: { ...state.claim, owner: to },
    };
    const claim = publicClaim(transferred);
    ctx.set(receiptKey, { request, claim });
    write(ctx, transferred);
    return claim;
  }

  return {
    standalone,
    start,
    reconcile,
    override,
    target: options.target,
    transfer,
    destroy: (ctx: ObjectContext, key: Key, request: RetirementRequest) =>
      retire(ctx, request, {
        action: "destroy",
        key,
      }) as Promise<DestroyReceipt>,
    forget: (ctx: ObjectContext, request: RetirementRequest) =>
      retire(ctx, request, { action: "forget" }) as Promise<ForgetReceipt>,
    handoff: (
      ctx: ObjectContext,
      { reason, ...request }: z.output<typeof HandoffInputSchema>,
    ) =>
      retire(ctx, request, {
        action: "handoff",
        reason,
      }) as Promise<HandoffReceipt>,
    status: async (ctx: ObjectSharedContext) => {
      const state = await read(ctx);
      return state?.claim
        ? publicClaim({ ...state, claim: state.claim })
        : null;
    },
  };
}
